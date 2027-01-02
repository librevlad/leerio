"""What a listener writes about books: every record can be added, changed and deleted, and only by its owner."""

from concurrent.futures import ThreadPoolExecutor

import pytest

from server import db
from server.auth import get_current_user

from .conftest import TEST_USER
from .device import Device

OTHER = {**TEST_USER, "user_id": "someone-else", "email": "other@example.com"}


@pytest.fixture()
def client(api_client):
    conn = db._get_conn()
    for i in (1, 2):
        conn.execute(
            "INSERT INTO books (id, slug, title, author, folder, s3_prefix) VALUES (?, ?, ?, '', ?, '')",
            (i, f"b{i}", f"Книга {i}", f"b{i}"),
        )
    conn.commit()
    return api_client


def act_as(client, user):
    client.app.dependency_overrides[get_current_user] = lambda: user


MARK = {"book_id": 1, "track": 0, "time": 5.0, "note": "Тут", "ts": "2026-12-25", "filename": None}
QUOTE = {"text": "Рядок", "book": "Книга 1", "author": "", "book_id": 1, "ts": "2026-12-25"}
COLLECTION = {"name": "Дорога", "description": "", "books": [2, 1], "ts": "2026-12-25"}
RECORDS = [
    ("statuses", "1", "reading", "paused"),
    ("notes", "1", "Нотатка", "Нотатка й ще"),
    ("tags", "1", ["зима"], ["зима", "дорога"]),
    ("ratings", "1", 4, 5),
    ("progress", "1", 30, 60),
    ("bookmarks", "from-phone", MARK, {**MARK, "note": "Там"}),
    ("quotes", "from-phone", QUOTE, {**QUOTE, "text": "Виправлено"}),
    ("collections", "from-phone", COLLECTION, {**COLLECTION, "name": "Вечір", "books": [1]}),
]
each_kind = pytest.mark.parametrize(("kind", "key", "value", "next_value"), RECORDS, ids=[r[0] for r in RECORDS])


@pytest.fixture()
def device(client):
    return Device(client).read()


@each_kind
def test_a_record_is_added_changed_and_deleted_by_its_owner_only(client, device, kind, key, value, next_value):
    device.save(kind, key, value)
    device.save(kind, key, next_value)
    assert device.of(kind) == {key: next_value}
    act_as(client, OTHER)
    assert device.of(kind) == {}
    device.save(kind, key, None)
    act_as(client, TEST_USER)
    assert device.of(kind) == {key: next_value}
    device.save(kind, key, None)
    assert device.of(kind) == {}


@each_kind
def test_a_device_does_not_write_over_what_it_has_not_seen(client, device, kind, key, value, next_value):
    phone, tablet = Device(client).read(), Device(client).read()
    assert "rev" in phone.write(kind, key, value)
    assert tablet.write(kind, key, next_value) == {"conflict": True}
    tablet.read()
    device.save(kind, key, None)
    assert tablet.write(kind, key, next_value) == {"conflict": True}
    assert "rev" in tablet.read().write(kind, key, next_value)
    assert phone.write(kind, key, None) == {"conflict": True}
    assert device.of(kind) == {key: next_value}


@each_kind
def test_of_many_writes_at_once_one_is_taken(client, kind, key, value, next_value):
    devices = [Device(client).read() for _ in range(8)]
    with ThreadPoolExecutor(len(devices)) as pool:
        answers = list(pool.map(lambda device: device.write(kind, key, value), devices))
    assert sum("rev" in answer for answer in answers) == 1
    assert answers.count({"conflict": True}) == len(devices) - 1


def test_nothing_is_lost_when_devices_add_to_one_record_at_once(client):
    """Each reads, adds its own and tries again when another one was first."""

    def add(tag):
        device = Device(client)
        while "rev" not in device.read().write("tags", 1, [*device.of("tags").get("1", []), tag]):
            pass

    tags = [f"тег {i}" for i in range(12)]
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(add, tags))
    assert sorted(Device(client).of("tags")["1"]) == sorted(tags)


def test_a_batch_is_written_record_by_record(client, device):
    device.save("notes", 1, "Раніше")
    server = device.seen["server"]
    writes = [
        {"kind": "notes", "key": "1", "expected": None, "mark": "0" * 8, "value": "Не бачу попередньої"},
        {"kind": "notes", "key": "99", "expected": None, "mark": "0" * 8, "value": "Книги немає"},
        {"kind": "notes", "key": "2", "expected": None, "mark": "0" * 8, "value": "Нова"},
    ]
    answer = client.post("/api/user/records", json={"server": server, "writes": writes}).json()
    assert answer[:2] == [{"conflict": True}, {"refused": True}] and answer[2]["value"] == "Нова"
    assert device.of("notes") == {"1": "Раніше", "2": "Нова"}


def test_what_was_read_from_another_server_is_not_written_here(client):
    write = {"kind": "notes", "key": "1", "expected": None, "mark": "0" * 8, "value": "Нотатка"}
    assert client.post("/api/user/records", json={"server": "another", "writes": [write]}).status_code == 409


@pytest.mark.parametrize(
    ("kind", "key", "value"),
    [
        ("quotes", "q", {**QUOTE, "text": ""}),
        ("statuses", 1, "invalid"),
        ("ratings", 1, 6),
        ("notes", 99, "Книгу видалено"),
        ("bookmarks", "b", {**MARK, "book_id": 99}),
        ("settings", "", {}),
    ],
)
def test_what_cannot_be_here_is_refused(device, kind, key, value):
    assert device.write(kind, key or "x", value) == {"refused": True}


def test_a_collection_keeps_the_books_that_are_here(client, device):
    conn = db._get_conn()
    conn.execute("UPDATE books SET owner_user_id = 'someone-else' WHERE id = 2")
    conn.commit()
    # 99 was deleted from the catalog while the phone was offline
    kept = device.save("collections", "c", {**COLLECTION, "books": [2, 99, 1]})["value"]
    assert kept["books"] == [1]
    assert device.of("collections")["c"] == kept
    again = device.read().write("collections", "c", {**COLLECTION, "books": [2, 99, 1]})
    assert again["rev"] == device.seen["records"]["collections"]["c"]["rev"]


def test_a_rating_lives_in_the_history(client, device):
    db.add_user_history(TEST_USER["user_id"], "done", 2, "Книга 2", rating=3)
    device.save("ratings", 1, 5)
    assert device.of("ratings") == {"1": 5, "2": 3}
    device.save("ratings", 2, None)
    assert device.of("ratings") == {"1": 5}


def test_a_book_no_longer_finished_shows_how_far_it_was_listened_to(client, device):
    conn = db._get_conn()
    for idx in range(4):
        conn.execute(
            "INSERT INTO tracks (book_id, idx, filename, s3_key, duration) VALUES (1, ?, ?, '', 100)",
            (idx, f"{idx}.mp3"),
        )
    conn.commit()
    client.put("/api/books/1/playback", json={"track_index": 1, "position": 60})
    device.save("statuses", 1, "done")
    assert device.of("progress") == {"1": 100}
    device.save("statuses", 1, None)
    assert device.of("progress") == {"1": 40}
    device.save("statuses", 2, "done")
    device.save("statuses", 2, "want_to_read")
    assert device.of("progress") == {"1": 40}


def test_history(client, device, monkeypatch):
    user_id = TEST_USER["user_id"]
    for title in ("Перша", "Друга"):
        db.add_user_history(user_id, "listen", 1, title)
    device.save("ratings", 1, 4)
    listened = [e for e in client.get("/api/history").json() if e["action"] == "listen"]
    act_as(client, OTHER)
    client.delete(f"/api/history/{listened[0]['id']}")
    client.delete("/api/history")
    act_as(client, TEST_USER)
    assert len(client.get("/api/history").json()) == 3
    client.delete(f"/api/history/{listened[0]['id']}")
    assert len(client.get("/api/history").json()) == 2

    act_as(client, OTHER)
    assert client.put(f"/api/history/{listened[0]['id']}/restore").status_code == 404
    act_as(client, TEST_USER)
    assert client.put(f"/api/history/{listened[0]['id']}/restore").json() == {"ok": True}
    assert [e for e in client.get("/api/history").json() if e["action"] == "listen"] == listened
    client.delete(f"/api/history/{listened[0]['id']}")
    monkeypatch.setattr(db, "HISTORY_UNDO", -1)
    client.delete(f"/api/history/{listened[1]['id']}")
    assert client.put(f"/api/history/{listened[0]['id']}/restore").status_code == 404
    assert client.put(f"/api/history/{listened[1]['id']}/restore").json() == {"ok": True}

    assert client.get("/api/history/actions").json() == ["listen", "rated"]
    client.delete("/api/history")
    assert client.get("/api/history").json() == []
    assert client.get("/api/history/actions").json() == []
    # The book keeps its stars
    assert device.of("ratings") == {"1": 4}


@pytest.fixture()
def account(client):
    db.register_user("listener@example.com", "Старе", "old-password")
    db.activate_user("listener@example.com")
    user = db.get_user_by_email("listener@example.com")
    act_as(client, user)
    return user


def test_name(client, account):
    assert client.put("/api/auth/me", json={"name": "  "}).status_code == 400
    assert client.put("/api/auth/me", json={"name": " Нове "}).json() == {"name": "Нове"}
    # Signing in with Google does not take it back
    assert db.create_or_update_user(account["email"], "Google Name", "")["name"] == "Нове"


def test_password(client, account):
    change = {"current": "wrong-password", "password": "new-password"}
    assert client.put("/api/auth/password", json=change).status_code == 400
    assert client.put("/api/auth/password", json={**change, "current": "old-password"}).status_code == 200
    assert db.check_password(account["user_id"], "new-password")


@pytest.fixture()
def mailbox(client, account, monkeypatch):
    """Codes and notices by address, and no limit left over from another test."""
    from server import api

    api.limiter.reset()
    mail = {}

    async def code(to, code):
        mail[to] = code
        return True

    async def changed(to):
        mail[to] = "changed"
        return True

    monkeypatch.setattr(api, "send_email_change_code", code)
    monkeypatch.setattr(api, "send_email_changed", changed)
    return mail


NEW_EMAIL = {"email": " New@example.com ", "password": "old-password"}


def test_email_is_changed_by_a_code_to_the_new_address(client, account, mailbox):
    assert client.post("/api/auth/email/code", json=NEW_EMAIL).status_code == 200
    assert list(mailbox) == ["new@example.com"]
    body = {"email": NEW_EMAIL["email"], "code": mailbox["new@example.com"]}
    assert client.post("/api/auth/email/confirm", json=body).json() == {"email": "new@example.com"}
    assert db.verify_user_password("new@example.com", "old-password")["user_id"] == account["user_id"]
    assert mailbox[account["email"]] == "changed"


@pytest.mark.parametrize(
    ("change", "status"),
    [({"password": "wrong-password"}, 400), ({"email": "taken@example.com"}, 409), ({"email": "no-at-sign"}, 422)],
)
def test_email_change_is_refused(client, account, mailbox, change, status):
    db.register_user("taken@example.com", "Інша", "password-3")
    assert client.post("/api/auth/email/code", json={**NEW_EMAIL, **change}).status_code == status
    assert mailbox == {}


def test_email_stays_after_a_wrong_code_or_one_of_another_account(client, account, mailbox):
    client.post("/api/auth/email/code", json=NEW_EMAIL)
    code = mailbox["new@example.com"]

    def confirm(code):
        return client.post("/api/auth/email/confirm", json={"email": "new@example.com", "code": code})

    assert confirm("000000").status_code == 400
    act_as(client, OTHER)
    assert confirm(code).status_code == 400
    assert db.get_user_by_id(account["user_id"])["email"] == account["email"]


def test_email_taken_while_the_code_was_on_its_way(client, account, mailbox):
    client.post("/api/auth/email/code", json=NEW_EMAIL)
    db.register_user("new@example.com", "Інша", "password-3")
    body = {"email": "new@example.com", "code": mailbox["new@example.com"]}
    assert client.post("/api/auth/email/confirm", json=body).status_code == 409


def test_email_change_needs_a_working_mail(client, account):
    from server import api

    api.limiter.reset()
    assert client.post("/api/auth/email/code", json=NEW_EMAIL).status_code == 503


def test_database_of_an_earlier_version(client):
    conn = db._get_conn()
    conn.execute("ALTER TABLE user_quotes DROP COLUMN book_id")
    conn.execute("ALTER TABLE user_history DROP COLUMN hidden")
    conn.execute("ALTER TABLE user_collections DROP COLUMN updated")
    conn.commit()
    db.init_db()
    device = Device(client)
    device.save("quotes", "q", QUOTE)
    device.save("collections", "c", COLLECTION)
    assert client.get("/api/history").status_code == 200


def test_reset_password_signs_in(anon_client):
    db.register_user("listener@example.com", "Імʼя", "old-password")
    db.activate_user("listener@example.com")
    code = db.create_verification_code("listener@example.com", "password_reset")
    body = {"email": "listener@example.com", "code": code, "password": "new-password"}
    answer = anon_client.post("/api/auth/reset-password", json=body).json()
    assert answer["email"] == "listener@example.com" and answer["user_id"]


def test_a_new_password_signs_the_other_devices_out(anon_client):
    from server.auth import COOKIE_NAME, create_jwt

    db.register_user("listener@example.com", "Імʼя", "old-password")
    db.activate_user("listener@example.com")
    user_id = db.get_user_by_email("listener@example.com")["user_id"]
    other = {"Cookie": f"{COOKIE_NAME}={create_jwt(user_id)}"}
    this = {"Cookie": f"{COOKIE_NAME}={create_jwt(user_id)}"}
    assert anon_client.get("/api/auth/me", headers=other).status_code == 200
    change = {"current": "old-password", "password": "new-password"}
    answer = anon_client.put("/api/auth/password", json=change, headers=this)
    this = {"Cookie": f"{COOKIE_NAME}={answer.cookies[COOKIE_NAME]}"}
    anon_client.cookies.clear()
    assert anon_client.get("/api/auth/me", headers=this).status_code == 200
    assert anon_client.get("/api/auth/me", headers=other).status_code == 401


def test_reset_code_is_checked_before_a_new_password(anon_client):
    from server import api

    api.limiter.reset()
    email = "listener@example.com"
    db.register_user(email, "Імʼя", "old-password")
    db.activate_user(email)
    code = db.create_verification_code(email, "password_reset")
    check = "/api/auth/reset-password/check"
    assert anon_client.post(check, json={"email": email, "code": "000000"}).status_code == 400
    assert anon_client.post(check, json={"email": email, "code": code}).status_code == 200
    body = {"email": email, "code": code, "password": "new-password"}
    assert anon_client.post("/api/auth/reset-password", json=body).status_code == 200


def test_checking_a_code_costs_the_same_attempts(anon_client):
    email = "listener@example.com"
    code = db.create_verification_code(email, "password_reset")
    for _ in range(5):
        assert not db.verify_code(email, "000000", "password_reset", use_up=False)
    assert not db.verify_code(email, code, "password_reset", use_up=False)
    assert not db.verify_code(email, code, "password_reset")


def test_a_window_without_an_account_is_a_guest_whatever_the_cookie(anon_client):
    from server.auth import COOKIE_NAME, create_jwt

    db.register_user("listener@example.com", "Імʼя", "old-password")
    db.activate_user("listener@example.com")
    user_id = db.get_user_by_email("listener@example.com")["user_id"]
    anon_client.cookies.set(COOKIE_NAME, create_jwt(user_id))
    asked = {who: anon_client.get("/api/auth/me", headers=h).status_code for who, h in {
        "unnamed": {}, "own": {"X-Leerio-Account": user_id},
        "guest": {"X-Leerio-Account": "guest"}, "other": {"X-Leerio-Account": "someone"},
    }.items()}  # fmt: skip
    assert asked == {"unnamed": 200, "own": 200, "guest": 401, "other": 409}


def test_only_covers_for_everyone_may_be_kept_by_the_browser(client):
    db._get_conn().execute("UPDATE books SET owner_user_id = ? WHERE id = 2", (TEST_USER["user_id"],))
    db._get_conn().commit()
    from server.auth import get_optional_user

    client.app.dependency_overrides[get_optional_user] = lambda: TEST_USER
    kept, personal = (client.get(f"/api/books/{i}/cover").headers for i in (1, 2))
    assert kept["X-Leerio-Shared"] == "1"
    assert "X-Leerio-Shared" not in personal and personal["Cache-Control"] == "private, no-store"
