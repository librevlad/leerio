"""What lets a device tell a deletion from a record this server never had, and a new value from one of an old copy."""

import shutil
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest

from server import db, records

from .conftest import TEST_USER
from .test_records import OTHER, act_as, client, device  # noqa: F401


def record(device, kind, key):  # noqa: F811
    return device.read().seen["records"][kind][str(key)]


def test_each_record_says_when_it_was_changed_and_deleted(client, device):  # noqa: F811
    first = device.save("notes", 1, "Нотатка")["rev"]
    row = record(device, "notes", 1)
    assert (row["rev"], row["value"], row["deleted"], row["history"]) == (first, "Нотатка", False, [])
    second = device.save("notes", 1, None)["rev"]
    row = record(device, "notes", 1)
    assert (row["rev"], row["deleted"], row["history"], "value" in row) == (second, True, [first], False)
    client.put("/api/books/1/playback", json={"track_index": 0, "position": 5})
    client.put("/api/user/settings", json={"yearly_goal": 50})
    assert device.read().seen["places"]["1"] and record(device, "settings", "")["value"]["yearly_goal"] == 50
    act_as(client, OTHER)
    seen = device.read().seen
    assert not any(seen["records"].values()) and not seen["places"]


def test_a_device_knows_its_own_write(device):  # noqa: F811
    assert device.write("notes", 1, "Нотатка", mark="ab" * 8)["rev"].endswith("~" + "ab" * 8)


def test_the_last_versions_are_kept(device):  # noqa: F811
    versions = [device.save("notes", 1, f"Нотатка {i}")["rev"] for i in range(30)]
    row = record(device, "notes", 1)
    assert [*row["history"], row["rev"]] == versions[-len(row["history"]) - 1 :]
    assert 10 <= len(row["history"]) < 29 and row["trimmed"]


def test_versions_differ_when_the_clock_goes_back_together_with_a_copy(client, device, tmp_path, monkeypatch):  # noqa: F811
    device.save("notes", 1, "Ранок")
    db._get_conn().execute("PRAGMA wal_checkpoint(TRUNCATE)")
    shutil.copy(db.DB_PATH, tmp_path / "copy.db")
    monkeypatch.setattr(db, "now", lambda conn: "2020-01-01 00:00:00.000")
    day = device.save("notes", 1, "День")["rev"]
    db._local.conn = None
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "copy.db")
    evening = device.save("notes", 1, "Вечір")["rev"]
    assert day.split("~")[0] == evening.split("~")[0] and day != evening
    assert day not in record(device, "notes", 1)["history"]


def test_a_copy_is_the_same_server_and_a_new_database_is_another(client, device, tmp_path, monkeypatch):  # noqa: F811
    here = device.seen["server"]
    db.init_db()
    assert device.read().seen["server"] == here
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "new.db")
    db.init_db()
    assert device.read().seen["server"] != here


def test_names_given_to_old_entries_are_the_same_in_every_copy(tmp_path, monkeypatch):
    names = []
    for copy in ("today.db", "brought-back.db"):
        path = tmp_path / copy
        conn = sqlite3.connect(path)
        conn.execute(
            "CREATE TABLE user_quotes (id INTEGER PRIMARY KEY, user_id TEXT, text TEXT, author TEXT, book TEXT, ts TEXT)"
        )
        conn.execute("INSERT INTO user_quotes VALUES (7, 'anna', 'Рядок', '', '', '2026-01-01 10:00:00')")
        conn.commit()
        conn.close()
        monkeypatch.setattr(db, "DB_PATH", path)
        db.init_db()
        names.append(sqlite3.connect(path).execute("SELECT uid FROM user_quotes").fetchone()[0])
    assert names[0] and names[0] == names[1]


def test_settings_chosen_earlier_are_told_from_the_usual_ones(client, device):  # noqa: F811
    client.get("/api/user/settings")
    db.init_db()
    assert not device.read().seen["records"]["settings"]
    client.put("/api/user/settings", json={"yearly_goal": 50})
    conn = db._get_conn()
    conn.execute("DELETE FROM user_changes")
    conn.commit()
    db.init_db()
    assert record(device, "settings", "")["value"]["yearly_goal"] == 50


def test_no_goal_and_no_label_are_values_too(client, device):  # noqa: F811
    client.put("/api/user/settings", json={"yearly_goal": 0})
    client.put("/api/user/settings", json={"playback_speed": 1.5})
    assert record(device, "settings", "")["value"] == {"yearly_goal": 0, "playback_speed": 1.5}
    mark = {"book_id": 1, "track": 0, "time": 5, "note": "Думка"}
    device.save("bookmarks", "a" * 32, mark)
    device.save("bookmarks", "a" * 32, mark | {"note": ""})
    assert [row["note"] for row in device.of("bookmarks").values()] == [""]


def test_a_personal_book_shows_nothing_to_others(client):  # noqa: F811
    from server.auth import get_optional_user

    conn = db._get_conn()
    conn.execute("UPDATE books SET owner_user_id = 'someone-else', title = 'Особиста' WHERE id = 2")
    conn.execute("INSERT INTO tracks (book_id, idx, filename, s3_key) VALUES (2, 0, 'Розділ.mp3', 'a/b')")
    conn.commit()
    paths = [
        path.format(book_id=2, track_index=0)
        for path, methods in client.app.openapi()["paths"].items()
        if path.startswith("/api/books/{book_id}") and "get" in methods
    ]
    assert "/api/books/2/tracks" in paths
    for viewer in (None, TEST_USER):
        client.app.dependency_overrides[get_optional_user] = lambda viewer=viewer: viewer
        for path in paths:
            answer = client.get(path)
            assert answer.status_code == 404 or "Особиста" not in answer.text and "Розділ" not in answer.text, path
    client.app.dependency_overrides[get_optional_user] = lambda: OTHER
    assert client.get("/api/books/2/tracks").json()["tracks"][0]["filename"] == "Розділ.mp3"


def test_an_account_of_a_former_server_is_not_known(client):  # noqa: F811
    assert client.get("/api/auth/accounts/gone").json() == {"exists": False, "deleted": False}


def test_records_of_an_earlier_version_have_no_version(client, device):  # noqa: F811
    conn = db._get_conn()
    conn.execute("INSERT INTO user_notes (user_id, book_id, note) VALUES (?, 1, 'Раніше')", (TEST_USER["user_id"],))
    conn.commit()
    row = record(device, "notes", 1)
    assert row["value"] == "Раніше" and "rev" not in row
    assert "rev" in device.write("notes", 1, "Тепер")


def test_the_phone_may_read_the_refusal(client):  # noqa: F811
    answer = client.get("/api/auth/me", headers={"X-Leerio-App": "", "Origin": "https://localhost"})
    assert answer.headers["access-control-allow-origin"] == "https://localhost"


def test_a_failed_request_leaves_nothing_open_to_the_next(client):  # noqa: F811
    """Requests of one thread share a connection: a transaction left open refused the records and kept the lock."""
    add = f"INSERT INTO user_settings (user_id) VALUES ('{TEST_USER['user_id']}')"
    conn = db._get_conn()
    conn.execute(add)
    conn.commit()
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(add)
    assert not conn.in_transaction
    conn.execute("UPDATE users SET name = name")  # broken off before its commit
    assert conn.in_transaction
    records.read(TEST_USER["user_id"])
    assert not conn.in_transaction


def test_several_processes_may_start_at_once_on_an_old_database(tmp_data_dir):
    db.init_db()
    conn = db._get_conn()
    for table, column in (("books", "owner_user_id"), ("users", "passwords"), ("user_changes", "rev")):
        conn.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
    conn.commit()
    with ThreadPoolExecutor(8) as pool:
        for start in [pool.submit(db.init_db) for _ in range(8)]:
            start.result()
