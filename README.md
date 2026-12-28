# SYMBIOTYC COMPUTE GROUP

**Role:** Compute Control Plane for the SYMBIOTYC Cloud federation.  
**Protocol:** `symbiotyc.compute.v1`  
**Status:** GROUP Worker is deployed in the primary Cloudflare production account with its dedicated EU D1 binding. AMPHETAMIN has a private Service Binding to GROUP. The GROUP workers.dev hostname and Preview URLs are disabled; its dedicated Access application remains default-deny with no policies. No compute dispatch is enabled.

GROUP owns compute-resource coordination across `CLOUD-COMPUTE`, `CLOUD-CPU`, and `CLOUD-VPS`. It is the authority for Worker registration and eligibility, scheduling, capacity reservations, dispatch coordination, quotas, policy, lifecycle state, and audit.

AMPHETAMIN is a separate product with its own MCP interface. It is an ingress client of GROUP; it does not administer Workers or connect to Worker endpoints directly.

## Architecture

```
AMPHETAMIN MCP
    |
    | authenticated JobIntent (symbiotyc.compute.v1)
    v
GROUP — Compute Control Plane
    |-- Worker Registry
    |-- Scheduler + atomic capacity reservation
    |-- Dispatcher + attempt/lease fencing
    |-- Quota and policy enforcement
    |-- Durable Job/Execution state + audit/outbox
    |
    +---- CLOUD-COMPUTE
    +---- CLOUD-CPU
    +---- CLOUD-VPS
```

## Repository contents

- `contracts/` — machine-readable protocol schemas.
- `docs/architecture.md` — authority boundaries and component model.
- `tests/` — schema conformance tests.
- `wrangler.toml` — private Worker configuration with `workers_dev=false`, `preview_urls=false`, no routes, and the dedicated EU D1 binding.

## Canonical documentation

The normative architecture, execution lifecycle, API semantics, security model, operations, and acceptance criteria are maintained in the [SYMBIOTYC Cloud Wiki] (private Cloud Wiki; access-controlled).

- [Compute Infrastructure index] (private Cloud Wiki; access-controlled)
- [AMPHETAMIN MCP contract] (private Cloud Wiki; access-controlled)
- [Compute Control Plane] (private Cloud Wiki; access-controlled)
- [Worker Registry] (private Cloud Wiki; access-controlled)
- [AMPHETAMIN quality-weighted randomized Worker scaling] (private Cloud Wiki; access-controlled)
- [Execution Lifecycle] (private Cloud Wiki; access-controlled)
- [Live deployment verification (2026-11-28)] (private Cloud Wiki; access-controlled)

## Security invariants

- Tenant, project, actor, and Worker trust are derived from authenticated server-side identity, never from caller-controlled request fields.
- AMPHETAMIN submits JobIntent and reads authorized results only; it has no direct Worker control.
- Worker classes and capabilities are allowlisted by GROUP policy. A Worker cannot grant itself trust or raise its own quota.
- Jobs are bounded by operation allowlists, resource ceilings, deadlines, tenant quotas, and sandbox profiles.
- Idempotency is atomically claimed and payload-digest bound. Ambiguous outcomes are reconciled; retries never create a new intent.
- Worker messages are fenced by authenticated identity, execution ID, and current lease epoch/token.
- TaskResult is untrusted until schema, attempt, lease, output, and artifact integrity validation succeeds.
- Audit and state transitions are durable and append-only; secrets and raw credentials never enter repository files or audit payloads.

## Worker identity and enrollment

- [Worker Identity and Enrollment Contract v1](docs/worker-identity-and-enrollment-contract.md) — provisioner/agent trust separation, one-time enrollment, short-lived Worker credentials, heartbeat fencing and release gates.
- `migrations/0004_worker_registry.sql` — durable Worker, capability, one-time challenge, credential, heartbeat and append-only audit tables. Storage foundation only; no enrollment or heartbeat routes are enabled.
- `migrations/0005_worker_heartbeat_fencing.sql` — database-enforced heartbeat epoch/sequence/state/capacity fencing and atomic Worker lease snapshot advancement.
- `tests/test_worker_registry_migration.py` — SQLite migration invariants for tenant/project binding, challenge uniqueness, heartbeat sequence uniqueness and append-only audit.

- [F2.3 Transactional Heartbeat blocker](docs/worker-heartbeat-transaction-boundary.md) — independent Provisioner/Worker credential authority prerequisite and atomic heartbeat contract.
- [Provisioner Runtime and Enrollment Boundary v1](docs/provisioner-runtime-contract.md) — isolated Provisioner deployment, trust boundaries, enrollment API, one-time challenge, ES256 Worker JWT, and acceptance tests.
- `contracts/provisioner-enrollment-request-v1.schema.json` and `contracts/worker-enrollment-proof-v1.schema.json` — strict machine-readable enrollment payloads.
- `tests/test_provisioner_contract.py` — schema-level negative tests for caller-selected identity/trust and capacity limits.

## Deployment configuration

- [GROUP deployment record](docs/deployment-record.md)
- [Cloudflare Worker configuration](wrangler.jsonc)

## Implementation status

The repository includes the initial protocol schemas, Job API source core, D1 migration, private Service Binding contract, and passing Node/Python CI. The dedicated EU D1 database `symbiotyc-group-compute-state` has been provisioned and the initial migration applied and verified. The GROUP Worker `symbiotyc-group-control-plane` is deployed with the dedicated D1 binding; its `workers.dev` subdomain is enabled with Preview URLs disabled and a dedicated Cloudflare Access self-hosted application attached; the Access app currently has no policies (default-deny). The AMPHETAMIN Worker has a live `GROUP` Service Binding to this service. The Access-protected MCP edge exposes only the read-only `group.health` probe. An authenticated external MCP round-trip has not yet been verified. Scheduler, dispatcher, Worker agent, provider adapter, result/artifact pipeline, and production dispatch remain disabled until the end-to-end acceptance gates pass.

The dated [live deployment verification] (private Cloud Wiki; access-controlled) records the account-side evidence and remaining gaps. A Worker script existing in the account is not proof that the complete compute lifecycle is operational.


## One-time compute approval service

PR #10 adds the private approval API and the D1 migration `0003_compute_approvals.sql`.

- `POST /v1/approvals` requires `compute:approvals:write`, a private AMPHETAMIN caller assertion, and an Idempotency-Key. It binds an approval to tenant, project, actor, action, operation, request SHA-256, and a 30–300 second TTL.
- `POST /v1/approvals/{approval_id}/consume` requires `compute:approvals:consume` and atomically consumes the matching approval exactly once.
- Submit approvals require an enabled project operation policy and configured quota.
- Cancel approvals require an existing non-terminal Job in the same tenant/project.
- Approval claims are immutable; approvals cannot be deleted; audit events are append-only.

**Production state (2026-11-28):** The D1 migration has been applied and recorded in `d1_migrations` alongside the existing 0001 and 0002 baseline. The table, index, and three triggers are present. The GROUP Worker source contains the new routes on `main`, but the live Worker has not yet been upgraded; the Cloudflare upload was blocked by the security layer. These endpoints are therefore not yet active in production. GROUP's repository target config sets `workers_dev=false` and `preview_urls=false`; live Cloudflare state was read back on 2026-11-28: the `workers.dev` subdomain and Preview URLs are disabled; the dedicated Access app remains default-deny (`policies=[]`).

- `migrations/0006_worker_provisioning_requests.sql` — durable Provisioner-subject-scoped idempotency ledger; schema only, not applied to production D1.
- `provisioner/` — isolated, quarantined Provisioner Worker scaffold; deployment manifest declares a private GROUP Service Binding, but Access verification, GROUP authorization, and deployment are not implemented.
- `tests/test_provisioner_runtime_layout.py` — static checks for Provisioner isolation and fail-closed defaults; execution not yet verified.
- `src/worker-jwt.mjs` and `tests/worker-jwt.test.mjs` — isolated strict ES256 Worker JWT verifier and focused negative tests; run with `node --test tests/worker-jwt.test.mjs`. The verifier is not wired to an HTTP route.
- `src/worker-credential-resolver.mjs` and `tests/worker-credential-resolver.test.mjs` — fail-closed D1-backed Worker/JTI/epoch/kid lookup; run with `node --test tests/worker-credential-resolver.test.mjs`. It is not wired into the verifier or deployed GROUP runtime.
- `tests/test_worker_credential_resolver_sqlite.py` — executes the resolver's exact SQL against SQLite after applying migrations 0001, 0004 and 0005; run with `python -m unittest tests.test_worker_credential_resolver_sqlite -v`.
- `src/provisioner-auth.mjs` and `tests/provisioner-auth.test.mjs` — isolated ES256 Provisioner assertion verifier and focused negative tests; verifier is not wired to an enrollment route and trust keys are not configured.
- `provisioner/src/provisioner-assertion.mjs` and `tests/provisioner-assertion.test.mjs` — request-bound ES256 Provisioner assertion signer and GROUP-verifier interoperability tests; no runtime key or binding configured.
- `src/provisioner-request-binding.mjs` and `tests/provisioner-request-binding.test.mjs` — GROUP-side canonical request binding computed from the received HTTP request; the verifier recomputes `rqh`/`ikh` and ignores caller-supplied digest headers. Runtime CI: 85/85 passed on `001473f90f11d79b71accb411a456a39d7c5785e`. Still not wired to an enrollment route.


## I0.26.4 — production D1 schema inventory

The deployed GROUP Worker `DB` binding was resolved read-only to production database `symbiotyc-group-compute-state`. Its migration ledger contains only 0001–0003. Worker Registry tables and heartbeat-fencing triggers are absent; migrations 0004–0006 are not applied. The I0.26.2/3 credential resolver therefore cannot run against the currently bound production D1. No D1 changes were made. See [runtime contract](docs/provisioner-runtime-contract.md#i0264--read-only-production-d1-schema-inventory-2026-11-28) and [F2.3 transaction gate](docs/worker-heartbeat-transaction-boundary.md#i0264--read-only-production-d1-schema-inventory-2026-11-28).


## I0.26.5 — production D1 migration rollout review

**HOLD — migrations 0004–0006 are not approved for production application.** Source review found three blockers: 0005 heartbeat triggers omit the independent Worker `revoked_at` guard; 0004's one-unconsumed-challenge index lets expired challenges block replacement; and 0006 lacks immutable idempotency-claim/state-transition guards. See [runtime contract](docs/provisioner-runtime-contract.md#i0265--production-d1-migration-rollout-review-2026-11-28), [F2.3 transaction gate](docs/worker-heartbeat-transaction-boundary.md#i0265--production-d1-migration-rollout-review-2026-11-28), and [identity contract](docs/worker-identity-and-enrollment-contract.md#i0265-migration-review-findings). No production D1 changes were made.

## I0.26.6 — quarantined enrollment request preparation

Added a preparation-only GROUP module that composes ES256 Provisioner assertion verification with strict enrollment-contract validation. It consumes the same parsed body produced by request-binding verification and preserves the original request stream. It performs no D1 access and is not wired to a route. Runtime CI passed 94/94 tests (run #243, ID `46155487464`); schema/conformance CI passed (run #249, ID `46155487501`) on implementation/documentation commit `59340ff5d89e0770d389f09160b99fb4d9f25de6`. The first run caught a required-key iteration defect, corrected before the passing run. The I0.26.5 production D1 migration HOLD and B1–B3 blockers remain unchanged.


Worker Registry migration corrections (I0.26.7): see [heartbeat transaction boundary](docs/worker-heartbeat-transaction-boundary.md#i0267--worker-registry-migration-security-corrections-2026-11-28) and [Provisioner runtime contract](docs/provisioner-runtime-contract.md#i0267--worker-registry-migration-security-corrections-2026-11-28). Production migration remains on HOLD.


### I0.26.7 verification addendum

GitHub Actions verification completed successfully on implementation commit `25c9b2702998419d8ac9d63be0d8d8fc615dd957`:
- GROUP runtime + Worker Registry migration/resolver tests: run #276 / ID `46155964495`, success. Node runtime suite: 94 passed; `test_worker_registry_migration.py`: 20 passed; `test_worker_credential_resolver_sqlite.py`: 8 passed.
- Compute protocol/schema conformance: run #282 / ID `46155964423`, success.

The first Python CI attempt exposed a test-fixture timestamp issue in the PENDING → COMPLETED transition test. The fixture was corrected to advance `updated_at`; the successful run above validates the corrected commit. These tests execute against disposable in-memory SQLite databases initialized from the checked-in migrations, not the production D1 database.

**Result:** source-level B1–B3 blockers are addressed and the migration regression suites pass. Production rollout remains HOLD: no migrations have been applied to production D1, no live route/binding/secret has changed, and separate backup/restore readiness plus explicit production migration authorization are still required.


I0.26.8 production D1 read-only preflight: target DB is confirmed, but production ledger contains only migrations 0001–0003 and no Worker Registry schema. Migrations 0004–0006 remain unapplied; rollout HOLD. See [heartbeat transaction boundary](docs/worker-heartbeat-transaction-boundary.md#i0268--production-d1-read-only-preflight-2026-11-28).

## I0.26.9 — disposable local D1 migration acceptance

Mainline CI run #298 validated migrations 0001–0006 against an isolated local D1 database (94/94 runtime tests, 22 Worker Registry migration tests, 8 resolver tests); schema conformance run #305 passed. The AMPHETAMIN integration extends this gate through migration 0007 and asserts seven migration ledger rows, twelve security triggers, both AMPHETAMIN activation tables, and zero foreign-key violations. Production D1 remains unchanged; rollout remains HOLD pending backup/restore readiness and explicit authorization.

## I0.26.10 — production backup/restore readiness audit

Read-only checks confirm the production D1 Time Travel bookmark endpoint is available, but no independent export or restore rehearsal exists. The export API may make D1 unavailable to queries while the export runs. No export or restore was executed. Production rollout remains HOLD pending owner approval for full export, independent storage, and a separate disposable restore drill.


### I0.26.11 — production D1 backup/restore gate

The I0.26.11 read-only audit confirms Time Travel support but no independently retrievable backup. Cloudflare reports R2 is not enabled for the account context. A full D1 export can block database requests; export, independent storage provisioning, and a remote disposable-D1 restore rehearsal are held for explicit owner approval. Production migrations 0004–0006 remain unapplied. See [worker heartbeat transaction boundary](docs/worker-heartbeat-transaction-boundary.md#i02611--external-backup-destination-and-restore-rehearsal-gate-2026-11-28) and [Provisioner runtime contract](docs/provisioner-runtime-contract.md#i02611--external-backup-destination-and-restore-rehearsal-gate-2026-11-28).


### I0.26.12 — backup restore target provisioned; R2 activation blocked

Owner approval received for production export, R2 independent storage, and a disposable remote D1 restore drill. The disposable EU D1 target `symbiotyc-group-compute-state-restore-drill-20261128` (UUID `0ade0a88-ccfe-454a-852b-f8d7efb023c9`) was created and verified empty. R2 list/create calls return 403 / 10042 requiring activation through the Cloudflare Dashboard; this runtime has no approved Dashboard UI/RemoteView path. No production export, R2 bucket/object, import, restore, or production migration was performed. Production remains HOLD. See [heartbeat backup gate](docs/worker-heartbeat-transaction-boundary.md#i02612--approved-restore-target-created-r2-activation-blocked-2026-11-28).


I0.26.13 (2026-11-28): Dropbox was approved as an independent-backup alternative, but the connected integration supports only conversation-file upload and has no server-side URL/binary streaming path for a Cloudflare D1 export. No production export or Dropbox write occurred; disposable restore D1 remains empty and migrations 0004–0006 remain HOLD. A secure server-to-server transfer capability is required before export. Details: [heartbeat transaction and backup gate](docs/worker-heartbeat-transaction-boundary.md#i02613--dropbox-independent-backup-fallback-capability-check-2026-11-28).


I0.26.14 (2026-11-28): Next backup blocker is the missing isolated Cloudflare→Dropbox relay and dedicated Dropbox OAuth credential. Dropbox upload sessions require files.content.write; D1 export URL is temporary (one hour) and export can block source queries. The connected Dropbox MCP token is not exportable and must not be reused. Proposed separate relay Worker must stream bounded chunks, keep URL/token/SQL out of chat and logs, and verify SHA-256. No app/token/secret/Worker or production export created. See [heartbeat backup gate](docs/worker-heartbeat-transaction-boundary.md#i02614--dropbox-server-side-backup-relay-trust-boundary-2026-11-28).


## AMPHETAMIN policy runtime — integration candidate

The AMPHETAMIN C11 policy, durable tenant/project activation state, and WebAssembly ABI v1 evaluator are carried on a fresh integration branch based on the latest GROUP mainline. The WASM Worker entrypoint is `src/worker.mjs`; it delegates existing routes to `src/index.mjs` and lazily instantiates the policy module for `POST /v1/activation/evaluate`.

- Activation-state migration: `migrations/0007_amphetamin_activation_state.sql`, following current mainline migrations 0001–0006. Not applied to production.
- Native C/WASM parity: 14 fixed vectors plus 5,000 seeded valid inputs.
- Exact-head CI passed on `b12c9c6c`: runtime #335 (`126/126` Node, `13` C policy, `3` WASM ABI, `22` Worker Registry migration, `8` credential resolver, `6` AMPHETAMIN migration tests; local D1 0001–0007 acceptance), schema #342, and WASM ABI #30.
- External activation producers may submit deployment events only; tick events are rejected at the HTTP boundary and reserved for the internal GROUP controller.
- Activation state update and event application require paired D1 batch results; a migration trigger aborts event application unless the preceding state CAS changed exactly one row.
- The principal assertion is an unsigned internal assertion trusted only over the private AMPHETAMIN Service Binding. A read-only Cloudflare control-plane audit on 2026-11-28 confirmed GROUP workers.dev and Preview URLs disabled, no Worker Domains or zone routes for GROUP, and AMPHETAMIN as the only script with a Service Binding to GROUP. The Access application remains default-deny with no policies. This verifies the service-binding-only ingress topology at the control-plane level; an external HTTP response was not independently observed. Keep the candidate Draft pending final review.
- Evaluation is policy-decision only. Dispatch, provisioning, and production rollout remain disabled.


## AMPHETAMIN mainline integration — production HOLD (2026-11-29)

Current `main`: `a04de60c94b8f84bc8092697d9838ce3168cd9f3`. AMPHETAMIN C/WASM policy runtime and migration 0007 are integrated by merged PR #30. Follow-up PRs #15 and #16 add tenant-isolation and private-ingress configuration regression coverage; PR #28 adds GROUP-owned scheduled activation ticks, stable per-minute event IDs, keyset pagination, and a one-minute Cron declaration.

**Production is not activated:** live GROUP Cron schedules currently return an empty list. Production D1 contains only migrations 0001–0003; migrations 0004–0007 and the AMPHETAMIN activation tables are absent. The last visible deployment predates the merged scheduler implementation. Do not infer production readiness from repository config or local D1 acceptance. Full status and gates are documented in the private Cloud Wiki section 10.19. No production migration, deployment, Cron update, dispatch, provisioning, or scaling was performed.


## AMPHETAMIN exact-main CI and recovery gate — 2026-11-29

Current `main` HEAD: `02c4aa0d8616283ef8a48c1042387215ce402d12`. All required exact-HEAD workflows passed: runtime `46279626362`, schema contracts `46279626399`, and WASM ABI `46279626404`. Runtime CI includes `tests/amphetamin-tick-scheduler.test.mjs` through `node --test tests/*.test.mjs`; its four cases exercise 205-row pagination, replay identity, inactive-row exclusion, and invalid timestamps.

Production remains **HOLD**. The D1 Time Travel bookmark is readable, but no restore rehearsal or independent backup destination is verified. Cloudflare R2 is not enabled for the connected account, so no R2 bucket inventory is available. Production Cron remains absent and migrations 0004–0007 remain unapplied as recorded in the Cloud Wiki section 10.19. No production mutation was performed.


## Migration numbering and live D1 correction — 2026-11-29

Migration 0004 is Worker Registry, 0005 heartbeat fencing, 0006 Provisioner requests, and 0007 AMPHETAMIN activation state/events. A fresh read-only production D1 inventory confirms only migrations 0001–0003 are applied; no `worker_*` or `amphetamin_*` tables/triggers are present. Exact-main CI run `46279957822` passes the disposable **local** D1 migration acceptance script (seven migrations, twelve triggers, two AMPHETAMIN tables, zero FK violations). It does not constitute a remote disposable D1 rehearsal or a production migration. Backup/restore is not verified; production remains HOLD. See private Cloud Wiki section 10.21.


## AMPHETAMIN disposable remote D1 acceptance — 2026-11-29

Migrations 0001–0007 applied successfully to a disposable EU D1 database. Focused AMPHETAMIN event tests passed: first apply, replay rejection, and immutable event identity. The temporary database was deleted after verification. This is not a production backup/restore rehearsal. Production D1 and Cron remain unchanged; rollout remains HOLD.


## AMPHETAMIN exact-main CI refresh — 2026-11-29

The follow-up CI runs on GROUP HEAD `4a568f8a49a2fab49da5a9d8068d503a506cb3cf` are now complete: Runtime `46279957822` and WASM ABI `46279957851` both report `completed / success`; schema contracts `46279957852` also passed. Runtime job steps explicitly passed C/WASM compilation, runtime/controller/Worker route tests, migration/resolver tests, and disposable local D1 migration/security-trigger acceptance. WASM ABI passed round-trip, native parity, Worker marshalling/integration, Wrangler bundle, and artifact upload. This closes the exact-HEAD CI refresh. It does not close the independent backup/restore gate or authorize production changes; production Cron and D1 remain HOLD as recorded in the Cloud Wiki.


## Independent D1 backup/restore gate — transfer-path audit (2026-11-29)

Read-only audit confirms the EU disposable restore target `symbiotyc-group-compute-state-restore-drill-20261128` still exists and contains no application schema (only Cloudflare's internal `_cf_KV` table); query metadata reported no database changes. Dropbox search found no matching D1 export/backup artifact. R2 remains unavailable because Cloudflare returns error 10042 until R2 is enabled. D1 export produces a temporary one-hour signed URL and may block database queries while running; no new production export was started. The connected Dropbox upload interface accepts conversation attachments, not arbitrary remote export URLs, and no safe server-to-server streaming route is exposed. No retained independent backup, SHA-256, or restore has been verified. Production remains HOLD; no production changes were made. Full evidence and next prerequisite are recorded in the Cloud Wiki section 10.23.


## Independent backup transfer — connector discovery (2026-11-29)

A fresh connector search for S3-compatible storage and remote file ingestion found no connected server-side transfer route. Dropbox upload accepts conversation-provided files only; Google Drive is disabled by administrator policy; Box's advertised connector is file-management oriented; AWS Data Analytics advertises S3 Tables/Glue/Athena rather than general-purpose object upload. No remote-URL-to-object-storage streaming action with SHA-256 is available through current connections. No plugin was installed, no credential was handled, and no production export was started. A dedicated transfer component plus separately authorized storage credentials and defined retention/isolation controls remain prerequisites. Backup, SHA-256, and restore remain NOT VERIFIED; Production HOLD.


## Backup transfer candidate — Supabase Storage (2026-11-29)

Read-only documentation review confirms Supabase Storage supports S3-compatible `PutObject` and multipart uploads. The connected account has two healthy projects (`Spine` and `11-kyiv-orders`), but neither is approved as an isolated backup destination. Current Supabase MCP tools do not expose Storage bucket/object upload or S3 credential management. Supabase S3 compatibility docs state bucket versioning is unsupported, so immutability cannot be assumed. No project, bucket, credential, or policy was changed; no production export was started. A dedicated isolated destination, least-privilege credentials, retention/immutability design, and verified streaming + SHA-256 are still required. Backup, SHA-256, and restore remain NOT VERIFIED; Production HOLD. See Wiki §10.25.

## Backup Transfer Runner — next design milestone (2026-11-29)

The Wiki §10.26 now defines the isolated Backup Transfer Runner contract: one explicitly approved export; in-memory signed-URL handling; direct bounded streaming; byte count + independent SHA-256 read-back; post-verification manifest; deletion-resistant independent retention; restore only into disposable D1; and comparison of schema, migration ledger, triggers, row invariants, and FK consistency. The runner must have no production deployment, D1-write, Cron/Binding/route, dispatch, or provisioning permissions. No runner, storage bucket, credential, or export job was created. Production was not touched. Backup, SHA-256, and restore remain NOT VERIFIED; Production HOLD.

## SYMBIOTYC Cloud — Documentation & Integration

### Canonical Documentation
- [Public API Wiki](https://github.com/SYMBIOTYC/CLOUD)
- [Public Site](https://symbiotyc.github.io/CLOUD/) — target URL; live publication not verified — target URL; live publication not verified

### Component Documentation
- [Public Component Catalog — Compute Control Plane sector](https://github.com/SYMBIOTYC/CLOUD/blob/main/docs/component-catalog.md) — verified catalog entry for this repository
- Sector: Compute Infrastructure / Compute Control Plane
- [Sector Wiki] (private Cloud Wiki; access-controlled)
- [Component Wiki] (private Cloud Wiki; access-controlled)

### Ownership
- Platform architecture: private Cloud Wiki
- Public API contracts and catalogs: SYMBIOTYC/CLOUD
- Component implementation: this repository
- Cross-project inventory and relationships: SYMBIOTYC/Ecosystem-Registry


## Session Continuity integration boundary

The platform-level Session Continuity contract is documented in [SYMBIOTYC Cloud](https://github.com/SYMBIOTYC/SYMBIOTYC-CLOUD/blob/main/docs/session-continuity-platform-capability.md). GROUP remains the sole authority for worker identity, tenant/project admission, capability policy, heartbeat, lease fencing, lifecycle and append-only audit. CLOUD-PC must not dispatch directly to a worker or bypass GROUP authorization.

**Current state:** documentation/architecture only. Session-specific enrollment routes, production D1 migrations, authenticated gateway principal, scheduler dispatch and worker cutover are not enabled. Existing production schema, authentication and independent backup/restore gates must be cleared before integration. No production resource is changed by this documentation reference.


## CLOUD-PC session lease fencing prototype (2026-12-28)

Branch `p3/session-lease-fencing` adds migration `0008_worker_session_leases.sql`, the D1 lease service, and internal acquire/renew/release/validate routes for the Cloud-PC Gateway. Every lease is bound to the current Worker JWT identity and D1 Worker row; lease epochs increase after expiry/release; stale epochs are rejected; lease events are append-only. See [CLOUD-PC Session Lease Fencing Contract](docs/cloud-pc-session-lease-contract.md).

**Not deployed:** this migration depends on Worker Registry migrations 0004/0005. The production D1 inventory currently records only 0001–0003, and the 0004–0006 rollout remains HOLD pending independent Provisioner trust, credential lifecycle and migration/backup gates. No production D1 schema, Worker route, secret or dispatch setting was changed. The disposable local migration acceptance script now expects eight migrations and checks the seven new lease-fencing triggers. The Worker JWT lifetime is short; long-running agents also require a production credential refresh/rotation path before persistent lease renewal can be accepted.
