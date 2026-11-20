"""Tests for settings-backup.py: planning, an encrypted round trip into different folders,
safety checks, and (when Docker and a local image are available) a real named volume."""
import importlib.util
import io
import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest
import uuid
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("settings_backup", Path(__file__).resolve().parents[1] / "settings-backup.py")
sb = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sb)

PASS = "correct horse battery staple"


class PlanTest(unittest.TestCase):
    def test_mounts_follow_compose_config(self):
        config = {"services": {
            "incus-control": {"image": "r/incus-control:1", "volumes": [{"type": "bind", "source": "/srv/data/control", "target": "/app/data"}, {"type": "bind", "source": "/srv/data/control/tls", "target": "/app/data/tls", "read_only": True}]},
            "anvilonix-backups": {"image": "r/anvilonix-backups:1", "volumes": [{"type": "bind", "source": "/srv/data/backups/data", "target": "/app/data"}, {"type": "bind", "source": "/srv/data/backups/storage", "target": "/app/storage"}]},
            "anvilonix-monitoring": {"image": "r/anvilonix-monitoring:1", "volumes": [{"type": "volume", "source": "monitoring-data", "target": "/app/data"}]},
            "anvilonix-deploy": {"image": "r/anvilonix-deploy:1", "volumes": [{"type": "volume", "source": "old_deploy_data", "target": "/app/data"}, {"type": "bind", "source": "/srv/agents.json", "target": "/app/agents.json"}]},
        }, "volumes": {"monitoring-data": {"name": "anvilonix_monitoring-data"}, "old_deploy_data": {"name": "old_deploy_data", "external": True}}}
        got = [(m["service"], m["target"], m["kind"], m["source"]) for m in sb.plan_mounts(config)]
        self.assertEqual(got, [
            ("anvilonix-backups", "/app/data", "bind", "/srv/data/backups/data"),
            ("anvilonix-deploy", "/app/data", "volume", "old_deploy_data"),
            ("anvilonix-deploy", "/app/agents.json", "bind", "/srv/agents.json"),
            ("anvilonix-monitoring", "/app/data", "volume", "anvilonix_monitoring-data"),
            ("incus-control", "/app/data", "bind", "/srv/data/control"),
        ])


class RoundTripTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def make_bundle(self, root):
        (root / "data/control/tls").mkdir(parents=True)
        (root / "data/control/users.json").write_text('[{"username":"alice"}]')
        (root / "data/control/tls/client.key").write_text("KEY")
        (root / "data/dashboard").mkdir(parents=True)
        (root / "data/dashboard/display-keys.json").write_text('{"keys":[]}')
        (root / "agents.json").write_text('[{"nodeId":"n"}]')
        (root / ".env").write_text("CONTROL_BACKUP_SECRET=s3cret\n")
        (root / "migrated").mkdir()
        (root / "migrated/anvilonix-dashboard.env").write_text("SSO_X=1\n")
        return [{"service": "incus-control", "target": "/app/data", "kind": "bind", "source": str(root / "data/control"), "image": "r/incus-control:1"},
                {"service": "anvilonix-dashboard", "target": "/data", "kind": "bind", "source": str(root / "data/dashboard"), "image": "r/anvilonix-dashboard:1"},
                {"service": "anvilonix-monitoring", "target": "/app/agents.json", "kind": "bind", "source": str(root / "agents.json"), "image": "r/anvilonix-monitoring:1"}]

    def test_encrypted_backup_restores_into_another_install(self):
        old = self.tmp / "old"; old.mkdir()
        mounts = self.make_bundle(old)
        data, manifest = sb.build_archive(mounts, here=old)
        self.assertEqual(manifest["files"], [".env", "migrated/anvilonix-dashboard.env"])
        enc = sb.crypt(data, PASS)
        self.assertNotIn(b"s3cret", enc)
        self.assertNotIn(b"alice", enc)
        path = self.tmp / "b.tar.enc"; path.write_bytes(enc)
        with self.assertRaises(sb.Problem):
            sb.open_backup(path, "wrong passphrase!!")
        tar, manifest = sb.open_backup(path, PASS)

        # A new install with different folders and stale contents.
        new = self.tmp / "new"; (new / "srv/control").mkdir(parents=True)
        (new / "srv/control/stale.json").write_text("old")
        current = [{**m, "source": str(new / "srv" / Path(m["source"]).name)} for m in mounts[:2]]
        pairs, missing = sb.match_mounts(manifest, current)
        self.assertEqual([m["target"] for m in missing], ["/app/agents.json"])
        for saved, dest in pairs:
            sb.restore_bind(dest["source"], tar.extractfile(saved["member"]).read(), saved.get("single"))
        self.assertEqual((new / "srv/control/users.json").read_text(), '[{"username":"alice"}]')
        self.assertEqual((new / "srv/control/tls/client.key").read_text(), "KEY")
        self.assertFalse((new / "srv/control/stale.json").exists(), "a restore replaces, it does not merge")
        self.assertEqual(tar.extractfile("settings/.env").read(), b"CONTROL_BACKUP_SECRET=s3cret\n")

    def test_single_file_mount(self):
        src = self.tmp / "agents.json"; src.write_text("[1]")
        data = sb.mount_tar({"kind": "bind", "source": str(src)})
        dest = self.tmp / "restored/agents.json"
        sb.restore_bind(str(dest), data, single=True)
        self.assertEqual(dest.read_text(), "[1]")

    def test_unsafe_archive_paths_are_refused(self):
        for name in ["../escape", "/etc/passwd"]:
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode="w") as t:
                info = tarfile.TarInfo(name); info.size = 1; t.addfile(info, io.BytesIO(b"x"))
            with self.assertRaises(sb.Problem):
                sb.restore_bind(str(self.tmp / "d"), buf.getvalue())

    def test_not_a_backup(self):
        path = self.tmp / "x.enc"; path.write_bytes(sb.crypt(b"not a tar", PASS))
        with self.assertRaises(sb.Problem):
            sb.open_backup(path, PASS)


def docker_image():
    if not shutil.which("docker"):
        return None
    for image in ["alpine:latest", "node:22-bookworm-slim", "debian:12"]:
        if subprocess.run(["docker", "image", "inspect", image], capture_output=True).returncode == 0:
            return image
    return None


@unittest.skipUnless(docker_image(), "needs Docker and a local alpine, node or debian image")
class VolumeTest(unittest.TestCase):
    def test_named_volume_round_trip_keeps_owner_and_replaces_contents(self):
        image, vol = docker_image(), f"anx-settings-test-{uuid.uuid4().hex[:8]}"
        self.addCleanup(subprocess.run, ["docker", "volume", "rm", "-f", vol], capture_output=True)
        subprocess.run(["docker", "run", "--rm", "-v", f"{vol}:/v", "--entrypoint", "sh", image, "-c", "echo hist > /v/history.json && chown 10001:10001 /v/history.json && chmod 600 /v/history.json"], check=True, capture_output=True)
        m = {"kind": "volume", "source": vol, "image": image}
        data = sb.mount_tar(m)
        subprocess.run(["docker", "run", "--rm", "-v", f"{vol}:/v", "--entrypoint", "sh", image, "-c", "rm /v/history.json && echo junk > /v/stale"], check=True, capture_output=True)
        sb.restore_volume(m, data)
        out = subprocess.run(["docker", "run", "--rm", "-v", f"{vol}:/v", "--entrypoint", "sh", image, "-c", "ls /v; stat -c '%u %a' /v/history.json; cat /v/history.json"], check=True, capture_output=True, text=True).stdout.split()
        self.assertEqual(out, ["history.json", "10001", "600", "hist"])


if __name__ == "__main__":
    unittest.main()
