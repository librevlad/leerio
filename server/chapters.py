"""Chapters of a book the listener keeps on the server.

A file never changes its name: by it a device knows the chapter again, wherever it was moved and whatever it is called
now. The order and the names the listener chose stand in meta.json next to the files. An app that does not ask for them
has the files in the order of their names, as they have always been.
"""

import os
import re
from functools import partial
from pathlib import Path
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, Field, StringConstraints

from . import places
from .core import _load_json, _safe_json_write, editing_books, personal_audio_files


class Chapter(BaseModel):
    """One the book has, by its `path`, or an uploaded file, by its number among them"""

    path: str = ""
    upload: int = Field(-1, ge=-1)
    filename: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]


class Changes(BaseModel):
    chapters: list[Chapter] = Field(min_length=1)
    # Named one by one: a chapter the listener has not seen is not deleted
    removed: list[str] = []


def _path(file: Path, book_dir: Path) -> str:
    return str(file.relative_to(book_dir))


def _meta(book_dir: Path) -> dict:
    return _load_json(book_dir / "meta.json", dict)


def _chosen(book_dir: Path, files: list[Path]) -> list[tuple[int, str]]:
    """The number of the file and the name of the chapter, in the order the listener chose. New files go last."""
    numbers = {_path(file, book_dir): i for i, file in enumerate(files)}
    chapters = _meta(book_dir).get("chapters", [])
    chosen = [(numbers.pop(c["path"]), c["filename"]) for c in chapters if c["path"] in numbers]
    return chosen + [(i, files[i].name) for i in numbers.values()]


def _seconds(file: Path) -> float:
    from mutagen import File as MutagenFile

    try:
        audio = MutagenFile(str(file))
        return round(audio.info.length, 2) if audio and audio.info else 0.0
    except Exception:
        return 0.0


def listing(book_id: str, book_dir: Path) -> dict:
    files = personal_audio_files(book_dir)
    tracks = [
        {
            "index": i,
            "filename": file.name,
            "path": _path(file, book_dir),
            "duration": _seconds(file),
            "size_bytes": file.stat().st_size,
        }
        for i, file in enumerate(files)
    ]
    chapters = [{"track": i, "filename": filename} for i, filename in _chosen(book_dir, files)]
    return {"book_id": book_id, "count": len(tracks), "tracks": tracks, "chapters": chapters}


def number_of(book_dir: Path, path: str) -> int:
    """-1: there is no such chapter any more"""
    return next((i for i, file in enumerate(personal_audio_files(book_dir)) if _path(file, book_dir) == path), -1)


# ── Changing ──────────────────────────────────────────────────────


def _next_number(names: list[str]) -> str:
    """The file goes after all numbered `names`, in the order of strings: after 99 comes 991"""
    last = max((re.match(r"\d*", name).group() for name in names), default="")
    return str(int(last) + 1).zfill(len(last)) if last.strip("9") else f"{last}1"


def _check(changes: Changes, here: list[str], uploads: int) -> None:
    if sorted(c.upload for c in changes.chapters if not c.path) != list(range(uploads)):
        raise HTTPException(400, "Every new chapter needs a file of its own")
    if sorted([*(c.path for c in changes.chapters if c.path), *changes.removed]) != sorted(here):
        raise HTTPException(409, "The chapters have changed meanwhile")


def replace_file(file: Path, content: bytes) -> None:
    """Whoever reads it meanwhile never gets a half"""
    part = file.with_name(f"{file.name}.part")
    try:
        part.write_bytes(content)
        os.replace(part, file)
    finally:
        part.unlink(missing_ok=True)


def edit(book_dir: Path, details: dict, changes: Changes | None, uploads: list[tuple[str, bytes]]) -> None:
    """All or nothing: what the book is like is decided by one write of meta.json"""
    with editing_books:
        meta = _meta(book_dir) | details
        if not changes:
            return _safe_json_write(book_dir / "meta.json", meta)
        files = personal_audio_files(book_dir)
        here = [_path(file, book_dir) for file in files]
        _check(changes, here, len(uploads))
        order = [here[i] for i, _ in _chosen(book_dir, files)]
        # A place in a deleted chapter goes to the one that followed
        gone = meta.get("removed", {}) | {
            path: next((p for p in order[order.index(path) + 1 :] if p not in changes.removed), "")
            for path in changes.removed
        }
        chapters: list[dict] = []
        added: list[Path] = []
        try:
            for chapter in changes.chapters:
                path = chapter.path
                if not path:
                    name, content = uploads[chapter.upload]
                    # The name of a deleted file is not given again: for a device it would be the same chapter
                    path = f"{_next_number([*here, *gone, *(file.name for file in added)])}. {name}"
                    added.append(book_dir / path)
                    replace_file(added[-1], content)
                chapters.append({"path": path, "filename": chapter.filename})
            _safe_json_write(book_dir / "meta.json", meta | {"chapters": chapters, "removed": gone})
        except BaseException:
            for file in added:
                file.unlink(missing_ok=True)
            raise
        for path in gone:
            (book_dir / path).unlink(missing_ok=True)


# ── Places ────────────────────────────────────────────────────────


def _find(book_dir: Path, spot: dict) -> dict:
    """The place by the files that are here now: their numbers change when one comes or goes"""
    files = personal_audio_files(book_dir)
    names = [file.name for file in files]
    gone = _meta(book_dir).get("removed", {})
    index, name = spot["track_index"], spot["filename"]
    if name in gone:
        while name in gone:
            name = gone[name]
        first = next((i for i, _ in _chosen(book_dir, files)), 0)
        index = names.index(name) if name in names else first
        return {**spot, "track_index": index, "position": 0.0, "filename": "".join(names[index : index + 1])}
    if name in names and names[index : index + 1] != [name]:
        index = names.index(name)
    return {**spot, "track_index": index}


def _numbered(book_dir: Path, place: dict | None) -> dict | None:
    """Also says the number of the `chapter` in the order the listener chose"""
    if not place:
        return None
    numbers = {track: i for i, (track, _) in enumerate(_chosen(book_dir, personal_audio_files(book_dir)))}
    for spot in filter(None, (place, place["former"])):
        spot["chapter"] = numbers.get(spot["track_index"], spot["track_index"])
    return place


def place(user_id: str, book_id: str, book_dir: Path) -> dict | None:
    places.settle(user_id, book_id, partial(_find, book_dir))
    return _numbered(book_dir, places.get(user_id, book_id))


def save_place(user_id: str, book_id: str, book_dir: Path, sent: places.Place) -> dict:
    """The place by its file, whatever number the device knows it by"""
    places.settle(user_id, book_id, partial(_find, book_dir))

    def found(spot: places.Spot) -> places.Spot:
        return spot.model_copy(update=_find(book_dir, spot.model_dump(include={"track_index", "position", "filename"})))

    here = found(sent).model_copy(update={"former": sent.former and found(sent.former)})
    answer = places.save(user_id, book_id, here)
    is_renumbered = sent.chapter is None and here.track_index != sent.track_index
    if answer["by"] == sent.by and (is_renumbered or here.filename != sent.filename):
        answer = places.of_another(user_id, book_id)
    return _numbered(book_dir, answer)
