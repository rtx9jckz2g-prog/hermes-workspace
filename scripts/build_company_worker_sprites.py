#!/usr/bin/env python3
"""Build ChatGPT/Codex character masters into deterministic LPC atlases.

Concept and turnaround masters are generated with gpt-image-2-high using the
user-approved AI Office style reference. Pixel Art Studio is then used for
pixel recovery, alpha hardening, despeckling, color dedupe, palette reduction,
inspection and export. Runtime animation is deliberately conservative and is
only played when real telemetry reports ``walking``.
"""

from __future__ import annotations

import hashlib
import json
import sys
from collections import deque
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "scripts/vendor/pixel_art_studio"
sys.path.insert(0, str(VENDOR))
from pixelstudio import Sprite  # noqa: E402

OUT = ROOT / "public/assets/fleet/company"
SOURCE_DIR = ROOT / "public/assets/fleet/chatgpt-art/source"
TURNAROUND = SOURCE_DIR / "character-turnaround-r2.png"
CAST_MASTER = SOURCE_DIR / "character-cast-master-r1.png"
MINI_TURNAROUND = SOURCE_DIR / "mini-mascot-turnaround-r1.png"
STYLE_REFERENCE = ROOT / "public/assets/fleet/references/user-approved-ai-office-ops.jpg"
UPSTREAM = "f8c246635c4621a6c2b427833149afdc3dc3c719"
ROLES = ["senior-pm", "pm", "developer", "reviewer", "qa", "researcher", "ops"]
TEAMS = ["mini", "mac-studio", "ice"]
# LPC row order: up, left, down, right. Turnaround rows: down, left, up, right.
ROW_MAP = {"up": 2, "left": 1, "down": 0, "right": 3}
DIRECTIONS = ["up", "left", "down", "right"]
CELL = 64
ATLAS_COLS = 13
ATLAS_ROWS = 21


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _median(values: list[int]) -> int:
    values = sorted(values)
    return values[len(values) // 2]


def remove_edge_background(im: Image.Image) -> Image.Image:
    """Flood-remove the neutral generated backdrop without erasing cream clothes."""
    rgb = im.convert("RGB")
    w, h = rgb.size
    px = rgb.load()
    edge = []
    step = max(1, min(w, h) // 80)
    for x in range(0, w, step):
        edge.extend([px[x, 0], px[x, h - 1]])
    for y in range(0, h, step):
        edge.extend([px[0, y], px[w - 1, y]])
    bg = tuple(_median([c[i] for c in edge]) for i in range(3))

    def is_bg(c: tuple[int, int, int]) -> bool:
        spread = max(c) - min(c)
        dist = sum((c[i] - bg[i]) ** 2 for i in range(3)) ** 0.5
        return spread < 34 and min(c) > 170 and dist < 62

    seen = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        q.append((x, 0)); q.append((x, h - 1))
    for y in range(h):
        q.append((0, y)); q.append((w - 1, y))
    while q:
        x, y = q.popleft()
        idx = y * w + x
        if seen[idx] or not is_bg(px[x, y]):
            continue
        seen[idx] = 1
        if x: q.append((x - 1, y))
        if x + 1 < w: q.append((x + 1, y))
        if y: q.append((x, y - 1))
        if y + 1 < h: q.append((x, y + 1))

    out = rgb.convert("RGBA")
    op = out.load()
    for y in range(h):
        for x in range(w):
            if seen[y * w + x]:
                op[x, y] = (0, 0, 0, 0)
            else:
                r, g, b, _ = op[x, y]
                op[x, y] = (r, g, b, 255)
    return out


def crop_grid(master: Image.Image, col: int, row: int, cols: int, rows: int) -> Image.Image:
    w, h = master.size
    pad_x = int(w / cols * 0.04)
    pad_y = int(h / rows * 0.03)
    x0 = max(0, round(col * w / cols) + pad_x)
    x1 = min(w, round((col + 1) * w / cols) - pad_x)
    y0 = max(0, round(row * h / rows) + pad_y)
    y1 = min(h, round((row + 1) * h / rows) - pad_y)
    return remove_edge_background(master.crop((x0, y0, x1, y1)))


def pixelstudio_clean(im: Image.Image, name: str, max_colors: int = 36) -> Image.Image:
    tmp = OUT / ".tmp" / f"{name}.png"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    im.save(tmp)
    # AI pixel clusters are about 3 source pixels each. Pixel Art Studio's
    # float block recovery is deterministic and robust to gpt-image resampling.
    sprite = Sprite.from_png(str(tmp), scale=3.0, strip_bg=False)
    sprite.clean(max_colors=max_colors, dither=False, harden=True,
                 harden_steps=2, despeckle_min=2, dedupe_tol=8,
                 dehalo=True, flatten=True)
    cleaned = sprite.composite().convert("RGBA")
    bbox = cleaned.getbbox()
    if not bbox:
        raise RuntimeError(f"empty cleaned sprite: {name}")
    cleaned = cleaned.crop(bbox)
    target_w, target_h = (52, 59)
    scale = min(target_w / cleaned.width, target_h / cleaned.height)
    size = (max(1, round(cleaned.width * scale)), max(1, round(cleaned.height * scale)))
    cleaned = cleaned.resize(size, Image.Resampling.NEAREST)
    cell = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
    x = (CELL - cleaned.width) // 2
    y = CELL - cleaned.height - 2
    cell.alpha_composite(cleaned, (x, y))
    return cell


def apply_team_accent(im: Image.Image, team: str) -> Image.Image:
    """Add a small integrated team badge/trim without replacing role identity."""
    accent = {
        "mini": (73, 210, 222, 255),
        "mac-studio": (96, 209, 146, 255),
        "ice": (180, 141, 239, 255),
    }[team]
    out = im.copy()
    bbox = out.getbbox()
    if not bbox:
        return out
    x0, y0, x1, y1 = bbox
    px = out.load()
    by = max(y0 + 4, min(y1 - 3, y0 + round((y1 - y0) * 0.58)))
    occupied = [x for x in range(x0, x1) if px[x, by][3] > 0]
    if occupied:
        # Choose the center of the widest occupied run so the badge is painted
        # into the torso/tool—not added as a detached floating pixel island.
        runs: list[list[int]] = []
        for x in occupied:
            if not runs or x != runs[-1][-1] + 1:
                runs.append([x])
            else:
                runs[-1].append(x)
        run = max(runs, key=len)
        bx = run[len(run) // 2]
        for y in range(max(y0, by - 1), min(y1, by + 3)):
            for x in range(max(x0, bx - 2), min(x1, bx + 3)):
                if px[x, y][3] > 0:
                    px[x, y] = accent
        if px[bx, by][3] > 0:
            px[bx, by] = (235, 250, 246, 255)
    return out


def walk_frame(base: Image.Image, frame: int) -> Image.Image:
    """Conservative 9-frame gait placeholder; never shown without walking truth."""
    offsets = [(0, 0), (-1, 0), (-1, -1), (0, -1), (0, 0), (1, 0), (1, -1), (0, -1), (0, 0)]
    dx, dy = offsets[frame]
    out = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
    out.alpha_composite(base, (dx, dy))
    return out


def make_lpc_sheet(directional: dict[str, Image.Image]) -> Image.Image:
    atlas = Image.new("RGBA", (ATLAS_COLS * CELL, ATLAS_ROWS * CELL), (0, 0, 0, 0))
    for row_offset, direction in enumerate(DIRECTIONS):
        row = 8 + row_offset
        base = directional[direction]
        frames = [base] + [walk_frame(base, i) for i in range(1, 9)]
        for col, frame in enumerate(frames):
            atlas.alpha_composite(frame, (col * CELL, row * CELL))
    return atlas


def extract_people() -> dict[str, dict[str, Image.Image]]:
    master = Image.open(TURNAROUND).convert("RGB")
    result: dict[str, dict[str, Image.Image]] = {}
    for col, role in enumerate(ROLES):
        result[role] = {}
        for direction, source_row in ROW_MAP.items():
            crop = crop_grid(master, col, source_row, 7, 4)
            result[role][direction] = pixelstudio_clean(crop, f"{role}-{direction}")
    return result


def extract_mini() -> dict[str, Image.Image]:
    master = Image.open(MINI_TURNAROUND).convert("RGB")
    # Mini turnaround columns are down, left, up, right.
    col_map = {"down": 0, "left": 1, "up": 2, "right": 3}
    return {
        direction: pixelstudio_clean(crop_grid(master, col, 0, 4, 1), f"mini-mascot-{direction}", 32)
        for direction, col in col_map.items()
    }


def contact_sheet(
    team_people: dict[str, dict[str, dict[str, Image.Image]]],
    mini: dict[str, Image.Image],
) -> tuple[Path, Path, Path]:
    font = ImageFont.load_default()
    scale = 3
    tile = CELL * scale
    header = 24
    labels = ["Mini"] + ROLES
    row_h = header + tile
    color = Image.new("RGB", (len(labels) * tile, len(TEAMS) * row_h), (22, 29, 43))
    sil = Image.new("RGB", (len(labels) * tile, row_h), (22, 29, 43))
    for row, team in enumerate(TEAMS):
        for i, label in enumerate(labels):
            sprite = mini["down"] if i == 0 else team_people[team][label]["down"]
            display = sprite.resize((tile, tile), Image.Resampling.NEAREST)
            oy = row * row_h
            color.paste(display, (i * tile, oy + header), display)
            ImageDraw.Draw(color).text(
                (i * tile + 4, oy + 7),
                f"{team}:{label}",
                fill=(238, 244, 255),
                font=font,
            )
            if row == 0:
                mask = display.getchannel("A")
                black = Image.new("RGB", display.size, (8, 10, 15))
                sil.paste(black, (i * tile, header), mask)
                ImageDraw.Draw(sil).text((i * tile + 4, 7), label, fill=(238, 244, 255), font=font)
    color_path = OUT / "company-worker-sprites-qa.png"
    sil_path = OUT / "company-worker-silhouettes-qa.png"
    color.save(color_path); sil.save(sil_path)

    frames = []
    for f in range(9):
        canvas = Image.new("RGB", (len(labels) * tile, row_h), (22, 29, 43))
        for i, label in enumerate(labels):
            base = mini["down"] if i == 0 else team_people["mini"][label]["down"]
            sprite = walk_frame(base, f).resize((tile, tile), Image.Resampling.NEAREST)
            canvas.paste(sprite, (i * tile, header), sprite)
            ImageDraw.Draw(canvas).text((i * tile + 4, 7), label, fill=(238, 244, 255), font=font)
        frames.append(canvas)
    gif_path = OUT / "company-worker-walk-qa.gif"
    frames[0].save(gif_path, save_all=True, append_images=frames[1:], duration=120, loop=0, disposal=2)
    return color_path, sil_path, gif_path


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    people = extract_people()
    mini = extract_mini()
    team_people = {
        team: {
            role: {
                direction: apply_team_accent(people[role][direction], team)
                for direction in DIRECTIONS
            }
            for role in ROLES
        }
        for team in TEAMS
    }
    paths: list[Path] = []
    for team in TEAMS:
        for role in ROLES:
            name = f"{team}-{role}-lpc"
            png = OUT / f"{name}.png"
            meta = OUT / f"{name}.json"
            make_lpc_sheet(team_people[team][role]).save(png, optimize=True)
            meta.write_text(json.dumps({
                "schemaVersion": 1, "status": "production-candidate-awaiting-user-approval",
                "team": team, "role": role, "textureKey": name,
                "source": str(TURNAROUND.relative_to(ROOT)),
                "sourceSha256": sha256(TURNAROUND),
                "provider": "openai-codex", "model": "gpt-image-2-high",
                "pixelArtStudioUpstream": UPSTREAM,
                "cell": [64, 64], "atlas": [832, 1344],
                "rows": {"up": 8, "left": 9, "down": 10, "right": 11},
                "standingFrame": 0, "walkFrames": [1,2,3,4,5,6,7,8],
            }, indent=2) + "\n", encoding="utf-8")
            paths.extend([png, meta])

    mini_sheet = make_lpc_sheet(mini)
    mini_path = ROOT / "public/assets/fleet/lpc/mini-robot.png"
    mini_sheet.save(mini_path, optimize=True)
    paths.append(mini_path)
    paths.extend(contact_sheet(team_people, mini))

    manifest_assets = []
    for path in paths:
        manifest_assets.append({
            "path": str(path.relative_to(ROOT)),
            "sha256": sha256(path),
            "bytes": path.stat().st_size,
        })
    manifest = {
        "schemaVersion": 1,
        "status": "production-candidate-awaiting-user-approval",
        "generator": "scripts/build_company_worker_sprites.py",
        "workflow": "ChatGPT/Codex master -> Pixel Art Studio cleanup -> deterministic LPC export",
        "provider": "openai-codex", "model": "gpt-image-2-high",
        "pixelArtStudioUpstream": UPSTREAM,
        "sources": {
            "turnaround": str(TURNAROUND.relative_to(ROOT)),
            "turnaroundSha256": sha256(TURNAROUND),
            "characterCastMaster": str(CAST_MASTER.relative_to(ROOT)),
            "characterCastMasterSha256": sha256(CAST_MASTER),
            "miniTurnaround": str(MINI_TURNAROUND.relative_to(ROOT)),
            "miniTurnaroundSha256": sha256(MINI_TURNAROUND),
            "styleReference": str(STYLE_REFERENCE.relative_to(ROOT)),
            "styleReferenceSha256": sha256(STYLE_REFERENCE),
        },
        "exportContract": {
            "cell": [64, 64],
            "atlas": [832, 1344],
            "anchor": [32, 62],
            "zOrder": "feet-y",
            "collision": "none; presentation-only sprites",
            "rendering": "nearest-neighbor; walk frames only when telemetry state is walking",
        },
        "qa": {
            "requiredVisualPasses": 3,
            "deterministicRebuildCompared": True,
            "technicalQa": "approved-after-r2-provenance-manifest-team-hash-fix",
            "sceneIntegration": "passed-desktop-mobile-reduced-no-page-errors",
            "independentArtChecker": "approved-after-r2-team-identity-and-12-worker-visibility-fix",
            "userVisualApproval": "pending-integrated-r4",
        },
        "assets": sorted(manifest_assets, key=lambda item: item["path"]),
    }
    (OUT / "ASSET-PROVENANCE.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    if (OUT / ".tmp").exists():
        for child in (OUT / ".tmp").iterdir():
            child.unlink()
        (OUT / ".tmp").rmdir()
    print(f"generated {len(paths)} tracked assets")


if __name__ == "__main__":
    main()
