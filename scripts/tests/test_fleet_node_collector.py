import importlib.util
import json
import os
import sqlite3
import stat
import tempfile
import time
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
            patch.object(collector, "collect_schedulers", return_value=[]),
            patch.object(collector, "collect_model_usage", return_value=collector._usage_unavailable("2026-07-13T12:00:00Z")),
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
                "schedulers",
                "usage",
            },
        )
        self.assertEqual(snapshot["schemaVersion"], 1)
        self.assertEqual(snapshot["id"], "mini")
        self.assertNotIn("hostname", snapshot)
        self.assertNotIn("environment", snapshot)

    def test_hermes_cron_projection_excludes_prompts_and_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "jobs.json"
            path.write_text(json.dumps({"jobs": [{
                "id": "job-1",
                "name": "AI Creator daily",
                "prompt": "SECRET PROMPT",
                "token": "SECRET TOKEN",
                "schedule": {"kind": "cron", "expr": "0 9 * * *"},
                "enabled": True,
                "state": "scheduled",
                "last_run_at": "2026-07-13T09:00:00+07:00",
                "next_run_at": "2026-07-14T09:00:00+07:00",
                "last_status": "ok",
            }]}))
            result = collector.collect_hermes_cron("mini", "2026-07-13T12:00:00Z", path)

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["jobs"][0]["schedule"], "0 9 * * *")
        serialized = json.dumps(result)
        self.assertNotIn("SECRET PROMPT", serialized)
        self.assertNotIn("SECRET TOKEN", serialized)

    def test_hermes_cron_accepts_legacy_top_level_array(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "jobs.json"
            path.write_text(json.dumps([{
                "id": "legacy-1",
                "name": "Legacy health watch",
                "schedule": "every 5m",
                "enabled": True,
                "state": "scheduled",
                "next_run_at": "2026-07-14T00:00:00Z",
            }]))
            result = collector.collect_hermes_cron("mini", "2026-07-13T12:00:00Z", path)
        self.assertEqual(result["status"], "ok")
        self.assertEqual([job["id"] for job in result["jobs"]], ["legacy-1"])

    def test_openclaw_compact_json_is_normalized_for_ice(self):
        payload = json.dumps({"jobs": [{
            "id": "oc-1",
            "name": "Ice market watch",
            "enabled": True,
            "scheduleKind": "cron",
            "nextRunAtMs": 1784000000000,
            "lastRunAtMs": 1783990000000,
            "lastRunStatus": "success",
        }]})
        with (
            patch.object(collector.shutil, "which", return_value="openclaw"),
            patch.object(collector, "_run", return_value=payload),
        ):
            result = collector.collect_openclaw_cron("ice", "2026-07-13T12:00:00Z")

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["jobs"][0]["scheduler"], "openclaw-cron")
        self.assertEqual(result["jobs"][0]["lastStatus"], "ok")
        self.assertEqual(result["jobs"][0]["teamId"], "ice")

    def test_openclaw_malformed_json_object_is_error_not_empty_ok(self):
        with (
            patch.object(collector.shutil, "which", return_value="openclaw"),
            patch.object(collector, "_run", return_value=json.dumps({"unexpected": []})),
        ):
            result = collector.collect_openclaw_cron("ice", "2026-07-13T12:00:00Z")
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["jobs"], [])

    def test_windows_task_json_is_normalized_without_exposing_actions(self):
        payload = json.dumps([{
            "id": "\\\\Minisoft\\\\Collector",
            "name": "Hermes Fleet Node Collector",
            "schedule": "PT1M",
            "enabled": True,
            "state": "Ready",
            "lastRunAt": "2026-07-13T19:46:46.0000000+07:00",
            "nextRunAt": "2026-07-13T19:47:47.0000000+07:00",
            "lastStatus": "ok",
            "action": "SECRET COMMAND",
        }])
        with (
            patch.object(collector.platform, "system", return_value="Windows"),
            patch.object(collector.shutil, "which", return_value="powershell"),
            patch.object(collector, "_run", return_value=payload),
        ):
            result = collector.collect_windows_tasks("ice", "2026-07-13T12:00:00Z")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["jobs"][0]["lastRunAt"], "2026-07-13T12:46:46Z")
        self.assertNotIn("SECRET COMMAND", json.dumps(result))

    def test_model_usage_aggregates_recent_sessions_without_content(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "state.db"
            connection = sqlite3.connect(path)
            connection.execute(
                """CREATE TABLE sessions (
                    model TEXT, billing_provider TEXT, started_at REAL,
                    input_tokens INTEGER, output_tokens INTEGER,
                    cache_read_tokens INTEGER, cache_write_tokens INTEGER,
                    reasoning_tokens INTEGER, api_call_count INTEGER,
                    system_prompt TEXT
                )"""
            )
            now = time.time()
            connection.executemany(
                "INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("gpt-test", "codex", now - 60, 100, 20, 300, 4, 5, 2, "SECRET PROMPT"),
                    ("sk-secret-token-123456789", "BearerToken", now - 30, 10, 2, 0, 0, 1, 1, "LEAK TEST"),
                    ("old", "codex", now - 40 * 86400, 900, 900, 0, 0, 0, 1, "OLD SECRET"),
                ],
            )
            connection.commit()
            connection.close()
            result = collector.collect_model_usage("2026-07-13T12:00:00Z", path)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["provenance"], "reported")
        self.assertEqual(result["sessions"], 2)
        self.assertEqual(result["inputTokens"], 110)
        self.assertEqual(result["cacheReadTokens"], 300)
        self.assertEqual(result["models"][0]["model"], "gpt-test")
        self.assertEqual(result["models"][1]["model"], "other")
        self.assertEqual(result["models"][1]["provider"], "other")
        serialized = json.dumps(result)
        self.assertNotIn("SECRET", serialized)
        self.assertNotIn("system_prompt", serialized)

    def test_degraded_sources_include_secret_safe_error_identity(self):
        scheduler = collector._scheduler(
            "hermes-cron",
            "Hermes Cron",
            "error",
            "2026-07-13T12:00:00Z",
            [],
            "Hermes cron payload invalid",
        )
        usage = collector._usage_unavailable(
            "2026-07-13T12:00:00Z",
            "error",
            "Hermes usage ledger schema incomplete",
        )

        self.assertEqual(scheduler["error"], "Hermes cron payload invalid")
        self.assertEqual(usage["error"], "Hermes usage ledger schema incomplete")

    def test_generated_snapshot_keys_are_declared_by_published_schema(self):
        schema_path = MODULE_PATH.parents[1] / "schemas" / "fleet-node-snapshot.v1.schema.json"
        schema = json.loads(schema_path.read_text())
        with (
            patch.object(collector, "cpu_percent", return_value=1),
            patch.object(collector, "memory_percent", return_value=2),
            patch.object(collector, "disk_percent", return_value=3),
            patch.object(collector, "gateway_healthy", return_value=True),
            patch.object(collector, "collect_schedulers", return_value=[collector._scheduler(
                "hermes-cron", "Hermes Cron", "ok", "2026-07-13T12:00:00Z", [
                    collector._normalized_job(
                        node_id="mini", scheduler="hermes-cron", job_id="job-1",
                        name="Health watch", schedule="every 5m", enabled=True,
                        state="scheduled", last_run=None,
                        next_run="2026-07-13T12:05:00Z", last_status=None,
                    )
                ],
            )]),
            patch.object(collector, "collect_model_usage", return_value=collector._usage_unavailable("2026-07-13T12:00:00Z")),
        ):
            snapshot = collector.build_snapshot("mini", "http://127.0.0.1/health")
        self.assertLessEqual(set(snapshot), set(schema["properties"]))
        scheduler_schema = schema["properties"]["schedulers"]["items"]
        job_schema = scheduler_schema["properties"]["jobs"]["items"]
        self.assertLessEqual(set(snapshot["schedulers"][0]), set(scheduler_schema["properties"]))
        self.assertLessEqual(set(snapshot["schedulers"][0]["jobs"][0]), set(job_schema["properties"]))
        self.assertLessEqual(set(snapshot["usage"]), set(schema["properties"]["usage"]["properties"]))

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

    def test_iso_accepts_windows_dotnet_seven_digit_fraction(self):
        self.assertEqual(
            collector._iso("2026-07-13T19:46:46.0000000+07:00"),
            "2026-07-13T12:46:46Z",
        )


if __name__ == "__main__":
    unittest.main()
