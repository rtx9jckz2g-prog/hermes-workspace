#!/usr/bin/env python3
"""Build a 36-character lossless reserve pool from six approved action sheets."""
from __future__ import annotations

import hashlib
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List

from PIL import Image, ImageDraw, ImageFont

from extract_game_assets import (
    detect_components,
    merge_components,
    padded_crop,
    remove_embedded_background,
    validate_asset,
)

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets/fleet-source/chatgpt-art/source"
OUT = ROOT / "public/assets/fleet/reserve"
ARCHIVE_OUT = ROOT / "assets/fleet-source/reserve"
PADDING = 6
POSES = ("idle", "front", "back", "left", "right", "computer")
ACTIVE_WORKERS = (
    "mini", "builder-mini", "reviewer-mini", "qa-mini", "researcher-mini", "km-mini",
    "mac-pm", "codex-mac", "ollama-mac", "ice", "ice-page-ops", "codex-ice",
)


@dataclass(frozen=True)
class Pack:
    source: str
    team: str
    ids: tuple[str, ...]


PACKS = (
    Pack("mini-reserve-actions-a-r1.png", "mini", ("atlas", "mira", "nox", "piko", "rowan", "sol")),
    Pack("mini-reserve-actions-b-r1.png", "mini", ("kira", "taro", "luna", "mei", "theo", "sora")),
    Pack("mac-reserve-actions-a-r1.png", "mac-studio", ("ada", "bram", "cleo", "dax", "emi", "finn")),
    Pack("mac-reserve-actions-b-r1.png", "mac-studio", ("gia", "hiro", "inez", "jules", "kai", "mara")),
    Pack("ice-reserve-actions-a-r1.png", "ice", ("nova", "orion", "petra", "quin", "rhea", "vex")),
    Pack("ice-reserve-actions-b-r1.png", "ice", ("yuki", "zane", "aria", "boris", "ciel", "dima")),
)


def output_path(team: str, character_id: str, pose: str) -> Path:
    root = OUT if pose in {"idle", "right"} else ARCHIVE_OUT
    return root / team / character_id / f"{pose}.png"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ordered_grid(regions):
    if len(regions) != 36:
        raise ValueError(f"expected 36 sprites, detected {len(regions)}")
    by_y = sorted(regions, key=lambda region: (region.y + region.height / 2, region.x))
    rows = []
    for offset in range(0, 36, 6):
        row = sorted(by_y[offset:offset + 6], key=lambda region: region.x + region.width / 2)
        rows.append(row)
    return rows


def make_contact(idle_assets: List[tuple[str, Path]], output: Path) -> None:
    opened = [(name, Image.open(path).convert("RGBA")) for name, path in idle_assets]
    max_width = max(image.width for _, image in opened)
    max_height = max(image.height for _, image in opened)
    label_height = 22
    cell_width = max_width + 16
    cell_height = max_height + label_height + 16
    columns = 6
    rows = (len(opened) + columns - 1) // columns
    sheet = Image.new("RGBA", (cell_width * columns, cell_height * rows), (20, 28, 39, 255))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for index, (name, image) in enumerate(opened):
        column, row = index % columns, index // columns
        x = column * cell_width + (cell_width - image.width) // 2
        y = row * cell_height + label_height + 8
        sheet.alpha_composite(image, (x, y))
        draw.text((column * cell_width + 6, row * cell_height + 6), name, fill=(238, 244, 255), font=font)
    sheet.save(output)
    for _, image in opened:
        image.close()


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    ARCHIVE_OUT.mkdir(parents=True, exist_ok=True)
    for team in {pack.team for pack in PACKS}:
        team_archive = ARCHIVE_OUT / team
        if team_archive.exists():
            shutil.rmtree(team_archive)
    registry: List[Dict[str, object]] = []
    source_records = []
    idle_assets: List[tuple[str, Path]] = []

    for pack in PACKS:
        source_path = SOURCE / pack.source
        source = Image.open(source_path).convert("RGBA")
        cleaned, checker_colors = remove_embedded_background(source, tolerance=22)
        components = detect_components(cleaned, min_area=10)
        regions, warnings = merge_components(components, join_gap=18, image_size=cleaned.size, default_category="npc")
        rows = ordered_grid(regions)
        if warnings or any(region.confidence < 0.80 for region in regions):
            raise ValueError(f"manual review required for {pack.source}: {warnings}")
        source_records.append({
            "path": str(source_path.relative_to(ROOT)),
            "sha256": sha256(source_path),
            "size": list(source.size),
            "detectedBackgroundColors": checker_colors,
        })
        for column, character_id in enumerate(pack.ids):
            pose_records: Dict[str, Dict[str, object]] = {}
            for row, pose in enumerate(POSES):
                region = rows[row][column]
                crop, (x, y, width, height) = padded_crop(cleaned, region, PADDING)
                path = output_path(pack.team, character_id, pose)
                path.parent.mkdir(parents=True, exist_ok=True)
                crop.save(path, format="PNG", optimize=False)
                errors = validate_asset(path, PADDING)
                if errors:
                    raise ValueError(f"{path}: {errors}")
                pose_records[pose] = {
                    "path": str(path.relative_to(ROOT)),
                    "sha256": sha256(path),
                    "sourceBox": {"x": x, "y": y, "width": width, "height": height},
                    "size": list(crop.size),
                }
                if pose == "idle":
                    idle_assets.append((f"{pack.team}:{character_id}", path))
            registry.append({
                "characterId": f"{pack.team}:{character_id}",
                "team": pack.team,
                "status": "available",
                "assignedWorkerId": None,
                "source": str(source_path.relative_to(ROOT)),
                "sourceColumn": column,
                "poses": pose_records,
            })

    if len(registry) != 36 or len({item["characterId"] for item in registry}) != 36:
        raise ValueError("reserve pool must contain 36 unique character IDs")
    contact = ARCHIVE_OUT / "reserve-character-idle-contact-sheet.png"
    make_contact(idle_assets, contact)
    pool = {
        "schemaVersion": 1,
        "status": "reserve-assets-ready-awaiting-user-review",
        "capacity": 48,
        "activeCharacterCount": 12,
        "reserveCharacterCount": 36,
        "availableReserveCount": 36,
        "poseCountPerReserve": 6,
        "activeWorkerIds": list(ACTIVE_WORKERS),
        "allocationPolicy": {
            "oneCharacterPerWorker": True,
            "neverReuseAssignedCharacter": True,
            "preserveAssignmentByWorkerId": True,
            "teamPoolFirst": True,
            "poolExhaustion": "show-art-pending; never silently reuse another character",
        },
        "extractionPolicy": "Pillow+OpenCV; RGBA 1:1; no resize/blur/smoothing/redraw during extraction; 6px transparent padding",
        "sources": source_records,
        "qa": {
            "detectedExactly": 216,
            "emptyAssets": 0,
            "contactSheet": str(contact.relative_to(ROOT)),
            "userVisualApproval": "pending",
        },
        "reserve": registry,
    }
    manifest = OUT / "CHARACTER-POOL.json"
    manifest.write_text(json.dumps(pool, indent=2) + "\n")
    print(json.dumps({"status": "ok", "reserve": len(registry), "assets": len(registry) * len(POSES), "manifest": str(manifest)}, indent=2))


if __name__ == "__main__":
    main()
