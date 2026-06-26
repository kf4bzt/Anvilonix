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
    git_init(watch_path, config.commit_name, config.commit_email)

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
