"""
server/payments.py — Paddle payment integration.

Handles webhook events from Paddle to update user subscription status.
Frontend uses Paddle.js checkout overlay (no server-side session creation needed).
"""

import hashlib
import hmac
import logging
import os
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from . import db

logger = logging.getLogger("leerio.payments")

router = APIRouter(prefix="/api/payments", tags=["payments"])

PADDLE_WEBHOOK_SECRET = os.environ.get("PADDLE_WEBHOOK_SECRET", "")


def _verify_signature(raw_body: bytes, signature: str) -> bool:
    """Verify Paddle webhook signature."""
    if not PADDLE_WEBHOOK_SECRET:
        logger.error("PADDLE_WEBHOOK_SECRET not set, rejecting webhook")
        return False

    # Paddle sends: ts=timestamp;h1=hash
    parts = dict(p.split("=", 1) for p in signature.split(";") if "=" in p)
    ts = parts.get("ts", "")
    h1 = parts.get("h1", "")

    if not ts or not h1:
        return False

    try:
        timestamp = int(ts)
        if abs(time.time() - timestamp) > 300:
            return False
        signed_payload = ts.encode("ascii") + b":" + raw_body
    except (ValueError, UnicodeError):
        return False
    expected = hmac.new(PADDLE_WEBHOOK_SECRET.encode(), signed_payload, hashlib.sha256).hexdigest()
    if len(h1) != 64 or any(c not in "0123456789abcdefABCDEF" for c in h1):
        return False

    return hmac.compare_digest(expected, h1)


@router.post("/paddle-webhook")
async def paddle_webhook(request: Request):
    """Handle Paddle webhook events."""
    raw_body = await request.body()
    signature = request.headers.get("paddle-signature", "")

    if not PADDLE_WEBHOOK_SECRET:
        raise HTTPException(503, "Payment verification unavailable")
    if not _verify_signature(raw_body, signature):
        raise HTTPException(403, "Invalid signature")

    import json

    try:
        data = json.loads(raw_body)
    except json.JSONDecodeError:
        raise HTTPException(400, "Invalid JSON")

    event_type = data.get("event_type", "")
    event_data = data.get("data", {})

    logger.info("Paddle event: %s", event_type)

    # Extract customer email from event
    customer = event_data.get("customer", {})
    email = customer.get("email", "")
    paddle_customer_id = customer.get("id") or event_data.get("customer_id", "")

    if not email:
        # Try custom_data passthrough
        custom = event_data.get("custom_data", {})
        email = custom.get("email", "")

    if event_type == "subscription.activated":
        _activate_premium(email, paddle_customer_id)
    elif event_type == "subscription.updated":
        status = event_data.get("status", "")
        if status == "active":
            _activate_premium(email, paddle_customer_id)
        elif status in ("canceled", "past_due", "paused"):
            _deactivate_premium(email, paddle_customer_id)
    elif event_type == "subscription.canceled":
        _deactivate_premium(email, paddle_customer_id)

    return JSONResponse({"ok": True})


def _subscriber(email: str, paddle_customer_id: str) -> str | None:
    """The account's id. Paddle keeps the email of the purchase, which the account may have changed since."""
    row = (
        db._get_conn()
        .execute(
            """SELECT user_id FROM users WHERE (paddle_customer_id = ?1 AND ?1 <> '') OR (email = ?2 AND ?2 <> '')
               ORDER BY paddle_customer_id = ?1 AND ?1 <> '' DESC LIMIT 1""",
            (paddle_customer_id, email),
        )
        .fetchone()
    )
    return row["user_id"] if row else None


def _activate_premium(email: str, paddle_customer_id: str = ""):
    """Set user plan to premium."""
    user_id = _subscriber(email, paddle_customer_id)
    if not user_id:
        logger.warning("Premium activation: no account for customer %s", paddle_customer_id)
        return
    conn = db._get_conn()
    conn.execute(
        "UPDATE users SET plan = 'premium', paddle_customer_id = ? WHERE user_id = ?", (paddle_customer_id, user_id)
    )
    conn.commit()
    logger.info("Premium activated for %s", user_id)


def _deactivate_premium(email: str, paddle_customer_id: str = ""):
    """Set user plan back to free."""
    user_id = _subscriber(email, paddle_customer_id)
    if not user_id:
        return
    conn = db._get_conn()
    conn.execute("UPDATE users SET plan = 'free' WHERE user_id = ?", (user_id,))
    conn.commit()
    logger.info("Premium deactivated for %s", user_id)


@router.get("/plan")
async def get_plan(request: Request):
    """Public endpoint to get Paddle price ID, client token, and limits for checkout."""
    price_id = os.environ.get("PADDLE_PRICE_ID", "")
    client_token = os.environ.get("PADDLE_CLIENT_TOKEN", "")
    from .constants import FREE_BOOK_LIMIT

    free_limit = FREE_BOOK_LIMIT
    return {"price_id": price_id, "client_token": client_token, "free_limit": free_limit}
