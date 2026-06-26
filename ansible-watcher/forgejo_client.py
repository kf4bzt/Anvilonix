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
