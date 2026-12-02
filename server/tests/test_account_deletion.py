from server import core, db
from server.account_deletion import purge_requested_account


def test_confirmed_request_purge_preserves_other_accounts(tmp_data_dir):
    db.init_db()
    user = db.create_or_update_user("delete-test@example.org", "Delete", "")
    other = db.create_or_update_user("keep-test@example.org", "Keep", "")
    user_id = user["user_id"]
    db.request_account_deletion(user_id)
    db.add_user_quote(user_id, "private")
    db.add_user_quote(other["user_id"], "keep")
    directory = core.USERS_DIR / user_id
    directory.mkdir()
    (directory / "notes.txt").write_text("private")
    purge_requested_account(user_id)
    assert not directory.exists()
    assert db.get_user_by_id(user_id) is None
    assert not db.account_deletion_pending(user_id)
    assert db.get_user_by_id(other["user_id"]) is not None
    assert db.create_or_update_user(user["email"], "New", "")["user_id"] != user_id


def test_verification_code_is_single_use(tmp_data_dir):
    db.init_db()
    code = db.create_verification_code("delete-test@example.org", "account_deletion")
    assert db.verify_code("delete-test@example.org", code, "account_deletion")
    assert not db.verify_code("delete-test@example.org", code, "account_deletion")
