"""
server/tts_api.py — TTS API endpoints.

Handles document upload, TTS job creation, and progress polling.
"""

import logging
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from . import places
from .auth import get_current_user
from .core import UserData, make_slug
from .tts import drop_empty_book, get_voices, is_running, openai_available, start_tts_job, stop_tts_job

logger = logging.getLogger("leerio.tts")

router = APIRouter(prefix="/api/tts", tags=["tts"])

ALLOWED_EXTENSIONS = {".pdf", ".epub", ".txt", ".fb2"}


def _user_data(user: dict) -> UserData:
    return UserData(user["user_id"])


@router.get("/engines")
def list_engines():
    return [
        {"id": "edge", "name": "Edge TTS (Microsoft)", "available": True},
        {"id": "openai", "name": "OpenAI Compatible", "available": openai_available()},
    ]


@router.get("/voices")
def list_voices(engine: str = "edge"):
    return get_voices(engine)


@router.post("/convert")
async def start_conversion(
    title: str = Form(...),
    author: str = Form(""),
    voice: str = Form("ru-RU-DmitryNeural"),
    rate: str = Form("+0%"),
    engine: str = Form("edge"),
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    # Validate engine
    if engine not in ("edge", "openai"):
        raise HTTPException(400, f"Unknown engine: {engine}")
    if engine == "openai" and not openai_available():
        raise HTTPException(400, "OpenAI TTS is not configured")

    # Validate file extension
    if not file.filename:
        raise HTTPException(400, "No filename provided")
    ext = Path(file.filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(400, f"Unsupported format: {ext}. Allowed: {', '.join(ALLOWED_EXTENSIONS)}")

    # Validate voice
    valid_voices = {v["id"] for v in get_voices(engine)}
    if voice not in valid_voices:
        raise HTTPException(400, f"Unknown voice: {voice}")

    ud = _user_data(user)
    slug = make_slug(title, author)

    # Ensure unique slug (atomic mkdir to avoid TOCTOU race)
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

    # Save uploaded document to temp location
    temp_dir = ud.dir / "tmp"
    temp_dir.mkdir(exist_ok=True)
    source_path = temp_dir / f"{slug}{ext}"
    content = await file.read()
    source_path.write_bytes(content)

    # Create job
    job_id = str(uuid.uuid4())[:8]
    job = ud.tts_job_create(job_id, title, author, voice, slug)

    # Start background task
    start_tts_job(ud, job_id, source_path, voice, slug, title, author, rate, engine)

    logger.info("TTS conversion started: job=%s, slug=%s, voice=%s", job_id, slug, voice)
    return job


def _shown(job: dict) -> dict:
    """A server that was stopped has not said that the job ended with it"""
    if job["status"] != "processing" or is_running(job["id"]):
        return job
    return {**job, "status": "error", "error": "Interrupted"}


@router.get("/jobs")
def list_jobs(user: dict = Depends(get_current_user)):
    ud = _user_data(user)
    return [_shown(job) for job in ud.tts_jobs_load()]


@router.get("/jobs/{job_id}")
def get_job(job_id: str, user: dict = Depends(get_current_user)):
    ud = _user_data(user)
    job = ud.tts_job_get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return _shown(job)


@router.delete("/jobs/{job_id}")
async def remove_job(job_id: str, user: dict = Depends(get_current_user)):
    """A running job stops and takes its unfinished book along. Of one that has ended only the record goes."""
    ud = _user_data(user)
    if not ud.tts_job_get(job_id):
        raise HTTPException(404, "Job not found")
    was_running = await stop_tts_job(job_id)
    job = ud.tts_job_get(job_id)
    if not job:  # cancelled on another device while it was stopping
        raise HTTPException(404, "Job not found")
    # Started once more under the same name: the book is that job's now
    if any(other["slug"] == job["slug"] and is_running(other["id"]) for other in ud.tts_jobs_load()):
        ud.tts_job_delete(job_id)
        return {"ok": True}
    if was_running and job["status"] == "processing":
        ud.user_book_delete(job["slug"])
        places.forget(user["user_id"], f"ub:{user['user_id']}:{job['slug']}")
    else:
        drop_empty_book(ud, job["slug"])
    # A server that was stopped has not cleaned up after itself
    for left in [*(ud.dir / "tmp").glob(f"{job['slug']}.*"), *(ud.books_dir / job["slug"]).glob("*.mp3.part")]:
        left.unlink(missing_ok=True)
    ud.tts_job_delete(job_id)
    return {"ok": True}
