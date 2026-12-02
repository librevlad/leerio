"""Pull explicitly shared Leerio notes into JARVIS's existing Inbox format.

Run as the JARVIS service account; no LLM, no shell commands, no Telegram token.
Configuration is supplied by the operator, never discovered from a user's vault.
"""

import argparse
import hashlib
import json
import os
import re
import tempfile
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _write_once(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".leerio-", suffix=".tmp", dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        try:
            os.link(temporary, path)
        except FileExistsError:
            # Never overwrite an existing user note.
            pass
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)


def store_note(vault: Path, state: Path, note: dict) -> None:
    note_id = note["id"]
    text = note["text"]
    if not isinstance(note_id, str) or not re.fullmatch(r"[a-f0-9]{64}", note_id):
        raise ValueError("Invalid note ID")
    if not isinstance(text, str) or not text or len(text) > 4000:
        raise ValueError("Invalid note content")
    if hashlib.sha256(text.encode("utf-8")).hexdigest() != note_id:
        raise ValueError("Invalid note digest")
    day = datetime.fromisoformat(note["created"]).date().isoformat()
    receipt = state / f"{note_id}.received"
    if receipt.exists():
        return
    path = vault / "Поток" / f"Leerio-{note_id}.md"
    marker = f"leerio_id: {note_id}"
    content = f"---\nstatus: Inbox\ncreated: {day}\n{marker}\n---\n\n{text}\n"
    _write_once(path, content)
    if marker not in path.read_text(encoding="utf-8").split("---", 2)[1].splitlines():
        raise ValueError("Conflicting Inbox file")
    _write_once(receipt, note_id + "\n")


def sync(url: str, token: str, vault: Path, state: Path) -> int:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("HTTPS endpoint required")
    if parsed.query or parsed.fragment or len(token) < 32:
        raise ValueError("Invalid integration configuration")
    endpoint = url.rstrip("/") + "/api/integrations/jarvis/notes"
    opener = build_opener(NoRedirect())

    def request(path: str, method: str = "GET") -> dict:
        req = Request(path, method=method, headers={"Authorization": f"Bearer {token}"})
        with opener.open(req, timeout=30) as response:
            data = response.read(2 * 1024 * 1024 + 1)
            if len(data) > 2 * 1024 * 1024:
                raise ValueError("Response too large")
            return json.loads(data)

    count = 0
    notes = request(endpoint)["notes"]
    if not isinstance(notes, list) or len(notes) > 100:
        raise ValueError("Invalid note batch")
    for note in notes:
        store_note(vault, state, note)
        request(f"{endpoint}/{note['id']}/ack", "POST")
        count += 1
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--vault", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    args = parser.parse_args()
    if not args.vault.is_dir() or not (args.vault / "Поток").is_dir():
        parser.error("Use the existing JARVIS vault with its Поток directory")
    token = os.environ.get("LEERIO_JARVIS_TOKEN", "")
    try:
        count = sync(args.url, token, args.vault.resolve(), args.state.resolve())
    except Exception as exc:
        # Do not print a credential, note body, or remote response.
        raise SystemExit(f"Leerio Inbox sync failed: {type(exc).__name__}") from None
    print(f"Leerio Inbox: {count} confirmed")


if __name__ == "__main__":
    main()
