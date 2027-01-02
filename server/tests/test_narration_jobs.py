"""A narration can be stopped, and one that failed is there until the listener removes it."""

import asyncio

import httpx
import pytest

from server import api, core, tts
from server.auth import get_current_user

from .conftest import TEST_USER


def text_of(chapters: int) -> str:
    return "\n\n".join(f"Глава {i}. Зима\nТекст главы {i}." for i in range(1, chapters + 1))


class Voice:
    """Says each chapter at once, except the ones it is told to hang or to break at"""

    def __init__(self, hang=(), fail=()):
        self.hang, self.fail, self.stopped = hang, fail, []

    async def __call__(self, text, voice, output, rate):
        number = int(text.split()[-1].rstrip("."))
        output.write_bytes(b"half")
        if number in self.fail:
            await asyncio.sleep(0.01)
            raise ConnectionError("no answer")
        if number in self.hang:
            try:
                await asyncio.sleep(60)
            finally:
                self.stopped.append(number)
        output.write_bytes(b"\xff\xfb\x90\x00" + bytes(100))


@pytest.fixture()
def run(tmp_data_dir, monkeypatch):
    """A scenario in one event loop, as the site lives"""
    api.db.init_db()
    api.app.dependency_overrides[get_current_user] = lambda: TEST_USER

    def start(scenario, **voice):
        speaker = Voice(**voice)
        monkeypatch.setattr(tts, "convert_chapter", speaker)

        async def main():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(api.app), base_url="http://test") as client:
                await scenario(client, speaker)

        asyncio.run(main())

    return start


async def narrate(client, text=text_of(5)):
    answer = await client.post(
        "/api/tts/convert", data={"title": "Кобзар"}, files={"file": ("book.txt", text.encode(), "text/plain")}
    )
    return answer.json()


async def until(client, job, done):
    for _ in range(300):
        job = (await client.get(f"/api/tts/jobs/{job['id']}")).json()
        if done(job):
            return job
        await asyncio.sleep(0.01)
    raise AssertionError(job)


def left():
    """Files of the listener, apart from the list of jobs"""
    home = core.USERS_DIR / TEST_USER["user_id"]
    return sorted(str(file.relative_to(home)) for file in home.rglob("*") if file.is_file() and file.parent != home)


async def books(client):
    return [book["slug"] for book in (await client.get("/api/user/books")).json()]


def test_a_running_narration_stops_and_leaves_nothing(run):
    async def scenario(client, voice):
        job = await until(client, await narrate(client), lambda j: j["done_chapters"] == 3)
        assert (await client.delete(f"/api/tts/jobs/{job['id']}")).status_code == 200
        assert sorted(voice.stopped) == [4, 5]
        assert not tts._running and left() == []
        assert (await client.get("/api/tts/jobs")).json() == [] == await books(client)
        assert (await client.delete(f"/api/tts/jobs/{job['id']}")).status_code == 404

    run(scenario, hang=(4, 5))


def test_one_that_has_just_been_asked_for_stops_too(run):
    async def scenario(client, _):
        job = await narrate(client)
        await client.delete(f"/api/tts/jobs/{job['id']}")
        assert left() == [] and not tts._running

    run(scenario, hang=range(1, 6))


def test_a_failed_one_stays_in_the_list_with_what_was_finished(run):
    async def scenario(client, voice):
        job = await until(client, await narrate(client), lambda j: j["status"] == "error")
        assert (job["done_chapters"], job["no_text"]) == (2, False)
        # Nothing goes on after that
        assert voice.stopped and not tts._running
        kept = ["01. Глава 1. Зима.mp3", "02. Глава 2. Зима.mp3", "meta.json"]
        assert left() == [f"books/kobzar/{name}" for name in kept]
        assert [j["status"] for j in (await client.get("/api/tts/jobs")).json()] == ["error"]
        await client.delete(f"/api/tts/jobs/{job['id']}")
        assert (await client.get("/api/tts/jobs")).json() == []
        assert await books(client) == ["kobzar"]

    run(scenario, fail=(3,), hang=(4, 5))


def test_a_failed_one_is_removed_while_the_same_book_is_narrated_again(run):
    async def scenario(client, _):
        failed = await until(client, await narrate(client, "  "), lambda j: j["status"] == "error")
        again = await until(client, await narrate(client), lambda j: j["total_chapters"] == 5)
        assert failed["slug"] == again["slug"]
        before = left()
        assert (await client.delete(f"/api/tts/jobs/{failed['id']}")).status_code == 200
        assert left() == before and "books/kobzar/meta.json" in before
        assert [j["status"] for j in (await client.get("/api/tts/jobs")).json()] == ["processing"]
        await client.delete(f"/api/tts/jobs/{again['id']}")
        assert left() == []

    run(scenario, hang=range(1, 6))


def test_cancelled_on_two_devices_at_once_it_is_cancelled_once(run):
    async def scenario(client, _):
        job = await until(client, await narrate(client), lambda j: j["done_chapters"] == 2)
        answers = await asyncio.gather(*(client.delete(f"/api/tts/jobs/{job['id']}") for _ in range(2)))
        assert sorted(answer.status_code for answer in answers) == [200, 404]
        assert left() == [] and (await client.get("/api/tts/jobs")).json() == []

    run(scenario, hang=(3, 4, 5))


def test_cancelled_as_it_ends_it_either_stays_whole_or_goes_whole(run):
    ends = set()

    async def scenario(client, _):
        for turns in range(60):
            job = await narrate(client, text_of(2))
            for _ in range(turns):
                await asyncio.sleep(0)
            assert (await client.delete(f"/api/tts/jobs/{job['id']}")).status_code == 200
            assert not tts._running and (await client.get("/api/tts/jobs")).json() == []
            chapters = [file for file in left() if file.endswith(".mp3")]
            assert await books(client) == (["kobzar"] if chapters else [])
            ends.add(len(chapters))
            if chapters:
                assert (await client.delete("/api/user/books/kobzar")).status_code == 200
            assert left() == []

    run(scenario)
    assert ends == {0, 2}


def test_nobody_else_sees_or_cancels_it(run):
    async def scenario(client, voice):
        job = await until(client, await narrate(client), lambda j: j["done_chapters"] == 2)
        api.app.dependency_overrides[get_current_user] = lambda: TEST_USER | {"user_id": "someone-else"}
        assert (await client.get("/api/tts/jobs")).json() == []
        for ask in (client.get, client.delete):
            assert (await ask(f"/api/tts/jobs/{job['id']}")).status_code == 404
        assert not voice.stopped and tts.is_running(job["id"])
        api.app.dependency_overrides[get_current_user] = lambda: TEST_USER
        assert (await client.delete(f"/api/tts/jobs/{job['id']}")).status_code == 200

    run(scenario, hang=(3, 4, 5))


def test_a_document_without_text_makes_no_book(run):
    async def scenario(client, _):
        job = await until(client, await narrate(client, "  "), lambda j: j["status"] == "error")
        assert job["no_text"] is True
        assert left() == [] and await books(client) == []
        assert not (core.USERS_DIR / TEST_USER["user_id"] / "books" / "kobzar").exists()

    run(scenario)


def test_one_that_the_server_was_stopped_in_is_a_failed_one(run):
    async def first(client, _):
        await until(client, await narrate(client), lambda j: j["done_chapters"] == 2)

    async def after(client, _):
        [job] = (await client.get("/api/tts/jobs")).json()
        assert (job["status"], job["done_chapters"]) == ("error", 2)
        await client.delete(f"/api/tts/jobs/{job['id']}")
        assert (await client.get("/api/tts/jobs")).json() == []
        assert await books(client) == ["kobzar"]

    run(first, hang=(3, 4, 5))
    run(after)


def test_a_book_deleted_while_it_is_narrated_does_not_come_back(run):
    async def scenario(client, _):
        await until(client, await narrate(client), lambda j: j["done_chapters"] == 2)
        assert (await client.delete("/api/user/books/kobzar")).status_code == 200
        assert left() == [] and not tts._running
        assert (await client.get("/api/tts/jobs")).json() == []

    run(scenario, hang=(3, 4, 5))


def test_a_finished_one_keeps_its_book_and_the_order_of_a_hundred_chapters(run):
    async def scenario(client, _):
        job = await until(client, await narrate(client, text_of(101)), lambda j: j["status"] == "done")
        await client.delete(f"/api/tts/jobs/{job['id']}")
        tracks = (await client.get("/api/user/books/kobzar/tracks")).json()["tracks"]
        assert [t["filename"].split()[2] for t in tracks] == [f"{i}." for i in range(1, 102)]

    run(scenario)
