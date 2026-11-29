import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELAY = ROOT / "backup-relay"


class BackupRelayQuarantineTests(unittest.TestCase):
    def test_relay_is_not_publicly_deployable(self):
        config = json.loads((RELAY / "wrangler.jsonc").read_text(encoding="utf-8"))
        self.assertEqual(config["name"], "symbiotyc-d1-backup-relay")
        self.assertFalse(config["workers_dev"])
        self.assertFalse(config["preview_urls"])
        self.assertNotIn("routes", config)
        self.assertNotIn("triggers", config)

    def test_relay_has_no_production_or_storage_credentials(self):
        config = json.loads((RELAY / "wrangler.jsonc").read_text(encoding="utf-8"))
        self.assertNotIn("d1_databases", config)
        self.assertNotIn("r2_buckets", config)
        self.assertNotIn("vars", config)
        self.assertNotIn("secrets", config)
        self.assertNotIn("services", config)

    def test_health_is_explicitly_blocked_and_transfer_is_disabled(self):
        source = (RELAY / "src" / "index.mjs").read_text(encoding="utf-8")
        self.assertIn('"/health"', source)
        self.assertIn('"status": "blocked"', source)
        self.assertIn("BACKUP_TRANSFER_NOT_CONFIGURED", source)
        self.assertNotIn("fetch(", source)
        self.assertNotIn("env.R2", source)
        self.assertNotIn("env.DB", source)

    def test_no_signed_export_url_or_sql_is_returned(self):
        source = (RELAY / "src" / "index.mjs").read_text(encoding="utf-8")
        self.assertNotIn("signedUrl", source)
        self.assertNotIn("downloadUrl", source)
        self.assertNotIn("sqlDump", source)


if __name__ == "__main__":
    unittest.main()
