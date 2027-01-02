"""
server/auth.py — Google OAuth token verification and JWT cookie management.

Auth flow:
  Google Sign-In (frontend) → POST /api/auth/google { id_token }
  → verify with google-auth → create/find user in SQLite
  → set httpOnly JWT cookie → frontend redirects to dashboard
"""

import logging
import os
import time

import jwt
from fastapi import HTTPException, Request
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token as google_id_token

from .db import get_user_by_id

logger = logging.getLogger("leerio.auth")

GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
JWT_SECRET = os.environ.get("JWT_SECRET", "dev-secret-change-in-production")
JWT_ALGORITHM = "HS256"
COOKIE_NAME = "leerio_token"
COOKIE_MAX_AGE = 30 * 24 * 3600  # 30 days
IS_DEV = os.environ.get("LEERIO_DEV", "") == "1"


def check_jwt_secret():
    """Call at app startup to ensure JWT_SECRET is properly configured."""
    if JWT_SECRET == "dev-secret-change-in-production" and not IS_DEV:
        raise RuntimeError("JWT_SECRET must be set in production (LEERIO_DEV is not '1')")


def verify_google_token(token: str) -> dict:
    """Verify Google ID token and return user info."""
    if not GOOGLE_CLIENT_ID:
        raise HTTPException(500, "GOOGLE_CLIENT_ID not configured")
    try:
        idinfo = google_id_token.verify_oauth2_token(token, GoogleRequest(), GOOGLE_CLIENT_ID)
        return {
            "email": idinfo["email"],
            "name": idinfo.get("name", ""),
            "picture": idinfo.get("picture", ""),
        }
    except ValueError as e:
        logger.warning("Google token verification failed: %s", e)
        raise HTTPException(401, "Invalid Google token")


def create_jwt(user_id: str) -> str:
    """Create a JWT token for the user."""
    now = int(time.time())
    passwords = (get_user_by_id(user_id) or {}).get("passwords", 0)
    return jwt.encode(
        {"sub": user_id, "iat": now, "exp": now + COOKIE_MAX_AGE, "passwords": passwords},
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def _user_of(token: str) -> dict | None:
    """Whose session it is, if it is not over: a new password ends the ones that were there before it."""
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.InvalidTokenError:
        return None
    user = get_user_by_id(payload.get("sub") or "")
    return user if user and payload.get("passwords", 0) == user["passwords"] else None


# The window is a guest's, whatever the cookie says: a sign-out made offline has not reached us
GUEST = "guest"


def _named_account(request: Request) -> str | None:
    """Whose session the window works in, as it says itself."""
    return request.headers.get("x-leerio-account")


def get_current_user(request: Request) -> dict:
    """FastAPI dependency: extract user from JWT cookie. Raises 401 if not authenticated."""
    expected = _named_account(request)
    token = None if expected == GUEST else request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(401, "Not authenticated")
    user = _user_of(token)
    if not user:
        raise HTTPException(401, "Invalid token")
    if expected and expected != user["user_id"]:
        raise HTTPException(409, "Account changed")
    return user


def get_optional_user(request: Request) -> dict | None:
    """FastAPI dependency: extract user from JWT cookie. Returns None if not authenticated."""
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None
    user = _user_of(token)
    # The window belongs to someone else's session: it must not see this one's data
    expected = _named_account(request)
    return user if user and expected in (None, "", user["user_id"]) else None


def require_admin(user: dict) -> dict:
    """Check that user has admin role. Raises 403 if not."""
    if user.get("role") != "admin":
        raise HTTPException(403, "Admin access required")
    return user


def set_auth_cookie(response, user_id: str, request=None):
    """Set the JWT cookie on a response.

    For APK (Capacitor) requests from https://localhost, we need SameSite=None
    so the cookie is sent in cross-origin requests back to the server.
    """
    token = create_jwt(user_id)
    # Detect cross-origin APK requests by checking the Origin header
    origin = request.headers.get("origin", "") if request else ""
    is_cross_origin = origin in ("https://localhost", "capacitor://localhost", "http://localhost")
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        secure=True,  # Required for SameSite=None and for production
        samesite="none" if is_cross_origin else "lax",
        path="/",
    )


def clear_auth_cookie(response):
    """Clear the JWT cookie."""
    response.delete_cookie(key=COOKIE_NAME, path="/")
