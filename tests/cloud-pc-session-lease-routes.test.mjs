import test from "node:test";
import assert from "node:assert/strict";
import { handleCloudPcSessionLeaseRequest } from "../src/cloud-pc-session-lease-routes.mjs";

const token = "a".repeat(48);
const lease = {
  session_id: "session-a", worker_id: "worker-a", tenant_id: "tenant-a",
  project_id: "project-a", worker_registration_epoch: 7, lease_epoch: 3,
  expires_at: "2026-12-28T10:00:30.000Z", record_version: 4
};

function envWithRow(row) {
  return {
    CLOUD_PC_INTERNAL_TOKEN: token,
    DB: {
      prepare(sql) {
        return { bind(...values) {
          return { first: async () => row };
        }};
      }
    }
  };
}

function request(body, headers = {}) {
  return new Request("https://group.internal/internal/cloud-pc/leases/validate", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

test("lease validation requires a configured internal caller secret", async () => {
  const response = await handleCloudPcSessionLeaseRequest(
    request({ session_id: "session-a", worker_id: "worker-a", lease_epoch: 3 }),
    { DB: envWithRow(lease).DB }, "validate", "corr-1"
  );
  assert.equal(response.status, 503);
});

test("lease validation rejects an unauthenticated caller", async () => {
  const response = await handleCloudPcSessionLeaseRequest(
    request({ session_id: "session-a", worker_id: "worker-a", lease_epoch: 3 }),
    envWithRow(lease), "validate", "corr-2"
  );
  assert.equal(response.status, 401);
});

test("lease validation returns only the current D1 lease row", async () => {
  const response = await handleCloudPcSessionLeaseRequest(
    request({ session_id: "session-a", worker_id: "worker-a", lease_epoch: 3 }, {
      "x-cloud-pc-internal-token": token
    }),
    envWithRow(lease), "validate", "corr-3"
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { valid: true, lease, correlation_id: "corr-3" });
});

test("stale or expired lease validates as false, not as an error", async () => {
  const response = await handleCloudPcSessionLeaseRequest(
    request({ session_id: "session-a", worker_id: "worker-a", lease_epoch: 2 }, {
      "x-cloud-pc-internal-token": token
    }),
    envWithRow(null), "validate", "corr-4"
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).valid, false);
});

test("acquire cannot run without a signed Worker credential", async () => {
  const response = await handleCloudPcSessionLeaseRequest(
    request({ session_id: "session-a", request_id: "request-000000000001" }, {
      "x-cloud-pc-internal-token": token
    }),
    envWithRow(null), "acquire", "corr-5"
  );
  assert.equal(response.status, 401);
});
