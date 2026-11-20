#!/usr/bin/env python3
"""Back up and restore Anvilonix's own settings and data: one encrypted file holding every
app's data (users, alert rules and destinations, API tokens, maintenance windows,
templates, connections, display and status links, Deploy settings, Monitoring history)
plus this folder's .env, compose.override.yml and migrated/ settings.

    sudo ./settings-backup.py create [--out DIR] [--keep N]
    sudo ./settings-backup.py inspect FILE
    sudo ./settings-backup.py restore FILE [--stop] [--start]

The passphrase comes from ANVILONIX_BACKUP_PASSPHRASE or is asked for. Without it the file
cannot be read, so keep it somewhere other than the backup (a password manager).

What is backed up is read from `docker compose config` (so it follows compose.override.yml
after a migration). Instance backup archives (Backups' /app/storage) are left out: they are
your instances' backups, not settings, and can be very large.

`restore` needs the apps stopped (--stop stops them). It first saves the current state as a
pre-restore backup with the same passphrase, then replaces each app's data and the settings
files, and with --start starts the apps again. Run it from this folder on the host, as root
(the data folders belong to uid 10001).
"""
import argparse
import getpass
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from migrate import Problem, run, host_lock, write_secret  # noqa: E402

SCHEMA = 1
# Mount targets that are not settings: Backups' instance archives.
SKIP_TARGETS = {("anvilonix-backups", "/app/storage")}
SETTINGS_FILES = [".env", "compose.override.yml", ".migration.json"]
PBKDF2_ITER = "600000"


# --- What to back up -----------------------------------------------------------------------

def plan_mounts(config):
    """Mounts to back up from `docker compose config --format json`: [{service, target,
    kind: bind|volume, source, image}]. Skips instance archives, and bind mounts nested inside
    another bind mount of the same service (they are already inside its archive)."""
    volumes = config.get("volumes") or {}
    out = []
    for service, spec in sorted((config.get("services") or {}).items()):
        mounts = []
        for v in spec.get("volumes") or []:
            if not isinstance(v, dict) or not v.get("target") or (service, v["target"]) in SKIP_TARGETS:
                continue
            if v.get("type") == "bind" and v.get("source"):
                mounts.append({"service": service, "target": v["target"], "kind": "bind", "source": v["source"], "image": spec.get("image", "")})
            elif v.get("type") == "volume" and v.get("source"):
                name = (volumes.get(v["source"]) or {}).get("name") or v["source"]
                mounts.append({"service": service, "target": v["target"], "kind": "volume", "source": name, "image": spec.get("image", "")})
        binds = [m["source"].rstrip("/") + "/" for m in mounts if m["kind"] == "bind"]
        for m in mounts:
            src = m["source"].rstrip("/") + "/"
            if m["kind"] == "bind" and any(src != b and src.startswith(b) for b in binds):
                continue
            out.append(m)
    return out


def compose_config():
    r = run(["docker", "compose", "config", "--format", "json"], cwd=HERE)
    return json.loads(r.stdout)


# --- Archive -------------------------------------------------------------------------------

def add_bytes(tar, name, data):
    info = tarfile.TarInfo(name)
    info.size, info.mode, info.mtime = len(data), 0o600, int(time.time())
    tar.addfile(info, io.BytesIO(data))


def mount_tar(m, docker=run):
    """The mount's contents as a tar stream (bytes). Bind mounts are read here; volumes
    through a throwaway container of the app's own image, as root, so ownership is kept."""
    if m["kind"] == "bind":
        path = Path(m["source"])
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as t:
            if path.is_dir():
                for child in sorted(path.iterdir()):
                    t.add(child, arcname=child.name)
            elif path.is_file():
                t.add(path, arcname=path.name)
        return buf.getvalue()
    r = subprocess.run(["docker", "run", "--rm", "--user", "0:0", "--entrypoint", "tar", "-v", f"{m['source']}:/v:ro", m["image"], "-C", "/v", "-cf", "-", "."],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise Problem(f"Could not read volume {m['source']}: {r.stderr.decode(errors='replace')[-300:]}")
    return r.stdout


def build_archive(mounts, here=HERE, read=mount_tar):
    """The unencrypted archive (bytes) and its manifest."""
    buf = io.BytesIO()
    manifest = {"schemaVersion": SCHEMA, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "host": socket.gethostname(),
                "images": sorted({m["image"] for m in mounts if m["image"]}), "mounts": [], "files": []}
    with tarfile.open(fileobj=buf, mode="w") as tar:
        for i, m in enumerate(mounts):
            data = read(m)
            member = f"mounts/{i:02d}.tar"
            add_bytes(tar, member, data)
            manifest["mounts"].append({"service": m["service"], "target": m["target"], "kind": m["kind"], "member": member, "bytes": len(data), "single": m["kind"] == "bind" and Path(m["source"]).is_file()})
        for name in SETTINGS_FILES + sorted(str(p.relative_to(here)) for p in (here / "migrated").glob("*.env")):
            path = here / name
            if path.is_file():
                add_bytes(tar, f"settings/{name}", path.read_bytes())
                manifest["files"].append(name)
        add_bytes(tar, "manifest.json", json.dumps(manifest, indent=2).encode())
    return buf.getvalue(), manifest


def crypt(data, passphrase, decrypt=False):
    env = {**os.environ, "ANX_PASS": passphrase}
    args = ["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-iter", PBKDF2_ITER, "-md", "sha256", "-pass", "env:ANX_PASS"] + (["-d"] if decrypt else ["-salt"])
    r = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if r.returncode != 0:
        raise Problem("Wrong passphrase, or the file is not an Anvilonix settings backup." if decrypt else "Encryption failed: " + r.stderr.decode(errors="replace")[-200:])
    return r.stdout


def open_backup(path, passphrase):
    data = crypt(Path(path).read_bytes(), passphrase, decrypt=True)
    try:
        tar = tarfile.open(fileobj=io.BytesIO(data), mode="r")
        manifest = json.loads(tar.extractfile("manifest.json").read())
    except (tarfile.TarError, KeyError, json.JSONDecodeError, AttributeError):
        raise Problem("Wrong passphrase, or the file is not an Anvilonix settings backup.")
    if manifest.get("schemaVersion") != SCHEMA:
        raise Problem(f"This backup has format {manifest.get('schemaVersion')}; this script reads format {SCHEMA}.")
    return tar, manifest


# --- Restore -------------------------------------------------------------------------------

def safe_members(tar):
    """Refuse absolute paths, .. and links that point outside the target."""
    for m in tar.getmembers():
        name = m.name
        if name.startswith("/") or ".." in Path(name).parts or ((m.issym() or m.islnk()) and (m.linkname.startswith("/") or ".." in Path(m.linkname).parts)):
            raise Problem(f"Refusing unsafe path in backup: {m.name}")
        yield m


def restore_bind(source, data, single=False):
    path = Path(source)
    if single:
        with tarfile.open(fileobj=io.BytesIO(data)) as t:
            member = next(iter(safe_members(t)))
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(t.extractfile(member).read())
            os.chmod(path, member.mode)
            if os.geteuid() == 0:
                os.chown(path, member.uid, member.gid)
        return
    path.mkdir(parents=True, exist_ok=True)
    for child in path.iterdir():
        shutil.rmtree(child) if child.is_dir() and not child.is_symlink() else child.unlink()
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        members = list(safe_members(t))
        # Python's own extraction filter as a second check, where this Python has it.
        if hasattr(tarfile, "tar_filter"):
            t.extractall(path, members=members, numeric_owner=True, filter="tar")
        else:
            t.extractall(path, members=members, numeric_owner=True)


def restore_volume(m, data):
    script = "find /v -mindepth 1 -delete && tar -C /v --numeric-owner -xpf -"
    r = subprocess.run(["docker", "run", "--rm", "-i", "--user", "0:0", "--entrypoint", "sh", "-v", f"{m['source']}:/v", m["image"], "-c", script],
                       input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise Problem(f"Could not restore volume {m['source']}: {r.stderr.decode(errors='replace')[-300:]}")


def match_mounts(manifest, current):
    """Pairs (saved mount, where it goes now) by service and target, plus saved mounts that
    have no place in this install (for example an app whose profile is off)."""
    here = {(m["service"], m["target"]): m for m in current}
    pairs, missing = [], []
    for saved in manifest["mounts"]:
        dest = here.get((saved["service"], saved["target"]))
        (pairs.append((saved, dest)) if dest else missing.append(saved))
    return pairs, missing


# --- Commands ------------------------------------------------------------------------------

def passphrase(confirm=False):
    p = os.environ.get("ANVILONIX_BACKUP_PASSPHRASE")
    if p:
        if len(p) < 12:
            raise Problem("ANVILONIX_BACKUP_PASSPHRASE must be at least 12 characters.")
        return p
    if not sys.stdin.isatty():
        raise Problem("Set ANVILONIX_BACKUP_PASSPHRASE, or run this in a terminal to be asked.")
    p = getpass.getpass("Backup passphrase (12+ characters, keep it outside the backup): ")
    if len(p) < 12:
        raise Problem("The passphrase must be at least 12 characters.")
    if confirm and getpass.getpass("Repeat it: ") != p:
        raise Problem("The passphrases do not match.")
    return p


def human(n):
    for unit in ["B", "KiB", "MiB", "GiB"]:
        if n < 1024 or unit == "GiB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024


def write_backup(out_dir, pass_, prefix="anvilonix-settings"):
    mounts = plan_mounts(compose_config())
    if not mounts:
        raise Problem("No app data found. Run this in the bundle folder with the apps set up (./init.sh).")
    data, manifest = build_archive(mounts)
    out_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(out_dir, 0o700)
    path = out_dir / f"{prefix}-{time.strftime('%Y%m%d-%H%M%S')}.tar.enc"
    enc = crypt(data, pass_)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(enc)
    return path, manifest, len(enc)


def cmd_create(args):
    pass_ = passphrase(confirm=True)
    out = Path(args.out).resolve() if args.out else HERE / "settings-backups"
    path, manifest, size = write_backup(out, pass_)
    print(f"Wrote {path} ({human(size)}, encrypted).")
    for m in manifest["mounts"]:
        print(f"  {m['service']:22} {m['target']:24} {human(m['bytes'])}")
    print(f"  settings files: {', '.join(manifest['files']) or 'none'}")
    if args.keep:
        old = sorted(out.glob("anvilonix-settings-*.tar.enc"))[:-args.keep]
        for p in old:
            p.unlink()
        if old:
            print(f"Removed {len(old)} older backup{'s' if len(old) != 1 else ''} (keeping {args.keep}).")
    print("Copy it off this host. Without the passphrase it cannot be restored.")


def cmd_inspect(args):
    _, manifest = open_backup(args.file, passphrase())
    print(f"Created {manifest['createdAt']} on {manifest['host']}")
    for m in manifest["mounts"]:
        print(f"  {m['service']:22} {m['target']:24} {human(m['bytes'])}")
    print(f"  settings files: {', '.join(manifest['files']) or 'none'}")
    print(f"  images: {', '.join(i.rsplit('/', 1)[-1] for i in manifest['images'])}")


def cmd_restore(args):
    pass_ = passphrase()
    tar, manifest = open_backup(args.file, pass_)
    running = run(["docker", "compose", "ps", "--status", "running", "-q"], cwd=HERE).stdout.split()
    if running and not args.stop:
        raise Problem("The apps are running. Stop them first (docker compose stop; data is kept), or add --stop.")
    pairs, missing = match_mounts(manifest, plan_mounts(compose_config()))
    print(f"Restoring the backup from {manifest['createdAt']} ({manifest['host']}).")
    for saved in missing:
        print(f"  skipped {saved['service']} {saved['target']}: not part of this install (is its profile on?)")
    if running:
        run(["docker", "compose", "stop"], cwd=HERE, capture=False)
    safety, _, _ = write_backup(HERE / "settings-backups", pass_, prefix="pre-restore")
    print(f"Saved the current state first: {safety}")
    for name in manifest["files"]:
        data = tar.extractfile(f"settings/{name}").read()
        write_secret(HERE / name, data.decode())
    for saved, dest in pairs:
        data = tar.extractfile(saved["member"]).read()
        restore_bind(dest["source"], data, saved.get("single")) if dest["kind"] == "bind" else restore_volume(dest, data)
        print(f"  restored {saved['service']} {saved['target']}")
    if args.start:
        run(["docker", "compose", "up", "-d"], cwd=HERE, capture=False)
        print("Started the apps.")
    else:
        print("Done. Start the apps with: docker compose up -d")


def main(argv):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create"); c.add_argument("--out"); c.add_argument("--keep", type=int, default=0)
    i = sub.add_parser("inspect"); i.add_argument("file")
    r = sub.add_parser("restore"); r.add_argument("file"); r.add_argument("--stop", action="store_true"); r.add_argument("--start", action="store_true")
    args = p.parse_args(argv)
    try:
        lock = host_lock() if args.cmd == "restore" else None
        {"create": cmd_create, "inspect": cmd_inspect, "restore": cmd_restore}[args.cmd](args)
        del lock
    except Problem as e:
        print(e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
