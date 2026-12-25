import hashlib
import hmac
import time

from server import db, payments


def test_webhook_signature_requires_secret(monkeypatch):
    monkeypatch.setattr(payments, "PADDLE_WEBHOOK_SECRET", "")
    assert not payments._verify_signature(b"{}", "ts=123;h1=bad")


def test_signature_rejects_replay_and_tampering(monkeypatch):
    monkeypatch.setattr(payments, "PADDLE_WEBHOOK_SECRET", "test-secret")
    now = int(time.time())
    body = b'{"event_type":"subscription.updated"}'

    def signature(ts):
        digest = hmac.new(b"test-secret", str(ts).encode() + b":" + body, hashlib.sha256).hexdigest()
        return f"ts={ts};h1={digest}"

    assert payments._verify_signature(body, signature(now))
    assert not payments._verify_signature(body + b" ", signature(now))
    assert not payments._verify_signature(body, signature(now - 301))
    assert not payments._verify_signature(body, "ts=invalid;h1=bad")


def test_subscription_follows_the_account_after_its_email_changed(tmp_data_dir):
    db.init_db()
    user_id = db.register_user("old@example.com", "Listener", "password-1")
    payments._activate_premium("old@example.com", "ctm_1")
    db.change_user_email(user_id, "new@example.com")
    newcomer = db.register_user("old@example.com", "Newcomer", "password-2")
    payments._activate_premium("old@example.com", "ctm_1")
    assert db.get_user_by_id(newcomer)["plan"] == "free"
    payments._deactivate_premium("old@example.com", "ctm_1")
    assert db.get_user_by_id(user_id)["plan"] == "free"


def test_event_without_a_customer_changes_no_account(tmp_data_dir):
    db.init_db()
    user_id = db.register_user("listener@example.com", "Listener", "password-1")
    payments._activate_premium("", "")
    assert db.get_user_by_id(user_id)["plan"] == "free"
