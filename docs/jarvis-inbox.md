# Direct Leerio → JARVIS Inbox

Disabled unless both server environment variables are set:
- `LEERIO_JARVIS_OWNER_ID`: the authenticated Leerio account ID that may share notes.
- `LEERIO_JARVIS_TOKEN`: independently generated high-entropy receiver credential, at least 32 characters.

Do not reuse the Telegram token or any JARVIS admin credential. Keep this value out of Git, Android and the browser. The app checks authenticated integration status. If enabled, an explicit JARVIS button enqueues only the selected listening note. It reports queued/delivered, not assumed delivery. If disabled, use the existing Telegram share and leading `+` Inbox protocol.

On the JARVIS host, place the same receiver credential in the service environment and run:

```sh
python scripts/jarvis_inbox_sync.py --url https://your-leerio-host --vault /path/to/existing/vault --state /path/to/private/receipt-directory
```

Run periodically with the existing JARVIS scheduling mechanism under the owner's service account, not root. No arbitrary agent execution. Use the actual configured vault, never guess its path. The receiver writes fixed Inbox frontmatter and literal text, not commands, and acknowledges only after the note and local receipt are durable. ACK removes the note text from the Leerio queue; the content ID remains for retry deduplication.

Verify with synthetic notes and a temporary vault before production. Test disabled integration, wrong token, another account, duplicate retries, interruption before ACK, and notes moved after ACK. No deployment or secret provisioning is performed by this commit.
