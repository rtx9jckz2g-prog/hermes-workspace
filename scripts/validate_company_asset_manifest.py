#!/usr/bin/env python3
"""Fail closed when public Company assets lack provenance or export metadata."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSET_DIR = ROOT / "public/assets/fleet/company"
MANIFEST = ASSET_DIR / "ASSET-PROVENANCE.json"
IGNORED = {"ASSET-PROVENANCE.json", "README.md"}
REQUIRED_ASSET_KEYS = {
    "path",
    "sha256",
}


def fail(message: str) -> None:
    raise SystemExit(f"ASSET_MANIFEST_INVALID: {message}")


def main() -> None:
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if data.get("schemaVersion") != 1:
        fail("schemaVersion must be 1")
    export = data.get("exportContract")
    if not isinstance(export, dict) or set(export) != {
        "cell",
        "atlas",
        "anchor",
        "zOrder",
        "collision",
        "rendering",
    }:
        fail("exportContract must define exact grid and scene metadata")
    assets = data.get("assets")
    if not isinstance(assets, list):
        fail("assets must be an array")

    by_path: dict[str, dict] = {}
    ids: set[str] = set()
    for asset in assets:
        if not isinstance(asset, dict) or not REQUIRED_ASSET_KEYS.issubset(asset):
            fail("each asset must include export, provenance, license, and state fields")
        path = asset["path"]
        asset_id = path
        if path in by_path or asset_id in ids:
            fail(f"duplicate path or assetId: {path}")
        by_path[path] = asset
        ids.add(asset_id)

    public_files = {
        str(path.relative_to(ROOT))
        for path in ASSET_DIR.iterdir()
        if path.is_file() and path.name not in IGNORED
    }
    manifested = {
        path for path in by_path
        if path.startswith("public/assets/fleet/company/")
    }
    if public_files != manifested:
        fail(f"coverage mismatch missing={sorted(public_files - manifested)} extra={sorted(manifested - public_files)}")

    for relative, asset in by_path.items():
        path = ROOT / relative
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != asset["sha256"]:
            fail(f"checksum mismatch: {relative}")


    print(f"ASSET_MANIFEST_OK {len(assets)} assets")


if __name__ == "__main__":
    main()
