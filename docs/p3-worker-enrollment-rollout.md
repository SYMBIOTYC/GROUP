# P3 — Worker enrollment and session lease rollout

Status: **implementation contract and rollout gates; production activation blocked**.

Owner repositories:
- `SYMBIOTYC/GROUP`: identity authority, enrollment, credential lifecycle, heartbeat, leases and audit.
- `SYMBIOTYC/CLOUD-PC`: Gateway client, checkpoint orchestration and worker-side lease use.
- `SYMBIOTYC/Windows-PC`: Windows worker bootstrap and health agent.
- Symbiotyc RemoteView: authorized host administration and diagnosis; preserve device ACLs and append-only audit.

## Scope

P3 makes a Windows Runner an authenticated, revocable, tenant-scoped Worker. It does not deploy a Worker or alter production resources.

Required lifecycle:
1. Provisioner creates a pending Worker under an authenticated tenant/project and issues a short-lived, single-use enrollment challenge. Tenant/project and provisioner identity are server-derived.
2. Worker proves possession of its enrolled Ed25519 device key. Store only a hash of the one-time challenge and public key material; reject expired, consumed, superseded and replayed challenges.
3. GROUP atomically consumes the challenge, activates the Worker, increments/locks its registration epoch and records an append-only audit event.
4. Worker obtains a short-lived ES256 JWT (five-minute maximum) using a key ID, JTI, subject and registration epoch. The verifier resolves JTI/epoch/key ID against the current non-revoked credential row on every privileged request.
5. Credential renewal uses a separately authenticated refresh proof bound to the enrolled device key, a one-time refresh nonce, monotonic credential generation and rotation. Refresh tokens are stored hashed, rotated atomically, and the previous token is invalidated in the same transaction. Reuse of a rotated token revokes the credential family and emits an audit event.
6. Heartbeats are monotonic and fenced by worker ID, registration epoch and sequence. GROUP updates liveness and lease expiry in the same database transaction. Missed heartbeats degrade then expire the Worker; they never silently extend a lease.
7. Session lease acquire/renew/release/validate remains GROUP-authoritative. Stale registration epochs, revoked workers, expired JWTs and stale lease epochs fail closed.
8. Revocation increments registration epoch, revokes all active credentials/refresh families and prevents further heartbeat, lease renewal and writes.
9. Cloud-PC may promote a replacement only after restore/readiness checks and a successful GROUP lease fence. The old worker loses write authority before route cutover.

## Security invariants

- No tenant, project, worker owner or capability is trusted from an enrollment/heartbeat/lease request body.
- One-time challenge and refresh nonce consumption must be atomic and replay-resistant.
- Never extend JWT lifetime to solve long-running worker renewal.
- No private keys, refresh tokens, VNC credentials or session secrets in source, logs, Actions artifacts or chat.
- Worker key enrollment, credential refresh, revocation and lease changes produce append-only audit records.
- Preserve per-tenant ACLs, capability grants, RemoteView authorization and operator audit.
- All privileged routes fail closed when issuer, audience, signing keys, database or internal service binding is missing.
- GitHub-hosted ephemeral runners may be used for CI only; they are not an always-on Gateway or persistent Worker host.

## Existing implementation observed on main

- `src/worker-jwt.mjs` verifies ES256 JWTs with issuer/audience, bounded lifetime and a durable credential resolver.
- `src/worker-credential-resolver.mjs` binds JTI, key ID, registration epoch and Worker state to D1.
- `src/session-leases.mjs` implements acquire/renew/release/validate with epoch fencing and append-only lease events.
- `src/cloud-pc-session-lease-routes.mjs` exposes internal lease routes and fails closed without the internal token, D1 or Worker trust configuration.
- Migration `0008_worker_session_leases.sql` depends on Worker Registry tables from earlier migrations.

## Production blockers — hard stop

The currently recorded production inventory has only GROUP migrations `0001–0003`. Worker Registry migrations `0004–0006` remain on HOLD pending migration review, Provisioner trust-path verification and backup/restore evidence. Migration `0008` must not be applied ahead of its dependencies. The current five-minute Worker JWT has no verified production refresh/rotation endpoint; long-lived Windows workers therefore cannot maintain leases indefinitely.

Before any production rollout:
1. Resolve and document every 0004–0006 migration review finding; run the complete migration suite against a disposable D1 database.
2. Verify the independent Provisioner issuer, signing-key rotation, one-time enrollment and recovery/revocation path.
3. Implement and test device-bound refresh rotation, replay detection and credential-family revocation; do not increase JWT lifetime.
4. Prove two consecutive authenticated Windows Worker heartbeats and lease renewals, including expiry, stale epoch, revoked key and network interruption cases.
5. Verify tenant/project isolation, ACL enforcement and append-only audit readback.
6. Verify RemoteView access to the enrolled host with the required device identity, fingerprint allowlist/revoke, heartbeat and audit.
7. Capture backup and restore evidence, obtain separate production migration approval, then apply migrations in dependency order.
8. Deploy GROUP and CLOUD-PC through a staged environment; run A→B→C cutover, forced worker death, gateway restart, rollback and stale-write rejection tests.
9. Enable production traffic only after the stable Gateway host and all secrets/configuration are independently verified.

## Acceptance tests

- Enrollment challenge: valid once; expired, replayed, superseded and wrong-key proofs rejected.
- JWT: wrong issuer/audience/kid, expired token, excessive lifetime, altered signature, stale registration epoch and revoked JTI rejected.
- Refresh: rotation is one-time; concurrent refresh yields one winner; replay revokes the family; secrets never appear in logs.
- Heartbeat: strictly increasing sequence; duplicate/out-of-order/stale epoch/capacity overrun rejected; database snapshot and audit advance atomically.
- Lease: acquire/renew/release races preserve a single writer; old epoch cannot renew or write after fencing.
- Isolation: cross-tenant/project IDs and capability escalation rejected.
- Recovery: interrupted enrollment/refresh/checkpoint operations are idempotent or safely rejected.
- End-to-end: real Windows Worker, RemoteView authorization, stable Gateway endpoint and A→B→C handoff all pass with retrievable audit.

A green CI run or merged code is not production acceptance. No production D1 migration, secret, Access policy, route, Worker deployment or billing setting is authorized by this document.
