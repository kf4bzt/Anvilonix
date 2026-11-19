#!/usr/bin/env python3
"""Move a per-app Anvilonix install (one Compose project per app, see deploy/docker) into
this one-install bundle, without copying data.

    sudo ./migrate.py plan       # read the running apps, write the bundle files, change nothing
    sudo ./migrate.py apply      # stop the per-app containers, start the bundle, roll back on failure
    sudo ./migrate.py rollback   # stop the bundle and start the per-app projects again
    sudo ./migrate.py status

`plan` reads each running app container with `docker inspect` and writes:
  .env                  the bundle's settings, filled from the containers' current values
                        (secrets are kept exactly: some encrypt stored data)
  compose.override.yml  points the bundle at the per-app data folders, volumes and
                        published ports, and loads each app's remaining settings
  migrated/<app>.env    settings the bundle does not set itself (SSO, Gateway, ...)
  .migration.json       what to restore on rollback
It prints setting names, never values. Run it from this directory's checkout on the host.
"""
import fcntl
import json
import os
import re
import secrets
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVICES = ["incus-control", "anvilonix-backups", "anvilonix-hosts", "anvilonix-monitoring", "anvilonix-deploy", "anvilonix-dashboard"]
PROFILE = {"anvilonix-backups": "backups", "anvilonix-monitoring": "monitoring", "anvilonix-deploy": "deploy", "anvilonix-hosts": "hosts"}
# Bundle variables init.sh generates. When the old install had no value, a new one is
# generated here too; nothing can have been encrypted with a value that did not exist.
GENERATED = {"CONTROL_SESSION_SECRET", "CONTROL_BACKUP_SECRET", "DASHBOARD_SESSION_SECRET", "BACKUPS_SESSION_SECRET",
             "BACKUPS_SECRET", "BACKUPS_STATUS_TOKEN", "BACKUPS_TRIGGER_TOKEN", "MONITORING_TOKEN", "MONITOR_PASSWORD",
             "DEPLOY_SESSION_SECRET", "HOSTS_TOKEN"}
TEMPLATE = re.compile(r"^\$\{([A-Z0-9_]+)(?::?[-?][^}]*)?\}$")
PLAN_FILES = [".env", "compose.override.yml", ".migration.json"]


class Problem(Exception):
    pass


def env_map(items):
    out = {}
    for item in items or []:
        key, _, value = item.partition("=")
        out[key] = value
    return out


def image_registry(image):
    """registry.example/x/incus-control:1.0 -> registry.example/x"""
    name = image.split("@")[0].rsplit(":", 1)[0] if ":" in image.split("/")[-1] else image.split("@")[0]
    return name.rsplit("/", 1)[0] if "/" in name else ""


def build_plan(containers, image_envs, bundle):
    """containers: name -> docker inspect object; image_envs: image id -> dict;
    bundle: `docker compose config --no-interpolate --format json` of compose.yml.
    Returns the bundle .env values, the override, per-app extra settings and notes."""
    if "incus-control" not in containers or "anvilonix-dashboard" not in containers:
        raise Problem("incus-control and anvilonix-dashboard must both be running to migrate.")
    env, sources, notes, problems = {}, {}, [], []
    override = {"services": {}, "volumes": {}}
    extras, restore = {}, {}
    running = [s for s in SERVICES if s in containers]
    for svc in running:
        c = containers[svc]
        cenv = env_map(c["Config"].get("Env"))
        base_env = image_envs.get(c["Image"], {})
        spec = bundle["services"].get(svc)
        if spec is None:
            raise Problem(f"{svc} is running but the bundle has no such service.")
        labels = c["Config"].get("Labels") or {}
        wd, files = labels.get("com.docker.compose.project.working_dir"), labels.get("com.docker.compose.project.config_files")
        if not wd or not files:
            raise Problem(f"{svc} was not started by Docker Compose, so it could not be restored on rollback.")
        if labels.get("com.docker.compose.project") == bundle.get("name"):
            raise Problem(f"{svc} already runs in the bundle project.")
        restore[svc] = {"project": labels.get("com.docker.compose.project"), "working_dir": wd, "config_files": files.split(","), "image": c["Config"]["Image"]}
        svc_override = {}
        covered = set()
        literal_fix = {}
        for key, template in (spec.get("environment") or {}).items():
            covered.add(key)
            m = TEMPLATE.match(str(template))
            if not m:
                if key in cenv and cenv[key] != str(template):
                    literal_fix[key] = cenv[key]
                continue
            var = m.group(1)
            if key not in cenv:
                continue
            value = cenv[key]
            if var in env and env[var] != value:
                # An empty value is "not set": the bundle shares one value per variable.
                if value == "":
                    notes.append(f"{svc} {key} was empty; it now gets {var} from {sources[var]}.")
                    continue
                if env[var] != "":
                    problems.append(f"{var}: {sources[var]} and {svc} {key} have different values. Make them equal first.")
                    continue
                notes.append(f"{sources[var]} was empty; it now gets {var} from {svc} {key}.")
            env[var], sources[var] = value, f"{svc} {key}"
        if literal_fix:
            svc_override["environment"] = literal_fix
            notes.append(f"{svc}: keeps its own {', '.join(sorted(literal_fix))}.")
        extra = {k: v for k, v in cenv.items() if k not in covered and base_env.get(k) != v}
        for k, v in extra.items():
            if "\n" in v:
                problems.append(f"{svc} {k} contains a line break, which an env file cannot hold.")
        if extra:
            extras[svc] = extra
            svc_override["env_file"] = [f"migrated/{svc}.env"]
        vols = []
        for m in c.get("Mounts") or []:
            dest, ro = m["Destination"], "" if m.get("RW", True) else ":ro"
            if m["Type"] == "bind":
                vols.append(f"{m['Source']}:{dest}{ro}")
            elif m["Type"] == "volume":
                vols.append(f"{m['Name']}:{dest}{ro}")
                override["volumes"][m["Name"]] = {"external": True}
            else:
                problems.append(f"{svc} has a {m['Type']} mount at {dest}, which the migration does not handle.")
        targets = {v.split(":")[1] for v in vols}
        for v in spec.get("volumes") or []:
            target = v["target"] if isinstance(v, dict) else v.split(":")[1]
            if target not in targets:
                notes.append(f"{svc}: {target} was not mounted before; the bundle mounts a new, empty folder there.")
        if vols:
            svc_override["volumes"] = vols
        ports = []
        for cport, binds in sorted((c["HostConfig"].get("PortBindings") or {}).items()):
            target, _, proto = cport.partition("/")
            for b in binds or []:
                ip = b.get("HostIp") or "0.0.0.0"
                ports.append({"ip": ip, "host": b["HostPort"], "target": target, "proto": proto or "tcp"})
        if svc == "anvilonix-dashboard":
            if len(ports) != 1 or ports[0]["target"] != "8083":
                problems.append("anvilonix-dashboard must publish exactly its port 8083.")
            else:
                env["DASHBOARD_ADDRESS"], env["DASHBOARD_PORT"] = ports[0]["ip"], ports[0]["host"]
        elif ports:
            svc_override["ports"] = [f"{p['ip']}:{p['host']}:{p['target']}/{p['proto']}" for p in ports]
        if svc_override:
            override["services"][svc] = svc_override
    registries = {image_registry(r["image"]) for r in restore.values()}
    if len(registries) == 1 and next(iter(registries)):
        env["ANVILONIX_REGISTRY"] = next(iter(registries))
    env["COMPOSE_PROFILES"] = ",".join(PROFILE[s] for s in SERVICES if s in PROFILE and s in containers)
    for svc in PROFILE:
        if svc not in containers:
            notes.append(f"{svc} is not running, so its profile stays off.")
    generated = []
    for var in sorted(GENERATED):
        if not env.get(var):
            needed = any(TEMPLATE.match(str(t)) and TEMPLATE.match(str(t)).group(1) == var and ":?" in str(t)
                         for s in running for t in (bundle["services"][s].get("environment") or {}).values())
            if needed:
                env[var] = secrets.token_hex(32)
                generated.append(var)
    if generated:
        notes.append("Generated (the old install had none): " + ", ".join(generated) + ".")
    if not override["volumes"]:
        del override["volumes"]
    return {"env": env, "sources": sources, "override": override, "extras": extras, "restore": restore,
            "profiles": env["COMPOSE_PROFILES"], "notes": notes, "problems": problems,
            "containers": {s: containers[s]["Id"] for s in running}}


def env_line(key, value):
    """KEY=value for Compose's .env and env_file parser. Single quotes keep a value literal
    (no $ interpolation, no # comments); a value containing one cannot be written."""
    if "'" in value:
        raise Problem(f"{key} contains a single quote, which the migration cannot write safely. Change it first.")
    if value == "" or re.fullmatch(r"[A-Za-z0-9_./:@,+-]+", value):
        return f"{key}={value}"
    return f"{key}='{value}'"


def render_env(env, example):
    """The bundle .env: .env.example's layout and comments, with values filled in."""
    out, seen = [], set()
    for line in example.splitlines():
        m = re.match(r"^([A-Z0-9_]+)=", line)
        if m:
            key = m.group(1)
            seen.add(key)
            out.append(env_line(key, env.get(key, line.split("=", 1)[1])))
        else:
            out.append(line)
    rest = [k for k in sorted(env) if k not in seen]
    if rest:
        out += ["", "# Added by migrate.py"] + [env_line(k, env[k]) for k in rest]
    return "\n".join(out) + "\n"


def render_extra(extra):
    return "".join(env_line(k, v) + "\n" for k, v in sorted(extra.items()))


def render_override(override):
    """A small YAML writer for the override's fixed shape; values are always quoted."""
    q = lambda s: json.dumps(str(s))
    lines = ["# Generated by migrate.py for this host. It keeps the bundle on the data, volumes,",
             "# ports and settings of the per-app install it replaced. Remove it only after moving",
             "# that data into ./data.", "services:"]
    for svc, spec in override["services"].items():
        lines.append(f"  {svc}:")
        if "env_file" in spec:
            lines.append("    env_file:")
            lines += [f"      - {q(f)}" for f in spec["env_file"]]
        if "environment" in spec:
            lines.append("    environment:")
            lines += [f"      {k}: {q(v)}" for k, v in sorted(spec["environment"].items())]
        for key in ("volumes", "ports"):
            if key in spec:
                lines.append(f"    {key}:")
                lines += [f"      - {q(v)}" for v in spec[key]]
    if override.get("volumes"):
        lines.append("volumes:")
        for name in override["volumes"]:
            lines += [f"  {q(name)}:", "    external: true"]
    return "\n".join(lines) + "\n"


def write_secret(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(path, 0o600)


# --- Docker -------------------------------------------------------------------------------

def run(args, check=True, capture=True, cwd=None):
    r = subprocess.run(args, cwd=cwd, text=True, stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None)
    if check and r.returncode != 0:
        detail = (r.stderr or '').strip()[-500:] if capture else "see the output above"
        raise Problem(f"{' '.join(args[:4])} failed: {detail}")
    return r


def inspect_running():
    out = {}
    for svc in SERVICES:
        r = run(["docker", "inspect", svc], check=False)
        if r.returncode == 0:
            c = json.loads(r.stdout)[0]
            if c["State"]["Running"]:
                out[svc] = c
    return out


def compose(*args, check=True, capture=True):
    return run(["docker", "compose", *args], check=check, capture=capture, cwd=HERE)


def cmd_plan(_args):
    if (HERE / ".migration.json").exists() and json.loads((HERE / ".migration.json").read_text()).get("applied"):
        raise Problem("This host already runs the bundle (see status). Use rollback first to plan again.")
    containers = inspect_running()
    image_envs = {c["Image"]: env_map(json.loads(run(["docker", "image", "inspect", c["Image"]]).stdout)[0]["Config"].get("Env")) for c in containers.values()}
    bundle = json.loads(run(["docker", "compose", "-f", "compose.yml", "config", "--no-interpolate", "--format", "json"], cwd=HERE).stdout)
    plan = build_plan(containers, image_envs, bundle)
    print("Running apps:", ", ".join(plan["containers"]))
    print("Optional apps (profiles):", plan["profiles"] or "none")
    for var in sorted(plan["sources"]):
        print(f"  {var:<26} from {plan['sources'][var]}")
    for n in plan["notes"]:
        print("Note:", n)
    if plan["problems"]:
        for p in plan["problems"]:
            print("Problem:", p, file=sys.stderr)
        raise Problem("Fix the problems above, then plan again. Nothing was written.")
    write_secret(HERE / ".env", render_env(plan["env"], (HERE / ".env.example").read_text()))
    for svc, extra in plan["extras"].items():
        write_secret(HERE / "migrated" / f"{svc}.env", render_extra(extra))
    write_secret(HERE / "compose.override.yml", render_override(plan["override"]))
    write_secret(HERE / ".migration.json", json.dumps({k: plan[k] for k in ("restore", "containers", "profiles")} | {"applied": False, "plannedAt": time.time()}, indent=2))
    compose("config", "-q")
    print("\nWrote .env, compose.override.yml, migrated/*.env and .migration.json (mode 0600).")
    print("Review them, then run: sudo ./migrate.py apply")


def wait_healthy(names, timeout=240):
    end = time.time() + timeout
    while time.time() < end:
        states = {}
        for n in names:
            r = run(["docker", "inspect", "-f", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}", n], check=False)
            states[n] = r.stdout.strip() if r.returncode == 0 else "missing"
        if all(s.startswith("running") and not s.endswith(("starting", "unhealthy")) for s in states.values()):
            return
        if any(s.startswith(("exited", "dead", "missing")) for s in states.values()):
            break
        time.sleep(5)
    raise Problem("The bundle did not become healthy: " + ", ".join(f"{n} {s}" for n, s in states.items()))


def restore_per_app(state):
    compose("down", check=False)
    failed = []
    for svc in reversed(SERVICES):
        r = state["restore"].get(svc)
        if not r:
            continue
        args = ["docker", "compose", "-p", r["project"], "--project-directory", r["working_dir"]]
        for f in r["config_files"]:
            args += ["-f", f]
        if run(args + ["up", "-d"], check=False, capture=False).returncode != 0:
            failed.append(svc)
    return failed


def cmd_apply(_args):
    path = HERE / ".migration.json"
    if not path.exists():
        raise Problem("Run plan first.")
    state = json.loads(path.read_text())
    if state.get("applied"):
        raise Problem("Already applied.")
    current = {s: c["Id"] for s, c in inspect_running().items()}
    if current != state["containers"]:
        raise Problem("The running apps changed since the plan. Run plan again.")
    compose("config", "-q")
    print("Pulling the bundle's images (the apps keep running)...")
    compose("pull", "-q", capture=False)
    names = list(state["containers"])
    try:
        print("Stopping the per-app containers:", ", ".join(names))
        for svc in reversed(SERVICES):
            if svc in names:
                run(["docker", "stop", "-t", "30", svc])
                run(["docker", "rm", svc])
        print("Starting the bundle...")
        compose("up", "-d", capture=False)
        wait_healthy(names)
    except Problem as e:
        print(f"\n{e}\nRolling back to the per-app projects...", file=sys.stderr)
        failed = restore_per_app(state)
        raise Problem("Rolled back." + (f" These did not start again: {', '.join(failed)}. Start them by hand." if failed else " The per-app projects are running again."))
    state["applied"], state["appliedAt"] = True, time.time()
    write_secret(path, json.dumps(state, indent=2))
    print("\nThe bundle is running:", ", ".join(names))
    print("Check the Dashboard, then see README.md (Moving an existing install) for the poller.")


def cmd_rollback(_args):
    path = HERE / ".migration.json"
    if not path.exists():
        raise Problem("No migration recorded on this host.")
    state = json.loads(path.read_text())
    failed = restore_per_app(state)
    state["applied"] = False
    write_secret(path, json.dumps(state, indent=2))
    if failed:
        raise Problem(f"These did not start again: {', '.join(failed)}.")
    print("The bundle is stopped and the per-app projects run again. Data was not touched.")


def cmd_status(_args):
    path = HERE / ".migration.json"
    if not path.exists():
        print("No migration recorded on this host.")
        return
    state = json.loads(path.read_text())
    print("Applied:", "yes" if state.get("applied") else "no (planned only)")
    for svc, c in inspect_running().items():
        labels = c["Config"].get("Labels") or {}
        print(f"  {svc:<22} project {labels.get('com.docker.compose.project')}  {c['Config']['Image']}")


def host_lock():
    """Hold the lock gitops-poll.sh and rollout.py share, so the poller cannot redeploy
    an app halfway through a move. Outside a git checkout there is no poller to block."""
    git = HERE.parents[1] / ".git"
    if not git.is_dir():
        return None
    f = open(git / "anvilonix-rollout.lock", "w")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Problem("A rollout or GitOps poll is running. Try again in a minute.")
    return f


def main(argv):
    cmds = {"plan": cmd_plan, "apply": cmd_apply, "rollback": cmd_rollback, "status": cmd_status}
    if len(argv) != 1 or argv[0] not in cmds:
        print(__doc__)
        return 2
    try:
        lock = host_lock() if argv[0] in ("apply", "rollback") else None
        cmds[argv[0]](argv)
        del lock
    except Problem as e:
        print(e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
