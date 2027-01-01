"""Smoke tests for API endpoints using TestClient."""

import pytest

from server import db

from .conftest import app_client
from .device import Device


class TestAuth:
    def test_me_unauthenticated(self, tmp_data_dir, monkeypatch):
        """GET /api/auth/me without auth returns 401."""
        import server.api as api_mod

        api_mod.db.init_db()
        # No dependency override — real auth check
        client = app_client(api_mod.app, raise_server_exceptions=False)
        r = client.get("/api/auth/me")
        assert r.status_code == 401

    def test_me_authenticated(self, api_client):
        """GET /api/auth/me with mocked auth returns user."""
        r = api_client.get("/api/auth/me")
        assert r.status_code == 200
        data = r.json()
        assert data["email"] == "test@example.com"
        assert data["role"] == "admin"

    def test_logout(self, api_client):
        r = api_client.post("/api/auth/logout")
        assert r.status_code == 200
        assert r.json()["ok"] is True


class TestAccessControl:
    def test_unapproved_email_rejected(self, tmp_data_dir, monkeypatch):
        """Unapproved email gets 403 on /api/auth/google."""
        import server.api as api_mod
        import server.db as db_mod

        # Initialize DB with allowlist containing only admin
        monkeypatch.setenv("ALLOWED_EMAILS", "admin@example.com")
        db_mod.init_db()

        # Mock verify_google_token to return an unapproved email
        def mock_verify(token):
            return {"email": "stranger@example.com", "name": "Stranger", "picture": ""}

        monkeypatch.setattr(api_mod, "verify_google_token", mock_verify)

        client = app_client(api_mod.app, raise_server_exceptions=False)
        r = client.post("/api/auth/google", json={"id_token": "fake"})
        assert r.status_code == 403

    @staticmethod
    def _sign_up(client, codes, email):
        """The status of the registration and of the code from the letter."""
        body = {"name": "Anna", "email": email, "password": "password-1"}
        asked = client.post("/api/auth/register", json=body).status_code
        code = {"email": email, "code": codes.get(email.lower(), "000000")}
        return asked, client.post("/api/auth/verify-email", json=code).status_code

    @pytest.fixture()
    def closed(self, tmp_data_dir, monkeypatch):
        """A server for one address, with letters; an outsider asked for an account before the list was there."""
        import server.api as api_mod

        codes = {}

        async def send(email, code):
            codes[email] = code

        monkeypatch.setattr(api_mod, "send_verification_code", send)
        monkeypatch.setattr(api_mod.limiter, "enabled", False)
        monkeypatch.delenv("ALLOWED_EMAILS", raising=False)
        db.init_db()
        client = app_client(api_mod.app)
        body = {"name": "Early", "email": "early@example.com", "password": "password-1"}
        assert client.post("/api/auth/register", json=body).status_code == 200
        monkeypatch.setenv("ALLOWED_EMAILS", " Admin@example.com ,")
        db.init_db()
        return client, codes

    def test_the_list_closes_the_registration_by_mail_too(self, closed):
        assert self._sign_up(*closed, "stranger@example.com") == (403, 403)
        assert self._sign_up(*closed, "early@example.com") == (403, 403)
        assert db.get_user_by_email("stranger@example.com") is None
        assert self._sign_up(*closed, "admin@example.com") == (200, 200)

    def test_an_outsider_who_asked_before_the_list_does_not_come_in_with_google(self, closed, monkeypatch):
        account = {"email": "early@example.com", "name": "Early", "picture": ""}
        monkeypatch.setattr("server.api.verify_google_token", lambda token: account)
        assert closed[0].post("/api/auth/google", json={"id_token": "fake"}).status_code == 403

    def test_the_only_one_in_the_list_is_gone_and_it_stays_closed(self, closed):
        assert len(db.list_allowed_emails()) == 1
        db.remove_allowed_email("Admin@example.com")
        assert self._sign_up(*closed, "stranger@example.com") == (403, 403)

    def test_taken_out_of_the_settings_it_is_not_let_in(self, closed, monkeypatch):
        db.add_allowed_email("friend@example.com")
        monkeypatch.setenv("ALLOWED_EMAILS", "other@example.com")
        db.init_db()
        assert not db.is_email_allowed("admin@example.com")
        assert db.is_email_allowed("other@example.com") and db.is_email_allowed("friend@example.com")

    def test_the_owner_written_with_capital_letters_is_one_account(self, tmp_data_dir, monkeypatch):
        monkeypatch.setattr(db, "ADMIN_EMAIL", "anna@example.com")
        monkeypatch.setenv("ALLOWED_EMAILS", "Anna@Example.com")
        db.init_db()
        db.init_db()
        db._get_conn().execute("UPDATE users SET email = 'Anna@Example.com'").connection.commit()
        db.init_db()
        assert db._get_conn().execute("SELECT COUNT(*) FROM users").fetchone()[0] == 1

    def test_whoever_has_an_account_keeps_it(self, closed):
        db.register_user("old@example.com", "Old", "password-1")
        db.activate_user("old@example.com")
        assert db.is_email_allowed("old@example.com")

    def test_without_a_list_it_is_open(self, tmp_data_dir, monkeypatch):
        monkeypatch.delenv("ALLOWED_EMAILS", raising=False)
        db.init_db()
        assert db.is_email_allowed("stranger@example.com")


class TestConstants:
    def test_returns_categories(self, api_client):
        r = api_client.get("/api/config/constants")
        assert r.status_code == 200
        data = r.json()
        assert "categories" in data
        assert len(data["categories"]) >= 5  # 5 main categories
        # Categories are now objects with name, color, gradient, sort_order
        assert all("name" in c and "color" in c and "gradient" in c for c in data["categories"])
        assert "book_statuses" in data

    @pytest.mark.parametrize("path", [None, "/usr/bin/yt-dlp"])
    def test_says_whether_youtube_import_works(self, api_client, monkeypatch, path):
        monkeypatch.setattr("server.api.shutil.which", lambda name: path)
        assert api_client.get("/api/config/constants").json()["youtube"] is bool(path)


class TestDashboard:
    def test_the_goal_of_the_year_counts_books_that_are_finished(self, api_client, sample_books):
        device = Device(api_client)
        _, taken_back, twice = sample_books
        for book_id in sample_books:
            device.save("statuses", book_id, "done")
        for book_id, status in ((taken_back, None), (twice, "reading"), (twice, "done")):
            device.save("statuses", book_id, status)
        assert api_client.get("/api/dashboard").json()["this_year_done"] == 2

    def test_returns_200(self, api_client, sample_books):
        r = api_client.get("/api/dashboard")
        assert r.status_code == 200
        data = r.json()
        assert "total_books" in data
        assert "total_done" in data
        assert "recent" in data

    def test_counts_books(self, api_client, sample_books):
        r = api_client.get("/api/dashboard")
        assert r.json()["total_books"] == 3


class TestBooks:
    def test_list_returns_200(self, api_client, sample_books):
        r = api_client.get("/api/books")
        assert r.status_code == 200
        books = r.json()
        assert isinstance(books, list)
        assert len(books) == 3

    def test_filter_by_category(self, api_client, sample_books):
        r = api_client.get("/api/books?category=Бизнес")
        assert r.status_code == 200
        books = r.json()
        assert len(books) == 1
        assert books[0]["category"] == "Бизнес"

    def test_search(self, api_client, sample_books):
        r = api_client.get("/api/books?search=Толстой")
        assert r.status_code == 200
        books = r.json()
        assert len(books) == 1
        assert "Толстой" in books[0]["author"]

    def test_get_book_not_found(self, api_client):
        r = api_client.get("/api/books/999999")
        assert r.status_code == 404

    def test_get_book_by_id(self, api_client, sample_books):
        book_id = sample_books[0]
        r = api_client.get(f"/api/books/{book_id}")
        assert r.status_code == 200
        data = r.json()
        assert data["title"] == "Книга Первая"
        assert data["author"] == "Автор Один"

    def test_empty_library(self, api_client):
        r = api_client.get("/api/books")
        assert r.status_code == 200
        assert r.json() == []


class TestHistory:
    def test_empty_history(self, api_client):
        r = api_client.get("/api/history")
        assert r.status_code == 200
        assert r.json() == []


class TestPlaybackConflict:
    def test_delayed_position_cannot_replace_newer_position(self, api_client, sample_books):
        url = f"/api/books/{sample_books[0]}/playback"
        newer = {"track_index": 2, "position": 15, "updated": "2026-11-28T12:00:00Z"}
        older = {"track_index": 0, "position": 99, "updated": "2026-11-27T12:00:00Z"}
        assert api_client.put(url, json=newer).status_code == 200
        assert api_client.put(url, json=older).status_code == 200
        assert api_client.get(url).json()["track_index"] == 2
        assert api_client.get(url).json()["position"] == 15

    def test_negative_position_rejected(self, api_client, sample_books):
        url = f"/api/books/{sample_books[0]}/playback"
        assert api_client.put(url, json={"track_index": 0, "position": -1}).status_code == 422

    def test_unknown_book_rejected(self, api_client):
        assert api_client.put("/api/books/999999/playback", json={"track_index": 0, "position": 1}).status_code == 404


def test_edition_position_is_private(api_client):
    # The same exact audio edition can be identified on two devices without uploading the audio.
    url = "/api/books/edition:" + "a" * 64 + "/playback"
    assert api_client.put(url, json={"track_index": 4, "position": 120}).status_code == 200
    assert api_client.get(url).json()["track_index"] == 4
    # Explicitly test the public endpoint without an authenticated user.
    import pytest
    from fastapi import HTTPException

    from server.api import get_playback

    with pytest.raises(HTTPException) as error:
        get_playback("edition:" + "a" * 64, None)
    assert error.value.status_code == 401
    assert get_playback("edition:" + "a" * 64, {"user_id": "different-user"})["position"] == 0
