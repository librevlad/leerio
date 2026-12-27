"""The place in a book is never lost: of two devices the later listening stays, the other place can be come back to."""

from datetime import datetime, timedelta, timezone

import pytest

from .test_records import client  # noqa: F401

BOOK = "fs:Кобзар"
PATH = f"/api/books/{BOOK}/playback"


def ago(**time) -> str:
    return (datetime.now(timezone.utc) - timedelta(**time)).isoformat()


class Phone:
    def __init__(self, client, name, clock=0):  # noqa: F811
        self.client, self.name, self.clock, self.seen = client, name, timedelta(hours=clock), None

    def opens(self):
        place = self.client.get(PATH).json()
        self.seen = place["updated"]
        return place

    def stops(self, chapter, second, *, heard=600.0, updated=None, **more):
        now = datetime.now(timezone.utc) + self.clock
        body = {
            "track_index": chapter,
            "position": second,
            "updated": updated or now.isoformat(),
            "heard": heard,
            "seen": self.seen,
            "by": self.name,
            "now": now.timestamp() * 1000,
            **more,
        }
        answer = self.client.put(PATH, json=body)
        assert answer.status_code == 200
        if answer.json()["by"] == self.name:
            self.seen = answer.json()["updated"]
        return answer.json()


def spot(place):
    return place and (place["track_index"], place["position"])


@pytest.fixture()
def one(client):  # noqa: F811
    return Phone(client, "one")


@pytest.fixture()
def two(client):  # noqa: F811
    return Phone(client, "two")


def test_the_listener_goes_on_wherever_the_last_place_is_known(one, two):
    one.stops(3, 1233)
    assert spot(two.opens()) == (3, 1233)
    answer = two.stops(0, 5, heard=1)
    assert (spot(answer), answer["former"]) == ((0, 5), None)


def test_a_new_install_opened_for_a_moment_does_not_take_the_place(one, two):
    one.stops(3, 1233)
    answer = two.stops(0, 10, heard=8)
    assert (spot(answer), answer["by"], answer["former"]) == ((3, 1233), "one", None)


def test_the_later_listening_stays_and_the_other_place_is_kept(one, two):
    one.stops(3, 1233)
    answer = two.stops(0, 300, heard=300)
    assert (spot(answer), spot(answer["former"])) == ((0, 300), (3, 1233))
    # It goes on, and the first device learns of both
    two.stops(1, 20)
    assert (spot(one.opens()), spot(one.opens()["former"])) == ((1, 20), (3, 1233))


def test_what_was_listened_to_earlier_gives_way_whenever_it_is_sent(one, two):
    one.stops(3, 1233)
    answer = two.stops(1, 40, updated=ago(hours=5))
    assert (spot(answer), spot(answer["former"])) == ((3, 1233), (1, 40))


def test_a_place_of_an_unknown_time_does_not_replace_another_one(client, one):  # noqa: F811
    one.stops(3, 1233)
    answer = client.put(PATH, json={"track_index": 1, "position": 40}).json()
    assert (spot(answer), spot(answer["former"])) == ((3, 1233), (1, 40))


def test_alone_it_is_kept_and_any_other_one_is_later(client, one):  # noqa: F811
    client.put(PATH, json={"track_index": 1, "position": 40})
    assert spot(one.opens()) == (1, 40)
    one.seen = None
    answer = one.stops(3, 1233, updated=ago(days=300))
    assert (spot(answer), spot(answer["former"])) == ((3, 1233), (1, 40))


@pytest.mark.parametrize("clock", [-3, 3])
def test_a_wrong_clock_decides_nothing(client, two, clock):  # noqa: F811
    wrong = Phone(client, "wrong", clock)
    wrong.stops(3, 1233)
    assert spot(two.stops(4, 100)) == (4, 100)
    wrong.seen = None
    assert spot(wrong.stops(5, 200)) == (5, 200)


def test_a_lost_answer_is_not_another_device(one):
    one.stops(3, 1233)
    one.seen = None
    answer = one.stops(3, 1300, heard=2)
    assert (spot(answer), answer["former"]) == ((3, 1300), None)
    late = one.stops(1, 1, updated=ago(hours=1))
    assert spot(late) == (3, 1300)


def test_an_old_copy_of_the_database_goes_on_from_what_the_device_has(one, two):
    one.stops(3, 1233, updated=ago(days=2))
    two.seen = ago(days=1)
    assert spot(two.stops(4, 10, heard=0)) == (4, 10)


def test_what_was_left_on_the_device_is_kept_too(one):
    answer = one.stops(0, 60, former={"track_index": 7, "position": 900, "filename": "08.mp3"})
    assert (spot(answer), spot(answer["former"])) == ((0, 60), (7, 900))


def test_coming_back_swaps_the_two(one, two):
    one.stops(3, 1233)
    two.stops(0, 300)
    answer = two.stops(3, 1233, former={"track_index": 0, "position": 300})
    assert (spot(answer), spot(answer["former"])) == ((3, 1233), (0, 300))


def test_other_devices_learn_that_the_book_was_deleted(client, one, two):  # noqa: F811
    one.stops(3, 1233)
    client.delete(PATH)
    records = client.get("/api/user/records").json()
    assert (records["places"], records["gone"]) == ({}, [BOOK])
    assert two.opens()["updated"] is None
    assert spot(two.stops(0, 40)) == (0, 40)
    records = client.get("/api/user/records").json()
    assert (list(records["places"]), records["gone"]) == ([BOOK], [])


def test_the_same_number_of_another_file_is_another_chapter(one, two):
    one.stops(1, 1200, filename="02.mp3")
    two.opens()
    place = two.stops(
        1, 1205, filename="04.mp3", heard=5, former={"track_index": 1, "position": 1200, "filename": "02.mp3"}
    )
    assert (place["filename"], place["former"]["filename"]) == ("04.mp3", "02.mp3")


@pytest.mark.parametrize("now", [1, 9e13])
def test_a_clock_of_another_age_is_refused(client, now):  # noqa: F811
    place = {"track_index": 0, "position": 1, "updated": ago(hours=1), "now": now}
    assert client.put(PATH, json=place).status_code == 422
