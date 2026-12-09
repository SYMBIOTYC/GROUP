# GROUP deployment record

**Updated:** 2026-12-09  
**Deployment state:** Worker v2 is deployed at 100% with the tenant-scoped read-only capabilities route; job submission and dispatch remain disabled.  
**Public ingress:** Disabled by configuration; no public routes or custom domains are intended.

## Cloudflare resources

- Worker name: `symbiotyc-group-control-plane`
- D1 database: `symbiotyc-group-compute-state`
- Database ID: `633d7c14-d335-426c-be7e-2168a43171bc`
- D1 jurisdiction: `eu`
- Primary region observed: `EEUR`
- Read replication: disabled
- D1 binding: `DB`

The GROUP database is separate from the pre-existing `symbiotyc-control-state` database used by the legacy Cloud Control Plane and Assistant. Do not point GROUP at that database.

## Database verification

The new database was queried through the Cloudflare D1 API. The schema includes:

- `project_quotas`
- `project_operation_policies`
- `jobs`
- `idempotency_records`
- `executions`
- `audit_events`
- `outbox_events`

The current business tables contain no seeded tenant quotas or enabled operation policies. Consequently, `GET /v1/capabilities` reports submission unavailable until a legitimate project policy exists. No default tenant quota or operation has been invented.

## Private API boundary

The Worker is configured with:

- `workers_dev = false`
- `preview_urls = false`
- no routes or custom domains
- Workers logs and traces enabled

The `GET /v1/capabilities` endpoint requires the same internal AMPHETAMIN principal assertion and `compute:jobs:read` scope as other protected operations. It reads only the authenticated tenant/project's policy and quota state. It reports Scheduler, Dispatcher, Worker Registry, and result pipeline as not implemented, and always reports `dispatch_enabled: false`.

The principal assertion headers are trusted only over the private Service Binding. They are not cryptographic credentials and must never be accepted over public ingress. No static API token is shared between Workers.

## Activation restrictions

Even after the Worker deployment, do not enable Job submission for an operation until its tenant/project policy and quota are deliberately provisioned. Do not enable dispatch until Scheduler, atomic reservations, Dispatcher, Worker registration/heartbeat, result validation, artifact persistence, reconciliation, and full end-to-end tests exist.

A successful Job acceptance means a durable queued Job only. It is not proof that work was scheduled, dispatched, started, or completed.

## Verification commands and release evidence

- GitHub Actions runtime suite: `node --test tests/*.test.mjs`
- Contract suite: repository workflow `Compute protocol contracts`
- Runtime suite: repository workflow `GROUP runtime unit tests`
- Cloudflare verification: inspect Worker script settings, verify no public subdomain, check D1 binding points at the dedicated EU database, and call health/capabilities through the private Service Binding.

Do not publish deployment/version URLs or turn on the `workers.dev` subdomain as a temporary test method.


## Live read-only capabilities route deployment — 2026-12-09

The production Worker previously served version 1, which did not include `GET /v1/capabilities`. The route already existed in the reviewed `main` source and its regression tests; the deployed bundle had drifted behind that source. A minimal compatibility release was deployed without upgrading the rest of the current GROUP source tree.

### Deployed artifact

- Worker: `symbiotyc-group-control-plane`
- Active version: `aca52a45-9831-4456-911e-9e22dde70a1c` (version 2)
- Active deployment: `4805b633-ce76-4607-bbca-cd815ff65361`
- Traffic allocation: 100% to version 2
- Deployed: 2026-12-09 15:26:54 UTC
- Source baseline: `SYMBIOTYC/GROUP` `main` commit `88463a500208a9b123ec7bb2e32d9bc113684cf5`
- Upload includes only the existing `src/index.mjs` and `src/job-intent.mjs` modules plus the read-only capabilities handler/route. It does not include the newer activation controller, WASM evaluator, approval service, or scheduled tick code from the broader current source tree.

### Route and security contract

`GET /v1/capabilities` requires the private AMPHETAMIN caller marker, a trusted server-derived principal, and `compute:jobs:read`. It performs two tenant/project-bound SELECT queries against `project_quotas` and enabled `project_operation_policies`. It does not call D1 batch, write audit or idempotency rows, seed a quota, or change an operation policy.

The existing principal assertion remains trusted only over the private Service Binding. GROUP remains non-public: `workers.dev` disabled, preview URLs disabled, no Worker routes or custom domains. The existing D1 binding `DB`, compatibility date `2026-11-28`, and persisted Worker observability settings were read back after deployment. No Cron schedule was added.

### Current capability data

Read-only D1 queries for tenant `symbiotyc` / project `compute` returned no quota row and no enabled operation policy. Therefore the expected capabilities response is submission-disabled, with an empty enabled-operation list and `dispatch_enabled: false`. Scheduler, Dispatcher, Worker Registry, and the result pipeline remain unimplemented. No quota or operation was invented.

### Verification boundary and rollback

- GitHub Actions `GROUP runtime unit tests` run `47333162545` completed successfully on 2026-12-04 at commit `88463a500208a9b123ec7bb2e32d9bc113684cf5`. The suite includes capabilities authentication, scope enforcement, read-only query behavior, empty enabled operations, and dispatch-disabled assertions.
- Cloudflare read-back confirms version 2 at 100%, the existing D1 binding, observability, and disabled public ingress.
- An authenticated call through the AMPHETAMIN private Service Binding has not yet been captured. This deployment is configuration/source verified, not an authenticated end-to-end PASS. Do not claim a live MCP tool result until OAuth-authenticated AMPHETAMIN invokes the route and telemetry/audit evidence is correlated.
- Previous version retained for rollback: `a3f6fd0e-e1c0-4df4-a80a-a937cd755c0e`, formerly serving 100% under deployment `cf645f95-5b9b-4005-bc00-65dce9a3c22c`. Roll back by creating a 100% deployment of that version, then read back deployment allocation, bindings, and ingress settings.
