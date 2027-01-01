"""Where a listener stopped in each book.

A device says which place its own came after. Over that one it goes on; over another one, saved by another device
meanwhile, the later listening stays, and the place that gave way is kept to come back to.
"""

import json
import sqlite3
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from pydantic import BaseModel, Field

from . import db

# Seconds: a book that was only opened at an old place was not listened to
LISTENED = 30
# Of places that gave way
KEPT = 10
# When it is not known: any other place is later
LONG_AGO = datetime(1970, 1, 1, tzinfo=timezone.utc)


class Spot(BaseModel):
    track_index: int = Field(ge=0)
    position: float = Field(ge=0, allow_inf_nan=False)
    filename: str = Field("", max_length=1000)
    updated: datetime | None = None


class Place(Spot):
    # Its number in the order the listener chose: the app knows that the number of the file is another one
    chapter: int | None = Field(None, ge=0)
    # The time of the place of the server this one goes on from
    seen: datetime | None = None
    # Seconds listened to since then; earlier versions did not count
    heard: float | None = Field(None, ge=0, allow_inf_nan=False)
    # The same for as long as the device goes on from one place: an answer that was lost is not another device
    by: str = Field("", max_length=64)
    # The device's clock as this is sent, ms
    now: float | None = Field(None, gt=1e12, lt=1e13)
    # Left on the device for this one
    former: Spot | None = None


def _utc(time: datetime | str) -> datetime:
    if isinstance(time, str):
        time = datetime.fromisoformat(time)
    return time if time.tzinfo else time.replace(tzinfo=timezone.utc)


def _on_our_clock(time: datetime | None, sent: float | None, now: datetime) -> datetime | None:
    if time is None:
        return None
    ahead = datetime.fromtimestamp(sent / 1000, timezone.utc) - now if sent else timedelta()
    return max(LONG_AGO, min(now, _utc(time) - ahead))


def _near(a: dict, b: dict) -> bool:
    # The same number of another file is another chapter: one of the devices has fewer of them
    names = {a.get("filename") or b.get("filename"), b.get("filename") or a.get("filename")}
    is_same_chapter = a["track_index"] == b["track_index"] and len(names) == 1
    return is_same_chapter and abs(a["position"] - b["position"]) < LISTENED


def _spot(row: dict) -> dict:
    return {key: row[key] for key in ("track_index", "position", "filename", "updated")}


def _row(conn: sqlite3.Connection, user_id: str, book_id: int | str) -> dict | None:
    row = conn.execute("SELECT * FROM user_playback WHERE user_id = ? AND book_id = ?", (user_id, book_id)).fetchone()
    return dict(row) if row else None


def _shown(row: dict | None) -> dict | None:
    if not row or row["forgotten"]:
        return None
    former = json.loads(row["former"] or "[]")
    now = datetime.now(timezone.utc).isoformat()
    return _spot(row) | {"by": row["by"] or "", "former": former[0] if former else None, "now": now}


def get(user_id: str, book_id: int | str) -> dict | None:
    """The place, and the last one that gave way to it."""
    return _shown(_row(db._get_conn(), user_id, book_id))


def save(user_id: str, book_id: int | str, place: Place) -> dict:
    """The place that stays: this one, or a later one of another device."""
    now = datetime.now(timezone.utc)
    updated = _on_our_clock(place.updated, place.now, now)
    mine = {**place.model_dump(include={"track_index", "position", "filename"}), "updated": updated}
    with db.writing() as conn:
        there = _row(conn, user_id, book_id)
        was = _utc(there["updated"]) if there and there["updated"] else LONG_AGO
        former = json.loads(there["former"] or "[]") if there and not there["forgotten"] else []
        left = [place.former.model_dump(mode="json")] if place.former else []
        if there and not there["forgotten"]:
            is_same_device = bool(place.by) and place.by == there["by"]
            # What it has seen may be later than what an old copy of the database has
            has_seen = place.seen is not None and _utc(place.seen) >= was
            goes_on = has_seen or is_same_device or _near(mine, there)
            was_listened = updated is not None and (place.heard is None or place.heard >= LISTENED)
            if is_same_device and updated and updated < was:
                return _shown(there)
            if not goes_on:
                if was_listened and updated > was:
                    left.append(_spot(there))
                else:
                    # What gives way is this one; opened for a moment, it is no place to come back to
                    if was_listened or updated is None:
                        left.append(mine | {"updated": updated and updated.isoformat()})
                    mine = None
        kept = mine or there
        former = [*reversed(left), *former]
        former = [spot for i, spot in enumerate(former) if not any(_near(spot, other) for other in [kept, *former[:i]])]
        if mine:
            # Never the same time twice: devices know a place by it
            time = updated or LONG_AGO
            if there and time <= was:
                time = was + timedelta(milliseconds=1)
            row = {**mine, "updated": time.isoformat(), "by": place.by}
        else:
            row = {**_spot(there), "by": there["by"]}
        conn.execute(
            """INSERT INTO user_playback (user_id, book_id, track_index, position, filename, updated, by, former)
               VALUES (:user_id, :book_id, :track_index, :position, :filename, :updated, :by, :former)
               ON CONFLICT(user_id, book_id) DO UPDATE SET track_index = excluded.track_index,
               position = excluded.position, filename = excluded.filename, updated = excluded.updated,
               by = excluded.by, former = excluded.former, forgotten = 0""",
            {**row, "user_id": user_id, "book_id": book_id, "former": json.dumps(former[:KEPT], ensure_ascii=False)},
        )
        return _shown(_row(conn, user_id, book_id))


def forget(user_id: str, book_id: int | str) -> None:
    """Another device that still has the place learns that the book was deleted."""
    with db.writing() as conn:
        conn.execute(
            "UPDATE user_playback SET forgotten = 1, former = NULL WHERE user_id = ? AND book_id = ?",
            (user_id, book_id),
        )


def settle(user_id: str, book_id: str, find: Callable[[dict], dict]) -> None:
    """The files of the book have other numbers now: the place goes with its file, as a new one for the devices"""

    def settled(row: dict | None) -> tuple[dict, list[dict]] | None:
        if not row or row["forgotten"]:
            return None
        spot, former = _spot(row), json.loads(row["former"] or "[]")
        found = find(spot), [find(other) for other in former]
        return None if found == (spot, former) else found

    if not settled(_row(db._get_conn(), user_id, book_id)):
        return
    with db.writing() as conn:
        row = _row(conn, user_id, book_id)
        found = settled(row)
        if not found:
            return
        spot, former = found
        if spot != _spot(row):
            spot["updated"] = (_utc(row["updated"] or LONG_AGO) + timedelta(milliseconds=1)).isoformat()
        conn.execute(
            """UPDATE user_playback SET track_index = :track_index, position = :position, filename = :filename,
               updated = :updated, former = :former WHERE user_id = :user_id AND book_id = :book_id""",
            {**spot, "former": json.dumps(former, ensure_ascii=False), "user_id": user_id, "book_id": book_id},
        )


def of_another(user_id: str, book_id: str) -> dict:
    """The place under the name of no device: the one that has sent it takes it with its number as it is here"""
    with db.writing() as conn:
        conn.execute(
            "UPDATE user_playback SET by = ? WHERE user_id = ? AND book_id = ?",
            (uuid.uuid4().hex, user_id, book_id),
        )
        return _shown(_row(conn, user_id, book_id))
