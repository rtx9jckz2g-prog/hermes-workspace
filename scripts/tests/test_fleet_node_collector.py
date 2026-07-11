import importlib.util
import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

MODULE_PATH = Path(__file__).resolve().parents[1] / "fleet_node_collector.py"
SPEC = importlib.util.spec_from_file_location("fleet_node_collector", MODULE_PATH)
assert SPEC and SPEC.loader
collector = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(collector)


class FleetNodeCollectorTest(unittest.TestCase):
    def test_build_snapshot_has_only_secret_safe_top_level_fields(self):
        with (
            patch.object(collector, "cpu_percent", return_value=12.3),
            patch.object(collector, "memory_percent", return_value=45.6),
            patch.object(collector, "disk_percent", return_value=78.9),
            patch.object(collector, "gateway_healthy", return_value=True),
        ):
            snapshot = collector.build_snapshot("mini", "http://127.0.0.1/health")

        self.assertEqual(
            set(snapshot),
            {
                "schemaVersion",
                "id",
                "collectedAt",
                "lastSeen",
                "gatewayHealthy",
                "metrics",
            },
        )
        self.assertEqual(snapshot["schemaVersion"], 1)
        self.assertEqual(snapshot["id"], "mini")
        self.assertNotIn("hostname", snapshot)
        self.assertNotIn("environment", snapshot)

    def test_write_snapshot_is_atomic_and_private(self):
        with tempfile.TemporaryDirectory() as temporary:
            output_dir = Path(temporary) / "nodes"
            snapshot = {
                "schemaVersion": 1,
                "id": "mini",
                "collectedAt": "2026-07-11T00:00:00Z",
                "lastSeen": "2026-07-11T00:00:00Z",
                "gatewayHealthy": True,
                "metrics": {
                    "cpuPercent": 1,
                    "memoryPercent": 2,
                    "diskPercent": 3,
                },
            }
            target = collector.write_snapshot(snapshot, output_dir)

            self.assertEqual(json.loads(target.read_text()), snapshot)
            self.assertEqual(stat.S_IMODE(output_dir.stat().st_mode), 0o700)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
            self.assertEqual(list(output_dir.glob("*.tmp")), [])

    def test_write_snapshot_without_fchmod(self):
        snapshot = {
            "schemaVersion": 1,
            "id": "ice",
            "collectedAt": "2026-07-11T00:00:00Z",
            "lastSeen": "2026-07-11T00:00:00Z",
            "gatewayHealthy": True,
            "metrics": {
                "cpuPercent": 1,
                "memoryPercent": 2,
                "diskPercent": 3,
            },
        }
        original = getattr(collector.os, "fchmod")
        delattr(collector.os, "fchmod")
        try:
            with tempfile.TemporaryDirectory() as temporary:
                target = collector.write_snapshot(snapshot, Path(temporary) / "nodes")
                self.assertEqual(json.loads(target.read_text()), snapshot)
        finally:
            setattr(collector.os, "fchmod", original)

    def test_percent_clamps_values(self):
        self.assertEqual(collector._percent(-5), 0.0)
        self.assertEqual(collector._percent(120), 100.0)
        self.assertIsNone(collector._percent(None))


if __name__ == "__main__":
    unittest.main()
