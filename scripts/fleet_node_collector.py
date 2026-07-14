#!/usr/bin/env python3
"""Write a secret-safe AI Fleet node snapshot using Python stdlib only."""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

NODE_IDS = ("mini", "mac-studio", "ice")
SCHEDULER_JOB_LIMIT = 128
USAGE_MODEL_LIMIT = 8
SAFE_USAGE_IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+:/-]{0,79}$")
SENSITIVE_USAGE_IDENTIFIER = re.compile(
    r"(?:api[_-]?key|authorization|bearer|credential|password|prompt|secret|token|"
    r"sk-[A-Za-z0-9_-]{8,}|gh[oprsu]_[A-Za-z0-9]{8,}|xox[baprs]-|eyJ[A-Za-z0-9_-]{12,})",
    re.IGNORECASE,
)
SAFE_USAGE_PROVIDERS = {
    "anthropic", "codex", "custom", "gemini", "google", "kimi", "local", "minimax",
    "openai", "openai-codex", "openrouter", "tokenrouter", "unknown", "zai",
}
SAFE_MODEL_PREFIXES = (
    "claude", "codex", "command", "deepseek", "gemini", "glm", "gpt-",
    "kimi", "llama", "meta-llama", "minimax", "mistral", "o1", "o3", "o4",
    "ollama/", "openai/", "phi", "qwen", "unknown",
)
SAFE_WINDOWS_TASK_PATTERN = r"(?i)(openclaw|hermes|minisoft|ai[- _])"


def _percent(value: float | None) -> float | None:
    if value is None:
        return None
    return round(max(0.0, min(100.0, value)), 1)


def _run(args: list[str], timeout: float = 3.0) -> str:
    try:
        completed = subprocess.run(
            args,
            capture_output=True,
            check=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        return completed.stdout or ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _safe_text(value: Any, limit: int, fallback: str = "") -> str:
    text = str(value or fallback).replace("\x00", " ").strip()
    return text[:limit]


def _safe_usage_identifier(value: Any, kind: str) -> str:
    text = str(value or "unknown").strip()
    lowered = text.lower()
    if not SAFE_USAGE_IDENTIFIER.fullmatch(text) or SENSITIVE_USAGE_IDENTIFIER.search(text):
        return "other"
    if kind == "provider":
        return text if lowered in SAFE_USAGE_PROVIDERS else "other"
    return text if lowered.startswith(SAFE_MODEL_PREFIXES) else "other"


def _iso(value: Any) -> str | None:
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        seconds = float(value) / 1000 if float(value) > 10_000_000_000 else float(value)
        try:
            return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace("+00:00", "Z")
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip()
    if not text:
        return None
    # Windows Task Scheduler emits .NET round-trip timestamps with seven
    # fractional digits; Python 3.10 accepts at most microseconds (six).
    text = re.sub(r"(\.\d{6})\d+(?=Z$|[+-]\d{2}:\d{2}$)", r"\1", text)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except ValueError:
        return None


def _schedule_text(value: Any, fallback: Any = None) -> str:
    if isinstance(value, str):
        return _safe_text(value, 120, "unknown")
    if isinstance(value, dict):
        for key in ("display", "expr", "cron", "expression", "at", "run_at"):
            if value.get(key):
                return _safe_text(value[key], 120, "unknown")
        if value.get("everyMs") or value.get("every_ms"):
            every = value.get("everyMs") or value.get("every_ms")
            return _safe_text(f"every {every}ms", 120)
        if value.get("kind"):
            return _safe_text(value["kind"], 120)
    return _safe_text(fallback, 120, "unknown")


def _job_status(raw: Any, enabled: bool, state: Any, last_run: str | None, next_run: str | None) -> str:
    state_text = str(state or "").lower()
    raw_text = str(raw or "").lower()
    if not enabled or state_text in {"paused", "disabled"}:
        return "paused"
    if state_text in {"running", "queued"} or raw_text in {"running", "in_progress"}:
        return "running"
    if raw_text in {"ok", "success", "succeeded", "completed", "0"}:
        return "ok"
    if raw_text in {"error", "failed", "failure", "timeout", "timed_out"}:
        return "error"
    if not last_run and next_run:
        return "never"
    if next_run:
        return "scheduled"
    return "unknown"


def _normalized_job(
    *,
    node_id: str,
    scheduler: str,
    job_id: Any,
    name: Any,
    schedule: Any,
    enabled: Any,
    state: Any,
    last_run: Any,
    next_run: Any,
    last_status: Any,
) -> dict[str, Any] | None:
    safe_id = _safe_text(job_id, 128)
    safe_name = _safe_text(name, 120)
    if not safe_id or not safe_name:
        return None
    is_enabled = bool(enabled)
    last_iso = _iso(last_run)
    next_iso = _iso(next_run)
    return {
        "id": safe_id,
        "name": safe_name,
        "teamId": node_id,
        "scheduler": scheduler,
        "schedule": _schedule_text(schedule),
        "enabled": is_enabled,
        "state": _safe_text(state, 40, "unknown"),
        "lastRunAt": last_iso,
        "nextRunAt": next_iso,
        "lastStatus": _job_status(last_status, is_enabled, state, last_iso, next_iso),
    }


def _scheduler(
    kind: str,
    label: str,
    status: str,
    collected_at: str,
    jobs: list[dict[str, Any]],
    error: str | None = None,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "label": label,
        "status": status,
        "collectedAt": collected_at,
        "error": _safe_text(error, 160, "") or None,
        "jobs": jobs[:SCHEDULER_JOB_LIMIT],
    }


def collect_hermes_cron(node_id: str, collected_at: str, path: Path | None = None) -> dict[str, Any] | None:
    jobs_path = path or Path(os.environ.get("HERMES_CRON_JOBS_PATH", "~/.hermes/cron/jobs.json")).expanduser()
    if not jobs_path.exists():
        return None
    try:
        payload = json.loads(jobs_path.read_text(encoding="utf-8"))
        if isinstance(payload, dict):
            source = payload.get("jobs", [])
        elif isinstance(payload, list):
            source = payload
        else:
            return _scheduler("hermes-cron", "Hermes Cron", "error", collected_at, [], "Hermes cron document invalid")
        if not isinstance(source, list):
            return _scheduler("hermes-cron", "Hermes Cron", "error", collected_at, [], "Hermes cron jobs list invalid")
        jobs = []
        for item in source:
            if not isinstance(item, dict):
                continue
            job = _normalized_job(
                node_id=node_id,
                scheduler="hermes-cron",
                job_id=item.get("id"),
                name=item.get("name"),
                schedule=item.get("schedule") or item.get("schedule_display"),
                enabled=item.get("enabled", False),
                state=item.get("state"),
                last_run=item.get("last_run_at"),
                next_run=item.get("next_run_at"),
                last_status=item.get("last_status"),
            )
            if job:
                jobs.append(job)
        return _scheduler("hermes-cron", "Hermes Cron", "ok", collected_at, jobs)
    except (OSError, ValueError, TypeError):
        return _scheduler("hermes-cron", "Hermes Cron", "error", collected_at, [], "Hermes cron source unreadable")


def _parse_json_output(text: str) -> Any:
    stripped = text.strip()
    if not stripped:
        return None
    try:
        return json.loads(stripped)
    except ValueError:
        start_candidates = [i for i in (stripped.find("["), stripped.find("{")) if i >= 0]
        if not start_candidates:
            return None
        try:
            return json.loads(stripped[min(start_candidates):])
        except ValueError:
            return None


def collect_openclaw_cron(node_id: str, collected_at: str) -> dict[str, Any] | None:
    executable = shutil.which("openclaw")
    if not executable:
        return _scheduler("openclaw-cron", "OpenClaw Cron", "unavailable", collected_at, [], "OpenClaw executable unavailable") if node_id == "ice" else None
    payload = None
    for args in (
        [executable, "cron", "list", "--json"],
        [executable, "cron", "list", "--format", "json"],
        [executable, "cron", "list"],
    ):
        payload = _parse_json_output(_run(args, timeout=8.0))
        if payload is not None:
            break
    if payload is None:
        return _scheduler("openclaw-cron", "OpenClaw Cron", "error", collected_at, [], "OpenClaw cron query failed")
    if isinstance(payload, dict):
        if isinstance(payload.get("jobs"), list):
            source = payload["jobs"]
        elif isinstance(payload.get("data"), list):
            source = payload["data"]
        else:
            return _scheduler("openclaw-cron", "OpenClaw Cron", "error", collected_at, [], "OpenClaw cron response invalid")
    elif isinstance(payload, list):
        source = payload
    else:
        return _scheduler("openclaw-cron", "OpenClaw Cron", "error", collected_at, [], "OpenClaw cron response invalid")
    jobs = []
    for item in source:
        if not isinstance(item, dict):
            continue
        runtime_value = item.get("state")
        runtime: dict[str, Any] = runtime_value if isinstance(runtime_value, dict) else {}
        schedule = item.get("schedule") or item.get("scheduleKind")
        state_name = runtime.get("state") or (runtime_value if isinstance(runtime_value, str) else None) or ("scheduled" if item.get("enabled", True) else "paused")
        job = _normalized_job(
            node_id=node_id,
            scheduler="openclaw-cron",
            job_id=item.get("id") or item.get("jobId"),
            name=item.get("name") or item.get("label"),
            schedule=schedule,
            enabled=item.get("enabled", True),
            state=state_name,
            last_run=runtime.get("lastRunAtMs") or runtime.get("lastRunAt") or item.get("lastRunAtMs") or item.get("lastRunAt"),
            next_run=runtime.get("nextRunAtMs") or runtime.get("nextRunAt") or item.get("nextRunAtMs") or item.get("nextRunAt"),
            last_status=runtime.get("lastStatus") or item.get("lastRunStatus") or item.get("lastStatus"),
        )
        if job:
            jobs.append(job)
    return _scheduler("openclaw-cron", "OpenClaw Cron", "ok", collected_at, jobs)


def collect_windows_tasks(node_id: str, collected_at: str) -> dict[str, Any] | None:
    if platform.system() != "Windows":
        return None
    powershell = shutil.which("powershell") or shutil.which("pwsh")
    if not powershell:
        return _scheduler("windows-task-scheduler", "Windows Task Scheduler", "unavailable", collected_at, [], "PowerShell unavailable")
    command = rf"""
$items = Get-ScheduledTask | Where-Object {{
  $_.TaskPath -notlike '\Microsoft\*' -and
  (($_.TaskName + ' ' + $_.TaskPath) -match '{SAFE_WINDOWS_TASK_PATTERN}')
}} | ForEach-Object {{
  $info = Get-ScheduledTaskInfo -TaskName $_.TaskName -TaskPath $_.TaskPath
  $last = if ($info.LastRunTime -and $info.LastRunTime.Year -gt 1900) {{ $info.LastRunTime.ToUniversalTime().ToString('o') }} else {{ $null }}
  $next = if ($info.NextRunTime -and $info.NextRunTime.Year -gt 1900) {{ $info.NextRunTime.ToUniversalTime().ToString('o') }} else {{ $null }}
  $trigger = ($_.Triggers | ForEach-Object {{ if ($_.StartBoundary) {{ $_.StartBoundary }} elseif ($_.Repetition.Interval) {{ 'repeat ' + $_.Repetition.Interval }} else {{ $_.CimClass.CimClassName }} }}) -join '; '
  [pscustomobject]@{{
    id = $_.TaskPath + $_.TaskName
    name = $_.TaskName
    schedule = $trigger
    enabled = ($_.State -ne 'Disabled')
    state = [string]$_.State
    lastRunAt = $last
    nextRunAt = $next
    lastStatus = if (-not $last) {{ 'never' }} elseif ($info.LastTaskResult -eq 0) {{ 'ok' }} else {{ 'error' }}
  }}
}}
@($items) | ConvertTo-Json -Compress -Depth 4
"""
    payload = _parse_json_output(_run([powershell, "-NoProfile", "-Command", command], timeout=12.0))
    if payload is None:
        return _scheduler("windows-task-scheduler", "Windows Task Scheduler", "error", collected_at, [], "Windows Task Scheduler query failed")
    source = payload if isinstance(payload, list) else [payload]
    jobs = []
    for item in source:
        if not isinstance(item, dict):
            continue
        job = _normalized_job(
            node_id=node_id,
            scheduler="windows-task-scheduler",
            job_id=item.get("id"),
            name=item.get("name"),
            schedule=item.get("schedule"),
            enabled=item.get("enabled", False),
            state=item.get("state"),
            last_run=item.get("lastRunAt"),
            next_run=item.get("nextRunAt"),
            last_status=item.get("lastStatus"),
        )
        if job:
            jobs.append(job)
    return _scheduler("windows-task-scheduler", "Windows Task Scheduler", "ok", collected_at, jobs)


def collect_schedulers(node_id: str, collected_at: str) -> list[dict[str, Any]]:
    schedulers = [
        collect_hermes_cron(node_id, collected_at),
        collect_openclaw_cron(node_id, collected_at),
        collect_windows_tasks(node_id, collected_at),
    ]
    return [scheduler for scheduler in schedulers if scheduler is not None]


def _usage_unavailable(
    collected_at: str,
    status: str = "unavailable",
    error: str = "Hermes usage ledger unavailable",
) -> dict[str, Any]:
    return {
        "status": status,
        "collectedAt": collected_at,
        "error": _safe_text(error, 160, "Hermes usage collector unavailable"),
        "windowDays": 30,
        "provenance": "unavailable",
        "sessions": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "cacheReadTokens": 0,
        "cacheWriteTokens": 0,
        "reasoningTokens": 0,
        "apiCalls": 0,
        "models": [],
    }


def collect_model_usage(collected_at: str, path: Path | None = None) -> dict[str, Any]:
    """Aggregate secret-safe 30-day usage from this node's Hermes session ledger."""
    state_path = path or Path(os.environ.get("HERMES_STATE_DB_PATH", "~/.hermes/state.db")).expanduser()
    if not state_path.exists():
        return _usage_unavailable(collected_at)
    required = {
        "model", "billing_provider", "started_at", "input_tokens", "output_tokens",
        "cache_read_tokens", "cache_write_tokens", "reasoning_tokens", "api_call_count",
    }
    try:
        connection = sqlite3.connect(f"file:{state_path}?mode=ro", uri=True, timeout=1.0)
        try:
            columns = {row[1] for row in connection.execute("PRAGMA table_info(sessions)")}
            if not required.issubset(columns):
                return _usage_unavailable(collected_at, "error", "Hermes usage ledger schema incomplete")
            cutoff = time.time() - 30 * 24 * 60 * 60
            rows = list(connection.execute(
                """
                SELECT COALESCE(NULLIF(model, ''), 'unknown'),
                       COALESCE(NULLIF(billing_provider, ''), 'unknown'),
                       COUNT(*), SUM(COALESCE(input_tokens, 0)),
                       SUM(COALESCE(output_tokens, 0)), SUM(COALESCE(cache_read_tokens, 0)),
                       SUM(COALESCE(cache_write_tokens, 0)), SUM(COALESCE(reasoning_tokens, 0)),
                       SUM(COALESCE(api_call_count, 0))
                FROM sessions WHERE started_at >= ?
                GROUP BY model, billing_provider
                ORDER BY (SUM(COALESCE(input_tokens, 0)) + SUM(COALESCE(output_tokens, 0))) DESC
                LIMIT ?
                """,
                (cutoff, USAGE_MODEL_LIMIT),
            ))
            totals = connection.execute(
                """
                SELECT COUNT(*), SUM(COALESCE(input_tokens, 0)), SUM(COALESCE(output_tokens, 0)),
                       SUM(COALESCE(cache_read_tokens, 0)), SUM(COALESCE(cache_write_tokens, 0)),
                       SUM(COALESCE(reasoning_tokens, 0)), SUM(COALESCE(api_call_count, 0))
                FROM sessions WHERE started_at >= ?
                """,
                (cutoff,),
            ).fetchone()
        finally:
            connection.close()
        models = [
            {
                "model": _safe_usage_identifier(row[0], "model"),
                "provider": _safe_usage_identifier(row[1], "provider"),
                "sessions": max(0, int(row[2] or 0)),
                "inputTokens": max(0, int(row[3] or 0)),
                "outputTokens": max(0, int(row[4] or 0)),
                "cacheReadTokens": max(0, int(row[5] or 0)),
                "cacheWriteTokens": max(0, int(row[6] or 0)),
                "reasoningTokens": max(0, int(row[7] or 0)),
                "apiCalls": max(0, int(row[8] or 0)),
            }
            for row in rows
        ]
        total = totals or (0, 0, 0, 0, 0, 0, 0)
        return {
            "status": "ok",
            "collectedAt": collected_at,
            "error": None,
            "windowDays": 30,
            "provenance": "reported",
            "sessions": max(0, int(total[0] or 0)),
            "inputTokens": max(0, int(total[1] or 0)),
            "outputTokens": max(0, int(total[2] or 0)),
            "cacheReadTokens": max(0, int(total[3] or 0)),
            "cacheWriteTokens": max(0, int(total[4] or 0)),
            "reasoningTokens": max(0, int(total[5] or 0)),
            "apiCalls": max(0, int(total[6] or 0)),
            "models": models,
        }
    except (OSError, sqlite3.Error, TypeError, ValueError):
        return _usage_unavailable(collected_at, "error", "Hermes usage collector failed")


def cpu_percent() -> float | None:
    system = platform.system()
    if system == "Darwin":
        output = _run(["top", "-l", "1", "-n", "0"])
        match = re.search(r"CPU usage:.*?([\d.]+)% idle", output)
        return _percent(100.0 - float(match.group(1))) if match else None
    if system == "Windows":
        output = _run(["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"]).strip()
        try:
            return _percent(float(output))
        except ValueError:
            return None
    try:
        load = os.getloadavg()[0]
        cores = os.cpu_count() or 1
        return _percent((load / cores) * 100.0)
    except OSError:
        return None


def memory_percent() -> float | None:
    system = platform.system()
    if system == "Darwin":
        total_raw = _run(["sysctl", "-n", "hw.memsize"]).strip()
        vm = _run(["vm_stat"])
        page_match = re.search(r"page size of (\d+) bytes", vm)
        values = {name: int(value.replace(".", "")) for name, value in re.findall(r"Pages (free|inactive|speculative):\s+(\d+\.)", vm)}
        try:
            total = int(total_raw)
            page_size = int(page_match.group(1)) if page_match else 4096
            available = sum(values.values()) * page_size
            return _percent(((total - available) / total) * 100.0)
        except (TypeError, ValueError, ZeroDivisionError):
            return None
    if system == "Windows":
        output = _run(["powershell", "-NoProfile", "-Command", "$o=Get-CimInstance Win32_OperatingSystem; [math]::Round((($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)/$o.TotalVisibleMemorySize)*100,1)"]).strip()
        try:
            return _percent(float(output))
        except ValueError:
            return None
    try:
        data: dict[str, int] = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, value = line.split(":", 1)
            data[key] = int(value.strip().split()[0])
        return _percent(((data["MemTotal"] - data["MemAvailable"]) / data["MemTotal"]) * 100.0)
    except (OSError, KeyError, ValueError, ZeroDivisionError):
        return None


def disk_percent() -> float | None:
    try:
        usage = shutil.disk_usage(Path.home())
        return _percent((usage.used / usage.total) * 100.0)
    except (OSError, ZeroDivisionError):
        return None


def gateway_healthy(url: str) -> bool | None:
    try:
        with urllib.request.urlopen(url, timeout=2.0) as response:
            return 200 <= response.status < 300
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def build_snapshot(node_id: str, gateway_url: str) -> dict[str, Any]:
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "schemaVersion": 1,
        "id": node_id,
        "collectedAt": now,
        "lastSeen": now,
        "gatewayHealthy": gateway_healthy(gateway_url),
        "metrics": {
            "cpuPercent": cpu_percent(),
            "memoryPercent": memory_percent(),
            "diskPercent": disk_percent(),
        },
        "schedulers": collect_schedulers(node_id, now),
        "usage": collect_model_usage(now),
    }


def write_snapshot(snapshot: dict[str, Any], output_dir: Path) -> Path:
    output_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(output_dir, 0o700)
    target = output_dir / f"{snapshot['id']}.json"
    fd, temporary = tempfile.mkstemp(prefix=f".{snapshot['id']}.", suffix=".tmp", dir=output_dir)
    try:
        if hasattr(os, "fchmod"):
            os.fchmod(fd, 0o600)
        handle = os.fdopen(fd, "w", encoding="utf-8")
        fd = -1
        with handle:
            json.dump(snapshot, handle, ensure_ascii=True, separators=(",", ":"))
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, target)
        os.chmod(target, 0o600)
    except BaseException:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise
    return target


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node-id", choices=NODE_IDS, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path.home() / ".hermes" / "fleet" / "nodes")
    parser.add_argument("--gateway-url", default="http://127.0.0.1:8642/health")
    parser.add_argument("--quiet", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    snapshot = build_snapshot(args.node_id, args.gateway_url)
    target = write_snapshot(snapshot, args.output_dir.expanduser())
    if not args.quiet:
        print(f"wrote {target} schema={snapshot['schemaVersion']} node={snapshot['id']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
