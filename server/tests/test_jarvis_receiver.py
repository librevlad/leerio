import hashlib

import pytest

from scripts.jarvis_inbox_sync import store_note


def test_receipt_prevents_duplicate_after_note_moved(tmp_path):
    text = "Book · 00:12:34\nMy note"
    note_id = hashlib.sha256(text.encode()).hexdigest()
    note = {"id": note_id, "text": text, "created": "2026-12-02T10:00:00+00:00"}
    vault = tmp_path / "vault"
    state = tmp_path / "state"
    store_note(vault, state, note)
    store_note(vault, state, note)
    original = vault / "Поток" / f"Leerio-{note_id}.md"
    assert text in original.read_text(encoding="utf-8")
    original.rename(vault / "moved.md")
    store_note(vault, state, note)
    assert not original.exists()


def test_rejects_changed_note_before_writing(tmp_path):
    with pytest.raises(ValueError):
        store_note(
            tmp_path / "vault",
            tmp_path / "state",
            {"id": "a" * 64, "text": "unverified", "created": "2026-12-02"},
        )
    assert not (tmp_path / "vault").exists()
