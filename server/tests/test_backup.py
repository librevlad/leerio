import sqlite3
from contextlib import closing

import pytest

from server.backup import snapshot, verify_snapshot


def test_snapshot_includes_committed_wal_and_never_overwrites(tmp_path):
    source = tmp_path / "live.sqlite"
    output = tmp_path / "backups" / "copy.sqlite"
    with closing(sqlite3.connect(source)) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("CREATE TABLE users (user_id TEXT)")
        writer.execute("INSERT INTO users VALUES ('one')")
        writer.commit()
        snapshot(source, output)
        writer.execute("INSERT INTO users VALUES ('two')")
        writer.commit()
        with pytest.raises(FileExistsError):
            snapshot(source, output)
        verify_snapshot(output)
        with closing(sqlite3.connect(output)) as saved:
            assert saved.execute("SELECT user_id FROM users").fetchall() == [("one",)]
        assert writer.execute("SELECT COUNT(*) FROM users").fetchone() == (2,)


def test_invalid_snapshot_is_not_published(tmp_path):
    source = tmp_path / "unrelated.sqlite"
    with closing(sqlite3.connect(source)) as conn:
        conn.execute("CREATE TABLE unrelated (value TEXT)")
    output = tmp_path / "copy.sqlite"
    with pytest.raises(ValueError):
        snapshot(source, output)
    assert not output.exists()
    assert not list(tmp_path.glob(".leerio-snapshot-*"))
