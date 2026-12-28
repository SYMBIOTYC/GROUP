# CLOUD-PC Session Lease Fencing Contract

**Protocol:** `symbiotyc.compute.v1`  
**Status:** implementation on `p3/session-lease-fencing`; not deployed or enabled in production.  
**Authority:** GROUP is the sole lease authority.

## API boundary

The following endpoints are internal-only and require the high-entropy `CLOUD_PC_INTERNAL_TOKEN` secret shared only by the Cloud-PC Gateway and GROUP. They are intended to be reachable through a Cloudflare Service Binding, never through public ingress.

- `POST /internal/cloud-pc/leases/acquire`
- `POST /internal/cloud-pc/leases/renew`
- `POST /internal/cloud-pc/leases/release`
- `POST /internal/cloud-pc/leases/validate`

Acquire, renew, and release additionally require a short-lived ES256 Worker JWT in `X-Worker-Authorization`. GROUP validates issuer, audience, signature, JTI, expiry, current registration epoch and current D1 credential state using the existing Worker JWT verifier/resolver. Tenant and project are resolved from the Worker row, never from request JSON.

Validate requires the internal Gateway token. If a Worker JWT is supplied, GROUP verifies it and binds its worker, tenant, project and registration epoch to the requested lease. Gateway proxy requests use the internal-only validation path; lease mutations and checkpoint writes carry the Worker JWT.

## Lease semantics

- Lease TTL is bounded to 15–120 seconds; the Gateway's default is 30 seconds.
- Each session has one current lease. Acquire is a conditional insert/update; an active unexpired lease cannot be stolen.
- Re-acquisition after release/expiry increments `lease_epoch`.
- Same request ID retry returns the existing lease without incrementing the epoch.
- Renew requires exact session, worker, registration epoch, lease epoch, active state, unexpired lease, and an eligible non-revoked Worker.
- Release requires the same exact current identity and epoch.
- Validation checks the current Worker registration epoch, active/degraded state, revocation and lease expiry.
- The D1 migration emits append-only acquisition/renewal/release audit events and prevents lease-history deletion.

## Schema and rollout dependency

Migration `0008_worker_session_leases.sql` depends on `workers` from migration 0004 and the heartbeat fencing constraints from migration 0005. It does not apply those migrations or enable any route.

The latest recorded production inventory says the deployed D1 database has only migrations 0001–0003. The migration rollout review has a HOLD on 0004–0006 because the Worker registry/enrollment trust chain is not production-ready. Therefore 0008 cannot be applied safely until the 0004–0006 blockers are resolved, the independent Provisioner trust path is deployed, and the Worker enrollment/JWT lifecycle is verified. Do not apply 0008 by itself or bypass the migration gate.

## Worker JWT lifetime blocker

The current Worker JWT contract targets short-lived credentials (five minutes). The session lease can be renewed only while the Worker presents a current JWT. A long-running Windows agent therefore also needs a verified credential rotation/refresh flow; the present repository does not yet expose a production enrollment/refresh route. Do not lengthen Worker JWT lifetime as a workaround.

## Acceptance gates

1. Review and correct migration 0004–0006 blockers and run the complete SQLite migration suite.
2. Deploy and verify the independent Provisioner issuer and one-time enrollment path.
3. Apply migrations only after a separate production migration approval and backup/restore evidence.
4. Wire the Worker JWT verifier, resolver and session lease routes to the deployed GROUP runtime.
5. Configure the Cloud-PC-to-GROUP Service Binding and matching internal secret through an approved secret handoff.
6. Verify acquire/renew/release races, stale worker epochs, revoked credentials, tenant/project isolation, append-only audit and Gateway fail-closed behavior against a disposable D1 first.
7. Prove two consecutive authenticated Worker heartbeats and lease renewal on the real Windows host before enabling session traffic.

A green CI run, merged PR, migration file, or Worker deployment alone is not runtime acceptance.
