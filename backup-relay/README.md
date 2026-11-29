# D1 Backup Relay — Quarantined Runtime

**Status:** scaffold only; not deployed and not authorized to move production data.

## Safety boundary

This Worker deliberately has no D1, R2, KV, service, secret, route, or public workers.dev binding. It has no export URL fetcher, SQL parser, or storage writer. `GET /health` reports `status=blocked`; `POST /v1/backups` returns `503 BACKUP_TRANSFER_NOT_CONFIGURED`.

The scaffold is intentionally non-functional for data transfer. It exists to reserve an isolated runtime boundary and a fail-closed API shape while an approved transfer mechanism is reviewed.

## Required design gates before implementation

1. Establish an approved server-to-server source for D1 export bytes without returning a signed bearer URL or SQL payload to the conversation.
2. Select and verify a private independent destination. R2 account activation is not assumed; Dropbox is not assumed to support URL-to-object streaming through the connected action.
3. Define bounded streaming, multipart behavior, retry/idempotency, immutable object naming, retention, and cleanup of incomplete uploads.
4. Compute SHA-256 over the exact exported bytes while streaming; write a separate manifest with database UUID, bookmark, export timestamp, byte count, digest, and tool/version metadata.
5. Validate SQL format and restore only into a disposable D1 database. Never restore this artifact into production during the drill.
6. Add integration tests for truncated streams, destination failures, duplicate requests, digest mismatch, URL expiry, and secret/log redaction.

## Deployment gate

Do not deploy or bind credentials until all preceding gates are reviewed. Do not add public routes, workers.dev, production D1 bindings, R2 bindings, Dropbox credentials, or Access policy as a workaround for the current account-level R2 block. Production D1 and existing GROUP services remain untouched.
