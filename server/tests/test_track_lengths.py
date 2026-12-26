"""Lengths of the chapters of a catalog read from folders."""

import threading

import pytest

import server.db as db
from server.ingest import extract_metadata

# MPEG-1 Layer III, 128 kbit/s, 44.1 kHz: 417 bytes, 1152 samples
FRAME = b"\xff\xfb\x90\x00" + bytes(413)
SECONDS_PER_FRAME = 1152 / 44100


@pytest.fixture()
def folder(tmp_data_dir):
    db.init_db()
    book = tmp_data_dir["books"] / "Бизнес" / "Автор - Книга"
    (book / "CD 2").mkdir(parents=True)
    (book / "01.mp3").write_bytes(FRAME * 400)
    (book / "02.mp3").write_bytes(b"not audio at all" * 100)
    (book / "CD 2" / "01.mp3").write_bytes(FRAME * 800)
    return book


@pytest.fixture()
def looked_at(monkeypatch):
    """Files opened to learn their length."""
    names = []
    read = extract_metadata.extract_track_duration

    def spy(path):
        names.append(str(path))
        return read(path)

    monkeypatch.setattr(extract_metadata, "extract_track_duration", spy)
    return names


def the_book():
    return db.search_books()[0]


def lengths():
    return [t["duration"] for t in db.get_book_tracks(the_book()["id"])]


EXPECTED = [pytest.approx(400 * SECONDS_PER_FRAME, abs=0.1), 0, pytest.approx(800 * SECONDS_PER_FRAME, abs=0.1)]


def test_a_new_book_learns_its_lengths_and_a_broken_file_does_not_stop_it(folder):
    db.sync_books()
    db.measure_tracks()
    assert lengths() == EXPECTED
    assert the_book()["duration_hours"] == pytest.approx(sum(lengths()) / 3600)


def test_no_file_is_opened_twice(folder, looked_at):
    db.sync_books()
    db.measure_tracks()
    assert len(looked_at) == 3
    db.sync_books()
    db.measure_tracks()
    assert len(looked_at) == 3


def test_a_book_scanned_by_an_earlier_version_gets_its_lengths(folder):
    db.sync_books()
    db._get_conn().execute("UPDATE books SET duration_hours = 1.5")
    db._get_conn().commit()
    db.measure_tracks()
    assert lengths() == EXPECTED
    assert the_book()["duration_hours"] == 1.5


def test_a_known_length_is_kept(folder, looked_at):
    db.sync_books()
    db._get_conn().execute("UPDATE tracks SET duration = 7 WHERE idx = 0")
    db._get_conn().commit()
    db.measure_tracks()
    assert lengths()[0] == 7
    assert len(looked_at) == 2


def test_the_server_does_it_when_it_starts(tmp_data_dir, monkeypatch):
    from starlette.testclient import TestClient

    import server.api as api

    started = threading.Event()
    monkeypatch.setattr(api, "check_jwt_secret", lambda: None)
    monkeypatch.setattr(db, "measure_tracks", started.set)
    with TestClient(api.app):
        assert started.wait(5)
