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
