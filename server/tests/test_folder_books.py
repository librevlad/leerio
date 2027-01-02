"""Records of books kept in folders of the listener's own device: the account has them when the app is installed again."""

from urllib.parse import quote

import pytest

from server import account_deletion, db
from server.auth import get_current_user, get_optional_user

from .conftest import TEST_USER
from .device import Device
from .test_records import OTHER, act_as, client  # noqa: F401

FOLDER = "fs:Роберт Чалдині - Психологія впливу"
MARK = {"book_id": FOLDER, "track": 3, "time": 5.0, "note": "Тут", "ts": "2026-12-26", "filename": "04.mp3"}
QUOTE = {"text": "Рядок", "book": "Психологія впливу", "author": "", "book_id": FOLDER, "ts": "2026-12-26"}
COLLECTION = {"name": "Дорога", "description": "", "books": [2, FOLDER, 1, "fs:Друга"], "ts": "2026-12-26"}
RECORDS = [
    ("statuses", FOLDER, "reading", "paused"),
    ("notes", FOLDER, "Нотатка", "Нотатка й ще"),
    ("tags", FOLDER, ["зима"], ["зима", "дорога"]),
    ("ratings", FOLDER, 4, 5),
    ("progress", FOLDER, 30, 60),
    ("bookmarks", "from-phone", MARK, {**MARK, "note": "Там"}),
    ("quotes", "from-phone", QUOTE, {**QUOTE, "text": "Виправлено"}),
    ("collections", "from-phone", COLLECTION, {**COLLECTION, "books": [FOLDER, 2]}),
]
each_kind = pytest.mark.parametrize(("kind", "key", "value", "next_value"), RECORDS, ids=[r[0] for r in RECORDS])


@pytest.fixture()
def device(client):  # noqa: F811
    return Device(client).read()


@each_kind
def test_a_record_is_added_changed_and_deleted_by_its_owner_only(client, device, kind, key, value, next_value):  # noqa: F811
    device.save(kind, key, value)
    device.save(kind, key, next_value)
    assert device.of(kind) == {key: next_value}
    act_as(client, OTHER)
    assert device.of(kind) == {}
    act_as(client, TEST_USER)
    device.save(kind, key, None)
    assert device.of(kind) == {}


@each_kind
def test_a_device_does_not_write_over_what_it_has_not_seen(client, device, kind, key, value, next_value):  # noqa: F811
    phone, tablet = Device(client).read(), Device(client).read()
    assert "rev" in phone.write(kind, key, value)
    assert tablet.write(kind, key, next_value) == {"conflict": True}
    assert device.of(kind) == {key: value}


def test_records_of_the_catalog_stand_next_to_them(device):
    for book in ("1", FOLDER):
        device.save("tags", book, ["зима"])
        device.save("statuses", book, "done")
    assert device.of("tags") == {"1": ["зима"], FOLDER: ["зима"]}
    assert device.of("statuses") == {"1": "done", FOLDER: "done"}


@pytest.mark.parametrize("book", ["fs:", "lb:1", "fs:" + "я" * 256, "інше", "fs:a\nb"])
def test_what_is_neither_a_number_nor_a_folder_is_refused(device, book):
    assert device.write("notes", book, "Нотатка") == {"refused": True}
    assert device.write("bookmarks", "m", {**MARK, "book_id": book}) == {"refused": True}
    assert device.write("collections", "c", {**COLLECTION, "books": [book]}) == {"refused": True}


def test_a_folder_that_shares_its_name_is_known_by_its_path(device):
    book = "fs:path:" + f"Audiobooks/{'Довга назва ' * 12}".encode().hex()
    device.save("notes", book, "Нотатка")
    assert device.of("notes") == {book: "Нотатка"}


def test_a_book_gone_from_the_catalog_leaves_the_folders_of_a_collection(device):
    device.save("collections", "c", {**COLLECTION, "books": [77, FOLDER, 1, FOLDER]})
    assert device.of("collections")["c"]["books"] == [FOLDER, 1]


@pytest.mark.parametrize("book", [FOLDER, "fs:Книги/100% правда? #1"])
def test_the_place_is_kept_for_its_owner_until_the_book_is_forgotten(client, book):  # noqa: F811
    path = f"/api/books/{quote(book, safe=':')}/playback"
    place = {"track_index": 3, "position": 12.5, "filename": "04.mp3", "updated": "2026-12-26T10:00:00+00:00"}
    assert client.put(path, json=place).status_code == 200
    assert place.items() <= client.get(path).json().items()
    assert client.get("/api/user/records").json()["places"] == {book: place["updated"]}
    act_as(client, OTHER)
    client.app.dependency_overrides[get_optional_user] = lambda: OTHER
    assert client.get(path).json()["updated"] is None
    client.delete(path)
    act_as(client, TEST_USER)
    client.app.dependency_overrides[get_optional_user] = lambda: TEST_USER
    assert place.items() <= client.get(path).json().items()
    assert client.delete(path).status_code == 200
    assert client.get(path).json()["updated"] is None


def test_they_go_with_the_account(client, device):  # noqa: F811
    device.save("notes", FOLDER, "Нотатка")
    conn = db._get_conn()
    conn.execute(
        "INSERT OR REPLACE INTO users (user_id, email, name, role, plan) VALUES (?, 'a@b.c', '', 'user', 'free')",
        ("0123456789abcdef",),
    )
    conn.execute("UPDATE user_folder_records SET user_id = '0123456789abcdef'")
    conn.commit()
    db.request_account_deletion("0123456789abcdef")
    account_deletion.purge_requested_account("0123456789abcdef")
    assert not conn.execute("SELECT 1 FROM user_folder_records").fetchone()


def test_no_one_reads_them_signed_out(client):  # noqa: F811
    client.app.dependency_overrides.pop(get_current_user, None)
    assert client.get("/api/user/records").status_code == 401


def test_an_earlier_app_does_not_take_the_name_of_the_chapter_off_a_bookmark(device):
    def kept():
        return [(mark["track"], mark["filename"], mark["note"]) for mark in device.of("bookmarks").values()]

    earlier = {key: value for key, value in MARK.items() if key != "filename"}
    device.save("bookmarks", "m", earlier)
    assert kept() == [(3, None, "Тут")]
    device.save("bookmarks", "m", MARK)
    device.save("bookmarks", "m", earlier | {"note": "Там"})
    assert kept() == [(3, "04.mp3", "Там")]
    # Another chapter: the name was of the former one
    device.save("bookmarks", "m", earlier | {"track": 5})
    assert kept() == [(5, None, "Тут")]


def test_a_copy_of_the_database_from_before_the_names_is_brought_back(device):
    device.save("bookmarks", "m", MARK)
    conn = db._get_conn()
    conn.execute("ALTER TABLE user_bookmarks DROP COLUMN filename")
    conn.commit()
    db.init_db()
    assert device.of("bookmarks") == {"m": MARK | {"filename": None}}
