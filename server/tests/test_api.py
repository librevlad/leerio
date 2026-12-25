"""Smoke tests for API endpoints using TestClient."""

import pytest


class TestAuth:
    def test_me_unauthenticated(self, tmp_data_dir, monkeypatch):
        """GET /api/auth/me without auth returns 401."""
        from starlette.testclient import TestClient

        import server.api as api_mod

        # No dependency override — real auth check
        client = TestClient(api_mod.app, raise_server_exceptions=False)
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
        from starlette.testclient import TestClient

        import server.api as api_mod
        import server.db as db_mod

        # Initialize DB with allowlist containing only admin
        monkeypatch.setenv("ALLOWED_EMAILS", "admin@example.com")
        db_mod.init_db()

        # Mock verify_google_token to return an unapproved email
        def mock_verify(token):
            return {"email": "stranger@example.com", "name": "Stranger", "picture": ""}

        monkeypatch.setattr(api_mod, "verify_google_token", mock_verify)

        client = TestClient(api_mod.app, raise_server_exceptions=False)
        r = client.post("/api/auth/google", json={"id_token": "fake"})
        assert r.status_code == 403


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
        kept, taken_back, twice = (f"/api/user/book-status/{book_id}" for book_id in sample_books)
        for url in (kept, taken_back, twice):
            assert api_client.put(url, json={"status": "done"}).status_code == 200
        api_client.delete(taken_back)
        api_client.put(twice, json={"status": "reading"})
        api_client.put(twice, json={"status": "done"})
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


class TestQuotes:
    def test_empty_quotes(self, api_client):
        r = api_client.get("/api/quotes")
        assert r.status_code == 200
        assert r.json() == []

    def test_add_and_list(self, api_client):
        r = api_client.post("/api/quotes", json={"text": "Цитата", "book": "Книга"})
        assert r.status_code == 200
        r = api_client.get("/api/quotes")
        assert len(r.json()) == 1
        assert r.json()[0]["text"] == "Цитата"


class TestCollections:
    def test_empty_collections(self, api_client):
        r = api_client.get("/api/collections")
        assert r.status_code == 200
        assert r.json() == []

    def test_create_collection(self, api_client):
        r = api_client.post("/api/collections", json={"name": "Лучшие"})
        assert r.status_code == 200
        r = api_client.get("/api/collections")
        assert len(r.json()) == 1


class TestProgress:
    def test_empty_progress(self, api_client):
        r = api_client.get("/api/progress")
        assert r.status_code == 200
        assert r.json() == {}

    def test_set_progress(self, api_client, sample_books):
        book_id = sample_books[0]
        r = api_client.put(f"/api/books/{book_id}/progress", json={"pct": 50})
        assert r.status_code == 200
        r = api_client.get("/api/progress")
        data = r.json()
        assert len(data) == 1


class TestBookStatus:
    def test_set_and_get_status(self, api_client, sample_books):
        book_id = sample_books[0]
        r = api_client.put(f"/api/user/book-status/{book_id}", json={"status": "reading"})
        assert r.status_code == 200
        r = api_client.get(f"/api/user/book-status/{book_id}")
        assert r.json()["status"] == "reading"

    def test_invalid_status(self, api_client, sample_books):
        book_id = sample_books[0]
        r = api_client.put(f"/api/user/book-status/{book_id}", json={"status": "invalid"})
        assert r.status_code == 400


class TestNotes:
    def test_set_and_get_note(self, api_client, sample_books):
        book_id = sample_books[0]
        r = api_client.put(f"/api/books/{book_id}/notes", json={"text": "Отличная книга"})
        assert r.status_code == 200
        r = api_client.get(f"/api/books/{book_id}/notes")
        assert r.json()["text"] == "Отличная книга"


class TestTags:
    def test_set_and_get_tags(self, api_client, sample_books):
        book_id = sample_books[0]
        r = api_client.put(f"/api/books/{book_id}/tags", json={"tags": ["tag1", "tag2"]})
        assert r.status_code == 200
        r = api_client.get(f"/api/books/{book_id}/tags")
        assert set(r.json()) == {"tag1", "tag2"}

    def test_all_tags(self, api_client, sample_books):
        book_id = sample_books[0]
        api_client.put(f"/api/books/{book_id}/tags", json={"tags": ["alpha", "beta"]})
        r = api_client.get("/api/tags/all")
        assert set(r.json()) == {"alpha", "beta"}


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
