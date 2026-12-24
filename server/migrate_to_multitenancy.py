"""
One-time migration: copy global data/*.json to data/users/{admin-id}/.

Run once after deploying the auth system to migrate existing data to the
admin user's per-user directory.

Usage:
    LEERIO_ADMIN_EMAIL=you@example.com python -m server.migrate_to_multitenancy
"""

import hashlib
import shutil

from .core import DATA_DIR, USERS_DIR
from .db import ADMIN_EMAIL

# Files that become per-user
USER_FILES = [
    "history.json",
    "notes.json",
    "tags.json",
    "collections.json",
    "progress.json",
    "playback.json",
    "quotes.json",
    "sessions.json",
]


def migrate():
    if not ADMIN_EMAIL:
        raise SystemExit("Set LEERIO_ADMIN_EMAIL to the admin account's email")
    admin_user_id = hashlib.sha256(ADMIN_EMAIL.encode()).hexdigest()[:16]
    user_dir = USERS_DIR / admin_user_id
    user_dir.mkdir(parents=True, exist_ok=True)

    migrated = []
    skipped = []

    for filename in USER_FILES:
        src = DATA_DIR / filename
        dst = user_dir / filename

        if not src.exists():
            skipped.append(f"  {filename} — source not found, skipping")
            continue

        if dst.exists():
            skipped.append(f"  {filename} — already exists in user dir, skipping")
            continue

        shutil.copy2(str(src), str(dst))
        migrated.append(f"  {filename} — copied")

    print(f"Migration to user {admin_user_id} ({ADMIN_EMAIL}):")
    print(f"  Target: {user_dir}")
    print()
    if migrated:
        print("Migrated:")
        for m in migrated:
            print(m)
    if skipped:
        print("Skipped:")
        for s in skipped:
            print(s)
    print()
    print("Done. Original files left in place (safe to remove after verification).")


if __name__ == "__main__":
    migrate()
