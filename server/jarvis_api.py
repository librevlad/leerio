"""An opt-in, owner-scoped, durable outbox for explicitly shared listening notes."""

import hashlib
import hmac
import os
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from . import db
from .auth import get_current_user, get_optional_user

router = APIRouter(prefix="/api/integrations/jarvis")
MAX_PENDING = 1000


def _configuration() -> tuple[str, str]:
    owner = os.environ.get("LEERIO_JARVIS_OWNER_ID", "").strip()
    token = os.environ.get("LEERIO_JARVIS_TOKEN", "")
    return (owner, token) if owner and len(token) >= 32 else ("", "")


def _require_receiver(request: Request) -> str:
    owner, token = _configuration()
    if not owner:
        raise HTTPException(404, "Integration disabled")
    supplied = request.headers.get("authorization", "")
    expected = "Bearer " + token
    if not hmac.compare_digest(supplied.encode(), expected.encode()):
        raise HTTPException(401, "Invalid receiver credential")
    return owner


class ListeningNote(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


@router.get("/status")
def status(user: dict | None = Depends(get_optional_user)):
    owner, _ = _configuration()
    return {"enabled": bool(owner and user and user["user_id"] == owner)}


@router.post("/notes")
def enqueue(note: ListeningNote, user: dict = Depends(get_current_user)):
    owner, _ = _configuration()
    if not owner or user["user_id"] != owner:
        raise HTTPException(404, "Integration disabled")
    text = note.text.strip()
    if not text:
        raise HTTPException(422, "Empty note")
    note_id = hashlib.sha256(text.encode("utf-8")).hexdigest()
    conn = db._get_conn()
    with conn:
        conn.execute(
            """INSERT OR IGNORE INTO jarvis_inbox (user_id, note_id, text, created)
               SELECT ?, ?, ?, ?
               WHERE (SELECT COUNT(*) FROM jarvis_inbox WHERE user_id = ? AND delivered = 0) < ?""",
            (owner, note_id, text, datetime.now(timezone.utc).isoformat(), owner, MAX_PENDING),
        )
        row = conn.execute(
            "SELECT delivered FROM jarvis_inbox WHERE user_id = ? AND note_id = ?",
            (owner, note_id),
        ).fetchone()
        if row is None:
            raise HTTPException(429, "Inbox queue full")
    return {"id": note_id, "state": "delivered" if row["delivered"] else "queued"}


@router.get("/notes")
def pending(owner: str = Depends(_require_receiver)):
    rows = db._get_conn().execute(
        """SELECT note_id AS id, text, created FROM jarvis_inbox
           WHERE user_id = ? AND delivered = 0 ORDER BY created, note_id LIMIT 100""",
        (owner,),
    )
    return {"notes": [dict(row) for row in rows]}


@router.post("/notes/{note_id}/ack")
def acknowledge(note_id: str, owner: str = Depends(_require_receiver)):
    if not re.fullmatch(r"[a-f0-9]{64}", note_id):
        raise HTTPException(404, "Note not found")
    conn = db._get_conn()
    with conn:
        updated = conn.execute(
            "UPDATE jarvis_inbox SET delivered = 1, text = '' WHERE user_id = ? AND note_id = ?",
            (owner, note_id),
        )
        if not updated.rowcount:
            raise HTTPException(404, "Note not found")
    return {"ok": True}
