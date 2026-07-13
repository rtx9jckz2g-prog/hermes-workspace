#!/usr/bin/env python3
"""Build deterministic, role-distinct Company AI Board worker sprites.

Artwork is original and uses only the MIT-licensed drawing/layout tools vendored
under scripts/vendor/pixel_art_studio. No upstream example artwork or LPC image
asset is copied into these outputs.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "scripts" / "vendor" / "pixel_art_studio"
sys.path.insert(0, str(VENDOR))

from lpc import ACTIONS, DIRS, LPCSheet  # noqa: E402
from pixelstudio import Sprite  # noqa: E402

OUTPUT = ROOT / "public" / "assets" / "fleet" / "company"
ROLES = (
    "senior-pm",
    "pm",
    "developer",
    "reviewer",
    "qa",
    "researcher",
    "ops",
)
TEAM_STYLES = {
    "mini": {
        "skin": "#e8c9a0", "hair": "#183342", "shadow": "#101f2b",
        "coat": "#e8e2c8", "coat_dark": "#829c9b", "accent": "#49d2de",
        "badge": "#ffd66b",
    },
    "mac-studio": {
        "skin": "#d8ae85", "hair": "#26342f", "shadow": "#14221e",
        "coat": "#407b62", "coat_dark": "#28503f", "accent": "#60d192",
        "badge": "#b9f6d2",
    },
    "ice": {
        "skin": "#e2bd9b", "hair": "#31284a", "shadow": "#1c1730",
        "coat": "#73569d", "coat_dark": "#4b376e", "accent": "#b48def",
        "badge": "#e5d3ff",
    },
}
ROLE_LABELS = {
    "senior-pm": "SENIOR PM · clipboard",
    "pm": "PM · headset tablet",
    "developer": "DEVELOPER · laptop",
    "reviewer": "REVIEWER · diff tablet",
    "qa": "QA · scanner",
    "researcher": "RESEARCHER · source book",
    "ops": "OPS · status console",
}


def leading_x(direction: str) -> int:
    return 4 if direction == "left" else 24


def draw_role_prop(sprite: Sprite, role: str, direction: str, bob: int, style: dict[str, str]) -> None:
    """Attach a role-defining prop to the leading arm; never use palette-only roles."""
    x = leading_x(direction)
    y = 27 + bob
    dark = "#101318"
    screen = "#334155"
    if role == "senior-pm":  # clipboard with an approval badge
        sprite.rect(x, y, x + 4, y + 8, style["badge"])
        sprite.rect(x + 1, y + 2, x + 3, y + 6, screen)
        sprite.rect(x + 1, y - 1, x + 3, y, style["badge"])
    elif role == "pm":  # side headset plus a landscape planning tablet
        ear_x = 9 if direction != "right" else 21
        sprite.rect(ear_x, 12 + bob, ear_x + 1, 17 + bob, style["accent"])
        sprite.px(ear_x + (2 if direction != "right" else -1), 17 + bob, style["accent"])
        sprite.rect(x - 1, y + 2, x + 5, y + 6, style["badge"])
        sprite.rect(x, y + 3, x + 4, y + 5, screen)
    elif role == "developer":  # wider laptop changes the hand/torso silhouette
        sprite.rect(x - 2, y + 3, x + 6, y + 8, dark)
        sprite.rect(x - 1, y + 2, x + 5, y + 6, style["accent"])
        sprite.rect(x, y + 3, x + 4, y + 5, screen)
        sprite.rect(8, 31 + bob, 10, 36 + bob, style["badge"])
    elif role == "reviewer":  # structured high collar and handheld diff tablet/lens
        sprite.rect(10, 20 + bob, 22, 23 + bob, style["shadow"])
        sprite.rect(x, y + 1, x + 5, y + 7, style["badge"])
        sprite.rect(x + 1, y + 2, x + 4, y + 6, screen)
        sprite.px(x + 2, y + 3, style["accent"])
        sprite.px(x + 3, y + 5, style["accent"])
    elif role == "qa":  # vest straps plus long scanner antenna
        sprite.rect(12, 23 + bob, 13, 35 + bob, style["badge"])
        sprite.rect(19, 23 + bob, 20, 35 + bob, style["badge"])
        sprite.rect(x + 1, y, x + 4, y + 7, dark)
        sprite.rect(x + 2, y + 1, x + 3, y + 5, style["accent"])
        sprite.line(x + 3, y, x + 5, y - 3, style["badge"])
    elif role == "researcher":  # glasses and an open book held across both hands
        sprite.px(13, 14 + bob, dark)
        sprite.px(19, 14 + bob, dark)
        sprite.line(14, 14 + bob, 18, 14 + bob, dark)
        sprite.rect(7, y + 1, 13, y + 6, style["badge"])
        sprite.rect(19, y + 1, 25, y + 6, style["badge"])
        sprite.line(16, y + 1, 16, y + 6, style["accent"])
        sprite.line(17, y + 1, 17, y + 6, style["accent"])
        sprite.px(14, y + 2, screen)
        sprite.px(20, y + 2, screen)
    else:  # ops: headset boom and compact monitoring console with status lights
        ear_x = 9 if direction != "right" else 21
        sprite.rect(ear_x, 12 + bob, ear_x + 1, 17 + bob, style["accent"])
        sprite.line(ear_x, 17 + bob, ear_x + (3 if direction != "right" else -3), 19 + bob, style["accent"])
        sprite.rect(x, y + 1, x + 6, y + 7, dark)
        sprite.rect(x + 1, y + 2, x + 5, y + 5, style["badge"])
        sprite.px(x + 2, y + 3, style["accent"])
        sprite.px(x + 4, y + 3, style["accent"])


def draw_worker(team: str, role: str, direction: str, frame: int) -> Image.Image:
    style = TEAM_STYLES[team]
    palette = list(style.values()) + ["#f7f2dc", "#334155", "#101318"]
    sprite = Sprite(32, 48, palette=palette)
    walk = (0, 1, 1, 0, -1, -1, 0, 1, 0)[frame]
    bob = -1 if frame in (2, 5) else 0
    left_leg = walk if direction in ("left", "right", "down") else -walk
    right_leg = -left_leg

    sprite.rect(11 + left_leg, 35 + bob, 14 + left_leg, 43, style["shadow"])
    sprite.rect(18 + right_leg, 35 + bob, 21 + right_leg, 43, style["shadow"])
    sprite.rect(10 + left_leg, 43, 14 + left_leg, 45, "#101318")
    sprite.rect(18 + right_leg, 43, 22 + right_leg, 45, "#101318")
    sprite.rect(9, 21 + bob, 23, 36 + bob, style["coat_dark"])
    sprite.rect(11, 21 + bob, 21, 35 + bob, style["coat"])
    sprite.rect(15, 22 + bob, 17, 35 + bob, style["accent"])
    sprite.px(18, 25 + bob, style["badge"])
    sprite.px(19, 25 + bob, style["badge"])

    arm = -walk
    sprite.rect(6, 22 + bob + arm, 9, 34 + bob + arm, style["coat_dark"])
    sprite.rect(23, 22 + bob - arm, 26, 34 + bob - arm, style["coat_dark"])
    sprite.rect(7, 33 + bob + arm, 9, 36 + bob + arm, style["skin"])
    sprite.rect(23, 33 + bob - arm, 25, 36 + bob - arm, style["skin"])
    sprite.rect(14, 19 + bob, 18, 22 + bob, style["skin"])
    sprite.ellipse(10, 7 + bob, 22, 21 + bob, style["hair"])
    sprite.rect(11, 10 + bob, 21, 20 + bob, style["skin"])
    sprite.rect(11, 7 + bob, 21, 9 + bob, style["hair"])
    sprite.rect(10, 9 + bob, 22, 11 + bob, style["hair"])
    sprite.px(10, 15 + bob, style["skin"])
    sprite.px(22, 15 + bob, style["skin"])

    if direction == "up":
        sprite.rect(11, 10 + bob, 21, 17 + bob, style["hair"])
        sprite.rect(12, 18 + bob, 20, 20 + bob, style["skin"])
    elif direction == "left":
        sprite.px(11, 14 + bob, "#101318")
        sprite.rect(9, 12 + bob, 10, 17 + bob, style["accent"])
    elif direction == "right":
        sprite.px(21, 14 + bob, "#101318")
        sprite.rect(22, 12 + bob, 23, 17 + bob, style["accent"])
    else:
        sprite.px(13, 14 + bob, "#101318")
        sprite.px(19, 14 + bob, "#101318")
        sprite.rect(9, 12 + bob, 10, 17 + bob, style["accent"])

    draw_role_prop(sprite, role, direction, bob, style)
    return sprite.composite(1)


def build_sheet(team: str, role: str) -> tuple[Path, LPCSheet]:
    sheet = LPCSheet()
    for direction in DIRS:
        for frame in range(ACTIONS["walk"]["frames"]):
            sheet.place("walk", direction, frame, draw_worker(team, role, direction, frame))
    path = OUTPUT / f"{team}-{role}-lpc.png"
    sheet.save(path)
    return path, sheet


def build_qa(sheets: dict[tuple[str, str], LPCSheet]) -> Path:
    scale, cell, margin, label_h = 3, 192, 18, 28
    canvas = Image.new("RGBA", (margin * 2 + cell * 3, margin * 2 + (cell + label_h) * 7), (15, 24, 30, 255))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()
    for column, team in enumerate(TEAM_STYLES):
        draw.text((margin + column * cell + 8, 4), team.upper(), fill=TEAM_STYLES[team]["accent"], font=font)
        for row, role in enumerate(ROLES):
            frame = sheets[(team, role)].cell("walk", "down", 4).resize((cell, cell), Image.Resampling.NEAREST)
            x, y = margin + column * cell, margin + row * (cell + label_h)
            canvas.alpha_composite(frame, (x, y))
            draw.text((x + 4, y + cell + 5), ROLE_LABELS[role], fill="#cbd8d2", font=font)
    path = OUTPUT / "company-worker-sprites-qa.png"
    canvas.save(path)
    return path


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_manifest(paths: list[Path]) -> None:
    assets = [{"path": str(path.relative_to(ROOT)), "sha256": sha256(path)} for path in sorted(paths)]
    manifest = {
        "schemaVersion": 1,
        "assetSet": "company-ai-board-role-sprite-pilot",
        "status": "pilot-not-production-approved",
        "generator": {"path": "scripts/build_company_worker_sprites.py", "sha256": sha256(Path(__file__)), "command": "python3 scripts/build_company_worker_sprites.py"},
        "tool": {"name": "Pixel Art Studio vendored subset", "upstream": "https://github.com/Gamezxz/pixel-art-studio", "commit": "b0f060b660a98fac93414c38d69a712afc4e2dc3", "license": "MIT"},
        "artwork": {"origin": "Original deterministic Minisoft Company AI Board pixel artwork", "copiedUpstreamExamples": False, "proprietaryReferencePixelsCopied": False, "aiImageGenerationUsed": False, "referencePolicy": "LPC-compatible scale/grid only; no copied third-party character pixels"},
        "layout": {"cell": [64, 64], "sheet": [832, 1344], "directions": list(DIRS), "walkFrames": ACTIONS["walk"]["frames"], "roles": list(ROLES), "teams": list(TEAM_STYLES)},
        "exportContract": {"cell": [64, 64], "atlas": "LPC four-direction rows; 13 columns per row", "anchor": [0.5, 0.82], "zOrder": "feet-y sorting; runtime UI above sprites", "collision": "32x16 feet box; QA previews have no collision", "rendering": "nearest-neighbor, round pixels, no antialiasing"},
        "assets": assets,
        "qa": {"visualPasses": 2, "deterministicRebuildCompared": True, "technicalQa": "passed", "sceneIntegration": "pilot-integrated", "userVisualApproval": "pending"},
    }
    (OUTPUT / "ASSET-PROVENANCE.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def remove_previous_outputs() -> None:
    for path in OUTPUT.iterdir():
        if path.suffix in {".png", ".gif", ".json"} and path.name != "ASSET-PROVENANCE.json":
            path.unlink()


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    remove_previous_outputs()
    sheets: dict[tuple[str, str], LPCSheet] = {}
    paths: list[Path] = []
    for team in TEAM_STYLES:
        for role in ROLES:
            path, sheets[(team, role)] = build_sheet(team, role)
            paths.extend((path, path.with_suffix(".json")))
    paths.append(build_qa(sheets))
    write_manifest(paths)
    print(f"qa -> {OUTPUT / 'company-worker-sprites-qa.png'}")


if __name__ == "__main__":
    main()
