"""What a listener keeps about books: statuses, notes, tags, ratings, progress, bookmarks, quotes, collections.

A device reads all of it at once with the version of each record, puts it together with its own, and sends back what
has to change along with the version it has read. A record that has another version by then is not written: another
device was first, and the sender reads again and puts its change together with that one. There is no other way to
write a record, so no device replaces what it has not seen.

A book is a number of the catalog, or a folder with sound on the listener's own device, `fs:` and the name of the
folder. Of such a book the server knows only what the listener keeps about it: installed again, the app finds the same
folder and takes the records back.
"""

import json
import re
import sqlite3
from collections.abc import Iterable
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field, TypeAdapter, ValidationError

from . import db
from .core import BOOK_STATUSES


class Write(BaseModel):
    kind: str
    # The book, or the name of a bookmark, a quote, a collection
    key: str = Field(min_length=1, max_length=2100)
    # The version this one takes the place of, None where the server had no such record
    expected: str | None = None
    # What the device will know its write by, should the answer be lost
    mark: str = Field(pattern=r"^[0-9a-f]{8,32}$")
    # None deletes
    value: Any = None


class Moved(Exception):
    """Written for another server's database, not this one."""


ALL_KINDS = ("statuses", "notes", "tags", "ratings", "progress", "bookmarks", "quotes", "collections", "settings")


# A name as long as one of a file may be, or the whole path in hex where two folders have one name
_FOLDER_BOOK = re.compile(r"fs:([^\x00-\x1f]{1,255}|path:([0-9a-f]{2}){1,1024})")


def is_folder_book(book: str | int) -> bool:
    return isinstance(book, str) and bool(_FOLDER_BOOK.fullmatch(book))


# ── Reading ───────────────────────────────────────────────────────


_BY_BOOK = {
    "statuses": "SELECT book_id AS key, status AS value, updated FROM user_book_status WHERE user_id = ?",
    "notes": "SELECT book_id AS key, note AS value, NULL AS updated FROM user_notes WHERE user_id = ?",
    # The latest one counts
    "ratings": "SELECT book_id AS key, rating AS value, ts AS updated FROM user_history WHERE user_id = ?"
    " AND book_id IS NOT NULL AND action IN ('rated', 'done') AND rating > 0",
    "progress": "SELECT book_id AS key, percent AS value, updated FROM user_progress WHERE user_id = ? AND percent > 0",
}


_BOOK_KINDS = {*_BY_BOOK, "tags"}


def _values(conn: sqlite3.Connection, user_id: str, kind: str, key: str | None = None) -> dict[str, dict]:
    """Key → value, and the time kept in the row itself, for rows older than versions are. Only `key`, if given."""

    def rows(sql: str, column: str, order: str):
        only, params = ("", (user_id,)) if key is None else (f" AND {column} = ?", (user_id, key))
        return conn.execute(f"{sql}{only} ORDER BY {order}", params)

    if kind in _BOOK_KINDS:
        folders = rows(f"SELECT * FROM user_folder_records WHERE kind = '{kind}' AND user_id = ?", "book", "book")
        kept = {r["book"]: {"value": json.loads(r["value"]), "updated": None} for r in folders}
    if kind in _BY_BOOK:
        found = rows(_BY_BOOK[kind], "book_id", "updated")
        return kept | {str(r["key"]): {"value": r["value"], "updated": r["updated"]} for r in found}
    if kind == "tags":
        tags: dict[str, dict] = kept
        for r in rows("SELECT book_id, tag FROM user_tags WHERE user_id = ?", "book_id", "rowid"):
            tags.setdefault(str(r["book_id"]), {"value": [], "updated": None})["value"].append(r["tag"])
        return tags
    if kind == "bookmarks":
        marks = rows("SELECT * FROM user_bookmarks WHERE user_id = ?", "uid", "id")
        return {r["uid"]: {"value": _bookmark(r), "updated": r["created_at"]} for r in marks}
    if kind == "quotes":
        quotes = rows("SELECT * FROM user_quotes WHERE user_id = ?", "uid", "id")
        return {r["uid"]: {"value": _quote(r), "updated": r["ts"]} for r in quotes}
    if kind == "settings":
        return {}
    collections = rows("SELECT * FROM user_collections WHERE user_id = ?", "uid", "id").fetchall()
    return {r["uid"]: {"value": _collection(conn, r), "updated": r["updated"]} for r in collections}


def _bookmark(row: sqlite3.Row) -> dict:
    return {
        "book_id": row["book_id"],
        "track": row["track_index"],
        "filename": row["filename"],
        "time": row["position"],
        "note": row["note"],
        "ts": row["created_at"],
    }


def _quote(row: sqlite3.Row) -> dict:
    return {key: row[key] for key in ("text", "book", "author", "book_id", "ts")}


def _collection(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    rows = conn.execute("SELECT book_id FROM collection_books WHERE collection_id = ? ORDER BY rowid", (row["id"],))
    books = [r["book_id"] for r in rows]
    # Folders stand at the places they were put at
    for place, folder in json.loads(row["folders"] or "[]"):
        books.insert(place, folder)
    return {
        "name": row["name"],
        "description": row["description"],
        "books": books,
        "ts": row["created_at"],
    }


def read(user_id: str, kinds: Iterable[str] = ALL_KINDS) -> dict:
    """The records of `kinds` as they are at one moment:
    {server, now, records: {kind: {key: {value, rev, updated, deleted, history, trimmed}}}, places: {book: time},
    gone: [book, …]}

    No `value` — deleted, or the usual settings; no `rev` — written by an earlier version; `history` holds the versions
    before `rev`, oldest first, `trimmed` says that there were more. `now` is by the same clock as the versions."""
    with db.reading() as conn:
        records = {kind: _values(conn, user_id, kind) for kind in ALL_KINDS if kind in kinds}
        settings = conn.execute("SELECT * FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
        for change in conn.execute("SELECT * FROM user_changes WHERE user_id = ?", (user_id,)):
            kind = change["kind"]
            if kind not in kinds:
                continue
            record = records.setdefault(kind, {}).setdefault(change["key"], {})
            record |= {"rev": change["rev"], "updated": change["updated"], "deleted": bool(change["deleted"])}
            if kind not in db.WITHOUT_HISTORY:
                record["history"] = change["history"].split(",") if change["history"] else []
                record["trimmed"] = len(record["history"]) == db.HISTORY_LENGTH
            if kind == "progress":
                record["deleted"] = "value" not in record
            elif kind == "settings" and settings:
                record["value"] = {key: settings[key] for key in ("yearly_goal", "playback_speed")}
        places = conn.execute("SELECT book_id, updated, forgotten FROM user_playback WHERE user_id = ?", (user_id,))
        places = places.fetchall()
        return {
            "server": db.server_id(conn),
            "now": db.now(conn),
            "records": records,
            "places": {str(r["book_id"]): r["updated"] for r in places if not r["forgotten"]},
            "gone": [str(r["book_id"]) for r in places if r["forgotten"]],
        }


def of_book(user_id: str, book_id: int) -> dict[str, Any]:
    """Kind → value, of the records kept about one book."""
    conn = db._get_conn()
    found = {kind: _values(conn, user_id, kind, str(book_id)) for kind in (*_BY_BOOK, "tags")}
    return {kind: rows[str(book_id)]["value"] for kind, rows in found.items() if rows}


# ── Writing ───────────────────────────────────────────────────────


def _has_book(conn: sqlite3.Connection, user_id: str, book_id: str | int) -> bool:
    visible, params = db._visibility_filter(user_id)
    return bool(conn.execute(f"SELECT 1 FROM books WHERE id = ? AND {visible}", (book_id, *params)).fetchone())


def _knows(conn: sqlite3.Connection, user_id: str, book: str | int) -> bool:
    return is_folder_book(book) or _has_book(conn, user_id, book)


def _put_of_folder(conn: sqlite3.Connection, user_id: str, kind: str, book: str, value: Any):
    if value is None or value == []:
        conn.execute(
            "DELETE FROM user_folder_records WHERE user_id = ? AND kind = ? AND book = ?", (user_id, kind, book)
        )
        return
    conn.execute(
        """INSERT INTO user_folder_records (user_id, kind, book, value) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, kind, book) DO UPDATE SET value = excluded.value""",
        (user_id, kind, book, json.dumps(value, ensure_ascii=False)),
    )


def _put_row(conn: sqlite3.Connection, table: str, column: str, user_id: str, key: str, value: Any, timed: bool):
    if value is None:
        conn.execute(f"DELETE FROM {table} WHERE user_id = ? AND book_id = ?", (user_id, key))
        return
    updated = (", updated", ", datetime('now')", ", updated = excluded.updated") if timed else ("", "", "")
    conn.execute(
        f"""INSERT INTO {table} (user_id, book_id, {column}{updated[0]}) VALUES (?, ?, ?{updated[1]})
            ON CONFLICT(user_id, book_id) DO UPDATE SET {column} = excluded.{column}{updated[2]}""",
        (user_id, key, value),
    )


_IN_HISTORY = {
    "want_to_read": ("inbox", "Хочу прочесть"),
    "reading": ("listen", "Слушаю"),
    "paused": ("pause", "На паузе"),
    "done": ("done", "Прослушано"),
    "rejected": ("reject", "Забраковано"),
}


def _put_status(conn: sqlite3.Connection, user_id: str, key: str, status: str | None):
    before = conn.execute(
        "SELECT status FROM user_book_status WHERE user_id = ? AND book_id = ?", (user_id, key)
    ).fetchone()
    _put_row(conn, "user_book_status", "status", user_id, key, status, timed=True)
    if status:
        action, label = _IN_HISTORY[status]
        conn.execute(
            "INSERT INTO user_history (user_id, action, book_id, book_title, detail)"
            " SELECT ?, ?, id, title, ? FROM books WHERE id = ?",
            (user_id, action, label, key),
        )
    if status == "done":
        _set_progress(conn, user_id, key, 100)
    elif before and before["status"] == "done":
        _set_progress(conn, user_id, key, _heard(conn, user_id, key))


def _set_progress(conn: sqlite3.Connection, user_id: str, key: str, percent: int):
    _put_progress(conn, user_id, key, percent or None)
    db.note_change(conn, user_id, "progress", key, deleted=not percent)


def _heard(conn: sqlite3.Connection, user_id: str, key: str) -> int:
    """How far the book was listened to, by the saved place."""
    tracks = conn.execute("SELECT duration FROM tracks WHERE book_id = ? ORDER BY idx", (key,)).fetchall()
    place = conn.execute(
        "SELECT track_index, position FROM user_playback WHERE user_id = ? AND book_id = ? AND NOT forgotten",
        (user_id, key),
    ).fetchone()
    total = sum(t["duration"] or 0 for t in tracks)
    if not place or not total:
        return 0
    heard = sum(t["duration"] or 0 for t in tracks[: place["track_index"]]) + place["position"]
    return min(100, round(heard / total * 100))


def _put_note(conn: sqlite3.Connection, user_id: str, key: str, note: str | None):
    _put_row(conn, "user_notes", "note", user_id, key, note, timed=False)


def _put_progress(conn: sqlite3.Connection, user_id: str, key: str, percent: int | None):
    _put_row(conn, "user_progress", "percent", user_id, key, percent, timed=True)


def _put_tags(conn: sqlite3.Connection, user_id: str, key: str, tags: list[str] | None):
    conn.execute("DELETE FROM user_tags WHERE user_id = ? AND book_id = ?", (user_id, key))
    conn.executemany(
        "INSERT OR IGNORE INTO user_tags (user_id, book_id, tag) VALUES (?, ?, ?)",
        [(user_id, key, tag.strip()) for tag in tags or [] if tag.strip()],
    )


def _put_rating(conn: sqlite3.Connection, user_id: str, key: str, rating: int | None):
    conn.execute("DELETE FROM user_history WHERE user_id = ? AND book_id = ? AND action = 'rated'", (user_id, key))
    if rating is None:
        conn.execute(
            "UPDATE user_history SET rating = 0 WHERE user_id = ? AND book_id = ? AND action = 'done'", (user_id, key)
        )
        return
    conn.execute(
        "INSERT INTO user_history (user_id, book_id, action, rating, ts) VALUES (?, ?, 'rated', ?, datetime('now'))",
        (user_id, key, rating),
    )


def _put_entry(conn: sqlite3.Connection, table: str, user_id: str, uid: str, columns: dict[str, Any]) -> int:
    row = conn.execute(f"SELECT id FROM {table} WHERE user_id = ? AND uid = ?", (user_id, uid)).fetchone()
    if row:
        conn.execute(
            f"UPDATE {table} SET {', '.join(f'{c} = ?' for c in columns)} WHERE id = ?", (*columns.values(), row["id"])
        )
        return row["id"]
    names = ["user_id", "uid", *columns]
    cursor = conn.execute(
        f"INSERT INTO {table} ({', '.join(names)}) VALUES ({', '.join('?' for _ in names)})",
        (user_id, uid, *columns.values()),
    )
    return cursor.lastrowid


def _drop_entry(conn: sqlite3.Connection, table: str, user_id: str, uid: str):
    conn.execute(f"DELETE FROM {table} WHERE user_id = ? AND uid = ?", (user_id, uid))


def _check_folder(book: str) -> str:
    if not is_folder_book(book):
        raise ValueError("Neither a number nor a folder")
    return book


Book = int | Annotated[str, AfterValidator(_check_folder)]


class Bookmark(BaseModel):
    book_id: Book
    track: int = Field(ge=0)
    # Of its chapter: devices may have other files of a folder, or the same ones under other numbers
    filename: str | None = Field(None, max_length=1000)
    time: float = Field(ge=0, allow_inf_nan=False)
    note: str = ""
    ts: str = Field("", max_length=40)


class Quote(BaseModel):
    text: str = Field(min_length=1, max_length=100_000)
    book: str
    author: str = ""
    book_id: Book | None = None
    ts: str = Field("", max_length=40)


class Collection(BaseModel):
    name: str
    description: str = ""
    books: list[Book] = []
    ts: str = Field("", max_length=40)


def _put_bookmark(conn: sqlite3.Connection, user_id: str, uid: str, mark: Bookmark | None):
    if mark is None:
        return _drop_entry(conn, "user_bookmarks", user_id, uid)
    # An earlier version of the app does not send the name: it stays for as long as the chapter does
    known = conn.execute(
        "SELECT filename FROM user_bookmarks WHERE user_id = ? AND uid = ? AND book_id = ? AND track_index = ?",
        (user_id, uid, mark.book_id, mark.track),
    ).fetchone()
    columns = {
        "book_id": mark.book_id,
        "track_index": mark.track,
        "filename": mark.filename or (known and known["filename"]),
        "position": mark.time,
        "note": mark.note,
    }
    _put_entry(conn, "user_bookmarks", user_id, uid, columns | ({"created_at": mark.ts} if mark.ts else {}))


def _put_quote(conn: sqlite3.Connection, user_id: str, uid: str, quote: Quote | None):
    if quote is None:
        return _drop_entry(conn, "user_quotes", user_id, uid)
    columns = quote.model_dump(include={"text", "book", "author", "book_id"})
    _put_entry(conn, "user_quotes", user_id, uid, columns | ({"ts": quote.ts} if quote.ts else {}))


def _put_collection(conn: sqlite3.Connection, user_id: str, uid: str, collection: Collection | None):
    if collection is None:
        return _drop_entry(conn, "user_collections", user_id, uid)
    # A book may be deleted while a phone was offline: OR IGNORE does not cover foreign keys
    books = [b for b in dict.fromkeys(collection.books) if _knows(conn, user_id, b)]
    folders = [(place, b) for place, b in enumerate(books) if is_folder_book(b)]
    columns = collection.model_dump(include={"name", "description"}) | {
        "updated": db.now(conn),
        "folders": json.dumps(folders, ensure_ascii=False),
    }
    entry_id = _put_entry(
        conn, "user_collections", user_id, uid, columns | ({"created_at": collection.ts} if collection.ts else {})
    )
    conn.execute("DELETE FROM collection_books WHERE collection_id = ?", (entry_id,))
    conn.executemany(
        "INSERT INTO collection_books (collection_id, book_id) VALUES (?, ?)",
        [(entry_id, b) for b in books if not is_folder_book(b)],
    )


# Kind → the shape of its value and the way it is written
_KINDS = {
    "statuses": (TypeAdapter(Literal[tuple(BOOK_STATUSES)]), _put_status),
    "notes": (TypeAdapter(Annotated[str, Field(min_length=1)]), _put_note),
    "tags": (TypeAdapter(list[str]), _put_tags),
    "ratings": (TypeAdapter(Annotated[int, Field(ge=1, le=5)]), _put_rating),
    "progress": (TypeAdapter(Annotated[int, Field(ge=1, le=100)]), _put_progress),
    "bookmarks": (TypeAdapter(Bookmark), _put_bookmark),
    "quotes": (TypeAdapter(Quote), _put_quote),
    "collections": (TypeAdapter(Collection), _put_collection),
}
_LISTS = {"bookmarks", "quotes", "collections"}


def _value(conn: sqlite3.Connection, user_id: str, write: Write) -> Any:
    return _values(conn, user_id, write.kind, write.key).get(write.key, {}).get("value")


def _write(conn: sqlite3.Connection, user_id: str, write: Write) -> dict:
    if write.kind not in _KINDS:
        return {"refused": True}
    shape, put = _KINDS[write.kind]
    if db.version_of(conn, user_id, write.kind, write.key) != write.expected:
        return {"conflict": True}
    value = None
    if write.value is not None:
        try:
            value = shape.validate_python(write.value)
        except ValidationError:
            return {"refused": True}
        book = value.book_id if write.kind == "bookmarks" else None if write.kind in _LISTS else write.key
        # Gone from the catalog while the phone was offline
        if book is not None and not _knows(conn, user_id, book):
            return {"refused": True}
    before = _value(conn, user_id, write)
    if write.kind in _BOOK_KINDS and is_folder_book(write.key):
        _put_of_folder(conn, user_id, write.kind, write.key, value)
    else:
        put(conn, user_id, write.key, value)
    kept = _value(conn, user_id, write)
    # A device tells of a book in a collection again until this server has it: that alone is no change
    if write.expected and kept == before:
        return {"rev": write.expected, "value": kept}
    rev = db.note_change(conn, user_id, write.kind, write.key, deleted=kept is None, mark=write.mark)
    return {"rev": rev, "value": kept}


def write(user_id: str, server: str, writes: list[Write]) -> list[dict]:
    """All of them at one moment, each on its own: {rev, value} as it is kept, {conflict} — another version is there,
    {refused} — there can be no such record here."""
    with db.writing() as conn:
        if server != db.server_id(conn):
            raise Moved
        return [_write(conn, user_id, one) for one in writes]
