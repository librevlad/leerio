"""Maintenance-only account erasure. Stop API and ingestion workers before running."""

import argparse
import re
import shutil

from . import core, db

USER_TABLES = (
    "user_book_status",
    "user_progress",
    "user_playback",
    "user_notes",
    "user_tags",
    "user_history",
    "user_quotes",
    "user_sessions",
    "user_bookmarks",
    "user_collections",
    "user_settings",
    "user_changes",
    "user_folder_records",
    "jarvis_inbox",
)


def purge_requested_account(user_id: str) -> None:
    if not re.fullmatch(r"[a-f0-9]{16}", user_id):
        raise ValueError("Invalid account ID")
    conn = db._get_conn()
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        user = conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,)).fetchone()
        if not user or not db.account_deletion_pending(user_id):
            raise ValueError("No confirmed deletion request")
        if user["role"] == "admin" or user["plan"] != "free" or user["paddle_customer_id"]:
            raise ValueError("Resolve administration or billing obligations first")
        if conn.execute("SELECT 1 FROM books WHERE owner_user_id = ?", (user_id,)).fetchone():
            raise ValueError("Resolve owned catalogue and external storage first")
        directory = core.USERS_DIR / user_id
        if directory.is_symlink():
            raise ValueError("Unexpected account directory")
        if directory.exists():
            shutil.rmtree(directory)
        for table in USER_TABLES:
            conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM verification_codes WHERE email = ?", (user["email"],))
        conn.execute("DELETE FROM allowed_emails WHERE email = ?", (user["email"],))
        conn.execute("DELETE FROM users WHERE user_id = ?", (user_id,))
        conn.execute("INSERT OR IGNORE INTO deleted_accounts (user_id) VALUES (?)", (user_id,))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--purge")
    parser.add_argument("--workers-stopped", action="store_true")
    args = parser.parse_args()
    if args.list:
        for row in db._get_conn().execute("SELECT * FROM account_deletion_requests ORDER BY requested_at"):
            print(row["user_id"], row["requested_at"])
    elif args.purge and args.workers_stopped:
        purge_requested_account(args.purge)
        print("Active account database and personal directory erased.")
    else:
        parser.error("Use --list or --purge ID --workers-stopped after stopping all writers")


if __name__ == "__main__":
    main()
