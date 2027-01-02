import pytest
from fastapi import Response

from server import api, core, db, records
from server.account_deletion import purge_requested_account
from server.auth import COOKIE_NAME, get_current_user, set_auth_cookie

from .conftest import app_client


def test_confirmed_request_purge_preserves_other_accounts(tmp_data_dir):
    db.init_db()
    user = db.create_or_update_user("delete-test@example.org", "Delete", "")
    other = db.create_or_update_user("keep-test@example.org", "Keep", "")
    user_id = user["user_id"]
    db.request_account_deletion(user_id)
    quote = {"kind": "quotes", "key": "q", "mark": "0" * 8, "value": {"text": "Рядок", "book": ""}}
    for owner in (user_id, other["user_id"]):
        records.write(owner, records.read(owner)["server"], [records.Write(**quote)])
    directory = core.USERS_DIR / user_id
    directory.mkdir()
    (directory / "notes.txt").write_text("private")
    purge_requested_account(user_id)
    assert not directory.exists()
    assert db.get_user_by_id(user_id) is None
    assert not db.account_deletion_pending(user_id)
    assert db.get_user_by_id(other["user_id"]) is not None
    assert not records.read(user_id)["records"]["quotes"] and records.read(other["user_id"])["records"]["quotes"]
    # A device that still has the records is told to forget them
    assert db.account_deleted(user_id) and not db.account_deleted(other["user_id"])
    assert db.create_or_update_user(user["email"], "New", "")["user_id"] != user_id


def test_verification_code_is_single_use(tmp_data_dir):
    db.init_db()
    code = db.create_verification_code("delete-test@example.org", "account_deletion")
    assert db.verify_code("delete-test@example.org", code, "account_deletion")
    assert not db.verify_code("delete-test@example.org", code, "account_deletion")


def test_a_withdrawn_request_is_never_carried_out(api_client):
    user, other = (db.create_or_update_user(f"{name}@example.org", name, "") for name in ("one", "two"))
    api.app.dependency_overrides[get_current_user] = lambda: user
    for one in (user, other):
        db.request_account_deletion(one["user_id"])
    (core.USERS_DIR / user["user_id"]).mkdir()
    assert api_client.get("/api/auth/deletion").json() == {"pending": True}
    assert api_client.delete("/api/auth/deletion").json() == {"pending": False}
    assert api_client.get("/api/auth/deletion").json() == {"pending": False}
    with pytest.raises(ValueError, match="No confirmed deletion request"):
        purge_requested_account(user["user_id"])
    assert db.get_user_by_id(user["user_id"]) and (core.USERS_DIR / user["user_id"]).is_dir()
    assert db.account_deletion_pending(other["user_id"])
    # It can be asked for again, with a new code only
    code = db.create_verification_code(user["email"], "account_deletion")
    assert api_client.post("/api/auth/deletion/confirm", json={"code": code}).json() == {"pending": True}
    api_client.delete("/api/auth/deletion")
    assert api_client.post("/api/auth/deletion/confirm", json={"code": code}).status_code == 400


def test_only_its_owner_can_withdraw_a_request(anon_client):
    assert anon_client.delete("/api/auth/deletion").status_code == 401


def signed_in(user):
    """One more device of this person, with a cookie of its own"""
    device = app_client(api.app)
    set_auth_cookie(answer := Response(), user["user_id"])
    device.cookies.set(COOKIE_NAME, answer.headers["set-cookie"].split("=", 1)[1].split(";")[0])
    return device


def test_a_request_is_one_for_all_devices_of_the_account(anon_client):
    api.limiter.reset()
    user, other = (db.create_or_update_user(f"{name}@example.org", name, "") for name in ("one", "two"))
    phone, laptop, stranger = (signed_in(one) for one in (user, user, other))
    code = db.create_verification_code(user["email"], "account_deletion")
    assert phone.post("/api/auth/deletion/confirm", json={"code": code}).json() == {"pending": True}
    # Asked for once more elsewhere: no second letter, no second request
    assert laptop.post("/api/auth/deletion/code").json() == {"pending": True}
    assert laptop.post("/api/auth/deletion/confirm", json={"code": "000000"}).json() == {"pending": True}
    assert stranger.delete("/api/auth/deletion").json() == {"pending": False}
    assert phone.get("/api/auth/deletion").json() == {"pending": True}

    phone.cookies.clear()
    assert phone.delete("/api/auth/deletion").status_code == 401
    assert (
        laptop.delete("/api/auth/deletion").json() == laptop.delete("/api/auth/deletion").json() == {"pending": False}
    )
    with pytest.raises(ValueError, match="No confirmed deletion request"):
        purge_requested_account(user["user_id"])

    db.request_account_deletion(user["user_id"])
    purge_requested_account(user["user_id"])
    # Too late: no one is told that the account stays
    assert laptop.delete("/api/auth/deletion").status_code == 401
