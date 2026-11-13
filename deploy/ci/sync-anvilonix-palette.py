#!/usr/bin/env python3
"""Distribute or verify palette assets for independently built Anvilonix apps."""
import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APPS = (
    "incus-control", "anvilonix-backups", "anvilonix-dashboard",
    "anvilonix-deploy", "anvilonix-monitoring", "anvilonix-site",
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if app copies differ")
    args = parser.parse_args()
    palette = (ROOT / "design-system/anvilonix-palette.css").read_bytes()
    stale = []
    for app in APPS:
        target = ROOT / app / "public/anvilonix-palette.css"
        if args.check:
            if not target.is_file() or target.read_bytes() != palette:
                stale.append(app)
        else:
            target.write_bytes(palette)
    if stale:
        parser.exit(1, "Stale palette copies: " + ", ".join(stale) + "\nRun python3 deploy/ci/sync-anvilonix-palette.py\n")
    print(f"{'Verified' if args.check else 'Updated'} palette assets for {len(APPS)} apps.")


if __name__ == "__main__":
    main()
