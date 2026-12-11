---
title: Photo sharing backend: reconstruction design
subject: Photo sharing backend
commit: 4f9c2e1
date: 2026-12-08
target: same-stack
tier: small
---

# Photo sharing backend: reconstruction design

## Summary

A made-up photo app's backend, used to show what `blueprint:reconstruct` writes; every name, file and number is invented. Users upload photos straight to object storage, a worker checks and resizes them in the background, the CDN serves them, and a nightly job removes deleted photos for good.

## Scope

Covers the Photos API, the thumbnail worker, the cleanup job, the Postgres schema they share and the storage bucket's layout and events.

Not covered: the mobile app and the moderator console (clients of the API, described only through the [Interfaces](#interfaces) they call), and the CDN configuration, which is not in this repository.

## Goals and non-goals

Goals:

- Photo bytes never pass through the API, so API replicas stay small. Evidenced by [D1](#d1-upload-straight-to-storage-with-a-signed-url).
- A photo is visible within seconds of its upload. [inferred] from the worker's design and `services/worker/README.md:4`.
- A deleted photo can be restored for 30 days. [inferred] from [D3](#d3-soft-delete-hard-delete-after-30-days).

Non-goals:

- Editing photos, albums or sharing permissions: no code for them.
- Video: `services/api/routes/uploads.ts:51` rejects any content type that is not `image/jpeg`, `image/png` or `image/heic`.

## System overview

```mermaid
flowchart LR
  app[Mobile app] -->|POST /v1/uploads| api[Photos API]
  app -->|PUT bytes, signed URL| bucket[(Object storage)]
  api --> db[(Postgres)]
  bucket -->|object created| topic[[uploads topic]]
  topic --> worker[Thumbnail worker]
  worker -->|verdict| moderation[Moderation API]
  worker --> bucket
  worker --> db
  cron[Cleanup job] --> db
  cron --> bucket
  cdn[CDN] --> bucket
```

| Component | Kind | Runtime | Entry point | Does |
|---|---|---|---|---|
| Photos API | HTTP service, 3 replicas | Node 20, TypeScript, Fastify | `services/api/src/server.ts:12` | Signs upload URLs, records pending photos, serves photo metadata. |
| Thumbnail worker | Queue consumer, 2 replicas | Go 1.22 | `services/worker/main.go:27` | Checks each new photo with the moderation API, writes 3 thumbnails, sets the status. |
| Cleanup job | Cron job, daily 03:00 UTC | Go 1.22 | `services/cleanup/main.go:9` | Hard-deletes photos soft-deleted more than 30 days ago. |
| Postgres | Database | Postgres 15 | `db/migrations/` | All metadata. |
| Object storage | Bucket | GCS | `infra/storage.tf:3` | Originals and thumbnails; emits an event per new original. |

## Platform contracts

The system reuses these as they are; with `target: same-stack` the builder imports the same packages.

| Contract | Used for | Interface the system relies on | On failure |
|---|---|---|---|
| `@acme/auth` (`services/api/src/plugins/auth.ts:5`) | Every API route | `verify(token) → { userId, roles[] }`; throws `Unauthorized` on a bad or expired token. | 401 `unauthorized`. |
| Storage client (`@google-cloud/storage`, Go `cloud.google.com/go/storage`) | Signed URLs, reads, writes, deletes | `signedUrl(bucket, key, { method: PUT, expires, contentType, contentLengthRange })`; `delete` is idempotent (404 ignored). | API: 503 `storage_unavailable`. Worker: nack, redelivery. |
| Pub/Sub subscription `uploads-worker` (`infra/pubsub.tf:11`) | Object-created events | At-least-once delivery, ack deadline 60 s, max 5 deliveries, then the dead-letter topic `uploads-dlq`. | Redelivery. |
| Moderation API (`services/worker/moderation/client.go:14`) | Image verdicts | `POST /v2/check { image_url }` → `{ verdict: "safe" | "unsafe", labels[] }`; rate limit 10 requests per second per key. | Retry 3 times, then nack. |
| Email provider (`services/api/src/email.ts:8`) | "Your photo was removed" email | `send(templateId, to, vars)`; fire and forget. | Logged, not retried. [quirk] |

## Data model

```mermaid
erDiagram
  users ||--o{ photos : owns
  photos ||--o{ thumbnails : has
  photos ||--o{ reports : "reported in"
  photos ||--o{ audit_log : "logged in"
```

### users

Owned by the identity service; this system only reads `id` and `email` (`db/migrations/0001_users.sql:1`). A platform table: don't create it in a same-stack build.

### photos

`db/migrations/0002_photos.sql:3`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | Primary key. |
| `owner_id` | `uuid` | no | | FK `users(id)` `ON DELETE CASCADE`. |
| `object_key` | `text` | no | | `originals/<owner_id>/<id>`; unique. |
| `content_type` | `text` | no | | One of the three image types. |
| `size_bytes` | `bigint` | yes | | Set by the worker from the object metadata. |
| `status` | `text` | no | `'pending'` | `pending`, `ready`, `rejected`; check constraint `photos_status_check`. |
| `rejected_reason` | `text` | yes | | Moderation labels, comma separated. |
| `created_at` | `timestamptz` | no | `now()` | |
| `ready_at` | `timestamptz` | yes | | |
| `deleted_at` | `timestamptz` | yes | | Soft delete. |

Indexes: `photos_owner_created_idx (owner_id, created_at DESC) WHERE deleted_at IS NULL` for the gallery; `photos_deleted_idx (deleted_at) WHERE deleted_at IS NOT NULL` for the cleanup job.

Status: `pending` → `ready` when moderation passes, `pending` → `rejected` when it fails. Nothing moves a photo out of `ready` or `rejected`; `deleted_at` is set in any state.

### thumbnails

`db/migrations/0003_thumbnails.sql:1`: `photo_id uuid` FK `photos(id) ON DELETE CASCADE`, `size text` (`s`, `m`, `l`), `object_key text`, `width int`, `height int`; primary key `(photo_id, size)`.

### reports and audit_log

`reports(id uuid pk, photo_id uuid fk, reporter_id uuid, reason text, status text default 'open', created_at timestamptz)`; `audit_log(id bigserial pk, actor text, action text, photo_id uuid, at timestamptz default now())`, kept forever. `db/migrations/0004_moderation.sql:1`.

### Bucket layout

`originals/<owner_id>/<photo_id>` and `thumbs/<photo_id>/<size>.jpg`. Max object size 25 MB (`infra/storage.tf:18`). Notifications on `originals/` only.

## Interfaces

### Uploads

`POST /v1/uploads` (`services/api/routes/uploads.ts:42`), auth: any signed-in user.

| Field | In | Type | Rule |
|---|---|---|---|
| `content_type` | body | string | `image/jpeg`, `image/png` or `image/heic`, else 422 `unsupported_type`. |
| `size_bytes` | body | integer | 1 to 26,214,400, else 422 `too_large`. |
| `photo_id` | response | uuid | |
| `upload_url` | response | string | Signed PUT URL, valid 15 minutes. |

201 on success. Inserts the `photos` row before it signs the URL, in one request with no transaction: see [As-built quirks](#as-built-quirks).

### Photos

| Method and path | Auth | Returns |
|---|---|---|
| `GET /v1/photos/:id` | owner, or anyone when `ready` | `{ id, status, urls: { original, s, m, l }, created_at }`; 404 when deleted or not visible. |
| `GET /v1/photos?cursor=&limit=` | owner | The owner's photos, newest first, `limit` 1 to 100 (default 30), opaque cursor on `(created_at, id)`. |
| `DELETE /v1/photos/:id` | owner or `moderator` | 204; sets `deleted_at`. A moderator delete also closes open reports and sends the email. |

### Events

Object-created event on topic `uploads` (`infra/pubsub.tf:3`): the storage notification JSON; the worker reads `name` (the object key) and `size`.

## Components

### Photos API

Fastify plugins per route group in `services/api/routes/`. Stateless. Uses one Postgres pool of 10 connections per replica (`services/api/src/db.ts:6`).

### Thumbnail worker

`services/worker/main.go:27`: a Pub/Sub receiver with `MaxOutstandingMessages = 8`, bounded by the moderation rate limit. Per message, in order:

1. Parse the photo id from the key; drop (ack) a key that doesn't match `originals/<uuid>/<uuid>`.
2. Load the photo; ack and stop when it is missing or not `pending` (a redelivery).
3. Sign a 5-minute read URL and call the moderation API.
4. `unsafe`: set `status = 'rejected'`, `rejected_reason`; ack.
5. `safe`: write 3 thumbnails (long side 256, 1024 and 2048 px, JPEG quality 82), upsert `thumbnails` rows, then set `status = 'ready'`, `ready_at = now()`, `size_bytes`, in one transaction; ack.

Step 5 is idempotent: thumbnail keys are fixed and the upsert is `ON CONFLICT (photo_id, size) DO UPDATE`.

### Cleanup job

`services/cleanup/main.go:9`: selects up to 500 photos with `deleted_at < now() - interval '30 days'`, deletes their objects (original and thumbnails), then deletes the rows and writes one `audit_log` row per photo in one transaction; repeats until none is left.

## Flows

### Upload a photo

1. The app calls `POST /v1/uploads`; the API inserts a `pending` row and returns a signed URL.
2. The app PUTs the bytes to the URL.
3. Storage publishes an object-created event to `uploads`.
4. The worker runs its steps (above) and the photo becomes `ready` or `rejected`.
5. The app polls `GET /v1/photos/:id` every 2 seconds until the status is not `pending`. [inferred] from the mobile client's API usage in the API tests.

### Moderator removes a photo

`DELETE /v1/photos/:id` by a `moderator`: sets `deleted_at`, closes the open reports of the photo and writes an `audit_log` row in one transaction, then sends the email outside it.

### Nightly cleanup

As in [Cleanup job](#cleanup-job). Objects go first, so a crash leaves rows that the next run retries, never rows that point at nothing.

## Access and security

- Roles come from `@acme/auth`: `user` and `moderator`.
- A user reads their own photos in any state, and other users' photos only when `ready` and not deleted (`services/api/routes/photos.ts:30`).
- The bucket is private; reads go through the CDN with signed cookies or signed URLs.
- `audit_log` records every moderator delete and every hard delete.

## Configuration

| Name | Type | Default | Effect |
|---|---|---|---|
| `DATABASE_URL` | secret | | Postgres connection. |
| `PHOTOS_BUCKET` | string | | Bucket name. |
| `UPLOAD_URL_TTL` | duration | `15m` | Signed upload URL lifetime. |
| `MODERATION_API_KEY` | secret | | Moderation API key. |
| `WORKER_CONCURRENCY` | int | `8` | `MaxOutstandingMessages`. |
| `CLEANUP_AFTER_DAYS` | int | `30` | Soft-delete age for the hard delete. |

## Load and limits

| Limit | Value | Source |
|---|---|---|
| Max upload size | 25 MB | `infra/storage.tf:18` |
| Signed upload URL lifetime | 15 min | `services/api/routes/uploads.ts:44` |
| Worker concurrency | 8 messages | `services/worker/main.go:27` |
| Moderation rate limit | 10 per second | `services/worker/moderation/client.go:14` |
| Cleanup batch | 500 photos | `services/cleanup/main.go:21` |
| Uploads per day | about 40,000 | [unknown] |

## Failure modes and edge cases

- **Moderation API down:** the worker retries 3 times with 1, 2 and 4 seconds of backoff, then nacks; after 5 deliveries the event goes to `uploads-dlq` and the photo stays `pending`. Nothing replays the dead-letter topic. [quirk]
- **Event never arrives** (the app never uploads, or storage drops the notification): the photo stays `pending` for ever. No sweeper.
- **Duplicate event:** step 2 of the worker acks it.
- **Cleanup stops halfway:** objects are gone but rows remain; the next run deletes them again (deletes ignore 404).

## Design decisions

### D1: Upload straight to storage with a signed URL

**Decision:** The app uploads bytes to the bucket with a signed URL; the API only signs and records.
**Why:** Photos are up to 25 MB; proxying them would tie up API memory and replicas.
**Alternatives:** Proxy through the API; multipart upload through the API.
**Cost:** Two round trips per upload, and a row that can stay `pending` when the upload never happens.
**Evidence:** evidenced — `services/api/routes/uploads.ts:42`, `docs/adr/0003-direct-uploads.md:8`

### D2: React to storage events, not a polling loop

**Decision:** The worker consumes the bucket's object-created events.
**Why:** The worker starts within seconds of an upload and idles when nobody uploads.
**Alternatives:** Poll `photos` for `pending` rows.
**Cost:** At-least-once delivery, so the worker must be idempotent.
**Evidence:** evidenced — `infra/pubsub.tf:3`, `services/worker/main.go:27`

### D3: Soft delete, hard delete after 30 days

**Decision:** A delete sets `deleted_at`; the cleanup job removes rows and objects 30 days later.
**Why:** Support can restore a photo deleted by mistake. [inferred] from the support runbook link in `services/cleanup/README.md:3`.
**Alternatives:** Hard delete at once.
**Cost:** 30 days of storage for deleted photos.
**Evidence:** inferred — the 30 days is in `services/cleanup/main.go:14`, the reason only in a README.

## As-built quirks

- **Row before upload, no transaction:** `POST /v1/uploads` inserts the row and then signs the URL; when signing fails the request returns 503 but the `pending` row stays (`services/api/routes/uploads.ts:58`). Recommendation: fix it (sign first, or delete the row on failure).
- **Nothing replays `uploads-dlq`:** photos whose events reach it stay `pending` (`infra/pubsub.tf:19`). Recommendation: keep it for the rebuild and track it as later work.
- **Email failures are only logged** (`services/api/src/email.ts:21`). Recommendation: keep it.

## Open questions

- How many uploads a day, and at what peak? Default: size for 40,000 a day and a peak of 5 per second.
- What CDN cache TTL do photos have? Default: 1 day, as the design note says; the CDN config is not in this repository.

## Build plan

1. [01 Data model and storage](chunks/01-data-model-and-storage.md): the migrations, the bucket, the topic and the subscription.
2. [02 Photos API](chunks/02-photos-api.md): uploads, photo reads and deletes.
3. [03 Worker and cleanup](chunks/03-worker-and-cleanup.md): the thumbnail worker and the nightly cleanup job.

## Estimate

~4,300 lines in total: chunk 01 ~600, chunk 02 ~1,900, chunk 03 ~1,800 (code and tests, no generated code).

## Sources

- Commit `4f9c2e1`; paths `services/`, `db/migrations/`, `infra/`.
- `docs/adr/0003-direct-uploads.md`; READMEs of the worker and the cleanup job.
- The API, worker and cleanup tests, for the acceptance checks.
