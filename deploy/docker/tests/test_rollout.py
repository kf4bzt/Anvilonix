import contextlib
import copy
import importlib.util
import io
import json
import os
import re
import shutil
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("rollout", SOURCE / "rollout.py")
rollout = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rollout)
REVISION = "a" * 40
OLD = "b" * 40


class Docker:
    def __init__(self, repo, apps):
        self.repo = repo
        self.events = []
        self.specs = {}
        self.containers = {}
        self.fail_pull = None
        self.fail_health = None
        self.bad_label = None
        self.drift_on_pull = None
        self.slow_health = False
        self.healthy_after = None
        self.inspect_reads = {}
        self.sequence = 0
        for app in apps:
            directory = repo / app
            directory.mkdir()
            (directory / "docker-compose.yml").write_text("services: {}")
            (directory / ".env").write_text("SESSION_SECRET=never-print-this")
            config = directory / "config.production.json"
            config.write_text("{}")
            self.specs[app] = {
                "services": {app: {"container_name": app,
                    "image": "registry.invalid/" + app + ":sha-" + REVISION[:8],
                    "environment": {"SESSION_SECRET": "never-print-this"},
                    "healthcheck": {"test": ["CMD", "node", "check.js"]},
                    "volumes": [{"type": "bind", "source": str(config), "target": "/app/config.json", "read_only": True},
                                {"type": "volume", "source": "data", "target": "/data"}]}},
                "volumes": {"data": {"name": app + "_data"}},
            }
            self.containers[app] = {"Id": app + "-old-container", "Image": app + "-old-image",
                "Config": {"Image": "registry.invalid/" + app + ":edge", "Env": ["SESSION_SECRET=never-print-this"], "Labels": {
                    "com.docker.compose.project.working_dir": str(directory),
                    "com.docker.compose.project.config_files": str(directory / "docker-compose.yml"),
                    "com.docker.compose.project": app, "com.docker.compose.service": app,
                    "org.opencontainers.image.revision": OLD}},
                "State": {"Running": True, "Health": {"Status": "healthy"}},
                "Mounts": [{"Type": "bind", "Source": str(config), "Destination": "/app/config.json", "RW": False},
                           {"Type": "volume", "Name": app + "_data", "Destination": "/data", "RW": True}]}

    def run(self, args, *, cwd=None, env=None):
        self.events.append(list(args))
        if args[:2] == ["docker", "inspect"]:
            current = self.containers[args[2]]
            if self.healthy_after and current["Id"].endswith("-new-container"):
                self.inspect_reads[args[2]] = self.inspect_reads.get(args[2], 0) + 1
                if self.inspect_reads[args[2]] >= self.healthy_after:
                    current["State"]["Health"]["Status"] = "healthy"
            return json.dumps([copy.deepcopy(current)])
        if args[:3] == ["docker", "image", "inspect"]:
            app = args[3].split("/")[-1].split(":")[0]
            return json.dumps([{"Id": app + "-new-image", "Config": {"Labels": {
                "org.opencontainers.image.revision": OLD if self.bad_label == app else REVISION}}}])
        if args[:2] == ["docker", "compose"]:
            app = Path(cwd).name
            self.assert_tag(env)
            index = next(i for i, value in enumerate(args) if value in ("config", "pull", "up"))
            action = args[index:]
            if action[:1] == ["config"]:
                return json.dumps(self.specs[app])
            if action[:1] == ["pull"]:
                if app == self.fail_pull:
                    raise rollout.RolloutError("Synthetic pull failure")
                if self.drift_on_pull:
                    self.specs[self.drift_on_pull]["services"][self.drift_on_pull]["environment"]["changed"] = "yes"
                return ""
            if action[:1] == ["up"]:
                assert "--no-deps" in action and "--no-build" in action
                assert action[action.index("--pull") + 1] == "never"
                current = self.containers[app]
                current["Id"] = app + "-new-container"
                current["Image"] = app + "-new-image"
                current["Config"]["Labels"]["org.opencontainers.image.revision"] = REVISION
                current["State"]["Health"]["Status"] = ("unhealthy" if app == self.fail_health else
                                                          "starting" if self.slow_health else "healthy")
                return ""
        raise AssertionError(args)

    @staticmethod
    def assert_tag(env):
        assert env["IMAGE_TAG"] == "sha-" + REVISION[:8]

    def clock(self):
        self.sequence += 1
        return self.sequence

    def mutations(self, action):
        return [event for event in self.events if event[:2] == ["docker", "compose"] and action in event]


class RolloutTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name)
        (self.repo / ".git").mkdir()
        self.apps = ["incus-control", "anvilonix-dashboard"]
        self.docker = Docker(self.repo, self.apps)
        self.release = rollout.Rollout(self.repo, REVISION, self.apps, run=self.docker.run,
                                       sleep=lambda _: None, monotonic=self.docker.clock, timeout=2)

    def apply(self, plans=None):
        with contextlib.redirect_stdout(io.StringIO()):
            return self.release.apply(plans or self.release.plan())

    def records(self):
        return [json.loads(p.read_text()) for p in (self.repo / ".git/anvilonix-rollouts").glob("*.json")]

    def test_plan_is_read_only_and_preserves_compose_project(self):
        plans = self.release.plan()
        self.assertEqual(len(plans), 2)
        self.assertEqual(self.docker.mutations("pull"), [])
        self.assertEqual(self.docker.mutations("up"), [])
        self.assertFalse(self.release.pins_path.exists())
        self.assertIn("--project-name", plans[0]["command"])

    def test_pulls_all_images_before_first_restart_and_pins_verified_revision(self):
        record = self.apply()
        first_up = next(i for i, e in enumerate(self.docker.events) if "up" in e)
        pulls = [i for i, e in enumerate(self.docker.events) if "pull" in e and "up" not in e]
        self.assertEqual(len(pulls), 2)
        self.assertTrue(all(i < first_up for i in pulls))
        self.assertEqual(record["status"], "healthy")
        self.assertEqual(rollout.read_pins(self.release.pins_path), dict.fromkeys(self.apps, REVISION))
        self.assertEqual(record["apps"][0]["previousImageId"], "incus-control-old-image")
        self.assertEqual(record["apps"][0]["previousRevision"], OLD)
        self.assertNotIn("never-print-this", json.dumps(record))
        self.assertFalse(any("rmi" in e or "down" in e for e in self.docker.events))

    def test_failed_pull_or_wrong_commit_restarts_nothing(self):
        for mode in ("fail_pull", "bad_label"):
            with self.subTest(mode=mode):
                setattr(self.docker, mode, self.apps[1])
                with self.assertRaises(rollout.RolloutError):
                    self.apply()
                self.assertEqual(self.docker.mutations("up"), [])
                self.assertFalse(self.release.pins_path.exists())
                setattr(self.docker, mode, None)

    def test_wrong_checkout_missing_bind_and_directory_config_fail_before_pull(self):
        labels = self.docker.containers[self.apps[0]]["Config"]["Labels"]
        original = labels["com.docker.compose.project.working_dir"]
        labels["com.docker.compose.project.working_dir"] = "/wrong/checkout"
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        labels["com.docker.compose.project.working_dir"] = original
        config = self.repo / self.apps[0] / "config.production.json"
        config.unlink()
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        config.mkdir()
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        self.assertEqual(self.docker.mutations("pull"), [])

    def test_named_volume_identity_and_mount_permissions_must_match(self):
        app = self.apps[0]
        self.docker.specs[app]["volumes"]["data"]["name"] = "different-data"
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        self.docker.specs[app]["volumes"]["data"]["name"] = app + "_data"
        self.docker.specs[app]["services"][app]["volumes"][0]["read_only"] = False
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()

    def test_changed_networks_or_published_ports_require_manual_review(self):
        app = self.apps[0]
        service = self.docker.specs[app]["services"][app]
        service["networks"] = {"shared": None}
        self.docker.specs[app]["networks"] = {"shared": {"name": "anvilonix-net"}}
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        self.docker.containers[app]["NetworkSettings"] = {"Networks": {"anvilonix-net": {}}}
        service["ports"] = [{"target": 8080, "published": "8080"}]
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        self.docker.containers[app]["HostConfig"] = {"PortBindings": {"8080/tcp": [{"HostIp": "", "HostPort": "8080"}]}}
        self.assertEqual(len(self.release.plan()), 2)

    def test_explicit_env_and_compose_files_are_preserved(self):
        app = self.apps[0]
        custom = self.repo / app / "production.env"
        custom.write_text("SESSION_SECRET=never-print-this")
        labels = self.docker.containers[app]["Config"]["Labels"]
        labels["com.docker.compose.project.environment_file"] = str(custom)
        plans = self.release.plan()
        self.assertIn("--env-file", plans[0]["command"])
        self.assertIn(str(custom), plans[0]["command"])
        self.assertNotIn("never-print-this", " ".join(plans[0]["command"]))

    def test_another_app_image_is_not_a_valid_release_for_this_service(self):
        app = self.apps[0]
        self.docker.specs[app]["services"][app]["image"] = "registry.invalid/anvilonix-dashboard:sha-" + REVISION[:8]
        with self.assertRaises(rollout.RolloutError):
            self.release.plan()
        self.assertEqual(self.docker.mutations("pull"), [])

    def test_config_drift_during_pulls_stops_before_restart(self):
        plans = self.release.plan()
        self.docker.drift_on_pull = self.apps[0]
        with self.assertRaises(rollout.RolloutError):
            self.apply(plans)
        self.assertEqual(self.docker.mutations("up"), [])

    def test_failed_health_stops_remaining_apps_without_rollback(self):
        self.docker.fail_health = self.apps[0]
        with self.assertRaises(rollout.RolloutError):
            self.apply()
        self.assertEqual(len(self.docker.mutations("up")), 1)
        self.assertEqual(rollout.read_pins(self.release.pins_path), {self.apps[0]: REVISION})
        record = self.records()[0]
        self.assertEqual(record["status"], "needs-attention")
        self.assertEqual(record["apps"][1]["status"], "not-restarted")

    def test_health_timeout_is_bounded(self):
        self.docker.slow_health = True
        with self.assertRaisesRegex(rollout.RolloutError, "timeout"):
            self.apply()
        self.assertEqual(len(self.docker.mutations("up")), 1)

    def test_starting_containers_can_transition_to_healthy(self):
        self.docker.slow_health = True
        self.docker.healthy_after = 2
        self.assertEqual(self.apply()["status"], "healthy")
        self.assertEqual(self.docker.inspect_reads[self.apps[0]], 2)

    def test_external_container_replacement_stops_before_restart(self):
        plans = self.release.plan()
        self.docker.containers[self.apps[1]]["Id"] = "external-replacement"
        with self.assertRaises(rollout.RolloutError):
            self.apply(plans)
        self.assertEqual(self.docker.mutations("up"), [])

    def test_missing_previous_revision_does_not_break_a_verified_release(self):
        self.docker.containers[self.apps[0]]["Config"]["Labels"]["org.opencontainers.image.revision"] = None
        self.assertIsNone(self.apply()["apps"][0]["previousRevision"])

    def test_existing_health_change_during_preparation_stops_before_restart(self):
        plans = self.release.plan()
        self.docker.containers[self.apps[0]]["State"]["Health"]["Status"] = "unhealthy"
        with self.assertRaises(rollout.RolloutError):
            self.apply(plans)
        self.assertEqual(self.docker.mutations("up"), [])

    def test_pin_validation_unpin_and_no_env_rewrite(self):
        rollout.save_pins(self.release.pins_path, dict.fromkeys(self.apps, OLD))
        before = (self.repo / self.apps[0] / ".env").read_bytes()
        args = ["--repo", str(self.repo), "--unpin", "--apps", self.apps[0]]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(rollout.main(args), 0)
            self.assertEqual(rollout.read_pins(self.release.pins_path)[self.apps[0]], OLD)
            self.assertEqual(rollout.main(args + ["--apply"]), 0)
        self.assertEqual(rollout.read_pins(self.release.pins_path), {self.apps[1]: OLD})
        self.assertEqual(before, (self.repo / self.apps[0] / ".env").read_bytes())
        self.release.pins_path.write_text("incus-control sha-deadbeef " + OLD)
        with self.assertRaises(rollout.RolloutError):
            rollout.read_pins(self.release.pins_path)

    def test_shared_lock_prevents_overlapping_release_work(self):
        with rollout.release_lock(self.repo):
            with self.assertRaises(rollout.RolloutError):
                with rollout.release_lock(self.repo):
                    self.fail("Second lock acquired")

    def test_command_error_does_not_disclose_compose_environment(self):
        result = subprocess.CompletedProcess(["docker"], 1, "never-print-this", "never-print-this")
        with patch.object(rollout.subprocess, "run", return_value=result):
            with self.assertRaises(rollout.RolloutError) as caught:
                rollout.run_command(["docker", "compose", "config"])
        self.assertNotIn("never-print-this", str(caught.exception))


class PollerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name)
        (self.repo / ".git").mkdir()
        script_dir = self.repo / "deploy/docker"
        script_dir.mkdir(parents=True)
        self.script = script_dir / "gitops-poll.sh"
        self.script.write_text((SOURCE / "gitops-poll.sh").read_text())
        bin_dir = self.repo / "bin"
        bin_dir.mkdir()
        for name, text in {
            "git": '#!/bin/sh\necho "$*" >> "$TEST_REPO/git-calls"\nif [ "$1" = rev-parse ]; then echo same; fi\n',
            "docker": '#!/bin/sh\necho called >> "$TEST_REPO/docker-calls"\nexit 99\n',
        }.items():
            executable = bin_dir / name
            executable.write_text(text)
            executable.chmod(0o755)
        self.env = dict(os.environ, PATH=str(bin_dir) + os.pathsep + os.environ["PATH"],
                        TEST_REPO=str(self.repo))
        (self.repo / ".git/gitops-poll-retry").write_text("incus-control\n")

    def run_poller(self):
        return subprocess.run(["bash", str(self.script)], env=self.env,
                              text=True, capture_output=True, check=False)

    def test_pinned_service_is_not_recreated_or_pulled(self):
        rollout.save_pins(self.repo / ".git/anvilonix-release-pins", {"incus-control": REVISION})
        result = self.run_poller()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("is pinned", result.stdout)
        self.assertFalse((self.repo / "docker-calls").exists())

    def test_invalid_pin_never_falls_back_to_edge(self):
        (self.repo / ".git/anvilonix-release-pins").write_text("incus-control sha-deadbeef " + REVISION)
        result = self.run_poller()
        self.assertEqual(result.returncode, 1)
        self.assertFalse((self.repo / "docker-calls").exists())

    def test_unreadable_pin_state_never_falls_back_to_edge(self):
        (self.repo / ".git/anvilonix-release-pins").mkdir()
        result = self.run_poller()
        self.assertEqual(result.returncode, 1)
        self.assertIn("cannot be read", result.stderr)
        self.assertFalse((self.repo / "docker-calls").exists())

    def test_poller_holds_off_before_git_fetch_during_manual_rollout(self):
        with rollout.release_lock(self.repo):
            result = self.run_poller()
        self.assertEqual(result.returncode, 0)
        self.assertIn("skipping", result.stdout)
        self.assertFalse((self.repo / "git-calls").exists())


class SeenMarkerPollerTests(unittest.TestCase):
    """The marker, not this run's HEAD, decides which apps changed."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name)
        (self.repo / ".git").mkdir()
        script_dir = self.repo / "deploy/docker"
        script_dir.mkdir(parents=True)
        self.script = script_dir / "gitops-poll.sh"
        self.script.write_text((SOURCE / "gitops-poll.sh").read_text())
        (self.repo / "anvilonix-site").mkdir()
        (self.repo / "anvilonix-site/docker-compose.yml").write_text("services: {}\n")
        self.head = "c" * 40
        self.seen = "d" * 40
        bin_dir = self.repo / "bin"
        bin_dir.mkdir()
        git = """#!/bin/sh
echo "$*" >> "$TEST_REPO/git-calls"
case "$*" in
  "rev-parse HEAD") echo "$TEST_HEAD" ;;
  "cat-file -e"*) exit 0 ;;
  "diff --name-only"*) echo anvilonix-site/change.txt ;;
esac
exit 0
"""
        docker = """#!/bin/sh
echo "$*" >> "$TEST_REPO/docker-calls"
case "$*" in
  "compose ps -a -q") echo cid ;;
  "compose images -q") echo img1 ;;
  "compose config --images") echo registry.example/anvilonix-site:0.1.4 ;;
  "compose config --services") echo anvilonix-site ;;
esac
exit 0
"""
        for name, text in {"git": git, "docker": docker}.items():
            executable = bin_dir / name
            executable.write_text(text)
            executable.chmod(0o755)
        self.env = dict(os.environ, PATH=str(bin_dir) + os.pathsep + os.environ["PATH"],
                        TEST_REPO=str(self.repo), TEST_HEAD=self.head)
        # The checkout is already at HEAD; the marker still names the commit
        # before it, as it would after a manual pull or an interrupted run.
        (self.repo / ".git/gitops-poll-seen").write_text(self.seen + "\n")

    def run_poller(self):
        return subprocess.run(["bash", str(self.script)], env=self.env,
                              text=True, capture_output=True, check=False)

    def calls(self, name):
        path = self.repo / name
        return path.read_text().splitlines() if path.exists() else []

    def test_marker_older_than_the_checkout_still_deploys_the_changed_app(self):
        result = self.run_poller()
        self.assertEqual(result.returncode, 0, result.stderr)
        # Diffs from the marker even though BEFORE and AFTER are both HEAD, which
        # the old code read as "no change" and skipped entirely.
        self.assertIn("diff --name-only %s %s" % (self.seen, self.head), self.calls("git-calls"))
        self.assertIn("compose up -d", self.calls("docker-calls"))
        self.assertEqual((self.repo / ".git/gitops-poll-seen").read_text(), self.head + "\n")

    def test_held_app_waits_in_the_retry_list_then_deploys_once_the_hold_is_removed(self):
        (self.repo / "anvilonix-site/.gitops-hold").write_text("")
        result = self.run_poller()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("is on hold", result.stdout)
        self.assertNotIn("compose up -d", self.calls("docker-calls"))
        self.assertEqual((self.repo / ".git/gitops-poll-retry").read_text(), "anvilonix-site\n")

        (self.repo / "anvilonix-site/.gitops-hold").unlink()
        result = self.run_poller()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("retrying: anvilonix-site", result.stdout)
        self.assertIn("compose up -d", self.calls("docker-calls"))
        self.assertFalse((self.repo / ".git/gitops-poll-retry").exists())


class PollerBackupsTests(unittest.TestCase):
    """The bundle includes anvilonix-backups: never recreate it while it exports."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name)
        (self.repo / ".git").mkdir()
        script_dir = self.repo / "deploy/docker"
        script_dir.mkdir(parents=True)
        self.script = script_dir / "gitops-poll.sh"
        self.script.write_text((SOURCE / "gitops-poll.sh").read_text())
        (self.repo / "deploy/anvilonix").mkdir(parents=True)
        (self.repo / "deploy/anvilonix/compose.yml").write_text("services: {}\n")
        bin_dir = self.repo / "bin"
        bin_dir.mkdir()
        docker = """#!/bin/sh
echo "$*" >> "$TEST_REPO/docker-calls"
case "$*" in
  "compose ps -a -q") echo abc ;;
  "compose images -q") echo img1 ;;
  "compose config --images") echo registry.example/app:1 ;;
  "compose config --services") printf 'incus-control\\nanvilonix-dashboard\\nanvilonix-backups\\n' ;;
  "compose exec -T anvilonix-backups node -e"*) if [ -n "$BACKUPS_BUSY" ]; then echo "$BACKUPS_BUSY"; exit 0; fi; exit 1 ;;
esac
exit 0
"""
        for name, text in {
            "git": '#!/bin/sh\nif [ "$1" = rev-parse ]; then echo same; fi\n',
            "docker": docker,
        }.items():
            executable = bin_dir / name
            executable.write_text(text)
            executable.chmod(0o755)
        self.env = dict(os.environ, PATH=str(bin_dir) + os.pathsep + os.environ["PATH"],
                        TEST_REPO=str(self.repo))
        (self.repo / ".git/gitops-poll-retry").write_text("deploy/anvilonix\n")

    def run_poller(self, **env):
        return subprocess.run(["bash", str(self.script)], env={**self.env, **env},
                              text=True, capture_output=True, check=False)

    def calls(self):
        return (self.repo / "docker-calls").read_text().splitlines()

    def test_busy_backups_waits_while_the_rest_of_the_bundle_updates(self):
        result = self.run_poller(BACKUPS_BUSY="gitlab running")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("anvilonix-backups is busy (gitlab running)", result.stdout)
        self.assertIn("compose up -d --no-deps incus-control anvilonix-dashboard", self.calls())
        self.assertNotIn("compose up -d", self.calls())
        self.assertEqual((self.repo / ".git/gitops-poll-retry").read_text(), "deploy/anvilonix\n")
        self.assertTrue((self.repo / ".git/gitops-poll-pending").read_text().startswith("deploy/anvilonix "))

    def test_idle_backups_is_redeployed_and_the_retry_cleared(self):
        result = self.run_poller()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("compose up -d", self.calls())
        self.assertFalse((self.repo / ".git/gitops-poll-retry").exists())
        self.assertFalse((self.repo / ".git/gitops-poll-pending").exists())

    def test_a_long_wait_is_reported_but_backups_is_still_not_restarted(self):
        (self.repo / ".git/gitops-poll-pending").write_text("deploy/anvilonix 1000\n")
        result = self.run_poller(BACKUPS_BUSY="gitlab running", GITOPS_BACKUP_WAIT_SECONDS="60")
        self.assertEqual(result.returncode, 1)
        self.assertIn("anvilonix-backups has been busy for", result.stderr)
        self.assertNotIn("compose up -d", self.calls())
        self.assertIn("deploy/anvilonix 1000", (self.repo / ".git/gitops-poll-pending").read_text())

class RealComposeTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("docker"), "Docker CLI/Compose required for config integration")
    def test_all_six_real_compose_files_pass_preflight_without_touching_docker(self):
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary)
            (repo / ".git").mkdir()
            source = SOURCE.parents[1]
            originals = {}
            revision = REVISION
            calls = []

            def real_config(command, directory, inherited):
                env = {key: os.environ[key] for key in ("PATH", "HOME") if key in os.environ}
                content = (Path(directory) / "docker-compose.yml").read_text()
                for key in re.findall(r"\$\{([A-Z_][A-Z0-9_]*):\?", content):
                    env[key] = "synthetic-required-value"
                env["IMAGE_TAG"] = inherited["IMAGE_TAG"]
                env["IMAGE_REGISTRY"] = "registry.invalid/release-test"
                result = subprocess.run(command, cwd=directory, env=env, text=True,
                                        capture_output=True, check=False)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout

            for app in rollout.APPS:
                directory = repo / app
                directory.mkdir()
                shutil.copyfile(source / app / "docker-compose.yml", directory / "docker-compose.yml")
                (directory / ".env").write_text("")
                command = ["docker", "compose", "--project-directory", str(directory),
                           "--project-name", app, "-f", str(directory / "docker-compose.yml"),
                           "config", "--format", "json"]
                spec = json.loads(real_config(command, directory, {"IMAGE_TAG": "sha-" + revision[:8]}))
                service = spec["services"][app]
                mounts = []
                for volume in service.get("volumes", []):
                    if volume["type"] == "bind":
                        path = Path(volume["source"])
                        path.parent.mkdir(parents=True, exist_ok=True)
                        if volume["target"] == "/app/config.json":
                            path.write_text("{}")
                        else:
                            path.mkdir(exist_ok=True)
                        mounts.append({"Type": "bind", "Source": str(path),
                                       "Destination": volume["target"], "RW": not volume.get("read_only", False)})
                    elif volume["type"] == "volume":
                        mounts.append({"Type": "volume", "Name": spec["volumes"][volume["source"]]["name"],
                                       "Destination": volume["target"], "RW": not volume.get("read_only", False)})
                ports = {}
                for port in service.get("ports", []):
                    key = str(port["target"]) + "/" + port.get("protocol", "tcp")
                    ports.setdefault(key, []).append({"HostIp": port.get("host_ip", ""), "HostPort": str(port["published"])})
                originals[app] = {"Id": app + "-container", "Image": app + "-image",
                    "Config": {"Image": "registry.invalid/" + app + ":edge", "Labels": {
                        "com.docker.compose.project.working_dir": str(directory),
                        "com.docker.compose.project.config_files": str(directory / "docker-compose.yml"),
                        "com.docker.compose.project": app, "com.docker.compose.service": app}},
                    "State": {"Running": True, "Health": {"Status": "healthy"}}, "Mounts": mounts,
                    "HostConfig": {"PortBindings": ports},
                    "NetworkSettings": {"Networks": {spec["networks"][key]["name"]: {} for key in service.get("networks", {})}}}

            def run(command, *, cwd=None, env=None):
                calls.append(command)
                if command[:2] == ["docker", "inspect"]:
                    return json.dumps([originals[command[2]]])
                self.assertEqual(command[-3:], ["config", "--format", "json"])
                return real_config(command, cwd, env)

            release = rollout.Rollout(repo, revision, list(rollout.APPS), run=run)
            self.assertEqual(len(release.plan()), 6)
            self.assertFalse(any("pull" in c or "up" in c for c in calls))


if __name__ == "__main__":
    unittest.main()
