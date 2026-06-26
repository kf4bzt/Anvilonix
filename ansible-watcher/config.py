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
    commit_name: str = "ansible-watcher"
    commit_email: str = "ansible-watcher@localhost"

def load_config(path: str) -> Config:
    with open(path, "rb") as f:
        data = tomllib.load(f)
    try:
        return Config(
            forgejo_url=data["forgejo"]["url"],
            forgejo_token=data["forgejo"]["token"],
            forgejo_user=data["forgejo"]["user"],
            repo=data["forgejo"]["repo"],
            watch_path=data["watcher"]["watch_path"],
            debounce_seconds=data["watcher"]["debounce_seconds"],
            branch=data["watcher"]["branch"],
            watch_extensions=data["watcher"]["watch_extensions"],
            commit_name=data["watcher"].get("commit_name", "ansible-watcher"),
            commit_email=data["watcher"].get("commit_email", "ansible-watcher@localhost"),
        )
    except KeyError as e:
        raise KeyError(f"Missing required config key: {e}") from e
