"""Unit tests for migrate.py's plan: no Docker needed. The end-to-end run (plan, apply,
automatic rollback, rollback) was rehearsed against real images; see README.md."""
import importlib.util
import json
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("migrate", Path(__file__).resolve().parents[1] / "migrate.py")
migrate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(migrate)

BUNDLE = {"name": "anvilonix", "services": {
    "incus-control": {"environment": {"SESSION_SECRET": "${CONTROL_SESSION_SECRET:?Run ./init.sh first}", "BACKUP_SECRET": "${CONTROL_BACKUP_SECRET:?Run ./init.sh first}",
                                      "ANVILONIX_STATUS_TOKEN": "${BACKUPS_STATUS_TOKEN:-}", "DASHBOARD_URL": "${DASHBOARD_URL:-}"},
                      "volumes": [{"type": "bind", "source": "./data/control", "target": "/app/data"}]},
    "anvilonix-dashboard": {"environment": {"SESSION_SECRET": "${DASHBOARD_SESSION_SECRET:?Run ./init.sh first}", "INCUS_CONTROL_URL": "http://incus-control:8080",
                                            "BACKUPS_STATUS_TOKEN": "${BACKUPS_STATUS_TOKEN:-}", "HOSTS_TOKEN": "${HOSTS_TOKEN:-}", "DATA_DIR": "/data"},
                            "volumes": [{"type": "bind", "source": "./data/dashboard", "target": "/data"}]},
    "anvilonix-hosts": {"environment": {"HOSTS_TOKEN": "${HOSTS_TOKEN:?Run ./init.sh first}"}, "volumes": [{"target": "/app/data"}]},
    "anvilonix-backups": {"environment": {"ANVILONIX_STATUS_TOKEN": "${BACKUPS_STATUS_TOKEN:?Run ./init.sh first}", "ANVILONIX_SECRET": "${BACKUPS_SECRET:?Run ./init.sh first}"}},
}}


def container(name, env, mounts=(), ports=None, project=None):
    return {"Id": f"id-{name}", "Image": f"sha256:{name}", "Config": {"Image": f"registry.example/lab/{name}:1", "Env": [f"{k}={v}" for k, v in env.items()],
            "Labels": {"com.docker.compose.project": project or name, "com.docker.compose.project.working_dir": f"/srv/homelab/{name}",
                       "com.docker.compose.project.config_files": f"/srv/homelab/{name}/docker-compose.yml"}},
            "Mounts": list(mounts), "HostConfig": {"PortBindings": ports or {}}, "State": {"Running": True}}


def bind(src, dest, rw=True):
    return {"Type": "bind", "Source": src, "Destination": dest, "RW": rw}


def fleet(**over):
    c = {
        "incus-control": container("incus-control", {"SESSION_SECRET": "c-sess", "BACKUP_SECRET": "c-box", "ANVILONIX_STATUS_TOKEN": "st", "DASHBOARD_URL": "", "PATH": "/usr/bin", "INITIAL_ADMIN_PASSWORD_FILE": ""},
                                   [bind("/srv/homelab/incus-control/config.production.json", "/app/config.json", False), bind("/srv/homelab/incus-control/data", "/app/data")],
                                   {"8080/tcp": [{"HostIp": "", "HostPort": "8080"}]}),
        "anvilonix-dashboard": container("anvilonix-dashboard", {"SESSION_SECRET": "d-sess", "INCUS_CONTROL_URL": "http://incus-control:8080", "BACKUPS_STATUS_TOKEN": "st",
                                                                 "HOSTS_TOKEN": "ht", "SSO_BACKUPS_SECRET": "sso $x #y", "DATA_DIR": "/data", "PATH": "/usr/bin"},
                                         [{"Type": "volume", "Name": "anvilonix-dashboard_workspace-data", "Destination": "/data", "RW": True},
                                          bind("/srv/homelab/anvilonix-gateway/config/ca", "/etc/anvilonix-gateway-ca", False)],
                                         {"8083/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8083"}]}),
        "anvilonix-hosts": container("anvilonix-hosts", {"HOSTS_TOKEN": "ht"}, [bind("/srv/homelab/anvilonix-hosts/data", "/app/data")]),
    }
    c.update(over)
    return c


IMAGE_ENVS = {f"sha256:{n}": {"PATH": "/usr/bin"} for n in ["incus-control", "anvilonix-dashboard", "anvilonix-hosts", "anvilonix-backups"]}


class Plan(unittest.TestCase):
    def test_secrets_and_shared_tokens_come_from_the_running_apps(self):
        p = migrate.build_plan(fleet(), IMAGE_ENVS, BUNDLE)
        self.assertEqual(p["problems"], [])
        e = p["env"]
        self.assertEqual((e["CONTROL_SESSION_SECRET"], e["CONTROL_BACKUP_SECRET"], e["DASHBOARD_SESSION_SECRET"]), ("c-sess", "c-box", "d-sess"))
        self.assertEqual((e["BACKUPS_STATUS_TOKEN"], e["HOSTS_TOKEN"]), ("st", "ht"))
        self.assertEqual((e["DASHBOARD_ADDRESS"], e["DASHBOARD_PORT"]), ("0.0.0.0", "8083"))
        self.assertEqual(e["COMPOSE_PROFILES"], "hosts")
        self.assertEqual(e["ANVILONIX_REGISTRY"], "registry.example/lab")
        self.assertEqual(p["restore"]["incus-control"]["working_dir"], "/srv/homelab/incus-control")

    def test_mounts_ports_and_remaining_settings_are_kept(self):
        p = migrate.build_plan(fleet(), IMAGE_ENVS, BUNDLE)
        o = p["override"]
        self.assertEqual(o["services"]["incus-control"]["volumes"], ["/srv/homelab/incus-control/config.production.json:/app/config.json:ro", "/srv/homelab/incus-control/data:/app/data"])
        self.assertEqual(o["services"]["incus-control"]["ports"], ["0.0.0.0:8080:8080/tcp"])
        self.assertNotIn("ports", o["services"]["anvilonix-dashboard"], "the bundle publishes the Dashboard itself")
        self.assertIn("anvilonix-dashboard_workspace-data:/data", o["services"]["anvilonix-dashboard"]["volumes"])
        self.assertEqual(o["volumes"], {"anvilonix-dashboard_workspace-data": {"external": True}})
        self.assertEqual(p["extras"]["anvilonix-dashboard"], {"SSO_BACKUPS_SECRET": "sso $x #y"}, "image defaults and bundle-set keys are left out")
        self.assertEqual(p["extras"]["incus-control"], {"INITIAL_ADMIN_PASSWORD_FILE": ""})
        self.assertNotIn("anvilonix-hosts", p["extras"])

    def test_disagreeing_values_stop_the_plan_but_empty_ones_do_not(self):
        bad = fleet(**{"anvilonix-hosts": container("anvilonix-hosts", {"HOSTS_TOKEN": "other"}, [bind("/h", "/app/data")])})
        self.assertTrue(any("HOSTS_TOKEN" in x for x in migrate.build_plan(bad, IMAGE_ENVS, BUNDLE)["problems"]))
        f = fleet()
        f["incus-control"]["Config"]["Env"] = [x for x in f["incus-control"]["Config"]["Env"] if not x.startswith("ANVILONIX_STATUS_TOKEN")] + ["ANVILONIX_STATUS_TOKEN="]
        p = migrate.build_plan(f, IMAGE_ENVS, BUNDLE)
        self.assertEqual(p["problems"], [])
        self.assertEqual(p["env"]["BACKUPS_STATUS_TOKEN"], "st")
        self.assertTrue(any("was empty" in n for n in p["notes"]))

    def test_a_differing_fixed_value_is_kept_and_a_missing_required_secret_is_generated(self):
        f = fleet()
        f["anvilonix-dashboard"]["Config"]["Env"] = [x.replace("http://incus-control:8080", "http://control.lan:8080") for x in f["anvilonix-dashboard"]["Config"]["Env"]]
        f["incus-control"]["Config"]["Env"] = [x for x in f["incus-control"]["Config"]["Env"] if not x.startswith("BACKUP_SECRET=")]
        p = migrate.build_plan(f, IMAGE_ENVS, BUNDLE)
        self.assertEqual(p["override"]["services"]["anvilonix-dashboard"]["environment"], {"INCUS_CONTROL_URL": "http://control.lan:8080"})
        self.assertRegex(p["env"]["CONTROL_BACKUP_SECRET"], r"^[0-9a-f]{64}$")
        self.assertTrue(any("Generated" in n and "CONTROL_BACKUP_SECRET" in n for n in p["notes"]))

    def test_refusals(self):
        with self.assertRaises(migrate.Problem):
            migrate.build_plan({"incus-control": fleet()["incus-control"]}, IMAGE_ENVS, BUNDLE)
        f = fleet()
        f["incus-control"]["Config"]["Labels"]["com.docker.compose.project"] = "anvilonix"
        with self.assertRaisesRegex(migrate.Problem, "already runs in the bundle"):
            migrate.build_plan(f, IMAGE_ENVS, BUNDLE)
        f = fleet()
        f["anvilonix-hosts"]["Mounts"] = [{"Type": "tmpfs", "Destination": "/x"}]
        self.assertTrue(any("tmpfs" in x for x in migrate.build_plan(f, IMAGE_ENVS, BUNDLE)["problems"]))


class Rendering(unittest.TestCase):
    def test_values_are_written_literally(self):
        self.assertEqual(migrate.env_line("A", "abc123"), "A=abc123")
        self.assertEqual(migrate.env_line("A", ""), "A=")
        self.assertEqual(migrate.env_line("A", "has $dollar #hash"), "A='has $dollar #hash'")
        with self.assertRaises(migrate.Problem):
            migrate.env_line("A", "it's")

    def test_env_keeps_the_example_layout_and_adds_the_rest(self):
        out = migrate.render_env({"B": "2", "Z": "26"}, "# comment\nA=\nB=\n")
        self.assertEqual(out, "# comment\nA=\nB=2\n\n# Added by migrate.py\nZ=26\n")

    def test_override_is_json_quoted_yaml(self):
        p = migrate.build_plan(fleet(), IMAGE_ENVS, BUNDLE)
        text = migrate.render_override(p["override"])
        self.assertIn('      - "migrated/anvilonix-dashboard.env"', text)
        self.assertIn('  "anvilonix-dashboard_workspace-data":\n    external: true', text)
        self.assertNotIn("sso $x", text, "settings never go into the override")


if __name__ == "__main__":
    unittest.main()
