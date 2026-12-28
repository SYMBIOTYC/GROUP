import test from "node:test";
import assert from "node:assert/strict";
import { createD1SessionLeaseService, sessionLeaseSql } from "../src/session-leases.mjs";

const worker = {
  workerId: "worker-a", tenantId: "tenant-a", projectId: "project-a",
  registrationEpoch: 7, subject: "worker-a"
};
const now = new Date("2026-12-28T10:00:00.000Z");
const active = {
  session_id: "session-a", worker_id: "worker-a", tenant_id: "tenant-a",
  project_id: "project-a", worker_registration_epoch: 7, lease_epoch: 1,
  acquire_request_id: "request-000000000001", state: "ACTIVE",
  expires_at: "2026-12-28T10:00:30.000Z", record_version: 1
};

function fakeD1(results) {
  const calls = [];
  return {
    calls,
    db: {
      prepare(sql) {
        return { bind(...values) {
          calls.push({ sql, values });
          return { first: async () => results.shift() ?? null };
        }};
      }
    }
  };
}

test("acquire binds tenant/project only from verified Worker identity and uses atomic SQL", async () => {
  const fake = fakeD1([active]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  const result = await service.acquire({
    sessionId: "session-a", requestId: "request-000000000001",
    leaseSeconds: 30, worker, correlationId: "corr-1"
  });
  assert.equal(result.lease_epoch, 1);
  assert.equal(fake.calls[0].sql, sessionLeaseSql.acquire);
  assert.deepEqual(fake.calls[0].values.slice(0, 5), [
    "session-a", "worker-a", "tenant-a", "project-a", 7
  ]);
  assert.match(sessionLeaseSql.acquire, /ON CONFLICT\(session_id\) DO UPDATE/);
  assert.match(sessionLeaseSql.acquire, /lease_epoch = worker_session_leases\.lease_epoch \+ 1/);
});

test("acquire retry returns the same active lease for the same idempotency request", async () => {
  const fake = fakeD1([null, active]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  const result = await service.acquire({
    sessionId: "session-a", requestId: active.acquire_request_id,
    leaseSeconds: 30, worker, correlationId: "corr-2"
  });
  assert.equal(result.lease_epoch, 1);
  assert.equal(fake.calls.length, 2);
});

test("acquire rejects a competing active lease", async () => {
  const fake = fakeD1([null, { ...active, worker_id: "worker-b" }]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  await assert.rejects(service.acquire({
    sessionId: "session-a", requestId: "request-000000000002",
    leaseSeconds: 30, worker, correlationId: "corr-3"
  }), /SESSION_LEASE_CONFLICT/);
});

test("renew uses worker identity, registration epoch, lease epoch and expiry fencing", async () => {
  const fake = fakeD1([{ ...active, record_version: 2 }]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  const result = await service.renew({
    sessionId: "session-a", leaseEpoch: 1, leaseSeconds: 45,
    worker, correlationId: "corr-4"
  });
  assert.equal(result.record_version, 2);
  assert.match(fake.calls[0].sql, /lease_epoch = \?/);
  assert.match(fake.calls[0].sql, /julianday\(expires_at\) > julianday\(\?\)/);
  assert.match(fake.calls[0].sql, /w\.registration_epoch = worker_session_leases\.worker_registration_epoch/);
});

test("stale renewal and release fail closed", async () => {
  const fake = fakeD1([null, null]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  await assert.rejects(service.renew({
    sessionId: "session-a", leaseEpoch: 0, leaseSeconds: 30,
    worker, correlationId: "corr-5"
  }), /Invalid session lease renewal/);
  await assert.rejects(service.renew({
    sessionId: "session-a", leaseEpoch: 1, leaseSeconds: 30,
    worker, correlationId: "corr-5"
  }), /SESSION_LEASE_STALE/);
  await assert.rejects(service.release({
    sessionId: "session-a", leaseEpoch: 1, worker, correlationId: "corr-6"
  }), /SESSION_LEASE_STALE/);
});

test("validate is bound to session, worker, epoch and server receive time", async () => {
  const fake = fakeD1([active]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  const result = await service.validate({ sessionId: "session-a", workerId: "worker-a", leaseEpoch: 1 });
  assert.equal(result.worker_id, "worker-a");
  assert.deepEqual(fake.calls[0].values, ["session-a", "worker-a", 1, now.toISOString()]);
  assert.match(sessionLeaseSql.validate, /w\.revoked_at IS NULL/);
});

test("lease duration and identifiers are bounded", async () => {
  const fake = fakeD1([active]);
  const service = createD1SessionLeaseService({ db: fake.db, now: () => now });
  await assert.rejects(service.acquire({
    sessionId: "session-a", requestId: "request-000000000001",
    leaseSeconds: 1000, worker, correlationId: "corr-7"
  }), /Lease duration/);
  await assert.rejects(service.acquire({
    sessionId: "../other", requestId: "request-000000000001",
    leaseSeconds: 30, worker, correlationId: "corr-7"
  }), /Invalid session lease request/);
});
