"""The receiver key can read only explicitly shared notes, and ACKs are idempotent."""

from server import db

TOKEN = "synthetic-jarvis-test-token-32-chars"
PREFIX = "/api/integrations/jarvis"


def configure(monkeypatch):
    monkeypatch.setenv("LEERIO_JARVIS_OWNER_ID", "test-user-001")
    monkeypatch.setenv("LEERIO_JARVIS_TOKEN", TOKEN)
    return {"Authorization": f"Bearer {TOKEN}"}


def test_integration_disabled_by_default(api_client, monkeypatch):
    monkeypatch.delenv("LEERIO_JARVIS_OWNER_ID", raising=False)
    monkeypatch.delenv("LEERIO_JARVIS_TOKEN", raising=False)
    assert api_client.get(f"{PREFIX}/status").json() == {"enabled": False}
    assert api_client.post(f"{PREFIX}/notes", json={"text": "Note"}).status_code == 404


def test_explicit_note_delivery_and_retry(api_client, monkeypatch):
    headers = configure(monkeypatch)
    assert api_client.get(f"{PREFIX}/status").json() == {"enabled": True}
    note = {"text": "**Book**\nChapter 2 · 00:01:00"}
    first = api_client.post(f"{PREFIX}/notes", json=note).json()
    assert first["state"] == "queued"
    assert api_client.post(f"{PREFIX}/notes", json=note).json() == first
    assert api_client.get(f"{PREFIX}/notes").status_code == 401
    rows = api_client.get(f"{PREFIX}/notes", headers=headers).json()["notes"]
    assert len(rows) == 1 and rows[0]["text"] == note["text"]
    ack = f"{PREFIX}/notes/{first['id']}/ack"
    assert api_client.post(ack, headers=headers).status_code == 200
    assert api_client.post(ack, headers=headers).status_code == 200
    assert api_client.get(f"{PREFIX}/notes", headers=headers).json() == {"notes": []}
    assert api_client.post(f"{PREFIX}/notes", json=note).json()["state"] == "delivered"
    row = db._get_conn().execute("SELECT text FROM jarvis_inbox WHERE note_id = ?", (first["id"],)).fetchone()
    assert row["text"] == ""


def test_other_account_cannot_enqueue(api_client, monkeypatch):
    configure(monkeypatch)
    monkeypatch.setenv("LEERIO_JARVIS_OWNER_ID", "another-account")
    assert api_client.get(f"{PREFIX}/status").json() == {"enabled": False}
    assert api_client.post(f"{PREFIX}/notes", json={"text": "Private note"}).status_code == 404


def test_rejects_empty_and_oversized_notes(api_client, monkeypatch):
    configure(monkeypatch)
    assert api_client.post(f"{PREFIX}/notes", json={"text": " "}).status_code == 422
    assert api_client.post(f"{PREFIX}/notes", json={"text": "x" * 4001}).status_code == 422
