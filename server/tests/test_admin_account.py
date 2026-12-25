"""The first admin account comes from the environment; an existing database is left alone."""

import pytest


def _users(db):
    return [dict(r) for r in db._get_conn().execute("SELECT * FROM users ORDER BY email").fetchall()]


@pytest.fixture()
def db(tmp_data_dir, monkeypatch):
    import server.db as db_mod

    monkeypatch.setattr(db_mod, "ADMIN_EMAIL", "")
    monkeypatch.setattr(db_mod, "ADMIN_PASSWORD", "")
    monkeypatch.setattr(db_mod, "ADMIN_NAME", "")
    return db_mod


def test_fresh_install_without_settings_creates_no_account(db):
    db.init_db()
    assert _users(db) == []


def test_existing_accounts_stay_as_they_are_without_settings(db):
    db.init_db()
    conn = db._get_conn()
    conn.execute(
        "INSERT INTO users (user_id, email, name, password_hash, role) VALUES ('u1', 'boss@example.com', 'Boss', ?, 'admin')",
        (db._hash_password("old password"),),
    )
    conn.commit()
    before = _users(db)
    db.init_db()
    assert _users(db) == before
    assert db.verify_user_password("boss@example.com", "old password")["role"] == "admin"


def test_configured_admin_is_created_once(db, monkeypatch):
    monkeypatch.setattr(db, "ADMIN_EMAIL", "boss@example.com")
    monkeypatch.setattr(db, "ADMIN_PASSWORD", "first password")
    db.init_db()
    user = db.verify_user_password("boss@example.com", "first password")
    assert (user["role"], user["name"]) == ("admin", "boss")

    monkeypatch.setattr(db, "ADMIN_PASSWORD", "another password")
    db.init_db()
    assert len(_users(db)) == 1
    assert db.verify_user_password("boss@example.com", "first password")
    assert db.verify_user_password("boss@example.com", "another password") is None


def test_admin_without_password_cannot_sign_in_with_one(db, monkeypatch):
    monkeypatch.setattr(db, "ADMIN_EMAIL", "boss@example.com")
    db.init_db()
    assert _users(db)[0]["password_hash"] is None
    for guess in ("", "boss@example.com"):
        assert db.verify_user_password("boss@example.com", guess) is None


def test_admin_who_changed_the_email_is_not_created_again(db, monkeypatch):
    monkeypatch.setattr(db, "ADMIN_EMAIL", "boss@example.com")
    monkeypatch.setattr(db, "ADMIN_PASSWORD", "first password")
    db.init_db()
    assert db.change_user_email(_users(db)[0]["user_id"], "new@example.com")
    db.init_db()
    assert [user["email"] for user in _users(db)] == ["new@example.com"]
