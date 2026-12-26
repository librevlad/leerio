"""
server/upload.py — User book upload API.

Handles personal audiobook uploads (MP3 files) with metadata.
"""

import io
import logging
import re
import zipfile
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, StringConstraints

from . import db
from .auth import get_current_user
from .constants import (
    FREE_BOOK_LIMIT,
    MAX_COVER_SIZE,
    MAX_UPLOAD_SIZE,
    VALID_AUDIO_EXTENSIONS,
    VALID_AUDIO_HEADERS,
    VALID_IMAGE_HEADERS,
)
from .core import UserData, estimate_personal_duration_hours, folder_size_mb, make_slug, personal_audio_files

logger = logging.getLogger("leerio.upload")


def _sanitize_filename(name: str) -> str:
    """Strip path separators, traversal, and control chars from filename."""
    name = Path(name).name  # strip directory components
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)  # replace unsafe chars
    return name or "track.mp3"


class BookEditRequest(BaseModel):
    """Title and author as the listener wants to see them."""

    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    author: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""


router = APIRouter(prefix="/api/user/books", tags=["user-books"])


def _user_data(user: dict) -> UserData:
    return UserData(user["user_id"])


@router.get("")
def list_user_books(user: dict = Depends(get_current_user)):
    uid = user["user_id"]
    ud = _user_data(user)
    books = ud.user_books_list()
    result = []
    for b in books:
        book_dir = Path(b["path"])
        book_id = f"ub:{uid}:{b['slug']}"
        result.append(
            {
                "id": book_id,
                "slug": b["slug"],
                "title": b.get("title", ""),
                "author": b.get("author", ""),
                "reader": b.get("reader", ""),
                "source": b.get("source", "upload"),
                "created_at": b.get("created_at", ""),
                "is_personal": True,
                "has_cover": (book_dir / "cover.jpg").exists(),
                "mp3_count": len(personal_audio_files(book_dir)),
            }
        )

    # Include owned catalog books (migrated from public catalog)
    owned = db.get_owned_books(uid)
    for b in owned:
        result.append(
            {
                "id": str(b["id"]),
                "slug": b["slug"],
                "title": b["title"],
                "author": b["author"],
                "reader": b.get("reader", ""),
                "source": "catalog",
                "category": b.get("category", ""),
                "created_at": b.get("created_at", ""),
                "is_personal": True,
                "has_cover": bool(b.get("has_cover")),
                "mp3_count": b.get("mp3_count", 0),
                "duration_hours": b.get("duration_hours"),
                "size_mb": b.get("size_mb"),
                "description": b.get("description", ""),
            }
        )

    return result


async def _extract_audio_files(files: list[UploadFile]) -> list[tuple[str, bytes]]:
    """Validate and extract audio files from uploads (supports ZIP)."""
    audio_files: list[tuple[str, bytes]] = []
    for f in files:
        if not f.filename:
            raise HTTPException(400, "Missing filename")
        ext = "." + f.filename.rsplit(".", 1)[-1].lower() if "." in f.filename else ""

        if ext == ".zip":
            zip_data = await f.read(MAX_UPLOAD_SIZE + 1)
            if len(zip_data) > MAX_UPLOAD_SIZE:
                raise HTTPException(413, "ZIP too large (max 500 MB)")
            try:
                with zipfile.ZipFile(io.BytesIO(zip_data)) as zf:
                    for info in sorted(zf.infolist(), key=lambda i: i.filename):
                        if info.is_dir():
                            continue
                        name = Path(info.filename).name
                        zext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
                        if zext in VALID_AUDIO_EXTENSIONS:
                            audio_files.append((name, zf.read(info)))
            except zipfile.BadZipFile:
                raise HTTPException(400, f"Invalid ZIP file: {f.filename}")
        elif ext in VALID_AUDIO_EXTENSIONS:
            header = await f.read(12)
            await f.seek(0)
            if not any(header[offset:].startswith(h) for h in VALID_AUDIO_HEADERS for offset in (0, 4)):
                raise HTTPException(400, f"Invalid audio file: {f.filename}")
            content = await f.read(MAX_UPLOAD_SIZE + 1)
            if len(content) > MAX_UPLOAD_SIZE:
                raise HTTPException(413, "File too large (max 500 MB)")
            audio_files.append((_sanitize_filename(f.filename or "track.mp3"), content))
        else:
            raise HTTPException(400, f"Unsupported format: {f.filename}. Allowed: MP3, M4A, M4B, OGG, FLAC, WAV, ZIP")

    if not audio_files:
        raise HTTPException(400, "No audio files found")
    return audio_files


async def _save_book(
    ud: UserData,
    user: dict,
    title: str,
    author: str,
    reader: str,
    audio_files: list[tuple[str, bytes]],
    cover: UploadFile | None,
    source: str,
) -> dict:
    """Create book directory, save tracks and cover, return response."""
    slug = make_slug(title, author)

    for attempt in range(100):
        candidate = slug if attempt == 0 else f"{slug}-{attempt + 1}"
        try:
            (ud.books_dir / candidate).mkdir(parents=True, exist_ok=False)
            slug = candidate
            break
        except FileExistsError:
            continue
    else:
        raise HTTPException(409, "Could not create unique book directory")

    book_dir = ud.user_book_create(slug, title, author, reader, source=source)

    # Tracks are played in the order of their names
    digits = max(2, len(str(len(audio_files))))
    for i, (name, content) in enumerate(audio_files, 1):
        safe_name = _sanitize_filename(name)
        filename = f"{i:0{digits}d}. {safe_name}"
        (book_dir / filename).write_bytes(content)
        logger.info("Saved track: %s (%d bytes)", filename, len(content))

    if cover and cover.filename:
        cover_data = await cover.read(MAX_COVER_SIZE + 1)
        if len(cover_data) > MAX_COVER_SIZE:
            logger.warning("Cover too large (%d bytes), skipping", len(cover_data))
        elif cover_data and any(cover_data.startswith(h) for h in VALID_IMAGE_HEADERS):
            (book_dir / "cover.jpg").write_bytes(cover_data)

    book_id = f"ub:{user['user_id']}:{slug}"
    logger.info("Book %s: %s by user %s", source, book_id, user["user_id"])

    return {
        "id": book_id,
        "slug": slug,
        "title": title,
        "author": author,
        "reader": reader,
        "source": source,
        "is_personal": True,
    }


@router.post("")
async def upload_book(
    title: str = Form(...),
    author: str = Form(""),
    reader: str = Form(""),
    files: list[UploadFile] = File(...),
    cover: UploadFile | None = File(None),
    user: dict = Depends(get_current_user),
):
    ud = _user_data(user)

    if user.get("plan", "free") == "free":
        current_count = len(ud.user_books_list())
        if current_count >= FREE_BOOK_LIMIT:
            raise HTTPException(
                403,
                {"error": "limit_reached", "limit": FREE_BOOK_LIMIT, "count": current_count},
            )

    audio_files = await _extract_audio_files(files)
    return await _save_book(ud, user, title, author, reader, audio_files, cover, source="upload")


@router.post("/cloud-sync")
async def cloud_sync_book(
    title: str = Form(...),
    author: str = Form(""),
    files: list[UploadFile] = File(...),
    cover: UploadFile | None = File(None),
    user: dict = Depends(get_current_user),
):
    """Upload a local book to cloud for sync. Premium only, no free-tier limit."""
    if user.get("plan", "free") != "premium":
        raise HTTPException(403, {"error": "premium_required"})

    ud = _user_data(user)
    audio_files = await _extract_audio_files(files)
    return await _save_book(ud, user, title, author, "", audio_files, cover, source="cloud-sync")


@router.get("/{slug}")
def get_user_book(slug: str, user: dict = Depends(get_current_user)):
    ud = _user_data(user)
    meta = ud.user_book_get(slug)
    if not meta:
        raise HTTPException(404, "Book not found")

    book_dir = Path(meta["path"])
    book_id = f"ub:{user['user_id']}:{slug}"

    dur = estimate_personal_duration_hours(book_dir)

    return {
        "id": book_id,
        "slug": slug,
        "title": meta.get("title", ""),
        "author": meta.get("author", ""),
        "reader": meta.get("reader", ""),
        "source": meta.get("source", "upload"),
        "created_at": meta.get("created_at", ""),
        "is_personal": True,
        "has_cover": (book_dir / "cover.jpg").exists(),
        "mp3_count": len(personal_audio_files(book_dir)),
        "size_mb": round(folder_size_mb(book_dir), 1),
        "duration_hours": dur,
    }


@router.put("/{slug}")
def update_user_book(slug: str, req: BookEditRequest, user: dict = Depends(get_current_user)):
    if not _user_data(user).user_book_update(slug, req.title, req.author):
        raise HTTPException(404, "Book not found")
    return {"ok": True}


@router.delete("/{slug}")
def delete_user_book(slug: str, user: dict = Depends(get_current_user)):
    ud = _user_data(user)
    if not ud.user_book_delete(slug):
        raise HTTPException(404, "Book not found")
    logger.info("Book deleted: %s by user %s", slug, user["user_id"])
    return {"ok": True}


@router.get("/{slug}/tracks")
def get_user_book_tracks(slug: str, user: dict = Depends(get_current_user)):
    ud = _user_data(user)
    meta = ud.user_book_get(slug)
    if not meta:
        raise HTTPException(404, "Book not found")

    book_dir = Path(meta["path"])
    audio_files = personal_audio_files(book_dir)
    tracks = []
    for i, f in enumerate(audio_files):
        dur = 0.0
        try:
            from mutagen import File as MutagenFile

            audio = MutagenFile(str(f))
            if audio and audio.info:
                dur = audio.info.length
        except (OSError, Exception):
            pass
        tracks.append(
            {
                "index": i,
                "filename": f.name,
                "path": str(f.relative_to(book_dir)),
                "duration": round(dur, 2),
                "size_bytes": f.stat().st_size,
            }
        )

    book_id = f"ub:{user['user_id']}:{slug}"
    return {"book_id": book_id, "count": len(tracks), "tracks": tracks}


@router.get("/{slug}/cover")
def get_user_book_cover(slug: str, user: dict = Depends(get_current_user)):
    ud = _user_data(user)
    meta = ud.user_book_get(slug)
    if not meta:
        raise HTTPException(404, "Book not found")

    cover = Path(meta["path"]) / "cover.jpg"
    if not cover.exists():
        raise HTTPException(404, "No cover")
    return FileResponse(str(cover), media_type="image/jpeg")
