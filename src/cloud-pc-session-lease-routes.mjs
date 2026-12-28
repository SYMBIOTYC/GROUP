import { verifyWorkerJwt } from "./worker-jwt.mjs";
import { createD1WorkerCredentialResolver } from "./worker-credential-resolver.mjs";
import { createD1SessionLeaseService } from "./session-leases.mjs";

const encoder = new TextEncoder();
const MAX_INTERNAL_BODY = 8192;

function response(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

async function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right))
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < x.length; i += 1) difference |= x[i] ^ y[i];
  return difference === 0;
}

async function readJsonLimited(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(length) && length > MAX_INTERNAL_BODY) throw new RangeError("body too large");
  const text = await request.text();
  if (encoder.encode(text).byteLength > MAX_INTERNAL_BODY) throw new RangeError("body too large");
  const body = JSON.parse(text);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new TypeError("JSON object required");
  return body;
}

async function verifyInternalCaller(request, env) {
  const expected = env?.CLOUD_PC_INTERNAL_TOKEN;
  const supplied = request.headers.get("x-cloud-pc-internal-token");
  if (typeof expected !== "string" || expected.length < 32) return "CLOUD_PC_TRUST_NOT_CONFIGURED";
  return await constantTimeEqual(expected, supplied) ? null : "INTERNAL_CALLER_UNAUTHORIZED";
}

async function verifyWorker(request, env) {
  const header = request.headers.get("x-worker-authorization") || "";
  const match = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(header);
  if (!match) throw Object.assign(new Error("WORKER_CREDENTIAL_REQUIRED"), { status: 401 });
  if (!env?.DB || typeof env.DB.prepare !== "function") {
    throw Object.assign(new Error("WORKER_REGISTRY_UNAVAILABLE"), { status: 503 });
  }
  if (typeof env.WORKER_ISSUER !== "string" || !env.WORKER_ISSUER ||
      typeof env.WORKER_AUDIENCE !== "string" || !env.WORKER_AUDIENCE ||
      typeof env.WORKER_PUBLIC_KEYS !== "string") {
    throw Object.assign(new Error("WORKER_TRUST_NOT_CONFIGURED"), { status: 503 });
  }

  let jwks;
  try { jwks = JSON.parse(env.WORKER_PUBLIC_KEYS); }
  catch { throw Object.assign(new Error("WORKER_TRUST_NOT_CONFIGURED"), { status: 503 }); }
  if (!jwks || typeof jwks !== "object" || Array.isArray(jwks)) {
    throw Object.assign(new Error("WORKER_TRUST_NOT_CONFIGURED"), { status: 503 });
  }

  const publicKeys = new Map();
  try {
    for (const [kid, jwk] of Object.entries(jwks)) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid) || !jwk || jwk.d !== undefined) continue;
      publicKeys.set(kid, await crypto.subtle.importKey(
        "jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]
      ));
    }
  } catch {
    throw Object.assign(new Error("WORKER_TRUST_NOT_CONFIGURED"), { status: 503 });
  }

  const resolver = createD1WorkerCredentialResolver({ db: env.DB });
  let claims;
  try {
    claims = await verifyWorkerJwt(match[1], {
      publicKeys,
      issuer: env.WORKER_ISSUER,
      audience: env.WORKER_AUDIENCE,
      resolveCredential: resolver
    });
  } catch {
    throw Object.assign(new Error("WORKER_CREDENTIAL_INVALID"), { status: 401 });
  }

  const headerSegment = match[1].split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
  const padded = headerSegment + "=".repeat((4 - headerSegment.length % 4) % 4);
  const headerJson = JSON.parse(atob(padded));
  const credential = await resolver({
    workerId: claims.sub,
    jti: claims.jti,
    registrationEpoch: claims.registration_epoch,
    keyId: headerJson.kid
  });
  if (!credential?.active) throw Object.assign(new Error("WORKER_CREDENTIAL_INVALID"), { status: 401 });
  return {
    workerId: credential.workerId,
    tenantId: credential.tenantId,
    projectId: credential.projectId,
    registrationEpoch: credential.registrationEpoch,
    subject: credential.workerId
  };
}

export async function handleCloudPcSessionLeaseRequest(request, env, action, correlationId) {
  const internalError = await verifyInternalCaller(request, env);
  if (internalError) {
    const status = internalError === "CLOUD_PC_TRUST_NOT_CONFIGURED" ? 503 : 401;
    return response(status, { error: internalError, correlation_id: correlationId });
  }
  if (request.method !== "POST") {
    return response(405, { error: "METHOD_NOT_ALLOWED", correlation_id: correlationId });
  }
  if (!env?.DB || typeof env.DB.prepare !== "function") {
    return response(503, { error: "DATABASE_UNAVAILABLE", correlation_id: correlationId });
  }

  let body;
  try { body = await readJsonLimited(request); }
  catch { return response(400, { error: "INVALID_JSON", correlation_id: correlationId }); }

  const leases = createD1SessionLeaseService({ db: env.DB });
  try {
    if (action === "validate") {
      const workerAssertion = request.headers.get("x-worker-authorization");
      let verifiedWorker = null;
      if (workerAssertion) {
        verifiedWorker = await verifyWorker(request, env);
        if (verifiedWorker.workerId !== body.worker_id) {
          return response(403, { error: "SESSION_LEASE_WORKER_MISMATCH", correlation_id: correlationId });
        }
      }
      const row = await leases.validate({
        sessionId: body.session_id,
        workerId: body.worker_id,
        leaseEpoch: body.lease_epoch
      });
      if (row && verifiedWorker &&
          (row.tenant_id !== verifiedWorker.tenantId ||
           row.project_id !== verifiedWorker.projectId ||
           row.worker_registration_epoch !== verifiedWorker.registrationEpoch)) {
        return response(409, { valid: false, lease: null, error: "SESSION_LEASE_STALE", correlation_id: correlationId });
      }
      return response(200, { valid: Boolean(row), lease: row || null, correlation_id: correlationId });
    }

    const worker = await verifyWorker(request, env);
    let result;
    if (action === "acquire") {
      result = await leases.acquire({
        sessionId: body.session_id,
        requestId: body.request_id,
        leaseSeconds: body.lease_seconds ?? 30,
        worker,
        correlationId
      });
    } else if (action === "renew") {
      result = await leases.renew({
        sessionId: body.session_id,
        leaseEpoch: body.lease_epoch,
        leaseSeconds: body.lease_seconds ?? 30,
        worker,
        correlationId
      });
    } else if (action === "release") {
      result = await leases.release({
        sessionId: body.session_id,
        leaseEpoch: body.lease_epoch,
        worker,
        correlationId
      });
    } else {
      return response(404, { error: "NOT_FOUND", correlation_id: correlationId });
    }
    return response(200, { lease: result, correlation_id: correlationId });
  } catch (error) {
    const code = error?.code || error?.message || "SESSION_LEASE_FAILED";
    const status = error?.status || (code === "SESSION_LEASE_CONFLICT" || code === "SESSION_LEASE_STALE" ? 409 : 422);
    return response(status, { error: code, correlation_id: correlationId });
  }
}
