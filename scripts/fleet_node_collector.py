#!/usr/bin/env python3
"""Write a secret-safe AI Fleet node snapshot using Python stdlib only."""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

NODE_IDS = ("mini", "mac-studio", "ice")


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
            timeout=timeout,
        )
        return completed.stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def cpu_percent() -> float | None:
    system = platform.system()
    if system == "Darwin":
        output = _run(["top", "-l", "1", "-n", "0"])
        match = re.search(r"CPU usage:.*?([\d.]+)% idle", output)
        return _percent(100.0 - float(match.group(1))) if match else None
    if system == "Windows":
        output = _run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average",
            ]
        ).strip()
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
        values = {
            name: int(value.replace(".", ""))
            for name, value in re.findall(r"Pages (free|inactive|speculative):\s+(\d+\.)", vm)
        }
        try:
            total = int(total_raw)
            page_size = int(page_match.group(1)) if page_match else 4096
            available = sum(values.values()) * page_size
            return _percent(((total - available) / total) * 100.0)
        except (TypeError, ValueError, ZeroDivisionError):
            return None
    if system == "Windows":
        output = _run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "$o=Get-CimInstance Win32_OperatingSystem; [math]::Round((($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)/$o.TotalVisibleMemorySize)*100,1)",
            ]
        ).strip()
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
    }


def write_snapshot(snapshot: dict[str, Any], output_dir: Path) -> Path:
    output_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(output_dir, 0o700)
    target = output_dir / f"{snapshot['id']}.json"
    fd, temporary = tempfile.mkstemp(
        prefix=f".{snapshot['id']}.", suffix=".tmp", dir=output_dir
    )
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
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path.home() / ".hermes" / "fleet" / "nodes",
    )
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
