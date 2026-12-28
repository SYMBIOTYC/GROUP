import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class WorkerSessionLeaseFencingTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys = ON")
        for name in (
            "0001_compute_core.sql",
            "0004_worker_registry.sql",
            "0005_worker_heartbeat_fencing.sql",
            "0008_worker_session_leases.sql",
        ):
            self.db.executescript((ROOT / "migrations" / name).read_text(encoding="utf-8"))
        self.db.execute(
            "INSERT INTO project_quotas VALUES (?, ?, 0, 10, 8000, 8192, 3600, ?)",
            ("tenant-a", "project-a", "2026-12-28T00:00:00Z"),
        )
        self.add_worker("worker-a", "tenant-a", "project-a", 7)
        self.add_worker("worker-b", "tenant-a", "project-a", 3)
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def add_worker(self, worker_id, tenant_id, project_id, epoch):
        self.db.execute(
            """INSERT INTO workers (
                worker_id, tenant_id, project_id, pool_id, provisioner_subject,
                provider, region, worker_class, trust_class, state,
                registration_epoch, capacity_max_concurrency, capacity_cpu_millis,
                capacity_memory_bytes, capacity_disk_bytes, created_at, updated_at
            ) VALUES (?, ?, ?, 'pool-a', 'provisioner:test', 'linux_host',
                'eu-west', 'cpu', 'persistent', 'ACTIVE', ?, 2, 4000,
                8589934592, 0, '2026-12-28T00:00:00Z', '2026-12-28T00:00:00Z')""",
            (worker_id, tenant_id, project_id, epoch),
        )

    def acquire(self, session, worker, worker_epoch, lease_epoch, request_id, now, expiry):
        self.db.execute(
            """INSERT INTO worker_session_leases (
                session_id, worker_id, tenant_id, project_id,
                worker_registration_epoch, lease_epoch, acquire_request_id,
                state, expires_at, created_at, updated_at, record_version,
                actor_subject, correlation_id
            ) VALUES (?, ?, 'tenant-a', 'project-a', ?, ?, ?, 'ACTIVE', ?, ?, ?, 1,
                ?, 'corr')""",
            (session, worker, worker_epoch, lease_epoch, request_id, expiry, now, now, worker),
        )

    def test_first_lease_is_created_and_audited(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        row = self.db.execute(
            "SELECT worker_id, worker_registration_epoch, lease_epoch, state FROM worker_session_leases"
        ).fetchone()
        self.assertEqual(row, ("worker-a", 7, 1, "ACTIVE"))
        event = self.db.execute(
            "SELECT action, worker_id, lease_epoch FROM worker_session_lease_events"
        ).fetchone()
        self.assertEqual(event, ("ACQUIRED", "worker-a", 1))

    def test_active_lease_cannot_be_stolen_by_another_worker(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """UPDATE worker_session_leases SET worker_id='worker-b',
                    worker_registration_epoch=3, lease_epoch=2,
                    acquire_request_id='request-000000000002', updated_at=?,
                    expires_at=?, record_version=record_version+1
                   WHERE session_id='session-1'""",
                ("2026-12-28T10:00:10Z", "2026-12-28T10:00:40Z"),
            )

    def test_expired_lease_can_be_reacquired_only_with_a_higher_epoch(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        self.db.execute(
            """UPDATE worker_session_leases SET worker_id='worker-b',
                worker_registration_epoch=3, lease_epoch=lease_epoch+1,
                acquire_request_id='request-000000000002', expires_at=?,
                updated_at=?, record_version=record_version+1, actor_subject='worker-b'
               WHERE session_id='session-1'""",
            ("2026-12-28T10:01:00Z", "2026-12-28T10:00:30Z"),
        )
        row = self.db.execute(
            "SELECT worker_id, worker_registration_epoch, lease_epoch FROM worker_session_leases"
        ).fetchone()
        self.assertEqual(row, ("worker-b", 3, 2))
        events = self.db.execute(
            "SELECT action, lease_epoch FROM worker_session_lease_events ORDER BY rowid"
        ).fetchall()
        self.assertEqual(events, [("ACQUIRED", 1), ("ACQUIRED", 2)])

    def test_renewal_requires_current_worker_epoch_and_live_lease(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        self.db.execute(
            """UPDATE worker_session_leases SET expires_at=?, updated_at=?,
                record_version=record_version+1
               WHERE session_id=? AND worker_id=? AND worker_registration_epoch=?
                 AND lease_epoch=? AND state='ACTIVE' AND julianday(expires_at)>julianday(?)""",
            ("2026-12-28T10:00:50Z", "2026-12-28T10:00:20Z",
             "session-1", "worker-a", 7, 1, "2026-12-28T10:00:20Z"),
        )
        self.assertEqual(self.db.execute("SELECT record_version FROM worker_session_leases").fetchone()[0], 2)
        self.db.execute(
            """UPDATE worker_session_leases SET expires_at=?, updated_at=?,
                record_version=record_version+1
               WHERE session_id=? AND worker_id=? AND worker_registration_epoch=?
                 AND lease_epoch=? AND state='ACTIVE' AND julianday(expires_at)>julianday(?)""",
            ("2026-12-28T10:01:00Z", "2026-12-28T10:00:25Z",
             "session-1", "worker-a", 7, 0, "2026-12-28T10:00:25Z"),
        )
        self.assertEqual(self.db.execute("SELECT record_version FROM worker_session_leases").fetchone()[0], 2)

    def test_worker_revocation_or_registration_rotation_blocks_lease_renewal(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        self.db.execute("UPDATE workers SET registration_epoch=8 WHERE worker_id='worker-a'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """UPDATE worker_session_leases SET expires_at=?, updated_at=?,
                    record_version=record_version+1 WHERE session_id='session-1'""",
                ("2026-12-28T10:01:00Z", "2026-12-28T10:00:10Z"),
            )

    def test_release_is_terminal_for_current_epoch_and_audited(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        self.db.execute(
            """UPDATE worker_session_leases SET state='RELEASED', expires_at=?,
                updated_at=?, record_version=record_version+1
               WHERE session_id='session-1' AND worker_id='worker-a' AND lease_epoch=1""",
            ("2026-12-28T10:00:10Z", "2026-12-28T10:00:10Z"),
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE worker_session_leases SET state='ACTIVE', expires_at='2026-12-28T10:01:00Z', updated_at='2026-12-28T10:00:11Z', record_version=record_version+1 WHERE session_id='session-1'"
            )
        self.assertEqual(
            self.db.execute("SELECT action FROM worker_session_lease_events ORDER BY rowid").fetchall(),
            [("ACQUIRED",), ("RELEASED",)],
        )

    def test_lease_event_log_is_append_only_and_lease_rows_cannot_be_deleted(self):
        self.acquire("session-1", "worker-a", 7, 1, "request-000000000001",
                     "2026-12-28T10:00:00Z", "2026-12-28T10:00:30Z")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE worker_session_lease_events SET action='RELEASED'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("DELETE FROM worker_session_lease_events")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("DELETE FROM worker_session_leases")

    def test_tenant_project_binding_is_enforced_by_worker_foreign_key(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO worker_session_leases (
                    session_id, worker_id, tenant_id, project_id,
                    worker_registration_epoch, lease_epoch, acquire_request_id,
                    state, expires_at, created_at, updated_at, record_version,
                    actor_subject, correlation_id
                ) VALUES ('session-x', 'worker-a', 'tenant-other', 'project-other',
                    7, 1, 'request-000000000099', 'ACTIVE',
                    '2026-12-28T10:00:30Z', '2026-12-28T10:00:00Z',
                    '2026-12-28T10:00:00Z', 1, 'worker-a', 'corr')"""
            )


if __name__ == "__main__":
    unittest.main()
