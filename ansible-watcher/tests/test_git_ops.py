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
