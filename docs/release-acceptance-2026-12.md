# Leerio release acceptance

This is a release gate, not a declaration of device acceptance.

## Automated

- Run frontend unit, type, lint, formatting, production build, backend tests, Playwright, Android lint/unit tests and installed-app bridge smoke tests on an Android 35 emulator.
- A signed APK and AAB must be built only after all checks pass. A debug APK is not a substitute.
- Maintain a versioned release artifact for rollback.

## Physical acceptance (Android phone and car head unit, use test data)

- Export metadata to the Android document picker; verify the file outside the application sandbox. Copy original audio independently. Restore after a clean install; verify notes, bookmarks, local book index, and positions. Do not uninstall a live app before this passes.
- Link the same exact ordered audio files on both devices (book detail, link positions). The first hash reads the audio, but only the digest and position are transmitted. Confirm that a different narrator or edited file does not match. A server with the matching API and authenticated account is required.
- Exercise eight-hour locked-screen playback, audio focus during a navigation instruction, calls, Bluetooth reconnect, low-memory process kill, reboot, repeat Play/Pause and chapter transitions. Measure local start latency and position loss; do not infer these from browser tests.
- Narrate EPUB/FB2 with installed Ukrainian/Russian voices. Pause after a completed chapter, reboot, resume, listen to available chapters, and verify output audio. Check storage-full and a kill during publish. Uncheckpointed conflicting files must never be overwritten.
- Cloud downloads: cut network halfway, restart, retry, and check final files. Queue persists; native transfer resumes a partial file with a strong ETag and validated Content-Range. Without a stable validator it restarts the file. Optional manifest SHA-256 verifies content. Verify these scenarios on device; the legacy transfer fallback retries at file boundaries. User-owned conflicting files must not be overwritten.
- Use the car bookmark and ordinary share action while parked. Verify Markdown export works for guests, without JARVIS and offline. Verify that only the configured, authenticated owner sees the optional JARVIS shortcut; explicit delivery reaches Inbox without a model call. Manual Telegram capture uses `+` before the ordinary shared text. No bot token is stored by the app.
- Test Play Billing with licensed tester accounts: purchase, pending, cancel, expiry, refund, restore online/offline. Preserve the existing owner-approved free plan until a separate pricing experiment is accepted.

## Deployment

Do not enable the legacy deploy workflow on the shared VPS. Prepare a separate service behind the existing proxy, test authentication and backup/restore of SQLite and owner-supplied storage credentials. Keep TTS on device. Production configuration and Google Play publication are explicit release gates, not test results.

## Known scope

Metadata backup excludes audio blobs, account credentials and purchases. Exact-file identity does not merge different encodings or chapter layouts. Local filesystem access depends on Android storage permissions; no claim of universal SD-card support. Native MediaSession/audio focus is subject to physical acceptance. The explicit Android focus controller is opt-in in Settings until phone/car tests pass; headset disconnect protection is independent of the switch. Sharing a listening position is not transcription. Direct JARVIS Inbox delivery is implemented as an opt-in owner-scoped queue; configure and test it before enabling.
