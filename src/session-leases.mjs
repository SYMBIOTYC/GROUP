const ACQUIRE_SQL = `
  INSERT INTO worker_session_leases (
    session_id, worker_id, tenant_id, project_id, worker_registration_epoch,
    lease_epoch, acquire_request_id, state, expires_at, created_at, updated_at,
    record_version, actor_subject, correlation_id
  ) VALUES (?, ?, ?, ?, ?, 1, ?, 'ACTIVE', ?, ?, ?, 1, ?, ?)
  ON CONFLICT(session_id) DO UPDATE SET
    worker_id = excluded.worker_id,
    tenant_id = excluded.tenant_id,
    project_id = excluded.project_id,
    worker_registration_epoch = excluded.worker_registration_epoch,
    lease_epoch = worker_session_leases.lease_epoch + 1,
    acquire_request_id = excluded.acquire_request_id,
    state = 'ACTIVE',
    expires_at = excluded.expires_at,
    updated_at = excluded.updated_at,
    record_version = worker_session_leases.record_version + 1,
    actor_subject = excluded.actor_subject,
    correlation_id = excluded.correlation_id
  WHERE worker_session_leases.state = 'RELEASED'
     OR julianday(worker_session_leases.expires_at) <= julianday(excluded.updated_at)
  RETURNING session_id, worker_id, tenant_id, project_id,
            worker_registration_epoch, lease_epoch, state, expires_at, record_version
`;

const READ_SQL = `
  SELECT session_id, worker_id, tenant_id, project_id, worker_registration_epoch,
         lease_epoch, acquire_request_id, state, expires_at, record_version
  FROM worker_session_leases WHERE session_id = ? LIMIT 1
`;

const RENEW_SQL = `
  UPDATE worker_session_leases
  SET expires_at = ?, updated_at = ?, record_version = record_version + 1,
      actor_subject = ?, correlation_id = ?
  WHERE session_id = ? AND worker_id = ?
    AND worker_registration_epoch = ? AND lease_epoch = ?
    AND state = 'ACTIVE' AND julianday(expires_at) > julianday(?)
    AND EXISTS (
      SELECT 1 FROM workers w
      WHERE w.worker_id = worker_session_leases.worker_id
        AND w.tenant_id = worker_session_leases.tenant_id
        AND w.project_id = worker_session_leases.project_id
        AND w.registration_epoch = worker_session_leases.worker_registration_epoch
        AND w.state IN ('ACTIVE', 'DEGRADED') AND w.revoked_at IS NULL
    )
  RETURNING session_id, worker_id, tenant_id, project_id,
            worker_registration_epoch, lease_epoch, state, expires_at, record_version
`;

const RELEASE_SQL = `
  UPDATE worker_session_leases
  SET state = 'RELEASED', expires_at = ?, updated_at = ?,
      record_version = record_version + 1, actor_subject = ?, correlation_id = ?
  WHERE session_id = ? AND worker_id = ?
    AND worker_registration_epoch = ? AND lease_epoch = ?
    AND state = 'ACTIVE' AND julianday(expires_at) > julianday(?)
  RETURNING session_id, worker_id, tenant_id, project_id,
            worker_registration_epoch, lease_epoch, state, expires_at, record_version
`;

const VALIDATE_SQL = `
  SELECT l.session_id, l.worker_id, l.tenant_id, l.project_id,
         l.worker_registration_epoch, l.lease_epoch, l.expires_at,
         l.record_version
  FROM worker_session_leases l
  INNER JOIN workers w
    ON w.worker_id = l.worker_id
   AND w.tenant_id = l.tenant_id
   AND w.project_id = l.project_id
  WHERE l.session_id = ? AND l.worker_id = ? AND l.lease_epoch = ?
    AND l.state = 'ACTIVE' AND julianday(l.expires_at) > julianday(?)
    AND w.registration_epoch = l.worker_registration_epoch
    AND w.state IN ('ACTIVE', 'DEGRADED') AND w.revoked_at IS NULL
  LIMIT 1
`;

function validString(value, max = 128) {
  return typeof value === "string" && value.length >= 1 && value.length <= max &&
    /^[A-Za-z0-9._:-]+$/.test(value);
}

function validateWorker(worker) {
  if (!worker || !validString(worker.workerId, 128) ||
      !validString(worker.tenantId, 128) || !validString(worker.projectId, 128) ||
      !validString(worker.subject, 256) ||
      !Number.isSafeInteger(worker.registrationEpoch) || worker.registrationEpoch < 1) {
    throw new TypeError("Verified Worker identity is required");
  }
}

function validateLeaseSeconds(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds < 15 || seconds > 120) {
    throw new RangeError("Lease duration must be between 15 and 120 seconds");
  }
}

function leaseError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function createD1SessionLeaseService({ db, now = () => new Date() } = {}) {
  if (!db || typeof db.prepare !== "function") {
    throw new TypeError("A D1 database binding is required");
  }
  if (typeof now !== "function") throw new TypeError("Lease clock must be a function");

  function instant() {
    const date = now();
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
      throw new TypeError("Lease clock returned an invalid time");
    }
    return date;
  }

  return {
    async acquire({ sessionId, requestId, leaseSeconds = 30, worker, correlationId }) {
      validateWorker(worker);
      if (!validString(sessionId, 128) || !validString(requestId, 128) ||
          requestId.length < 16 || !validString(correlationId, 128)) {
        throw new TypeError("Invalid session lease request");
      }
      validateLeaseSeconds(leaseSeconds);
      const nowDate = instant();
      const nowIso = nowDate.toISOString();
      const expiry = new Date(nowDate.getTime() + leaseSeconds * 1000).toISOString();
      const row = await db.prepare(ACQUIRE_SQL).bind(
        sessionId, worker.workerId, worker.tenantId, worker.projectId,
        worker.registrationEpoch, requestId, expiry, nowIso, nowIso,
        worker.subject, correlationId
      ).first();
      if (row) return row;

      const existing = await db.prepare(READ_SQL).bind(sessionId).first();
      if (existing && existing.worker_id === worker.workerId &&
          existing.worker_registration_epoch === worker.registrationEpoch &&
          existing.acquire_request_id === requestId && existing.state === "ACTIVE" &&
          Date.parse(existing.expires_at) > nowDate.getTime()) {
        return existing;
      }
      throw leaseError("SESSION_LEASE_CONFLICT");
    },

    async renew({ sessionId, leaseEpoch, leaseSeconds = 30, worker, correlationId }) {
      validateWorker(worker);
      if (!validString(sessionId, 128) || !Number.isSafeInteger(leaseEpoch) ||
          leaseEpoch < 1 || !validString(correlationId, 128)) {
        throw new TypeError("Invalid session lease renewal");
      }
      validateLeaseSeconds(leaseSeconds);
      const nowDate = instant();
      const nowIso = nowDate.toISOString();
      const expiry = new Date(nowDate.getTime() + leaseSeconds * 1000).toISOString();
      const row = await db.prepare(RENEW_SQL).bind(
        expiry, nowIso, worker.subject, correlationId, sessionId,
        worker.workerId, worker.registrationEpoch, leaseEpoch, nowIso
      ).first();
      if (!row) throw leaseError("SESSION_LEASE_STALE");
      return row;
    },

    async release({ sessionId, leaseEpoch, worker, correlationId }) {
      validateWorker(worker);
      if (!validString(sessionId, 128) || !Number.isSafeInteger(leaseEpoch) ||
          leaseEpoch < 1 || !validString(correlationId, 128)) {
        throw new TypeError("Invalid session lease release");
      }
      const nowIso = instant().toISOString();
      const row = await db.prepare(RELEASE_SQL).bind(
        nowIso, nowIso, worker.subject, correlationId, sessionId,
        worker.workerId, worker.registrationEpoch, leaseEpoch, nowIso
      ).first();
      if (!row) throw leaseError("SESSION_LEASE_STALE");
      return row;
    },

    async validate({ sessionId, workerId, leaseEpoch }) {
      if (!validString(sessionId, 128) || !validString(workerId, 128) ||
          !Number.isSafeInteger(leaseEpoch) || leaseEpoch < 1) {
        throw new TypeError("Invalid session lease validation");
      }
      return db.prepare(VALIDATE_SQL).bind(
        sessionId, workerId, leaseEpoch, instant().toISOString()
      ).first();
    }
  };
}

export const sessionLeaseSql = Object.freeze({
  acquire: ACQUIRE_SQL,
  read: READ_SQL,
  renew: RENEW_SQL,
  release: RELEASE_SQL,
  validate: VALIDATE_SQL
});
