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
