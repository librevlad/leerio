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
    assert client.get("/api/user/ratings/all").json() == {"1": 5, "2": 3}
    client.put("/api/user/rating/1", json={"rating": 0})
    client.put("/api/user/rating/2", json={"rating": 0})
    assert client.get("/api/user/ratings/all").json() == {}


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
    client.delete("/api/history")
    assert client.get("/api/history").json() == []
    # The book keeps its stars
    assert client.get("/api/user/ratings/all").json() == {"1": 4}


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


def test_database_of_an_earlier_version(client):
    conn = db._get_conn()
    conn.execute("ALTER TABLE user_quotes DROP COLUMN book_id")
    conn.execute("ALTER TABLE user_history DROP COLUMN hidden")
    conn.commit()
    db.init_db()
    assert client.post("/api/quotes", json={"text": "Рядок", "book": "Книга"}).status_code == 200
    assert client.get("/api/history").status_code == 200


def test_reset_password_signs_in(anon_client):
    db.register_user("listener@example.com", "Імʼя", "old-password")
    db.activate_user("listener@example.com")
    code = db.create_verification_code("listener@example.com", "password_reset")
    body = {"email": "listener@example.com", "code": code, "password": "new-password"}
    answer = anon_client.post("/api/auth/reset-password", json=body).json()
    assert answer["email"] == "listener@example.com" and answer["user_id"]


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
