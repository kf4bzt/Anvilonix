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
        try:
            if event.is_directory:
                return
        except AttributeError:
            pass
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
