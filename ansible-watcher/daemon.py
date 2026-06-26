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
            if not observer.is_alive():
                logger.error("Observer thread died unexpectedly. Exiting.")
                sys.exit(1)
            time.sleep(1)
    except KeyboardInterrupt:
        logger.info("Shutting down.")
    finally:
        observer.stop()
    observer.join()

if __name__ == "__main__":
    main()
