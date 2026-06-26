import pytest
from config import load_config, Config

@pytest.fixture
def config_file(tmp_path):
    f = tmp_path / "config.toml"
    f.write_text("""
[forgejo]
url = "https://git.example.com"
token = "mytoken"
user = "myuser"
repo = "ansible-playbooks"

[watcher]
watch_path = "/home/user/ansible"
debounce_seconds = 30
branch = "main"
watch_extensions = [".yml", ".yaml", ".cfg", ".ini", ".j2"]
""")
    return str(f)

def test_load_config_returns_config_object(config_file):
    config = load_config(config_file)
    assert isinstance(config, Config)
    assert config.forgejo_url == "https://git.example.com"
    assert config.forgejo_token == "mytoken"
    assert config.forgejo_user == "myuser"
    assert config.repo == "ansible-playbooks"
    assert config.watch_path == "/home/user/ansible"
    assert config.debounce_seconds == 30
    assert config.branch == "main"
    assert config.watch_extensions == [".yml", ".yaml", ".cfg", ".ini", ".j2"]

def test_load_config_missing_file_raises():
    with pytest.raises(FileNotFoundError):
        load_config("/nonexistent/config.toml")

def test_load_config_missing_key_raises_with_context(tmp_path):
    f = tmp_path / "config.toml"
    f.write_text("[forgejo]\nurl = \"https://x.com\"\n")  # missing token, user, repo + [watcher] section
    with pytest.raises(KeyError, match="Missing required config key"):
        load_config(str(f))


def test_load_config_default_commit_identity(config_file):
    config = load_config(config_file)
    assert config.commit_name == "ansible-watcher"
    assert config.commit_email == "ansible-watcher@localhost"


def test_load_config_custom_commit_identity(tmp_path):
    f = tmp_path / "config.toml"
    f.write_text("""
[forgejo]
url = "https://git.example.com"
token = "mytoken"
user = "myuser"
repo = "ansible-playbooks"

[watcher]
watch_path = "/home/user/ansible"
debounce_seconds = 30
branch = "main"
watch_extensions = [".yml", ".yaml"]
commit_name = "mybot"
commit_email = "bot@example.com"
""")
    config = load_config(str(f))
    assert config.commit_name == "mybot"
    assert config.commit_email == "bot@example.com"
