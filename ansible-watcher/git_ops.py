import os
import subprocess
from datetime import datetime
from urllib.parse import urlparse, urlunparse


def _redact_url(url: str) -> str:
    parsed = urlparse(url)
    redacted = parsed._replace(netloc=parsed.hostname if parsed.hostname else parsed.netloc)
    return urlunparse(redacted)

GITIGNORE_CONTENT = "*.vault\nvault_pass*\n*.key\n*.pem\n.retry\n"


def _run(args: list[str], cwd: str) -> str:
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, check=True)
    return result.stdout.strip()


def git_init(path: str, commit_name: str = "ansible-watcher", commit_email: str = "ansible-watcher@localhost") -> None:
    subprocess.run(["git", "init", path], capture_output=True, text=True, check=True)
    _run(["git", "config", "user.name", commit_name], path)
    _run(["git", "config", "user.email", commit_email], path)


def create_gitignore(path: str) -> None:
    with open(os.path.join(path, ".gitignore"), "w") as f:
        f.write(GITIGNORE_CONTENT)


def build_remote_url(base_url: str, user: str, token: str, repo: str) -> str:
    scheme = "https" if base_url.startswith("https") else "http"
    base_url = base_url.rstrip("/")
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
            f"Remote 'origin' already set to {_redact_url(existing)!r}. "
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
