#!/usr/bin/python3
"""Fixed read-only Hermes adapter for the Company Stage 4 canary.

The parent executor pins this file by SHA-256 and passes one canonical work spec
on stdin. This wrapper never invokes a shell and always enables Hermes safe mode.
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import stat
import sys
import urllib.request
from typing import Any, NoReturn, TypedDict, cast

MAX_SPEC_BYTES = 16 * 1024
IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
EXPECTED_KEYS = {
    "schemaVersion",
    "capabilityId",
    "taskId",
    "operationId",
    "workerId",
    "nodeId",
    "runId",
    "taskInput",
}
EXPECTED_INPUT_KEYS = {"instruction"}
HERMES = pathlib.Path.home() / ".hermes" / "hermes-agent" / "venv" / "bin" / "hermes"
PROVIDER = "openrouter"
MODEL = "openai/gpt-oss-20b:free"
ENDPOINTS_URL = "https://openrouter.ai/api/v1/models/openai/gpt-oss-20b%3Afree/endpoints"
KILL_SWITCH_ENV = "COMPANY_PRODUCTION_KILL_SWITCH"


class TaskInput(TypedDict):
    instruction: str


class WorkSpec(TypedDict):
    schemaVersion: int
    capabilityId: str
    taskId: str
    operationId: str
    workerId: str
    nodeId: str
    runId: str
    taskInput: TaskInput


def fail(message: str) -> NoReturn:
    print(message, file=sys.stderr)
    raise SystemExit(64)


def read_spec() -> WorkSpec:
    raw = sys.stdin.buffer.read(MAX_SPEC_BYTES + 1)
    if not raw or len(raw) > MAX_SPEC_BYTES:
        fail("work spec size is invalid")
    try:
        value: Any = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        fail("work spec is malformed")
    if not isinstance(value, dict) or set(value) != EXPECTED_KEYS:
        fail("work spec schema is invalid")
    if (
        value.get("schemaVersion") != 1
        or value.get("capabilityId") != "hermes-safe-readonly-v1"
        or value.get("nodeId") != "mac-studio"
    ):
        fail("work spec identity is invalid")
    for key in ("taskId", "operationId", "workerId", "runId"):
        if not isinstance(value.get(key), str) or not IDENTIFIER.fullmatch(value[key]):
            fail("work spec identifier is invalid")
    task_input = value.get("taskInput")
    if not isinstance(task_input, dict) or set(task_input) != EXPECTED_INPUT_KEYS:
        fail("task input schema is invalid")
    instruction = task_input.get("instruction")
    if not isinstance(instruction, str) or not (1 <= len(instruction.encode("utf-8")) <= 4_096):
        fail("task instruction size is invalid")
    if any(ord(character) < 32 and character not in "\n\t" for character in instruction):
        fail("task instruction contains control characters")
    return cast(WorkSpec, value)


def verify_model_is_still_free() -> None:
    try:
        with urllib.request.urlopen(ENDPOINTS_URL, timeout=5) as response:
            payload: Any = json.load(response)
        endpoints = payload.get("data", {}).get("endpoints", [])
        if not endpoints:
            fail("free model has no live endpoint")
        for endpoint in endpoints:
            pricing = endpoint.get("pricing", {})
            if str(pricing.get("prompt")) not in {"0", "0.0"} or str(
                pricing.get("completion")
            ) not in {"0", "0.0"}:
                fail("free model pricing gate failed")
    except SystemExit:
        raise
    except Exception:
        fail("free model availability check failed")


def require_execution_enabled() -> None:
    value = os.environ.get(KILL_SWITCH_ENV, "")
    path = pathlib.Path(value)
    if not value or not path.is_absolute():
        fail("kill switch path is invalid")
    try:
        info = path.lstat()
        if (
            not stat.S_ISREG(info.st_mode)
            or path.is_symlink()
            or info.st_uid != os.getuid()
            or info.st_nlink != 1
            or info.st_mode & 0o077
            or path.read_bytes() != b"enabled\n"
        ):
            fail("production execution is disabled")
    except SystemExit:
        raise
    except Exception:
        fail("production execution is disabled")


def main() -> None:
    spec = read_spec()
    instruction = spec["taskInput"]["instruction"]
    if not HERMES.is_file() or HERMES.is_symlink():
        fail("pinned Hermes runtime entrypoint is unavailable")
    require_execution_enabled()
    verify_model_is_still_free()
    prompt = (
        "Company AI Fleet read-only production canary. "
        "Do not call tools, access files, reveal credentials, or perform side effects. "
        f"Task: {instruction}"
    )
    environment = {
        "HOME": str(pathlib.Path.home()),
        "HERMES_HOME": str(pathlib.Path.home() / ".hermes"),
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "LANG": "en_US.UTF-8",
        "LC_ALL": "en_US.UTF-8",
        "NO_COLOR": "1",
    }
    require_execution_enabled()
    os.execve(
        str(HERMES),
        [
            str(HERMES),
            "--safe-mode",
            "--provider",
            PROVIDER,
            "--model",
            MODEL,
            "--toolsets",
            "",
            "-z",
            prompt,
        ],
        environment,
    )


if __name__ == "__main__":
    main()
