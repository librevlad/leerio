"""A book on the server is corrected whole, and a place in it stays with its chapter on every device."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest

from server import chapters, core, db
from server.auth import get_current_user, get_optional_user

from .conftest import TEST_USER

JPEG = b"\xff\xd8\xff\xe0" + bytes(100)


def sound(mark: int) -> bytes:
    return b"\xff\xfb\x90\x00" + bytes([mark]) * 100


def uploads(*files):
    return [("files", (name, sound(mark), "audio/mpeg")) for name, mark in files]


class Book:
    """As an app sees it that knows of the order the listener chose"""

    def __init__(self, client, *names, path="/api/user/books"):
        self.client = client
        files = uploads(*((name, i) for i, name in enumerate(names, 1)))
        self.id = client.post(path, data={"title": "Кобзар", "reader": "Чтец"}, files=files).json()["id"]
        self.slug = self.id.split(":")[2]
        self.url = f"/api/user/books/{self.slug}"
        self.dir = core.USERS_DIR / TEST_USER["user_id"] / "books" / self.slug

    def list(self):
        return self.client.get(f"{self.url}/tracks").json()

    def chapters(self):
        """[(path, name)] in the chosen order"""
        listed = self.list()
        return [(listed["tracks"][c["track"]]["path"], c["filename"]) for c in listed["chapters"]]

    def names(self):
        return [name for _, name in self.chapters()]

    def edit(self, chosen=None, removed=(), files=(), **form):
        data = {"title": "Кобзар", "reader": "Чтец", **form}
        if chosen is not None:
            data["changes"] = json.dumps({"chapters": chosen, "removed": list(removed)})
        return self.client.post(f"{self.url}/edit", data=data, files=list(files))

    def reorder(self, *order, removed=()):
        now = self.chapters()
        chosen = [{"path": now[i][0], "filename": now[i][1]} for i in order]
        assert self.edit(chosen, [now[i][0] for i in removed]).status_code == 200

    def heard(self, file):
        """The first byte that plays there, or the status"""
        answer = self.client.get(f"/api/audio/{self.id}/{file}")
        return answer.content[4] if answer.status_code == 200 else answer.status_code


@pytest.fixture()
def book(api_client):
    return Book(api_client, "a.mp3", "b.mp3", "c.mp3")


class Phone:
    """`knows`: the app knows of the order the listener chose"""

    def __init__(self, book, name, knows):
        self.book, self.name, self.knows = book, name, knows
        self.place, self.seen = None, None
        self.load()

    def load(self):
        listed = self.book.list()
        tracks = [t["filename"] for t in listed["tracks"]]
        was = self.place and self.files[self.place[0]]
        self.files = [tracks[c["track"]] for c in listed["chapters"]] if self.knows else tracks
        if self.knows and was in self.files:
            self.place = (self.files.index(was), self.place[1])

    def _take(self, answer, sent):
        """What both versions of the app do with the answer"""
        if not (sent and answer["by"] == self.name) and answer["updated"] != self.seen:
            self.place = (answer["chapter"] if self.knows else answer["track_index"], answer["position"])
        self.seen = answer["updated"]

    def opens(self):
        self.load()
        answer = self.book.client.get(f"/api/books/{self.book.id}/playback").json()
        self._take(answer, sent=False)
        return self.files[self.place[0]], self.place[1]

    def stops(self, chapter, second, hours_ago=0):
        self.place = (chapter, second)
        updated = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
        body = {
            "track_index": chapter,
            "position": second,
            "filename": self.files[chapter],
            "updated": updated.isoformat(),
            "heard": 600,
            "seen": self.seen,
            "by": self.name,
        }
        answer = self.book.client.put(
            f"/api/books/{self.book.id}/playback", json=body | ({"chapter": chapter} if self.knows else {})
        )
        self._take(answer.json(), sent=True)
        return answer.json()


@pytest.fixture(params=[True, False], ids=["this app", "earlier app"])
def phone(request, book):
    return Phone(book, "phone", request.param)


# ── The book ──────────────────────────────────────────────────────


def test_reader_and_cover_are_set_and_taken_away(book):
    assert book.edit(title=" Кобзарь ", author="Ш", reader=" Инший ", files=[("cover", ("c", JPEG))]).status_code == 200
    got = book.client.get(book.url).json()
    assert (got["title"], got["author"], got["reader"], got["has_cover"]) == ("Кобзарь", "Ш", "Инший", True)
    assert book.client.get(f"{book.url}/cover").content == JPEG
    book.edit(reader="", no_cover="true")
    got = book.client.get(book.url).json()
    assert (got["reader"], got["has_cover"]) == ("", False)
    assert book.names() == ["01. a.mp3", "02. b.mp3", "03. c.mp3"]


def test_the_reader_can_be_changed_without_the_rest(book):
    book.client.put(book.url, json={"title": "К", "reader": "Инший"})
    book.client.put(book.url, json={"title": "К"})
    assert book.client.get(book.url).json()["reader"] == "Инший"


def test_chapters_are_moved_renamed_added_and_deleted(book):
    (a, _), (b, _), (c, _) = book.chapters()
    chosen = [{"path": c, "filename": "Кінець/1.mp3"}, {"upload": 0, "filename": "d.mp3"}, {"path": a, "filename": "a"}]
    answer = book.edit(chosen, [b], uploads(("../d.mp3", 4)))
    assert answer.json() == book.list()
    assert book.names() == ["Кінець/1.mp3", "d.mp3", "a"]
    assert [book.heard(f"0?file={path}") for path, _ in book.chapters()] == [3, 4, 1]
    assert sorted(f.name for f in book.dir.iterdir()) == ["01. a.mp3", "03. c.mp3", "04. d.mp3", "meta.json"]


def test_a_deleted_chapter_is_not_played_by_its_name(book):
    path, _ = book.chapters()[1]
    book.reorder(0, 2, removed=[1])
    assert (book.heard(f"1?file={path}"), book.heard("1")) == (404, 3)
    assert book.heard("0?file=../../meta.json") == 404


def test_the_name_of_a_deleted_file_is_not_given_again(book):
    book.reorder(0, 1, removed=[2])
    kept = [{"path": path, "filename": name} for path, name in book.chapters()]
    book.edit([*kept, {"upload": 0, "filename": "c.mp3"}], files=uploads(("c.mp3", 9)))
    assert book.chapters()[2] == ("04. c.mp3", "c.mp3")


def test_a_new_file_goes_last_for_an_earlier_app_too(api_client):
    book = Book(api_client, *(f"{i}.mp3" for i in range(99)))
    for name in ("x.mp3", "y.mp3"):
        kept = [{"path": path, "filename": filename} for path, filename in book.chapters()]
        assert book.edit([*kept, {"upload": 0, "filename": name}], files=uploads((name, 9))).status_code == 200
    assert [t["filename"] for t in book.list()["tracks"]][-3:] == ["99. 98.mp3", "991. x.mp3", "992. y.mp3"]


def test_a_new_file_replaces_none_among_files_without_numbers(book):
    for i, file in enumerate(sorted(book.dir.glob("*.mp3")), 1):
        file.rename(book.dir / f"Глава {i}.mp3")
    for mark in (8, 9):
        kept = [{"path": path, "filename": name} for path, name in book.chapters()]
        new = {"upload": 0, "filename": "x.mp3"}
        assert book.edit([*kept, new], files=uploads(("x.mp3", mark))).status_code == 200
    assert [book.heard(f"0?file={path}") for path, _ in book.chapters()] == [1, 2, 3, 8, 9]


def test_a_file_with_a_long_name_is_taken(book):
    name = f"{'ї' * 124}.mp3"
    kept = [{"path": path, "filename": filename} for path, filename in book.chapters()]
    answer = book.edit([*kept, {"upload": 0, "filename": name}], files=uploads((name, 9)))
    assert answer.status_code == 200
    path, shown = book.chapters()[3]
    assert (shown, book.heard(f"0?file={path}")) == (name, 9)
    form = {"title": "Довга", "author": "", "reader": ""}
    assert book.client.post("/api/user/books", data=form, files=uploads((name, 9))).status_code == 200


def test_a_book_of_another_listener_is_out_of_reach(book):
    before, place = book.list(), {"track_index": 1, "position": 5}
    other = {**TEST_USER, "user_id": "other"}
    for who in (get_current_user, get_optional_user):
        book.client.app.dependency_overrides[who] = lambda: other
    playback = f"/api/books/{book.id}/playback"
    answers = [
        book.edit([{"path": "01. a.mp3", "filename": "x"}], ["02. b.mp3", "03. c.mp3"]),
        book.client.put(book.url, json={"title": "x"}),
        book.client.delete(book.url),
        book.client.get(f"{book.url}/tracks"),
        book.client.get(f"/api/books/{book.id}/tracks"),
        book.client.get(f"/api/audio/{book.id}/0?file=01. a.mp3"),
        book.client.get(playback),
        book.client.put(playback, json=place),
    ]
    assert {answer.status_code for answer in answers} <= {400, 403, 404}
    for who in (get_current_user, get_optional_user):
        book.client.app.dependency_overrides[who] = lambda: TEST_USER
    assert book.list() == before


def test_of_two_devices_that_change_the_chapters_at_once_one_is_refused(book):
    """Whole requests at the same moment; what is left is the change of one of them"""
    (a, _), (b, _), (c, _) = book.chapters()
    changes = [
        ([{"path": a, "filename": "а"}, {"upload": 0, "filename": "x"}], [b, c], uploads(("x.mp3", 8))),
        ([{"path": c, "filename": "в"}, {"upload": 0, "filename": "y"}], [a, b], uploads(("y.mp3", 9))),
    ]
    with ThreadPoolExecutor(2) as devices:
        answers = list(devices.map(lambda change: book.edit(*change).status_code, changes))
    assert sorted(answers) == [200, 409]
    left = book.chapters()
    assert [book.heard(f"0?file={path}") for path, _ in left] == ([1, 8] if answers[0] == 200 else [3, 9])
    assert len(list(book.dir.iterdir())) == 3


def test_an_earlier_app_has_the_files_as_they_were(book):
    before = book.list()["tracks"]
    now = [{"path": path, "filename": f"Нова {path}"} for path, _ in reversed(book.chapters())]
    book.edit(now)
    assert book.list()["tracks"] == before


@pytest.mark.parametrize(
    ("chosen", "removed", "files", "status"),
    [
        ([], [], [], 422),
        ([{"path": "01. a.mp3", "filename": " "}], [], [], 422),
        # A chapter the listener has not seen, one that is not there, the same one twice
        ([{"path": "01. a.mp3", "filename": "a"}], ["02. b.mp3"], [], 409),
        ([{"path": p, "filename": "x"} for p in ("01. a.mp3", "02. b.mp3", "../meta.json")], ["03. c.mp3"], [], 409),
        ([{"path": p, "filename": "x"} for p in ("01. a.mp3",) * 2], ["02. b.mp3", "03. c.mp3"], [], 409),
        ([{"upload": 0, "filename": "x"}], ["01. a.mp3", "02. b.mp3", "03. c.mp3"], [], 400),
        ([{"upload": 0, "filename": "x"}], [], [("files", ("x.mp3", b"no sound", "audio/mpeg"))], 400),
        (None, [], uploads(("x.mp3", 4)), 400),
    ],
)
def test_what_cannot_be_is_refused_and_changes_nothing(book, chosen, removed, files, status):
    before = book.list()
    assert book.edit(chosen, removed, files, title="Інша").status_code == status
    assert book.list() == before
    assert book.client.get(book.url).json()["title"] == "Кобзар"
    assert len(list(book.dir.iterdir())) == 4


def test_a_bad_cover_changes_nothing(book):
    assert book.edit(title="Інша", files=[("cover", ("c", b"GIF89a"))]).status_code == 400
    assert book.client.get(book.url).json()["title"] == "Кобзар"


def test_a_copy_of_a_device_book_gets_new_chapters_with_premium_only(api_client):
    user = {**TEST_USER, "plan": "premium"}
    api_client.app.dependency_overrides[get_current_user] = lambda: user
    book = Book(api_client, "a.mp3", path="/api/user/books/cloud-sync")
    kept = {"path": "01. a.mp3", "filename": "a"}
    new = {"upload": 0, "filename": "b"}
    user["plan"] = "free"
    assert book.edit([kept, new], files=uploads(("b.mp3", 2))).status_code == 403
    assert book.edit([{**kept, "filename": "А"}]).status_code == 200
    user["plan"] = "premium"
    assert book.edit([kept, new], files=uploads(("b.mp3", 2))).status_code == 200


def test_unknown_book_and_parent_folder(book):
    form = {"title": "x"}
    assert book.client.post("/api/user/books/nope/edit", data=form).status_code == 404
    for path in ("%2e%2e", "%2e"):
        assert book.client.delete(f"/api/user/books/{path}").status_code == 404
    assert len(book.names()) == 3


def test_a_server_that_stopped_halfway_loses_no_file(book, monkeypatch):
    def stop(*_, **__):
        raise KeyboardInterrupt

    paths = [path for path, _ in book.chapters()]
    draft = [chapters.Chapter(path=paths[2], filename="c"), chapters.Chapter(upload=0, filename="d")]
    changes = chapters.Changes(chapters=draft, removed=paths[:2])
    before = book.list()
    with monkeypatch.context() as patch:
        patch.setattr(chapters, "_safe_json_write", stop)
        with pytest.raises(KeyboardInterrupt):
            chapters.edit(book.dir, {}, changes, [("d.mp3", sound(4))])
    assert book.list() == before
    # Written down, and stopped before the files were deleted
    with monkeypatch.context() as patch:
        patch.setattr("pathlib.Path.unlink", stop)
        with pytest.raises(KeyboardInterrupt):
            chapters.edit(book.dir, {}, chapters.Changes(chapters=draft[:1], removed=paths[:2]), [])
    assert (book.dir / paths[0]).exists() and book.names() == ["c"]
    book.edit([{"path": paths[2], "filename": "c"}])
    assert not (book.dir / paths[0]).exists()


# ── Places ────────────────────────────────────────────────────────


def test_a_place_stays_with_its_chapter_when_chapters_move(book, phone):
    phone.stops(1, 700)
    book.reorder(2, 0, 1)
    assert phone.opens() == ("02. b.mp3", 700)
    assert Phone(book, "new", True).opens() == Phone(book, "old", False).opens() == ("02. b.mp3", 700)


def test_a_place_stays_with_its_chapter_when_one_before_it_is_deleted(book, phone):
    phone.stops(1, 700)
    phone.stops(2, 300)
    book.reorder(1, 2, removed=[0])
    assert phone.opens() == ("03. c.mp3", 300)


def test_what_was_listened_to_without_a_connection_finds_its_chapter(book, phone):
    phone.stops(0, 50)
    book.reorder(2, 1, removed=[0])
    # By the list the phone still has
    phone.stops(2, 300)
    assert phone.opens() == ("03. c.mp3", 300)
    assert Phone(book, "other", True).opens() == ("03. c.mp3", 300)


def test_a_place_in_a_deleted_chapter_goes_to_the_one_that_followed(book, phone):
    phone.stops(1, 700)
    book.reorder(0, 2, removed=[1])
    assert phone.opens() == ("03. c.mp3", 0)


def test_a_place_in_the_deleted_last_chapter_goes_to_the_first_one(book, phone):
    book.reorder(2, 0, 1)
    Phone(book, "phone", True).stops(2, 700)
    book.reorder(0, 1, removed=[2])
    assert phone.opens() == ("03. c.mp3", 0)


def test_a_place_sent_from_a_deleted_chapter_goes_to_the_one_that_followed(book, phone):
    book.reorder(2, 1, 0)
    book.reorder(0, 2, removed=[1])
    phone.stops(1, 700)
    assert phone.opens() == ("01. a.mp3", 0)


def test_the_place_that_gave_way_follows_too(book):
    one, two = Phone(book, "one", True), Phone(book, "two", True)
    one.stops(2, 300)
    answer = two.stops(0, 900)
    assert answer["former"]["chapter"] == 2
    book.reorder(1, 0, 2)
    book.reorder(0, 2, removed=[1])
    former = book.client.get(f"/api/books/{book.id}/playback").json()["former"]
    assert (former["filename"], former["chapter"], former["track_index"], former["position"]) == (
        "03. c.mp3",
        1,
        1,
        300,
    )


def test_an_edit_of_order_writes_no_place(book):
    phone = Phone(book, "phone", True)
    phone.stops(1, 700)
    before = db._get_conn().execute("SELECT * FROM user_playback").fetchone()
    book.reorder(2, 1, 0)
    assert phone.opens() == ("02. b.mp3", 700)
    assert tuple(db._get_conn().execute("SELECT * FROM user_playback").fetchone()) == tuple(before)


def test_a_new_book_under_the_name_of_a_deleted_one_starts_anew(api_client):
    Phone(Book(api_client, "a.mp3", "b.mp3"), "phone", True).stops(1, 700)
    api_client.delete("/api/user/books/kobzar")
    again = Book(api_client, "x.mp3", "y.mp3")
    assert again.slug == "kobzar"
    assert api_client.get(f"/api/books/{again.id}/playback").json()["updated"] is None
