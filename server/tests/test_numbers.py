"""A book is a number to the app, and the number is worth something only with the server that gave it."""

import shutil

import pytest

from server import api, core, db

# Say nothing of a book by its number: signing in, the shop, settings of the app, one's own files by their names
WITHOUT_NUMBERS = (
    "/api/auth/",
    "/api/admin/",
    "/api/catalog",
    "/api/categories",
    "/api/config/",
    "/api/ingest",
    "/api/jarvis",
    "/api/payments",
    "/api/telemetry",
    "/api/tts/",
    "/api/user/books",
    "/api/youtube/",
)


def _requests():
    for route in api.app.routes:
        path = getattr(route, "path", "")
        if path.startswith("/api/") and not path.startswith(WITHOUT_NUMBERS) and not path.endswith("/cover"):
            for method in route.methods:
                yield (
                    method,
                    path.replace("{book_id}", "1")
                    .replace("{book_id:path}", "1")
                    .replace("{track_index}", "0")
                    .replace("{", "")
                    .replace("}", ""),
                )


@pytest.mark.parametrize(("method", "path"), sorted(_requests()))
def test_numbers_of_another_server_are_not_taken_for_ours(api_client, method, path):
    for server in ("another", ""):
        answer = api_client.request(method, path, headers={"X-Leerio-Server": server}, params={"server": server})
        assert answer.status_code == (503 if not server and "/audio/" in path else 412)
    # An earlier app has no way to tell whose numbers it has. At 503 it waits and keeps all; at anything else it lets go
    # The one before this knows whose numbers it has, and yet takes folders of one name for one book
    # (the player of the system asks for the sound and says nothing of the app)
    for app, server in (("2", ""), ("3", "" if "/audio/" in path else db.whose_numbers())):
        answer = api_client.request(method, path, headers={"X-Leerio-App": app, "X-Leerio-Server": server})
        assert answer.status_code == 503


def test_an_app_that_can_say_so_is_told_to_update(api_client):
    later = {"X-Leerio-App": str(int(api.APP_PROTOCOL) + 1)}
    assert api_client.get("/api/user/records", headers=later).status_code == 426
    assert api_client.get("/api/auth/me", headers=later).status_code == 426


def test_an_earlier_app_may_not_sign_in_but_signs_out(anon_client):
    before = {"X-Leerio-App": "", "X-Leerio-Server": ""}
    assert anon_client.get("/api/auth/me", headers=before).status_code == 503
    assert anon_client.post("/api/auth/logout", headers=before).status_code == 200


def test_the_catalog_says_whose_numbers_these_are(api_client, sample_books):
    answer = api_client.get("/api/catalog", headers={"X-Leerio-Server": "another"}).json()
    assert answer["server"] == db.whose_numbers()
    assert [b["id"] for b in answer["books"]] == [b["id"] for b in api_client.get("/api/books").json()]
    assert all(b["folder"] and b["category"] for b in answer["books"])


def test_a_cover_of_another_server_is_not_given(api_client, sample_books):
    cover = f"/api/books/{sample_books[0]}/cover"
    assert api_client.get(cover, params={"server": "another.1"}).status_code == 412
    assert api_client.get(cover, params={"server": db.whose_numbers()}).status_code == 200
    assert api_client.get(cover).status_code == 200


def test_a_book_has_the_same_key_on_any_server_and_no_other_book_has_it(api_client, tmp_data_dir):
    """Folders of one name in two categories; two places that the library shows as one."""
    conn = db._get_conn()
    places = ("Бизнес/Двойник", "Саморазвитие/Двойник", "Художественная/Дубль", "books/Дубль")
    for number, place in enumerate(places, 1):
        category, folder = place.replace("books/", "Художественная/").split("/")
        conn.execute(
            "INSERT INTO books (id, slug, title, author, category, folder, s3_prefix) VALUES (?, ?, ?, 'А', ?, ?, ?)",
            (number, f"b{number}", folder, category, folder, place),
        )
    conn.commit()

    def keys():
        books = api_client.get("/api/catalog").json()["books"]
        assert all(api_client.get(f"/api/books/{b['id']}").json()["key"] == b["key"] for b in books)
        return {b["id"]: b["key"] for b in books}

    before, server = keys(), db.whose_numbers()
    assert len(set(before.values())) == len(places)
    conn.execute("UPDATE books SET id = id + 10, category = 'Другое'")
    conn.commit()
    assert keys() == {str(int(number) + 10): key for number, key in before.items()}
    assert db.whose_numbers() != server


def _library(books_dir, names):
    for name in names:
        (books_dir / core.CATEGORIES[0] / name).mkdir()
        (books_dir / core.CATEGORIES[0] / name / "01.mp3").write_bytes(b"x")


def _numbers():
    return {row["folder"]: row["id"] for row in db._get_conn().execute("SELECT id, folder FROM books")}


def test_a_book_has_the_same_number_on_any_server(tmp_data_dir, monkeypatch):
    books = tmp_data_dir["books"]
    _library(books, ["Б - Друга", "В - Третя"])
    db.init_db()
    db._sync_books_from_filesystem()
    first, copy = _numbers(), tmp_data_dir["data"] / "copy.db"
    db._get_conn().execute("PRAGMA wal_checkpoint(TRUNCATE)")
    shutil.copy(db.DB_PATH, copy)
    _library(books, ["А - Перша"])
    db._sync_books_from_filesystem()
    second = _numbers()
    assert second.items() >= first.items() and len(set(second.values())) == 3
    assert all(2**47 <= number < 2**53 for number in second.values())

    # Set up anew, and an old copy brought back, to which another book comes first
    monkeypatch.setattr(db, "DB_PATH", tmp_data_dir["data"] / "new.db")
    db.init_db()
    db._sync_books_from_filesystem()
    assert _numbers() == second
    monkeypatch.setattr(db, "DB_PATH", copy)
    db.init_db()
    _library(books, ["Аа - Ще одна"])
    db._sync_books_from_filesystem()
    assert _numbers().items() >= second.items()


def test_an_app_asks_anew_once_a_book_was_added_and_the_chapter_plays_on(api_client, sample_books):
    before = {"X-Leerio-Server": db.whose_numbers()}
    assert api_client.get("/api/books", headers=before).status_code == 200
    db._get_conn().execute(
        "INSERT INTO books (slug, title, author, folder, s3_prefix) VALUES ('n', 'Нова', '', 'n', 'n')"
    )
    db._get_conn().commit()
    assert api_client.get("/api/books", headers=before).status_code == 412
    sound = api_client.get(
        f"/api/audio/{sample_books[0]}/0", params={"server": before["X-Leerio-Server"].split(".")[0]}
    )
    assert sound.status_code == 404  # no file, the number is taken
