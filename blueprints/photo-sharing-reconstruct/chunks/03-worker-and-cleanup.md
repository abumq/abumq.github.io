# Chunk 03: Worker and cleanup

## Goal

Uploaded photos become `ready` with thumbnails, or `rejected`; deleted photos go for good after 30 days.

## Depends on

Chunks 01 and 02.

## Scope

- [Thumbnail worker](../design.md#thumbnail-worker) and [Cleanup job](../design.md#cleanup-job) in Components.
- The failure handling in [Failure modes and edge cases](../design.md#failure-modes-and-edge-cases).

## Build steps

1. The moderation client: 10 requests per second, 3 retries with 1, 2 and 4 seconds of backoff.
2. The worker: the receiver with 8 outstanding messages, then the five steps in order, with the transaction of step 5.
3. Thumbnails: resize to a long side of 256, 1024 and 2048 px, JPEG quality 82, fixed keys.
4. The cleanup job: batches of 500, objects first, then rows and audit in one transaction, until none is left.
5. Tests with a fake moderation API and an in-memory bucket.

## Acceptance

- A `safe` verdict leaves the photo `ready` with 3 `thumbnails` rows and 3 objects.
- An `unsafe` verdict leaves it `rejected` with the labels in `rejected_reason` and no thumbnails.
- The same event delivered twice gives the same rows and objects, and the second delivery is acked without a moderation call.
- With the moderation API down, the message is nacked after 3 tries.
- Cleanup removes a photo deleted 31 days ago (objects, rows, one audit row) and keeps one deleted 29 days ago; a second run after a crash between objects and rows finishes the job.

## Estimate

~1,800 lines (code ~950, tests ~850).
