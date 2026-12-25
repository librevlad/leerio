"""What lets a device tell a deletion from a record this server never had, and a new value from one of an old copy."""

import sqlite3

from server import db

from .conftest import TEST_USER
from .test_records import OTHER, act_as, client  # noqa: F401

ME = TEST_USER["user_id"]


def changes(client):  # noqa: F811
    return client.get("/api/user/changes").json()["changes"]


def test_each_record_says_when_it_was_changed_and_deleted(client):  # noqa: F811
    writes = {
        "notes": ("/api/books/1/notes", {"text": "Нотатка"}, {"text": ""}),
        "tags": ("/api/books/1/tags", {"tags": ["зима"]}, {"tags": []}),
        "ratings": ("/api/user/rating/1", {"rating": 5}, {"rating": 0}),
        "statuses": ("/api/user/book-status/1", {"status": "reading"}, None),
    }
    for kind, (path, value, empty) in writes.items():
        updated = client.put(path, json=value).json()["updated"]
        assert changes(client)[kind] == {"1": {"updated": updated, "deleted": False, "history": [], "trimmed": False}}
        client.put(path, json=empty) if empty else client.delete(path)
        change = changes(client)[kind]["1"]
        assert change["deleted"] and change["updated"] >= updated and change["history"] == [updated]
    client.put("/api/books/1/progress", json={"pct": 30})
    client.put("/api/books/1/playback", json={"track_index": 0, "position": 5})
    client.put("/api/user/settings", json={"yearly_goal": 50})
    assert {"progress", "places", "settings"} <= changes(client).keys()
    act_as(client, OTHER)
    assert changes(client) == {"places": {}}


def test_the_times_of_the_last_writes_are_kept(client):  # noqa: F811
    times = [client.put("/api/books/1/notes", json={"text": f"Нотатка {i}"}).json()["updated"] for i in range(30)]
    change = changes(client)["notes"]["1"]
    assert [*change["history"], change["updated"]] == times[-len(change["history"]) - 1 :]
    assert 10 <= len(change["history"]) < 29 and change["trimmed"]
    client.put("/api/books/1/progress", json={"pct": 30})
    assert "history" not in changes(client)["progress"]["1"]


def test_an_entry_sent_twice_is_one_and_keeps_its_name(client):  # noqa: F811
    for path, kind, body in (
        ("/api/quotes", "quotes", {"text": "Рядок", "book": "Книга 1"}),
        ("/api/collections", "collections", {"name": "Дорога", "books": [1]}),
        ("/api/user/bookmarks/1", "bookmarks", {"track": 0, "time": 5}),
    ):
        first, second = (client.post(path, json={**body, "uid": "from-phone"}).json() for _ in range(2))
        assert first["id"] == second["id"] and first["uid"] == "from-phone"
        assert first["updated"] == changes(client)[kind]["from-phone"]["updated"]
        assert changes(client)[kind]["from-phone"]["deleted"] is False
        client.delete(f"{path.removesuffix('/1')}/{first['id']}")
        assert changes(client)[kind]["from-phone"]["deleted"] is True
        # A phone of an earlier version knows the deleted one by its number
        assert client.post(path, json=body).json()["id"] > first["id"]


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


def test_a_write_to_what_is_gone_leaves_the_database_open_for_others(client):  # noqa: F811
    for path, body in (
        ("/api/collections/999", {"name": "Ніщо", "books": []}),
        ("/api/quotes/999", {"text": "Ніщо"}),
        ("/api/user/bookmarks/999", {"note": "Ніщо"}),
    ):
        assert client.put(path, json=body).status_code == 404
        other = sqlite3.connect(db.DB_PATH, timeout=0)
        other.execute("BEGIN IMMEDIATE")
        other.close()


def test_a_collection_takes_no_personal_book_of_another(client):  # noqa: F811
    conn = db._get_conn()
    conn.execute("UPDATE books SET owner_user_id = 'someone-else' WHERE id = 2")
    conn.commit()
    assert client.post("/api/collections", json={"name": "Дорога", "books": [1, 2]}).json()["books"] == [1]


def test_a_book_this_server_does_not_have_is_no_change(client):  # noqa: F811
    path = f"/api/collections/{client.post('/api/collections', json={'name': 'Дорога', 'books': [1]}).json()['id']}"
    before = changes(client)["collections"]
    assert client.put(path, json={"name": "Дорога", "books": [1, 999]}).json()["books"] == [1]
    assert changes(client)["collections"] == before
    client.put(path, json={"name": "Зима", "books": [1, 999]})
    assert changes(client)["collections"] != before


def test_settings_chosen_earlier_are_told_from_the_usual_ones(client):  # noqa: F811
    client.get("/api/user/settings")
    db.init_db()
    assert "settings" not in changes(client)
    client.put("/api/user/settings", json={"yearly_goal": 50})
    conn = db._get_conn()
    conn.execute("DELETE FROM user_changes")
    conn.commit()
    db.init_db()
    assert not changes(client)["settings"][""]["deleted"]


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
    assert client.get("/api/auth/accounts/gone").json() == {"exists": False}
