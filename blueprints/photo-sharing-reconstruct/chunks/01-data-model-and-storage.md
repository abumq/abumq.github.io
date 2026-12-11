# Chunk 01: Data model and storage

## Goal

The schema, the bucket and the event plumbing exist, so the API and the worker have something to write to.

## Depends on

None.

## Scope

- The tables of [Data model](../design.md#data-model): `photos`, `thumbnails`, `reports`, `audit_log`, with their indexes and the status check constraint. `users` is a platform table: reference it, don't create it.
- The bucket and its [layout](../design.md#bucket-layout), the `uploads` topic, the `uploads-worker` subscription and the `uploads-dlq` dead-letter topic.

## Build steps

1. Migrations `0002_photos.sql`, `0003_thumbnails.sql` and `0004_moderation.sql`, each with an up and a down file.
2. OpenTofu: the bucket with a 25 MB object limit and a notification on `originals/` to `uploads`; the subscription with a 60-second ack deadline and 5 deliveries before the dead-letter topic.
3. A migration test that applies all migrations to an empty database and rolls them back.

## Acceptance

- Inserting a photo with `status = 'done'` fails on `photos_status_check`.
- Deleting a photo deletes its thumbnails (`ON DELETE CASCADE`).
- `EXPLAIN` of the gallery query (`owner_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 30`) uses `photos_owner_created_idx`.
- `tofu plan` shows the bucket, the notification, the topic, the subscription and the dead-letter topic.

## Estimate

~600 lines (migrations ~150, OpenTofu ~250, tests ~200).
