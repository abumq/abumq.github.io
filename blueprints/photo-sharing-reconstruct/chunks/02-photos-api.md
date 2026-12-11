# Chunk 02: Photos API

## Goal

Users can start an upload, read their photos and delete them; moderators can remove any photo.

## Depends on

Chunk 01.

## Scope

- [Uploads](../design.md#uploads) and [Photos](../design.md#photos) in Interfaces, with the access rules of [Access and security](../design.md#access-and-security).
- The moderator branch of [Moderator removes a photo](../design.md#moderator-removes-a-photo), with the email.
- Not in this chunk: anything that moves a photo out of `pending` (chunk 03).

## Build steps

1. Fastify server with the `@acme/auth` plugin, a Postgres pool of 10, health and readiness routes.
2. `POST /v1/uploads`: validate, insert the `pending` row, sign the URL. Decide on the [row-before-upload quirk](../design.md#as-built-quirks) and note the choice.
3. `GET /v1/photos/:id` and `GET /v1/photos` with the `(created_at, id)` cursor.
4. `DELETE /v1/photos/:id`: owner soft delete; moderator soft delete, report closing and audit row in one transaction, email after the commit.
5. Integration tests against a real Postgres and a fake storage signer.

## Acceptance

- `POST /v1/uploads` with `image/gif` returns 422 `unsupported_type`; with 26,214,401 bytes, 422 `too_large`.
- A valid upload returns 201 with a URL that expires in 15 minutes and a `pending` row.
- Another user's `pending` photo returns 404; their `ready` photo returns 200.
- Paging 65 photos with `limit=30` returns 30, 30 and 5, newest first, with no repeats.
- A moderator delete closes the photo's open reports and writes one `audit_log` row; an email failure still returns 204.

## Estimate

~1,900 lines (code ~1,000, tests ~900).
