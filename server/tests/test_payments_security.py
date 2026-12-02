import hashlib
import hmac
import time

from server import payments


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
