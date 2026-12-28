-- Durable session leases for CLOUD-PC. This migration depends on the Worker
-- registry (0004) and heartbeat fencing (0005). It does not enable routes or
-- authorize applying the earlier registry migrations in production.

CREATE TABLE IF NOT EXISTS worker_session_leases (
  session_id TEXT PRIMARY KEY CHECK (length(session_id) BETWEEN 1 AND 128),
  worker_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  worker_registration_epoch INTEGER NOT NULL CHECK (worker_registration_epoch >= 1),
  lease_epoch INTEGER NOT NULL CHECK (lease_epoch >= 1),
  acquire_request_id TEXT NOT NULL CHECK (length(acquire_request_id) BETWEEN 16 AND 128),
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'RELEASED')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  record_version INTEGER NOT NULL CHECK (record_version >= 1),
  actor_subject TEXT NOT NULL CHECK (length(actor_subject) BETWEEN 1 AND 256),
  correlation_id TEXT NOT NULL CHECK (length(correlation_id) BETWEEN 1 AND 256),
  FOREIGN KEY (worker_id, tenant_id, project_id)
    REFERENCES workers(worker_id, tenant_id, project_id)
);

CREATE INDEX IF NOT EXISTS worker_session_leases_worker_active
  ON worker_session_leases(worker_id, state, expires_at);

CREATE INDEX IF NOT EXISTS worker_session_leases_expiry
  ON worker_session_leases(state, expires_at)
  WHERE state = 'ACTIVE';

CREATE TABLE IF NOT EXISTS worker_session_lease_events (
  event_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  worker_registration_epoch INTEGER NOT NULL,
  lease_epoch INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('ACQUIRED', 'RENEWED', 'RELEASED')),
  actor_subject TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  FOREIGN KEY (session_id) REFERENCES worker_session_leases(session_id)
);

CREATE INDEX IF NOT EXISTS worker_session_lease_events_session
  ON worker_session_lease_events(session_id, created_at);

CREATE TRIGGER IF NOT EXISTS worker_session_lease_insert_guard
BEFORE INSERT ON worker_session_leases
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM workers w
    WHERE w.worker_id = NEW.worker_id
      AND w.tenant_id = NEW.tenant_id
      AND w.project_id = NEW.project_id
      AND w.registration_epoch = NEW.worker_registration_epoch
      AND w.state IN ('ACTIVE', 'DEGRADED')
      AND w.revoked_at IS NULL
  ) THEN RAISE(ABORT, 'session lease rejected: Worker is not eligible') END;
  SELECT CASE WHEN NEW.state != 'ACTIVE' OR julianday(NEW.expires_at) <= julianday(NEW.updated_at)
    THEN RAISE(ABORT, 'session lease must begin active with a future expiry') END;
END;

CREATE TRIGGER IF NOT EXISTS worker_session_lease_update_guard
BEFORE UPDATE ON worker_session_leases
BEGIN
  SELECT CASE WHEN NEW.session_id IS NOT OLD.session_id
      OR NEW.created_at IS NOT OLD.created_at
      OR NEW.lease_epoch NOT IN (OLD.lease_epoch, OLD.lease_epoch + 1)
      OR NEW.record_version != OLD.record_version + 1
    THEN RAISE(ABORT, 'session lease identity or version is invalid') END;

  SELECT CASE WHEN NEW.lease_epoch = OLD.lease_epoch + 1
      AND NOT (OLD.state = 'RELEASED' OR julianday(OLD.expires_at) <= julianday(NEW.updated_at))
    THEN RAISE(ABORT, 'session lease is still held by another generation') END;

  SELECT CASE WHEN NEW.lease_epoch = OLD.lease_epoch
      AND (NEW.worker_id IS NOT OLD.worker_id
        OR NEW.tenant_id IS NOT OLD.tenant_id
        OR NEW.project_id IS NOT OLD.project_id
        OR NEW.worker_registration_epoch IS NOT OLD.worker_registration_epoch
        OR NEW.acquire_request_id IS NOT OLD.acquire_request_id)
    THEN RAISE(ABORT, 'active lease identity cannot be changed') END;

  SELECT CASE WHEN NEW.state = 'ACTIVE' AND (
      julianday(NEW.expires_at) <= julianday(NEW.updated_at)
      OR NOT EXISTS (
        SELECT 1 FROM workers w
        WHERE w.worker_id = NEW.worker_id
          AND w.tenant_id = NEW.tenant_id
          AND w.project_id = NEW.project_id
          AND w.registration_epoch = NEW.worker_registration_epoch
          AND w.state IN ('ACTIVE', 'DEGRADED')
          AND w.revoked_at IS NULL
      ))
    THEN RAISE(ABORT, 'session lease renewal rejected by Worker fencing') END;

  SELECT CASE WHEN OLD.state = 'RELEASED' AND NEW.lease_epoch = OLD.lease_epoch
    THEN RAISE(ABORT, 'released lease cannot be reactivated without a new epoch') END;

  SELECT CASE WHEN NEW.state NOT IN ('ACTIVE', 'RELEASED')
    THEN RAISE(ABORT, 'invalid session lease state') END;
END;

CREATE TRIGGER IF NOT EXISTS worker_session_lease_audit_insert
AFTER INSERT ON worker_session_leases
BEGIN
  INSERT INTO worker_session_lease_events (
    event_id, session_id, worker_id, tenant_id, project_id,
    worker_registration_epoch, lease_epoch, action, actor_subject,
    correlation_id, created_at, metadata_json
  ) VALUES (
    lower(hex(randomblob(16))), NEW.session_id, NEW.worker_id, NEW.tenant_id,
    NEW.project_id, NEW.worker_registration_epoch, NEW.lease_epoch, 'ACQUIRED',
    NEW.actor_subject, NEW.correlation_id, NEW.created_at, '{}'
  );
END;

CREATE TRIGGER IF NOT EXISTS worker_session_lease_audit_update
AFTER UPDATE ON worker_session_leases
WHEN OLD.lease_epoch != NEW.lease_epoch
  OR OLD.state != NEW.state
  OR OLD.expires_at != NEW.expires_at
BEGIN
  INSERT INTO worker_session_lease_events (
    event_id, session_id, worker_id, tenant_id, project_id,
    worker_registration_epoch, lease_epoch, action, actor_subject,
    correlation_id, created_at, metadata_json
  ) VALUES (
    lower(hex(randomblob(16))), NEW.session_id, NEW.worker_id, NEW.tenant_id,
    NEW.project_id, NEW.worker_registration_epoch, NEW.lease_epoch,
    CASE WHEN NEW.state = 'RELEASED' THEN 'RELEASED'
         WHEN NEW.lease_epoch != OLD.lease_epoch THEN 'ACQUIRED'
         ELSE 'RENEWED' END,
    NEW.actor_subject, NEW.correlation_id, NEW.updated_at, '{}'
  );
END;

CREATE TRIGGER IF NOT EXISTS worker_session_lease_events_no_update
BEFORE UPDATE ON worker_session_lease_events
BEGIN
  SELECT RAISE(ABORT, 'session lease events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS worker_session_lease_events_no_delete
BEFORE DELETE ON worker_session_lease_events
BEGIN
  SELECT RAISE(ABORT, 'session lease events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS worker_session_leases_no_delete
BEFORE DELETE ON worker_session_leases
BEGIN
  SELECT RAISE(ABORT, 'session lease history is retained');
END;
