"""What a listener writes about books: every record can be added, changed and deleted, and only by its owner."""

import pytest

from server import db
from server.auth import get_current_user

from .conftest import TEST_USER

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


def test_quote(client):
    quote = client.post("/api/quotes", json={"text": "Рядок", "book": "Книга 1", "book_id": 1}).json()
    assert quote["book_id"] == 1
    act_as(client, OTHER)
    assert client.put(f"/api/quotes/{quote['id']}", json={"text": "Чуже"}).status_code == 404
    client.delete(f"/api/quotes/{quote['id']}")
    act_as(client, TEST_USER)
    assert client.put(f"/api/quotes/{quote['id']}", json={"text": "Виправлено"}).status_code == 200
    assert [q["text"] for q in client.get("/api/quotes").json()] == ["Виправлено"]
    client.delete(f"/api/quotes/{quote['id']}")
    assert client.get("/api/quotes").json() == []


def test_quote_needs_text(client):
    assert client.post("/api/quotes", json={"text": "", "book": "Книга 1"}).status_code == 422


def test_collection(client):
    # 99 was deleted from the catalog while the phone was offline
    col = client.post("/api/collections", json={"name": "Дорога", "books": [2, 99, 1]}).json()["id"]
    assert client.get("/api/collections").json()[0]["books"] == [2, 1]
    client.put(f"/api/collections/{col}", json={"name": "Вечір", "books": [1, 99]})
    saved = client.get("/api/collections").json()[0]
    assert (saved["name"], saved["books"]) == ("Вечір", [1])


def test_collection_of_another_person(client):
    col = client.post("/api/collections", json={"name": "Моя", "books": [1]}).json()["id"]
    act_as(client, OTHER)
    assert client.put(f"/api/collections/{col}", json={"name": "Чужа", "books": []}).status_code == 404
    act_as(client, TEST_USER)
    assert client.get("/api/collections").json()[0]["books"] == [1]


def test_rating(client):
    client.put("/api/user/rating/1", json={"rating": 4})
    client.put("/api/user/rating/1", json={"rating": 5})
    db.add_user_history(TEST_USER["user_id"], "done", 2, "Книга 2", rating=3)
    ratings = client.get("/api/user/ratings/all").json()
    assert {book: r["rating"] for book, r in ratings.items()} == {"1": 5, "2": 3}
    assert ratings["1"]["updated"]
    client.put("/api/user/rating/1", json={"rating": 0})
    client.put("/api/user/rating/2", json={"rating": 0})
    assert client.get("/api/user/ratings/all").json() == {}


def test_status_said_twice_is_one_entry_of_the_history(client):
    for status in ("reading", "reading", "done", "done"):
        client.put("/api/user/book-status/1", json={"status": status})
    assert [e["action"] for e in client.get("/api/history").json()].count("listen") == 1
    assert [e["action"] for e in client.get("/api/history").json()].count("done") == 1


def test_a_book_no_longer_finished_shows_how_far_it_was_listened_to(client):
    user_id = TEST_USER["user_id"]
    conn = db._get_conn()
    for idx in range(4):
        conn.execute(
            "INSERT INTO tracks (book_id, idx, filename, s3_key, duration) VALUES (1, ?, ?, '', 100)",
            (idx, f"{idx}.mp3"),
        )
    conn.commit()
    client.put("/api/books/1/playback", json={"track_index": 1, "position": 60})
    client.put("/api/user/book-status/1", json={"status": "done"})
    assert db.get_user_progress(user_id, 1) == 100
    client.delete("/api/user/book-status/1")
    assert db.get_user_progress(user_id, 1) == 40
    client.put("/api/user/book-status/2", json={"status": "done"})
    client.put("/api/user/book-status/2", json={"status": "want_to_read"})
    assert db.get_user_progress(user_id, 2) == 0


def test_history(client):
    user_id = TEST_USER["user_id"]
    for title in ("Перша", "Друга"):
        db.add_user_history(user_id, "listen", 1, title)
    client.put("/api/user/rating/1", json={"rating": 4})
    listened = [e for e in client.get("/api/history").json() if e["action"] == "listen"]
    act_as(client, OTHER)
    client.delete(f"/api/history/{listened[0]['id']}")
    client.delete("/api/history")
    act_as(client, TEST_USER)
    assert len(client.get("/api/history").json()) == 3
    client.delete(f"/api/history/{listened[0]['id']}")
    assert len(client.get("/api/history").json()) == 2
    assert client.get("/api/history/actions").json() == ["listen", "rated"]
    client.delete("/api/history")
    assert client.get("/api/history").json() == []
    assert client.get("/api/history/actions").json() == []
    # The book keeps its stars
    assert client.get("/api/user/ratings/all").json()["1"]["rating"] == 4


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
    assert client.post("/api/quotes", json={"text": "Рядок", "book": "Книга"}).status_code == 200
    assert client.get("/api/history").status_code == 200
    assert client.post("/api/collections", json={"name": "Дорога"}).status_code == 200
    assert client.get("/api/collections").json()[0]["updated"]


def test_reset_password_signs_in(anon_client):
    db.register_user("listener@example.com", "Імʼя", "old-password")
    db.activate_user("listener@example.com")
    code = db.create_verification_code("listener@example.com", "password_reset")
    body = {"email": "listener@example.com", "code": code, "password": "new-password"}
    answer = anon_client.post("/api/auth/reset-password", json=body).json()
    assert answer["email"] == "listener@example.com" and answer["user_id"]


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


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("put", "/api/books/99/progress", {"pct": 5}),
        ("put", "/api/books/99/notes", {"text": "Нотатка"}),
        ("put", "/api/books/99/tags", {"tags": ["дорога"]}),
        ("put", "/api/user/book-status/99", {"status": "done"}),
        ("put", "/api/user/rating/99", {"rating": 5}),
        ("post", "/api/user/bookmarks/99", {"track": 0, "time": 1, "note": ""}),
    ],
)
def test_book_deleted_meanwhile(client, method, path, body):
    """The device drops what gets 404; anything else it would send forever."""
    assert getattr(client, method)(path, json=body).status_code == 404


def test_only_covers_for_everyone_may_be_kept_by_the_browser(client):
    db._get_conn().execute("UPDATE books SET owner_user_id = ? WHERE id = 2", (TEST_USER["user_id"],))
    db._get_conn().commit()
    from server.auth import get_optional_user

    client.app.dependency_overrides[get_optional_user] = lambda: TEST_USER
    kept, personal = (client.get(f"/api/books/{i}/cover").headers for i in (1, 2))
    assert kept["X-Leerio-Shared"] == "1"
    assert "X-Leerio-Shared" not in personal and personal["Cache-Control"] == "private, no-store"
