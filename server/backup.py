"""Create a verified SQLite snapshot without stopping a WAL-mode Leerio instance."""

import argparse
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from .db import DB_PATH


def verify_snapshot(path: Path) -> None:
    if not path.is_file():
        raise FileNotFoundError(path)
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").fetchone():
            raise ValueError("Not a Leerio snapshot")


def snapshot(source: Path, destination: Path) -> None:
    """Keep the original untouched and publish only a verified, complete, new file."""
    if not source.is_file():
        raise FileNotFoundError(source)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".leerio-snapshot-", suffix=".sqlite", dir=destination.parent)
    os.close(fd)
    temporary = Path(name)
    try:
        with (
            closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True, timeout=30)) as src,
            closing(sqlite3.connect(temporary)) as dst,
        ):
            src.backup(dst, pages=256, sleep=0.1)
            dst.execute("PRAGMA journal_mode=DELETE")
        verify_snapshot(temporary)
        with temporary.open("r+b") as file:
            os.fsync(file.fileno())
        # An atomic, no-overwrite publication, on the same filesystem.
        os.link(temporary, destination)
        if os.name != "nt":
            dir_fd = os.open(destination.parent, os.O_RDONLY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    create = sub.add_parser("snapshot")
    create.add_argument("destination", type=Path)
    create.add_argument("--source", type=Path, default=DB_PATH)
    check = sub.add_parser("verify")
    check.add_argument("snapshot", type=Path)
    args = parser.parse_args()
    if args.action == "snapshot":
        snapshot(args.source, args.destination)
    else:
        verify_snapshot(args.snapshot)
    print("Verified SQLite snapshot")


if __name__ == "__main__":
    main()
