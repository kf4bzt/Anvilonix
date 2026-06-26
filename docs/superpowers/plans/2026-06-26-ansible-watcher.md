# Ansible Playbook Auto-Commit Watcher — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Python daemon that watches the local Ansible playbook directory and automatically commits + pushes changes to a Forgejo repo whenever files are modified.

**Architecture:** A `watchdog` observer fires filesystem events that reset a debounce timer; when the timer fires the daemon stages all changes, builds a commit message from filenames and a timestamp, and pushes to Forgejo. A separate one-time bootstrap script creates the Forgejo repo via its REST API and initializes the local git repo.

**Tech Stack:** Python 3.14 (stdlib `tomllib`, `subprocess`, `threading`), `watchdog`, `requests`, `pytest`, `git` CLI, systemd

## Global Constraints

- Python 3.14 — use `tomllib` from stdlib (no `tomli` needed)
- No force-push ever
- `config.toml` must be `chmod 600` — contains Forgejo token
- Forgejo token embedded in remote URL: `https://<user>:<token>@<host>/<user>/<repo>.git`
- Watched extensions: `.yml`, `.yaml`, `.cfg`, `.ini`, `.j2`
- Default debounce: 30 seconds
- All git operations use subprocess calls to the system `git` binary

---

## File Map

| File | Responsibility |
|---|---|
| `ansible-watcher/config.py` | `Config` dataclass + `load_config()` |
| `ansible-watcher/forgejo_client.py` | `repo_exists()`, `create_repo()` — Forgejo REST API |
| `ansible-watcher/git_ops.py` | All git subprocess wrappers + `auto_commit()` |
| `ansible-watcher/handler.py` | `PlaybookHandler` — watchdog event handler + debounce timer |
| `ansible-watcher/setup.py` | Bootstrap entry point — orchestrates Forgejo + git init |
| `ansible-watcher/daemon.py` | Daemon entry point — starts watchdog observer |
| `ansible-watcher/config.toml.example` | Config template (committed; actual config is `.gitignore`d here) |
| `ansible-watcher/ansible-watcher.service` | systemd unit |
| `ansible-watcher/requirements.txt` | `watchdog`, `requests` |
| `ansible-watcher/tests/test_config.py` | Tests for config loading |
| `ansible-watcher/tests/test_forgejo_client.py` | Tests for Forgejo API client (mocked `requests`) |
| `ansible-watcher/tests/test_git_ops.py` | Tests for git operations (real `tmp_path` repos) |
| `ansible-watcher/tests/test_handler.py` | Tests for debounce handler |

---

### Task 1: Project scaffold, config loading

**Files:**
- Create: `ansible-watcher/requirements.txt`
- Create: `ansible-watcher/config.toml.example`
- Create: `ansible-watcher/config.py`
- Create: `ansible-watcher/tests/__init__.py` (empty)
- Create: `ansible-watcher/tests/test_config.py`

**Interfaces:**
- Produces: `Config` dataclass with fields `forgejo_url`, `forgejo_token`, `forgejo_user`, `repo`, `watch_path`, `debounce_seconds`, `branch`, `watch_extensions`; `load_config(path: str) -> Config`

---

- [ ] **Step 1: Create requirements.txt**

```
watchdog>=4.0
requests>=2.31
pytest>=8.0
```

- [ ] **Step 2: Create config.toml.example**

```toml
[forgejo]
url = "https://forgejo.example.com"
token = "your-api-token-here"
user = "your-username"
repo = "ansible-playbooks"

[watcher]
watch_path = "/home/youruser/homelab/ansible"
debounce_seconds = 30
branch = "main"
watch_extensions = [".yml", ".yaml", ".cfg", ".ini", ".j2"]
```

- [ ] **Step 3: Write the failing test**

`ansible-watcher/tests/test_config.py`:
```python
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
```

- [ ] **Step 4: Run test to confirm it fails**

```bash
cd ansible-watcher
pip install -r requirements.txt
pytest tests/test_config.py -v
```

Expected: `ModuleNotFoundError: No module named 'config'`

- [ ] **Step 5: Implement config.py**

```python
import tomllib
from dataclasses import dataclass

@dataclass
class Config:
    forgejo_url: str
    forgejo_token: str
    forgejo_user: str
    repo: str
    watch_path: str
    debounce_seconds: int
    branch: str
    watch_extensions: list[str]

def load_config(path: str) -> Config:
    with open(path, "rb") as f:
        data = tomllib.load(f)
    return Config(
        forgejo_url=data["forgejo"]["url"],
        forgejo_token=data["forgejo"]["token"],
        forgejo_user=data["forgejo"]["user"],
        repo=data["forgejo"]["repo"],
        watch_path=data["watcher"]["watch_path"],
        debounce_seconds=data["watcher"]["debounce_seconds"],
        branch=data["watcher"]["branch"],
        watch_extensions=data["watcher"]["watch_extensions"],
    )
```

- [ ] **Step 6: Run tests to confirm they pass**

```bash
pytest tests/test_config.py -v
```

Expected: `2 passed`

- [ ] **Step 7: Commit**

```bash
git add ansible-watcher/
git commit -m "feat: scaffold project and add config loading"
```

---

### Task 2: Forgejo API client

**Files:**
- Create: `ansible-watcher/forgejo_client.py`
- Create: `ansible-watcher/tests/test_forgejo_client.py`

**Interfaces:**
- Consumes: `Config` from `config.py`
- Produces: `repo_exists(config: Config) -> bool`; `create_repo(config: Config) -> None` (raises `requests.HTTPError` on failure)

---

- [ ] **Step 1: Write the failing tests**

`ansible-watcher/tests/test_forgejo_client.py`:
```python
from unittest.mock import patch, Mock
from config import Config
from forgejo_client import repo_exists, create_repo

def _config():
    return Config(
        forgejo_url="https://git.example.com",
        forgejo_token="mytoken",
        forgejo_user="myuser",
        repo="ansible-playbooks",
        watch_path="/tmp/ansible",
        debounce_seconds=30,
        branch="main",
        watch_extensions=[".yml"],
    )

def test_repo_exists_returns_true_on_200():
    with patch("requests.get") as mock_get:
        mock_get.return_value = Mock(status_code=200)
        assert repo_exists(_config()) is True
        mock_get.assert_called_once_with(
            "https://git.example.com/api/v1/repos/myuser/ansible-playbooks",
            headers={"Authorization": "token mytoken"},
        )

def test_repo_exists_returns_false_on_404():
    with patch("requests.get") as mock_get:
        mock_get.return_value = Mock(status_code=404)
        assert repo_exists(_config()) is False

def test_create_repo_posts_correct_payload():
    with patch("requests.post") as mock_post:
        mock_post.return_value = Mock(status_code=201, raise_for_status=Mock())
        create_repo(_config())
        _, kwargs = mock_post.call_args
        assert kwargs["json"]["name"] == "ansible-playbooks"
        assert kwargs["json"]["private"] is True
        assert kwargs["json"]["auto_init"] is False
        assert kwargs["headers"] == {"Authorization": "token mytoken"}

def test_create_repo_raises_on_api_error():
    with patch("requests.post") as mock_post:
        resp = Mock(status_code=422)
        resp.raise_for_status.side_effect = Exception("Unprocessable")
        mock_post.return_value = resp
        import pytest
        with pytest.raises(Exception, match="Unprocessable"):
            create_repo(_config())
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
pytest tests/test_forgejo_client.py -v
```

Expected: `ModuleNotFoundError: No module named 'forgejo_client'`

- [ ] **Step 3: Implement forgejo_client.py**

```python
import requests
from config import Config

def repo_exists(config: Config) -> bool:
    url = f"{config.forgejo_url}/api/v1/repos/{config.forgejo_user}/{config.repo}"
    resp = requests.get(url, headers=_auth(config))
    return resp.status_code == 200

def create_repo(config: Config) -> None:
    url = f"{config.forgejo_url}/api/v1/user/repos"
    resp = requests.post(
        url,
        json={"name": config.repo, "private": True, "auto_init": False},
        headers=_auth(config),
    )
    resp.raise_for_status()

def _auth(config: Config) -> dict:
    return {"Authorization": f"token {config.forgejo_token}"}
```

- [ ] **Step 4: Run tests to confirm they pass**

```bash
pytest tests/test_forgejo_client.py -v
```

Expected: `4 passed`

- [ ] **Step 5: Commit**

```bash
git add ansible-watcher/forgejo_client.py ansible-watcher/tests/test_forgejo_client.py
git commit -m "feat: add Forgejo API client"
```

---

### Task 3: Git operations

**Files:**
- Create: `ansible-watcher/git_ops.py`
- Create: `ansible-watcher/tests/test_git_ops.py`

**Interfaces:**
- Produces:
  - `git_init(path: str) -> None`
  - `create_gitignore(path: str) -> None`
  - `build_remote_url(base_url: str, user: str, token: str, repo: str) -> str`
  - `get_remote(path: str) -> str | None`
  - `set_remote(path: str, remote_url: str) -> None` — raises `RuntimeError` if a different remote exists
  - `is_clean(path: str) -> bool`
  - `stage_all(path: str) -> None`
  - `get_staged_filenames(path: str) -> list[str]`
  - `build_commit_message(filenames: list[str], timestamp: str | None = None) -> str`
  - `commit(path: str, message: str) -> None`
  - `push(path: str, branch: str) -> None`
  - `initial_commit_and_push(path: str, branch: str) -> None`
  - `auto_commit(path: str, branch: str) -> None`

---

- [ ] **Step 1: Write the failing tests**

`ansible-watcher/tests/test_git_ops.py`:
```python
import subprocess
import pytest
from git_ops import (
    git_init, create_gitignore, build_remote_url,
    get_remote, set_remote, is_clean, stage_all,
    get_staged_filenames, build_commit_message, commit,
)

@pytest.fixture
def repo(tmp_path):
    subprocess.run(["git", "init", str(tmp_path)], check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@test.com"],
                   cwd=str(tmp_path), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "Test"],
                   cwd=str(tmp_path), check=True, capture_output=True)
    return tmp_path

def test_git_init_creates_git_dir(tmp_path):
    git_init(str(tmp_path))
    assert (tmp_path / ".git").is_dir()

def test_git_init_is_idempotent(tmp_path):
    git_init(str(tmp_path))
    git_init(str(tmp_path))
    assert (tmp_path / ".git").is_dir()

def test_create_gitignore_writes_patterns(tmp_path):
    create_gitignore(str(tmp_path))
    content = (tmp_path / ".gitignore").read_text()
    for pattern in ["*.vault", "vault_pass*", "*.key", "*.pem", ".retry"]:
        assert pattern in content

def test_build_remote_url_https():
    url = build_remote_url("https://git.example.com", "user", "token123", "myrepo")
    assert url == "https://user:token123@git.example.com/user/myrepo.git"

def test_build_remote_url_http():
    url = build_remote_url("http://git.local", "user", "tok", "repo")
    assert url == "http://user:tok@git.local/user/repo.git"

def test_get_remote_returns_none_when_no_remote(repo):
    assert get_remote(str(repo)) is None

def test_set_remote_adds_origin(repo):
    set_remote(str(repo), "https://user:tok@git.example.com/user/repo.git")
    assert get_remote(str(repo)) == "https://user:tok@git.example.com/user/repo.git"

def test_set_remote_is_idempotent(repo):
    url = "https://user:tok@git.example.com/user/repo.git"
    set_remote(str(repo), url)
    set_remote(str(repo), url)  # should not raise
    assert get_remote(str(repo)) == url

def test_set_remote_raises_when_different_remote_exists(repo):
    set_remote(str(repo), "https://user:tok@git.example.com/user/repo.git")
    with pytest.raises(RuntimeError, match="already set"):
        set_remote(str(repo), "https://user:tok@git.example.com/user/other.git")

def test_is_clean_true_on_empty_repo(repo):
    assert is_clean(str(repo)) is True

def test_is_clean_false_after_adding_file(repo):
    (repo / "site.yml").write_text("---\n")
    assert is_clean(str(repo)) is False

def test_get_staged_filenames_after_stage(repo):
    (repo / "site.yml").write_text("---\n")
    stage_all(str(repo))
    filenames = get_staged_filenames(str(repo))
    assert filenames == ["site.yml"]

def test_build_commit_message_format():
    msg = build_commit_message(["site.yml", "hosts"], timestamp="2026-06-26 14:32:05")
    assert msg == "auto: site.yml, hosts @ 2026-06-26 14:32:05"

def test_build_commit_message_uses_basename():
    msg = build_commit_message(["/home/user/ansible/site.yml"], timestamp="2026-06-26 14:32:05")
    assert msg == "auto: site.yml @ 2026-06-26 14:32:05"

def test_commit_creates_commit(repo):
    (repo / "site.yml").write_text("---\n")
    stage_all(str(repo))
    commit(str(repo), "test commit")
    result = subprocess.run(
        ["git", "log", "--oneline"], cwd=str(repo), capture_output=True, text=True, check=True
    )
    assert "test commit" in result.stdout
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
pytest tests/test_git_ops.py -v
```

Expected: `ModuleNotFoundError: No module named 'git_ops'`

- [ ] **Step 3: Implement git_ops.py**

```python
import os
import subprocess
from datetime import datetime
from config import Config

GITIGNORE_CONTENT = "*.vault\nvault_pass*\n*.key\n*.pem\n.retry\n"

def _run(args: list[str], cwd: str) -> str:
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, check=True)
    return result.stdout.strip()

def git_init(path: str) -> None:
    subprocess.run(["git", "init", path], capture_output=True, text=True, check=True)

def create_gitignore(path: str) -> None:
    with open(os.path.join(path, ".gitignore"), "w") as f:
        f.write(GITIGNORE_CONTENT)

def build_remote_url(base_url: str, user: str, token: str, repo: str) -> str:
    scheme = "https" if base_url.startswith("https") else "http"
    host = base_url[len(scheme) + 3:]
    return f"{scheme}://{user}:{token}@{host}/{user}/{repo}.git"

def get_remote(path: str) -> str | None:
    try:
        return _run(["git", "remote", "get-url", "origin"], path)
    except subprocess.CalledProcessError:
        return None

def set_remote(path: str, remote_url: str) -> None:
    existing = get_remote(path)
    if existing == remote_url:
        return
    if existing is not None:
        raise RuntimeError(
            f"Remote 'origin' already set to {existing!r}. "
            "Remove it manually before running setup."
        )
    _run(["git", "remote", "add", "origin", remote_url], path)

def is_clean(path: str) -> bool:
    result = subprocess.run(
        ["git", "status", "--porcelain"], cwd=path, capture_output=True, text=True, check=True
    )
    return result.stdout.strip() == ""

def stage_all(path: str) -> None:
    _run(["git", "add", "-A"], path)

def get_staged_filenames(path: str) -> list[str]:
    output = _run(["git", "diff", "--cached", "--name-only"], path)
    return [line for line in output.splitlines() if line]

def build_commit_message(filenames: list[str], timestamp: str | None = None) -> str:
    if timestamp is None:
        timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    names = ", ".join(os.path.basename(f) for f in filenames)
    return f"auto: {names} @ {timestamp}"

def commit(path: str, message: str) -> None:
    _run(["git", "commit", "-m", message], path)

def push(path: str, branch: str) -> None:
    _run(["git", "push", "origin", branch], path)

def initial_commit_and_push(path: str, branch: str) -> None:
    stage_all(path)
    _run(["git", "commit", "-m", "initial commit"], path)
    _run(["git", "push", "--set-upstream", "origin", branch], path)

def auto_commit(path: str, branch: str) -> None:
    if is_clean(path):
        return
    stage_all(path)
    filenames = get_staged_filenames(path)
    if not filenames:
        return
    message = build_commit_message(filenames)
    commit(path, message)
    try:
        push(path, branch)
    except subprocess.CalledProcessError as e:
        import logging
        logging.getLogger(__name__).error("Push failed: %s", e.stderr)
```

- [ ] **Step 4: Run tests to confirm they pass**

```bash
pytest tests/test_git_ops.py -v
```

Expected: `13 passed`

- [ ] **Step 5: Commit**

```bash
git add ansible-watcher/git_ops.py ansible-watcher/tests/test_git_ops.py
git commit -m "feat: add git operations module"
```

---

### Task 4: Watchdog handler with debounce

**Files:**
- Create: `ansible-watcher/handler.py`
- Create: `ansible-watcher/tests/test_handler.py`

**Interfaces:**
- Consumes: `Config` from `config.py`
- Produces: `PlaybookHandler(config: Config, commit_fn: Callable[[], None])` — `FileSystemEventHandler` subclass; calls `commit_fn()` after debounce elapses with no further matching events

---

- [ ] **Step 1: Write the failing tests**

`ansible-watcher/tests/test_handler.py`:
```python
import time
import pytest
from unittest.mock import Mock
from config import Config
from handler import PlaybookHandler
from watchdog.events import FileModifiedEvent, FileCreatedEvent, FileDeletedEvent

def _config(debounce=0.1):
    return Config(
        forgejo_url="https://git.example.com",
        forgejo_token="token",
        forgejo_user="user",
        repo="repo",
        watch_path="/tmp/ansible",
        debounce_seconds=debounce,
        branch="main",
        watch_extensions=[".yml", ".yaml"],
    )

def test_ignored_extension_does_not_trigger_commit():
    commit_fn = Mock()
    handler = PlaybookHandler(_config(), commit_fn)
    handler.on_any_event(FileModifiedEvent("/tmp/ansible/readme.txt"))
    time.sleep(0.3)
    commit_fn.assert_not_called()

def test_directory_event_does_not_trigger_commit():
    commit_fn = Mock()
    handler = PlaybookHandler(_config(), commit_fn)
    event = FileModifiedEvent("/tmp/ansible/subdir")
    event.is_directory = True
    handler.on_any_event(event)
    time.sleep(0.3)
    commit_fn.assert_not_called()

def test_matching_file_triggers_commit_after_debounce():
    commit_fn = Mock()
    handler = PlaybookHandler(_config(debounce=0.1), commit_fn)
    handler.on_any_event(FileModifiedEvent("/tmp/ansible/site.yml"))
    time.sleep(0.4)
    commit_fn.assert_called_once()

def test_multiple_events_within_debounce_produce_one_commit():
    commit_fn = Mock()
    handler = PlaybookHandler(_config(debounce=0.2), commit_fn)
    for _ in range(5):
        handler.on_any_event(FileModifiedEvent("/tmp/ansible/site.yml"))
        time.sleep(0.05)
    time.sleep(0.5)
    assert commit_fn.call_count == 1

def test_file_created_event_triggers_commit():
    commit_fn = Mock()
    handler = PlaybookHandler(_config(debounce=0.1), commit_fn)
    handler.on_any_event(FileCreatedEvent("/tmp/ansible/new.yml"))
    time.sleep(0.4)
    commit_fn.assert_called_once()

def test_file_deleted_event_triggers_commit():
    commit_fn = Mock()
    handler = PlaybookHandler(_config(debounce=0.1), commit_fn)
    handler.on_any_event(FileDeletedEvent("/tmp/ansible/old.yaml"))
    time.sleep(0.4)
    commit_fn.assert_called_once()

def test_commit_exception_does_not_crash_handler():
    commit_fn = Mock(side_effect=RuntimeError("git exploded"))
    handler = PlaybookHandler(_config(debounce=0.1), commit_fn)
    handler.on_any_event(FileModifiedEvent("/tmp/ansible/site.yml"))
    time.sleep(0.4)
    commit_fn.assert_called_once()
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
pytest tests/test_handler.py -v
```

Expected: `ModuleNotFoundError: No module named 'handler'`

- [ ] **Step 3: Implement handler.py**

```python
import os
import threading
import logging
from watchdog.events import FileSystemEventHandler
from config import Config

logger = logging.getLogger(__name__)

class PlaybookHandler(FileSystemEventHandler):
    def __init__(self, config: Config, commit_fn):
        super().__init__()
        self._config = config
        self._commit_fn = commit_fn
        self._timer: threading.Timer | None = None
        self._lock = threading.Lock()

    def on_any_event(self, event):
        if event.is_directory:
            return
        ext = os.path.splitext(event.src_path)[1]
        if ext not in self._config.watch_extensions:
            return
        self._reset_timer()

    def _reset_timer(self):
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
            self._timer = threading.Timer(self._config.debounce_seconds, self._fire)
            self._timer.daemon = True
            self._timer.start()

    def _fire(self):
        try:
            self._commit_fn()
        except Exception:
            logger.exception("Auto-commit failed")
```

- [ ] **Step 4: Run tests to confirm they pass**

```bash
pytest tests/test_handler.py -v
```

Expected: `7 passed`

- [ ] **Step 5: Run all tests to confirm nothing broke**

```bash
pytest tests/ -v
```

Expected: all previous tests still pass

- [ ] **Step 6: Commit**

```bash
git add ansible-watcher/handler.py ansible-watcher/tests/test_handler.py
git commit -m "feat: add watchdog handler with debounce"
```

---

### Task 5: Bootstrap entry point

**Files:**
- Create: `ansible-watcher/setup.py`

**Interfaces:**
- Consumes: `load_config` from `config.py`; `repo_exists`, `create_repo` from `forgejo_client.py`; `git_init`, `create_gitignore`, `build_remote_url`, `set_remote`, `get_remote`, `is_clean`, `initial_commit_and_push` from `git_ops.py`
- Produces: None (entry point — run manually once)

**Note:** `setup.py` is not unit tested — it is an orchestration entry point with all logic in the tested modules. Manual integration testing (Step 3 below) validates the full flow.

---

- [ ] **Step 1: Implement setup.py**

`ansible-watcher/setup.py`:
```python
#!/usr/bin/env python3
import os
import sys
from config import load_config
from forgejo_client import repo_exists, create_repo
from git_ops import (
    git_init, create_gitignore, build_remote_url,
    set_remote, is_clean, initial_commit_and_push,
)

def main():
    config_path = sys.argv[1] if len(sys.argv) > 1 else "config.toml"
    config = load_config(config_path)

    print(f"Checking Forgejo repo {config.forgejo_user}/{config.repo} ...")
    if not repo_exists(config):
        print("  Creating repo ...")
        create_repo(config)
        print("  Repo created.")
    else:
        print("  Repo already exists.")

    watch_path = config.watch_path
    print(f"Initializing git in {watch_path} ...")
    git_init(watch_path)

    remote_url = build_remote_url(
        config.forgejo_url, config.forgejo_user, config.forgejo_token, config.repo
    )
    set_remote(watch_path, remote_url)
    print("  Remote set.")

    gitignore_path = os.path.join(watch_path, ".gitignore")
    if not os.path.exists(gitignore_path):
        create_gitignore(watch_path)
        print("  .gitignore created.")

    if not is_clean(watch_path):
        print("Making initial commit and pushing ...")
        initial_commit_and_push(watch_path, config.branch)
        print("Done. Repo is ready.")
    else:
        print("Nothing to commit. Setup complete.")

if __name__ == "__main__":
    main()
```

- [ ] **Step 2: Copy config.toml.example and fill in real values**

```bash
cp ansible-watcher/config.toml.example ansible-watcher/config.toml
chmod 600 ansible-watcher/config.toml
# Edit ansible-watcher/config.toml with real Forgejo URL, token, user, repo, and watch_path
```

Make sure `watch_path` points to `/home/kf4bzt/homelab/ansible`.

- [ ] **Step 3: Run setup and verify**

```bash
cd ansible-watcher
python3 setup.py config.toml
```

Expected output:
```
Checking Forgejo repo <user>/ansible-playbooks ...
  Creating repo ...
  Repo created.
Initializing git in /home/kf4bzt/homelab/ansible ...
  Remote set.
  .gitignore created.
Making initial commit and pushing ...
Done. Repo is ready.
```

Verify in Forgejo web UI: the repo exists and contains your Ansible files.

- [ ] **Step 4: Commit**

```bash
git add ansible-watcher/setup.py
git commit -m "feat: add bootstrap entry point"
```

---

### Task 6: Daemon entry point + systemd service

**Files:**
- Create: `ansible-watcher/daemon.py`
- Create: `ansible-watcher/ansible-watcher.service`

**Interfaces:**
- Consumes: `load_config` from `config.py`; `PlaybookHandler` from `handler.py`; `auto_commit` from `git_ops.py`
- Produces: None (entry point)

---

- [ ] **Step 1: Implement daemon.py**

`ansible-watcher/daemon.py`:
```python
#!/usr/bin/env python3
import os
import sys
import time
import logging
from functools import partial
from watchdog.observers import Observer
from config import load_config
from handler import PlaybookHandler
from git_ops import auto_commit

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
logger = logging.getLogger(__name__)

def main():
    config_path = sys.argv[1] if len(sys.argv) > 1 else "config.toml"
    config = load_config(config_path)

    if not os.path.isdir(config.watch_path):
        logger.error("watch_path %r does not exist. Exiting.", config.watch_path)
        sys.exit(1)

    commit_fn = partial(auto_commit, config.watch_path, config.branch)
    handler = PlaybookHandler(config, commit_fn)
    observer = Observer()
    observer.schedule(handler, config.watch_path, recursive=True)
    observer.start()
    logger.info(
        "Watching %s for %s (debounce: %ds, branch: %s)",
        config.watch_path,
        ", ".join(config.watch_extensions),
        config.debounce_seconds,
        config.branch,
    )

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        logger.info("Shutting down.")
        observer.stop()
    observer.join()

if __name__ == "__main__":
    main()
```

- [ ] **Step 2: Create the systemd unit**

`ansible-watcher/ansible-watcher.service`:
```ini
[Unit]
Description=Ansible Playbook Auto-Commit Watcher
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 /opt/ansible-watcher/daemon.py /opt/ansible-watcher/config.toml
WorkingDirectory=/opt/ansible-watcher
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 3: Test the daemon manually**

```bash
cd ansible-watcher
python3 daemon.py config.toml
```

Expected output:
```
2026-06-26 14:32:00 INFO Watching /home/kf4bzt/homelab/ansible for .yml, .yaml, .cfg, .ini, .j2 (debounce: 30s, branch: main)
```

Open a second terminal, edit a playbook file, save it. Wait 30 seconds (or set `debounce_seconds = 5` in config.toml for testing). Expected log line:
```
2026-06-26 14:32:35 INFO ...
```

Verify the commit appears in Forgejo.

Press `Ctrl+C` to stop.

- [ ] **Step 4: Install as a systemd service**

```bash
sudo cp /home/kf4bzt/homelab/ansible-watcher/ /opt/ansible-watcher/ -r
sudo chmod 600 /opt/ansible-watcher/config.toml
sudo cp /opt/ansible-watcher/ansible-watcher.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable ansible-watcher
sudo systemctl start ansible-watcher
```

Verify it's running:
```bash
sudo systemctl status ansible-watcher
journalctl -u ansible-watcher -f
```

Expected: service is `active (running)`, log shows the watching message.

- [ ] **Step 5: Commit**

```bash
git add ansible-watcher/daemon.py ansible-watcher/ansible-watcher.service
git commit -m "feat: add daemon entry point and systemd service"
```

---

## Self-Review

**Spec coverage check:**

| Spec requirement | Task |
|---|---|
| Real-time filesystem events (inotify/watchdog) | Task 4 — `PlaybookHandler` uses `watchdog` |
| Debounce: wait for quiet period before committing | Task 4 — 30s timer reset on each event |
| Commit message: filenames + timestamp | Task 3 — `build_commit_message()` |
| Push fails: log and retry on next change | Task 3 — `auto_commit()` catches `CalledProcessError` |
| Git conflict (remote diverged): warn and skip | Task 3 — push failure is caught and logged; no force |
| Forgejo repo creation via API | Task 2 — `create_repo()` |
| Bootstrap: git init, .gitignore, initial commit/push | Task 5 — `setup.py` |
| Existing remote with different URL: warn and exit | Task 3 — `set_remote()` raises `RuntimeError` |
| systemd service | Task 6 |
| `config.toml` `chmod 600` | Task 5 Step 2, Task 6 Step 4 |
| Watch extensions configurable | Task 1 — in `Config.watch_extensions` |

All requirements covered. No gaps found.

**Placeholder scan:** No TBD, TODO, or "implement later" present. All steps include complete code.

**Type consistency:** `Config` dataclass fields used consistently across all modules. `auto_commit(path: str, branch: str)` signature matches `partial(auto_commit, config.watch_path, config.branch)` in `daemon.py`. `build_commit_message(filenames: list[str], timestamp: str | None)` matches call site in `git_ops.py`.
