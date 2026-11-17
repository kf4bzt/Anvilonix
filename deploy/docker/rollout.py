#!/usr/bin/env python3
"""Plan or apply a coordinated, pinned release of existing Anvilonix services."""
import argparse
import contextlib
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

APPS = ("incus-control", "anvilonix-backups", "anvilonix-deploy",
        "anvilonix-monitoring", "anvilonix-site", "anvilonix-dashboard")
SHA = re.compile(r"[a-f0-9]{40}\Z")


class RolloutError(Exception):
    """A sanitized deployment failure, safe to print and record."""


def known_revision(value):
    return value if isinstance(value, str) and SHA.fullmatch(value) else None


def run_command(args, *, cwd=None, env=None):
    try:
        result = subprocess.run(args, cwd=cwd, env=env, text=True,
                                capture_output=True, check=False)
    except OSError as error:
        raise RolloutError("Cannot execute required command: " + args[0]) from error
    if result.returncode:
        # Compose output may contain interpolated environment values. Never log it.
        raise RolloutError("Command failed: " + " ".join(args[:3]) +
                           "; inspect the service locally for details")
    return result.stdout


def atomic_write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".rollout-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def read_pins(path):
    pins = {}
    if not path.exists():
        return pins
    for line in path.read_text().splitlines():
        fields = line.split()
        if not fields:
            continue
        if (len(fields) != 3 or fields[0] not in APPS or fields[0] in pins
                or not SHA.fullmatch(fields[2])
                or fields[1] != "sha-" + fields[2][:8]):
            raise RolloutError("Release pin file is invalid; inspect it before proceeding")
        pins[fields[0]] = fields[2]
    return pins


def save_pins(path, pins):
    atomic_write(path, "".join(f"{app}\tsha-{revision[:8]}\t{revision}\n"
                              for app, revision in sorted(pins.items())))


@contextlib.contextmanager
def release_lock(repo):
    directory = repo / ".git"
    if not directory.is_dir():
        raise RolloutError("Use the original checkout with a .git directory")
    with (directory / "anvilonix-rollout.lock").open("a") as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RolloutError("Another rollout or GitOps poll is running; try again later") from error
        yield


class Rollout:
    def __init__(self, repo, revision, apps, *, run=run_command,
                 sleep=time.sleep, monotonic=time.monotonic, timeout=180):
        self.repo = Path(repo).resolve()
        self.revision = revision
        self.apps = apps
        self.run = run
        self.sleep = sleep
        self.monotonic = monotonic
        self.timeout = timeout
        self.tag = "sha-" + revision[:8]
        self.pins_path = self.repo / ".git/anvilonix-release-pins"

    def inspect(self, app):
        try:
            rows = json.loads(self.run(["docker", "inspect", app]))
            if len(rows) != 1 or not rows[0].get("Id"):
                raise ValueError()
            return rows[0]
        except (ValueError, TypeError, KeyError) as error:
            raise RolloutError("Cannot inspect existing container: " + app) from error

    def compose(self, plan, *arguments):
        env = os.environ.copy()
        env["IMAGE_TAG"] = self.tag
        try:
            return self.run(plan["command"] + list(arguments), cwd=plan["directory"], env=env)
        except RolloutError as error:
            raise RolloutError(plan["app"] + ": Compose " + arguments[0] +
                               " failed; check its existing .env/configuration locally") from error

    def configuration(self, plan):
        try:
            configuration = json.loads(self.compose(plan, "config", "--format", "json"))
            if not isinstance(configuration, dict) or not isinstance(configuration.get("services"), dict):
                raise ValueError()
            return configuration
        except (ValueError, TypeError) as error:
            raise RolloutError("Compose configuration unavailable for " + plan["app"]) from error

    @staticmethod
    def validate_mounts(app, configuration, service, original):
        expected = {}
        for volume in service.get("volumes", []):
            kind, target, source = volume.get("type"), volume.get("target"), volume.get("source")
            if kind not in ("bind", "volume"):
                continue
            if not target or not source:
                raise RolloutError(app + ": anonymous or ambiguous persistent mount")
            if kind == "bind":
                path = Path(source)
                if not path.is_absolute() or not path.exists():
                    raise RolloutError(app + ": bind source is missing; refusing directory auto-creation")
                if target == "/app/config.json" and not path.is_file():
                    raise RolloutError(app + ": config.json bind source must be a file")
                identity = str(path.resolve())
            else:
                definition = configuration.get("volumes", {}).get(source, {})
                identity = definition.get("name")
                if not identity:
                    raise RolloutError(app + ": named volume identity is unavailable")
            expected[target] = (kind, identity, not volume.get("read_only", False))
        actual = {}
        for mount in original.get("Mounts", []):
            kind = mount.get("Type")
            if kind in ("bind", "volume"):
                identity = (str(Path(mount["Source"]).resolve()) if kind == "bind"
                            else mount.get("Name"))
                actual[mount["Destination"]] = (kind, identity, mount.get("RW", True))
        if expected != actual:
            raise RolloutError(app + ": persistent mounts differ from the running container")

    @staticmethod
    def validate_connections(app, configuration, service, original):
        if service.get("network_mode"):
            raise RolloutError(app + ": network_mode requires manual review")
        expected_networks = set()
        for name in service.get("networks", {}):
            identity = configuration.get("networks", {}).get(name, {}).get("name")
            if not identity:
                raise RolloutError(app + ": network identity is unavailable")
            expected_networks.add(identity)
        actual_networks = set(original.get("NetworkSettings", {}).get("Networks") or {})
        if actual_networks != expected_networks:
            raise RolloutError(app + ": network attachments differ from the running container")
        expected_ports = set()
        for port in service.get("ports", []):
            published = str(port.get("published", ""))
            if not published.isdigit() or not 0 < int(published) < 65536:
                raise RolloutError(app + ": dynamic/range ports require manual review")
            expected_ports.add((port.get("host_ip") or "0.0.0.0", published,
                                str(port["target"]) + "/" + port.get("protocol", "tcp")))
        actual_ports = set()
        for target, bindings in (original.get("HostConfig", {}).get("PortBindings") or {}).items():
            for binding in bindings or []:
                actual_ports.add((binding.get("HostIp") or "0.0.0.0",
                                  binding["HostPort"], target))
        if actual_ports != expected_ports:
            raise RolloutError(app + ": published ports differ from the running container")

    def plan(self):
        plans = []
        for app in self.apps:
            original = self.inspect(app)
            labels = original.get("Config", {}).get("Labels", {})
            directory = (self.repo / app).resolve()
            recorded = labels.get("com.docker.compose.project.working_dir", "")
            if not recorded or Path(recorded).resolve() != directory:
                raise RolloutError(app + ": Compose working directory does not match this checkout")
            project = labels.get("com.docker.compose.project")
            files = labels.get("com.docker.compose.project.config_files", "").split(",")
            if (not project or labels.get("com.docker.compose.service") != app
                    or not files or not all(files)):
                raise RolloutError(app + ": complete Compose labels are required")
            command = ["docker", "compose", "--project-directory", str(directory),
                       "--project-name", project]
            for name in files:
                path = (directory / name).resolve()
                if path.parent != directory or not path.is_file():
                    raise RolloutError(app + ": recorded Compose file is missing or outside its directory")
                command += ["-f", str(path)]
            custom_env = labels.get("com.docker.compose.project.environment_file", "")
            if custom_env:
                for name in custom_env.split(","):
                    path = (directory / name).resolve()
                    if path.parent != directory or not path.is_file():
                        raise RolloutError(app + ": recorded environment file is unavailable")
                    command += ["--env-file", str(path)]
            state = original.get("State", {})
            if not state.get("Running") or state.get("Health", {}).get("Status") != "healthy":
                raise RolloutError(app + ": existing container must be running and healthy")
            plan = {"app": app, "directory": str(directory), "command": command,
                    "original": original}
            configuration = self.configuration(plan)
            service = configuration.get("services", {}).get(app)
            image = service.get("image", "") if isinstance(service, dict) else ""
            prefix = image[:-len(self.tag) - 1] if isinstance(image, str) else ""
            if (not service or service.get("container_name") != app or service.get("build")
                    or not isinstance(image, str) or not image.endswith(":" + self.tag)
                    or prefix.rsplit("/", 1)[-1] != app or "@" in prefix
                    or "://" in prefix or any(c.isspace() for c in prefix)):
                raise RolloutError(app + ": Compose must select the requested published image")
            healthcheck = service.get("healthcheck") or {}
            if (healthcheck.get("disable") or not healthcheck.get("test")
                    or healthcheck["test"] == ["NONE"]):
                raise RolloutError(app + ": Compose healthcheck is required")
            self.validate_mounts(app, configuration, service, original)
            self.validate_connections(app, configuration, service, original)
            plan.update(configuration=configuration, image=service["image"])
            plans.append(plan)
        return plans

    def verify_image(self, plan):
        try:
            image = json.loads(self.run(["docker", "image", "inspect", plan["image"]]))[0]
            revision = image.get("Config", {}).get("Labels", {}).get("org.opencontainers.image.revision")
            if revision != self.revision:
                raise RolloutError(plan["app"] + ": pulled image commit does not match the requested full SHA")
            return image["Id"]
        except (ValueError, TypeError, KeyError, IndexError) as error:
            raise RolloutError(plan["app"] + ": pulled image identity unavailable") from error

    def unchanged(self, plans):
        for plan in plans:
            current = self.inspect(plan["app"])
            if (current["Id"] != plan["original"]["Id"]
                    or current.get("Image") != plan["original"].get("Image")
                    or not current.get("State", {}).get("Running")
                    or current.get("State", {}).get("Health", {}).get("Status") != "healthy"
                    or self.configuration(plan) != plan["configuration"]):
                raise RolloutError(plan["app"] + ": container or Compose configuration changed during preparation")

    def wait_healthy(self, plan):
        deadline = self.monotonic() + self.timeout
        while True:
            current = self.inspect(plan["app"])
            labels = current.get("Config", {}).get("Labels", {})
            if (current.get("Image") != plan["target_id"]
                    or labels.get("org.opencontainers.image.revision") != self.revision):
                raise RolloutError(plan["app"] + ": running image does not match the verified release")
            state = current.get("State", {})
            health = state.get("Health", {}).get("Status")
            if not state.get("Running") or health == "unhealthy":
                raise RolloutError(plan["app"] + ": new container is not healthy; remaining apps were not restarted")
            if health == "healthy":
                self.validate_mounts(plan["app"], plan["configuration"],
                                     plan["configuration"]["services"][plan["app"]], current)
                self.validate_connections(plan["app"], plan["configuration"],
                                          plan["configuration"]["services"][plan["app"]], current)
                return
            if self.monotonic() >= deadline:
                raise RolloutError(plan["app"] + ": health timeout; inspect before continuing")
            self.sleep(2)

    def apply(self, plans):
        pins = read_pins(self.pins_path)
        record = {"schemaVersion": 1, "revision": self.revision,
                  "startedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  "status": "preparing", "apps": [
                      {"app": p["app"], "previousImage": p["original"]["Config"].get("Image"),
                       "previousImageId": p["original"].get("Image"),
                       "previousRevision": known_revision(p["original"]["Config"].get("Labels", {}).get("org.opencontainers.image.revision")),
                       "targetImage": p["image"], "status": "not-restarted"} for p in plans]}
        path = self.repo / ".git/anvilonix-rollouts" / (str(uuid.uuid4()) + ".json")
        def save():
            atomic_write(path, json.dumps(record, indent=2) + "\n")
        save()
        try:
            for plan in plans:
                print("Pulling and verifying " + plan["app"])
                self.compose(plan, "pull", plan["app"])
                plan["target_id"] = self.verify_image(plan)
            self.unchanged(plans)
            for plan, entry in zip(plans, record["apps"]):
                self.unchanged([plan])
                # Pin before dispatch, including uncertain/failed recreations.
                if self.verify_image(plan) != plan["target_id"]:
                    raise RolloutError(plan["app"] + ": local image tag changed before dispatch")
                pins[plan["app"]] = self.revision
                save_pins(self.pins_path, pins)
                entry["status"] = "recreating"
                save()
                print("Recreating " + plan["app"] + "; waiting for healthy")
                self.compose(plan, "up", "-d", "--no-deps", "--no-build",
                             "--pull", "never", plan["app"])
                self.wait_healthy(plan)
                entry["status"] = "healthy"
                print(plan["app"] + ": healthy at the verified revision")
                save()
            record["status"] = "healthy"
        except BaseException as error:
            record["status"] = "needs-attention"
            record["message"] = (str(error) if isinstance(error, RolloutError)
                                 else "Interrupted or local state failure")
            for entry in record["apps"]:
                if entry["status"] == "recreating":
                    entry["status"] = "needs-attention"
            save()
            raise
        finally:
            record["finishedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
            save()
            print("Rollout record: " + str(path))
        return record


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--revision", help="Full 40-character Git commit")
    parser.add_argument("--apps", nargs="+", choices=APPS)
    parser.add_argument("--apply", action="store_true", help="Pull, pin and recreate; default is plan only")
    parser.add_argument("--unpin", action="store_true", help="Return selected apps to poller/.env management")
    parser.add_argument("--health-timeout", type=int, default=180)
    args = parser.parse_args(argv)
    apps = [app for app in APPS if app in (args.apps or APPS)]
    revision = (args.revision or "").lower()
    if (args.apps and len(set(args.apps)) != len(args.apps)):
        parser.error("Select each app only once")
    if (args.health_timeout < 1
            or (args.unpin and (args.revision or not args.apps))
            or (not args.unpin and not SHA.fullmatch(revision))):
        parser.error("Use a full revision, distinct apps, and a positive timeout; --unpin requires explicit --apps")
    repo = args.repo.resolve()
    try:
        with release_lock(repo):
            pins_path = repo / ".git/anvilonix-release-pins"
            pins = read_pins(pins_path)
            if args.unpin:
                for app in apps:
                    print(app + ": " + (pins.get(app) or "not pinned") + " -> .env/default management")
                    if args.apply:
                        pins.pop(app, None)
                if args.apply:
                    save_pins(pins_path, pins)
                return 0
            rollout = Rollout(repo, revision, apps, timeout=args.health_timeout)
            plans = rollout.plan()
            for plan in plans:
                print(plan["app"] + ": " + plan["original"]["Config"].get("Image", "unknown") + " -> " + plan["image"])
            if not args.apply:
                print("Plan only: no images pulled, services restarted, or pins changed. Add --apply to deploy.")
                return 0
            rollout.apply(plans)
            print("Selected apps are healthy at " + revision + ". Release pins retain this revision.")
            return 0
    except KeyboardInterrupt:
        print("Interrupted. Inspect the rollout record before continuing; no rollback was attempted", file=sys.stderr)
        return 130
    except (RolloutError, OSError, ValueError) as error:
        # OSError/JSON errors may carry paths/config fragments; keep them private.
        print(str(error) if isinstance(error, RolloutError) else "Local rollout state could not be read or saved", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
