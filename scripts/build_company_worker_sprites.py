#!/usr/bin/env python3
"""Build twelve unique ChatGPT/PAS worker action atlases deterministically.

ChatGPT/Codex supplies the identity/action masters. The pinned Pixel Art Studio
helpers perform pixel cleanup/palette locking. Runtime atlases expose distinct
idle, computer and four-direction walking states; Phaser chooses a state only
from Board telemetry.
"""
from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public/assets/fleet/company"
SOURCE = ROOT / "assets/fleet-source/chatgpt-art/source"
STYLE_REFERENCE = ROOT / "assets/fleet-source/references/user-approved-ai-office-ops.jpg"
QA_OUT = ROOT / "assets/fleet-source/company-qa"
VENDOR = ROOT / "scripts/vendor/pixel_art_studio"
sys.path.insert(0, str(VENDOR))
from pixelstudio import block_downscale  # type: ignore[import-not-found]  # noqa: E402

CELL = 64
ATLAS_COLS = 13
ATLAS_ROWS = 21
UPSTREAM = "f8c246635c4621a6c2b427833149afdc3dc3c719"
DIRECTION_ROWS = {"up": 8, "left": 9, "down": 10, "right": 11}
SOURCE_ROWS = {"idle": 0, "down": 1, "up": 2, "left": 3, "right": 4, "computer": 5}


@dataclass(frozen=True)
class WorkerSpec:
    id: str
    label: str
    team: str
    role: str
    source: str
    columns: int
    column: int


WORKERS = [
    WorkerSpec("mini", "Mini", "mini", "senior-pm", "mini-team-worker-actions-r1.png", 6, 0),
    WorkerSpec("builder-mini", "Codex Builder", "mini", "developer", "mini-team-worker-actions-r1.png", 6, 1),
    WorkerSpec("reviewer-mini", "Independent Reviewer", "mini", "reviewer", "mini-team-worker-actions-r1.png", 6, 2),
    WorkerSpec("qa-mini", "QA", "mini", "qa", "mini-team-worker-actions-r1.png", 6, 3),
    WorkerSpec("researcher-mini", "Researcher", "mini", "researcher", "mini-team-worker-actions-r1.png", 6, 4),
    WorkerSpec("km-mini", "KM & Kanban Secretary", "mini", "ops", "mini-team-worker-actions-r1.png", 6, 5),
    WorkerSpec("mac-pm", "Mac PM", "mac-studio", "pm", "mac-team-worker-actions-r1.png", 3, 0),
    WorkerSpec("codex-mac", "Codex Mac", "mac-studio", "developer", "mac-team-worker-actions-r1.png", 3, 1),
    WorkerSpec("ollama-mac", "Local AI", "mac-studio", "developer", "mac-team-worker-actions-r1.png", 3, 2),
    WorkerSpec("ice", "Ice PM", "ice", "pm", "ice-team-worker-actions-r1.png", 3, 0),
    WorkerSpec("ice-page-ops", "Page Ops", "ice", "ops", "ice-team-worker-actions-r1.png", 3, 1),
    WorkerSpec("codex-ice", "Codex Ice", "ice", "developer", "ice-team-worker-actions-r1.png", 3, 2),
]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def remove_edge_background(im: Image.Image, tolerance: int = 38, smooth: bool = True) -> Image.Image:
    rgba = im.convert("RGBA")
    px = rgba.load()
    width, height = rgba.size
    corners = [px[0, 0], px[width - 1, 0], px[0, height - 1], px[width - 1, height - 1]]
    bg = tuple(sum(c[i] for c in corners) // 4 for i in range(3))
    seen: set[tuple[int, int]] = set()
    stack = [(x, y) for x in range(width) for y in (0, height - 1)]
    stack += [(x, y) for y in range(height) for x in (0, width - 1)]
    while stack:
        x, y = stack.pop()
        if (x, y) in seen:
            continue
        seen.add((x, y))
        color = px[x, y]
        if max(abs(color[i] - bg[i]) for i in range(3)) > tolerance:
            continue
        px[x, y] = (color[0], color[1], color[2], 0)
        if x: stack.append((x - 1, y))
        if x + 1 < width: stack.append((x + 1, y))
        if y: stack.append((x, y - 1))
        if y + 1 < height: stack.append((x, y + 1))
    alpha = rgba.getchannel("A")
    if smooth:
        alpha = alpha.filter(ImageFilter.MedianFilter(3))
    rgba.putalpha(alpha.point(lambda value: 255 if value >= 96 else 0))
    return rgba


def prune_clipped_edge_components(im: Image.Image) -> Image.Image:
    """Drop fragments cut from a neighboring generated row at a grid edge."""
    out = im.copy()
    alpha = out.getchannel("A")
    width, height = out.size
    pixels = alpha.load()
    seen: set[tuple[int, int]] = set()
    components: list[list[tuple[int, int]]] = []
    for y in range(height):
        for x in range(width):
            if not pixels[x, y] or (x, y) in seen:
                continue
            component: list[tuple[int, int]] = []
            stack = [(x, y)]
            seen.add((x, y))
            while stack:
                cx, cy = stack.pop()
                component.append((cx, cy))
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < width and 0 <= ny < height and pixels[nx, ny] and (nx, ny) not in seen:
                        seen.add((nx, ny)); stack.append((nx, ny))
            components.append(component)
    if not components:
        return out
    largest = max(len(component) for component in components)
    for component in components:
        ys = [point[1] for point in component]
        touches_edge = min(ys) <= 1 or max(ys) >= height - 2
        if touches_edge and len(component) < largest * 0.48:
            for x, y in component:
                out.putpixel((x, y), (0, 0, 0, 0))
    return out


def fit_cell(im: Image.Image) -> Image.Image:
    transparent = Image.new("RGBA", im.size)
    bbox = ImageChops.difference(im, transparent).getbbox()
    if not bbox:
        raise ValueError("empty generated action cell")
    subject = im.crop(bbox)
    scale = min(60 / subject.width, 60 / subject.height)
    size = (max(1, round(subject.width * scale)), max(1, round(subject.height * scale)))
    subject = subject.resize(size, Image.Resampling.LANCZOS)
    # Pixel Art Studio modal block pass removes interpolation noise while
    # preserving the exact 64px export geometry.
    subject = block_downscale(
        subject.resize((subject.width * 2, subject.height * 2), Image.Resampling.NEAREST),
        2,
    ).convert("RGBA")
    rgb = subject.convert("RGB").quantize(colors=96, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
    rgb.putalpha(subject.getchannel("A"))
    subject = rgb
    subject.putalpha(subject.getchannel("A").point(lambda value: 255 if value >= 104 else 0))
    cell = Image.new("RGBA", (CELL, CELL))
    cell.alpha_composite(subject, ((CELL - subject.width) // 2, CELL - subject.height - 2))
    return cell


def grid_boundaries(master: Image.Image, segments: int, axis: str) -> list[int]:
    """Find true generated gutters near nominal grid boundaries."""
    width, height = master.size
    rgb = master.convert("RGB")
    length = width if axis == "x" else height
    cross = height if axis == "x" else width
    occupancy: list[int] = []
    for value in range(length):
        count = 0
        for other in range(cross):
            pixel = rgb.getpixel((value, other) if axis == "x" else (other, value))
            if min(pixel) < 235:
                count += 1
        occupancy.append(count)
    boundaries = [0]
    search = max(24, round(length / segments * 0.36))
    for index in range(1, segments):
        expected = round(index * length / segments)
        start, end = max(1, expected - search), min(length - 1, expected + search)
        boundaries.append(min(range(start, end), key=lambda pos: occupancy[pos]))
    boundaries.append(length)
    return boundaries


def extract_actions(spec: WorkerSpec) -> dict[str, Image.Image]:
    master = Image.open(SOURCE / spec.source).convert("RGBA")
    x_bounds = grid_boundaries(master, spec.columns, "x")
    y_bounds = grid_boundaries(master, 6, "y")
    actions: dict[str, Image.Image] = {}
    for action, row in SOURCE_ROWS.items():
        x0, x1 = x_bounds[spec.column], x_bounds[spec.column + 1]
        y0, y1 = y_bounds[row], y_bounds[row + 1]
        raw = master.crop((x0, y0, x1, y1))
        directional = action in {"up", "left", "down", "right"}
        cleaned = prune_clipped_edge_components(
            remove_edge_background(raw, smooth=not directional),
        )
        actions[action] = fit_cell(cleaned)
    return actions


def walk_frame(base: Image.Image, frame: int) -> Image.Image:
    # Conservative gait: feet shift while torso remains anchored; no idle bounce.
    out = Image.new("RGBA", base.size)
    split = 49
    torso = base.crop((0, 0, CELL, split))
    feet = base.crop((0, split, CELL, CELL))
    phase = (-1, 0, 1, 0, -1, 0, 1, 0, 0)[frame % 9]
    out.alpha_composite(torso, (0, 0))
    out.alpha_composite(feet, (phase, 0))
    return out


def computer_frame(base: Image.Image, frame: int) -> Image.Image:
    # Screen glow changes subtly while the seated body never bobs or slides.
    if frame % 2 == 0:
        return base.copy()
    out = base.copy()
    px = out.load()
    for y in range(5, 35):
        for x in range(2, 62):
            r, g, b, a = px[x, y]
            if a and ((b > r + 20 and b > g) or (g > r + 24 and g > b - 18)):
                px[x, y] = (min(255, r + 10), min(255, g + 14), min(255, b + 18), a)
    return out


def build_atlas(actions: dict[str, Image.Image]) -> Image.Image:
    atlas = Image.new("RGBA", (ATLAS_COLS * CELL, ATLAS_ROWS * CELL))
    for col in range(ATLAS_COLS):
        atlas.alpha_composite(computer_frame(actions["computer"], col), (col * CELL, 0))
        atlas.alpha_composite(actions["idle"], (col * CELL, CELL))
    for direction, row in DIRECTION_ROWS.items():
        source_direction = "right" if direction == "down" else direction
        for frame in range(9):
            atlas.alpha_composite(walk_frame(actions[source_direction], frame), (frame * CELL, row * CELL))
        for frame in range(9, ATLAS_COLS):
            atlas.alpha_composite(actions[source_direction], (frame * CELL, row * CELL))
    return atlas


def build_qa(exports: dict[str, dict[str, Image.Image]]) -> tuple[Path, Path, Path]:
    QA_OUT.mkdir(parents=True, exist_ok=True)
    font = ImageFont.load_default()
    scale = 3
    tile = CELL * scale
    columns = 6
    row_h = tile + 24
    contact = Image.new("RGB", (columns * tile, row_h * 4), (22, 29, 43))
    silhouettes = Image.new("RGB", (columns * tile, row_h * 2), (22, 29, 43))
    ordered = [worker.id for worker in WORKERS]
    for index, worker_id in enumerate(ordered):
        col, group = index % columns, index // columns
        for action_row, action in enumerate(("idle", "computer")):
            y_group = group * 2 + action_row
            display = exports[worker_id][action].resize((tile, tile), Image.Resampling.NEAREST)
            x, y = col * tile, y_group * row_h
            contact.paste(display, (x, y + 24), display)
            ImageDraw.Draw(contact).text((x + 4, y + 7), f"{worker_id}:{action}", fill=(238, 244, 255), font=font)
        idle = exports[worker_id]["idle"].resize((tile, tile), Image.Resampling.NEAREST)
        x, y = col * tile, group * row_h
        mask = idle.getchannel("A")
        silhouettes.paste(Image.new("RGB", idle.size, (8, 10, 15)), (x, y + 24), mask)
        ImageDraw.Draw(silhouettes).text((x + 4, y + 7), worker_id, fill=(238, 244, 255), font=font)
    contact_path = QA_OUT / "company-worker-actions-qa.png"
    silhouette_path = QA_OUT / "company-worker-silhouettes-qa.png"
    contact.save(contact_path)
    silhouettes.save(silhouette_path)

    gif_frames = []
    # Export one intentional A-B-C-B ping-pong cycle. Ending on B avoids
    # Pillow coalescing a terminal A with the loop's first A into a 240 ms hold.
    for frame in range(4):
        canvas = Image.new("RGB", (columns * tile, row_h * 2), (22, 29, 43))
        for index, worker_id in enumerate(ordered):
            col, row = index % columns, index // columns
            sprite = walk_frame(exports[worker_id]["right"], frame).resize((tile, tile), Image.Resampling.NEAREST)
            x, y = col * tile, row * row_h
            canvas.paste(sprite, (x, y + 24), sprite)
            ImageDraw.Draw(canvas).text((x + 4, y + 7), worker_id, fill=(238, 244, 255), font=font)
        gif_frames.append(canvas)
    gif_path = QA_OUT / "company-worker-walk-qa.gif"
    gif_frames[0].save(gif_path, save_all=True, append_images=gif_frames[1:], duration=120, loop=0)
    return contact_path, silhouette_path, gif_path


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    # Remove superseded role/team exports; runtime now maps stable worker IDs.
    for path in OUT.glob("*-lpc.*"):
        path.unlink()
    old_contact = OUT / "company-worker-sprites-qa.png"
    if old_contact.exists():
        old_contact.unlink()

    extracted: dict[str, dict[str, Image.Image]] = {}
    paths: list[Path] = []
    for spec in WORKERS:
        actions = extract_actions(spec)
        extracted[spec.id] = actions
        key = f"worker-{spec.id}-lpc"
        png = OUT / f"{key}.png"
        meta = OUT / f"{key}.json"
        build_atlas(actions).save(png, optimize=True)
        meta.write_text(json.dumps({
            "schemaVersion": 1,
            "status": "production-candidate-awaiting-user-approval",
            "workerId": spec.id,
            "label": spec.label,
            "team": spec.team,
            "role": spec.role,
            "textureKey": key,
            "source": str((SOURCE / spec.source).relative_to(ROOT)),
            "sourceColumn": spec.column,
            "sourceGrid": [spec.columns, 6],
            "cell": [64, 64],
            "atlas": [832, 1344],
            "actionRows": {"computer": 0, "idle": 1, **DIRECTION_ROWS},
            "truthContract": "computer only with task; walk only walking telemetry; idle/offline use identity pose",
        }, indent=2) + "\n")
        paths.extend([png, meta])
    paths.extend(build_qa(extracted))

    assets = [{"path": str(path.relative_to(ROOT)), "sha256": sha256(path)} for path in paths]
    sources = sorted({spec.source for spec in WORKERS})
    manifest = {
        "schemaVersion": 1,
        "status": "production-candidate-awaiting-user-approval",
        "workflow": "ChatGPT/Codex identity/action masters -> pinned Pixel Art Studio cleanup -> deterministic worker atlas",
        "generator": "scripts/build_company_worker_sprites.py",
        "pixelArtStudioUpstream": UPSTREAM,
        "sources": {
            "actionSheets": [
                {"path": str((SOURCE / source).relative_to(ROOT)), "sha256": sha256(SOURCE / source)}
                for source in sources
            ],
            "styleReference": str(STYLE_REFERENCE.relative_to(ROOT)),
            "styleReferenceSha256": sha256(STYLE_REFERENCE),
        },
        "exportContract": {
            "cell": [64, 64],
            "atlas": [832, 1344],
            "anchor": [32, 62],
            "zOrder": "feet-y",
            "collision": "none; presentation layer",
            "rendering": "nearest-neighbor; rows 0 computer, 1 unique idle, 8-11 walk",
        },
        "workerCount": len(WORKERS),
        "workerIds": [spec.id for spec in WORKERS],
        "qa": {
            "deterministicRebuildCompared": False,
            "technicalQa": "pending",
            "independentArtChecker": "pending",
            "userVisualApproval": "pending-worker-action-r1",
        },
        "assets": sorted(assets, key=lambda item: item["path"]),
    }
    (OUT / "ASSET-PROVENANCE.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"generated {len(paths)} assets for {len(WORKERS)} unique workers")


if __name__ == "__main__":
    main()
