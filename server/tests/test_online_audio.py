"""Regression: personal M4A/M4B discovery, range delivery and position sync."""

import json

from server.tests.conftest import TEST_USER


def test_personal_audio_tracks_and_position(api_client, tmp_data_dir, monkeypatch):
    from starlette.testclient import TestClient

    from server.api import app
    from server.auth import get_current_user, get_optional_user

    uid = TEST_USER["user_id"]
    slug = "synthetic"
    book = tmp_data_dir["data"] / "users" / uid / "books" / slug
    book.mkdir(parents=True)
    (book / "meta.json").write_text(json.dumps({"title": "Synthetic audio", "author": "Test"}), encoding="utf-8")
    payload = b"\x00\x00\x00\x18ftypM4A " + bytes(range(40))
    for name in ("01.m4a", "02.M4B"):
        (book / name).write_bytes(payload)
    (book / "ignored.txt").write_text("not audio")
    (book / "fake.mp3").mkdir()
    bid = f"ub:{uid}:{slug}"
    # Both the historical path and canonical route must expose identical order/indices.
    tracks = api_client.get(f"/api/books/{bid}/tracks")
    legacy = api_client.get(f"/api/user/books/{slug}/tracks")
    assert tracks.status_code == 200
    assert legacy.status_code == 200
    assert tracks.json() == legacy.json()
    assert [t["filename"] for t in tracks.json()["tracks"]] == ["01.m4a", "02.M4B"]
    assert api_client.get(f"/api/books/{bid}").json()["mp3_count"] == 2
    listed = api_client.get("/api/books").json()
    assert next(x for x in listed if x["id"] == bid)["mp3_count"] == 2
    for index in range(2):
        resp = api_client.get(f"/api/audio/{bid}/{index}", headers={"Range": "bytes=2-8"})
        assert resp.status_code == 206
        assert resp.headers["content-type"].startswith("audio/mp4")
        assert resp.headers["content-range"] == f"bytes 2-8/{len(payload)}"
        assert resp.content == payload[2:9]
    assert (
        api_client.put(
            f"/api/books/{bid}/playback", json={"track_index": 1, "position": 14, "updated": "2026-01-02T12:00:00Z"}
        ).status_code
        == 200
    )
    # Separate HTTP client, same owner; older device must not overwrite newer position.
    other = TestClient(app, headers=api_client.headers)
    assert other.get(f"/api/books/{bid}/playback").json()["position"] == 14
    assert (
        other.put(
            f"/api/books/{bid}/playback", json={"track_index": 0, "position": 1, "updated": "2026-01-01T12:00:00Z"}
        ).status_code
        == 200
    )
    assert api_client.get(f"/api/books/{bid}/playback").json()["position"] == 14
    # A replay with the same timestamp (a retried request) must not rewrite the position either.
    replay = {"track_index": 0, "position": 2, "updated": "2026-01-02T12:00:00Z"}
    assert other.put(f"/api/books/{bid}/playback", json=replay).status_code == 200
    assert api_client.get(f"/api/books/{bid}/playback").json()["position"] == 14
    newer = {"track_index": 1, "position": 15, "updated": "2026-01-02T12:00:00.200Z"}
    assert other.put(f"/api/books/{bid}/playback", json=newer).status_code == 200
    assert api_client.get(f"/api/books/{bid}/playback").json()["position"] == 15
    app.dependency_overrides[get_optional_user] = lambda: {"user_id": "other-owner"}
    app.dependency_overrides[get_current_user] = lambda: {"user_id": "other-owner"}
    assert other.get(f"/api/audio/{bid}/0").status_code == 404
    assert other.get(f"/api/books/{bid}/playback").status_code == 404
    assert other.put(f"/api/books/{bid}/playback", json={"track_index": 0, "position": 1}).status_code == 404
    app.dependency_overrides[get_optional_user] = lambda: None
    assert other.get(f"/api/audio/{bid}/0").status_code == 401
    other.close()
