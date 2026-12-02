# Server backup and restore

The lightweight server deployment uses `docker-compose.shared.yml`; it binds the application to a loopback port and does not start its own Caddy or TTS container. Do not activate it on the shared host without the owner's deployment approval.

## SQLite snapshots

Run in the configured application environment:

```sh
python -m server.backup snapshot /secure-backups/leerio-YYYY-MM-DD.sqlite
python -m server.backup verify /secure-backups/leerio-YYYY-MM-DD.sqlite
```

The SQLite online backup API includes committed WAL data, checks the snapshot's integrity, and publishes a new private file without overwriting anything. The output directory must support hard links and be private to the operator. Keep backups encrypted at rest, with a separate off-site copy and a retention policy. A snapshot contains private account and reading data; do not commit or publish it.

## Scope and restore drill

The database snapshot is not an audio backup. Back up the user-books directory, catalogue media, and object-storage manifest separately. Use a quiesced copy when database and audio files must represent the same instant. For a restore, stop all API and ingestion writers, keep the original database together with its WAL/SHM and audio, verify the snapshot, and restore into an isolated fresh data directory first. Run the application against that copy, check representative logins, book metadata, positions and bookmarks; compare audio inventory against the correct object-storage version. Switch the production volume only after explicit approval. Never replace a live SQLite file or mix it with an old WAL.

The app's Settings metadata export is a distinct, portable local backup without audio or credentials. Neither operation was run on production data by this change.
