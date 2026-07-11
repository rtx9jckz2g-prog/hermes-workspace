#!/usr/bin/env python3
"""Build deterministic Company AI Board PM sprites with Pixel Art Studio.

The artwork is original and uses only the MIT-licensed drawing/layout tools vendored
under scripts/vendor/pixel_art_studio. No upstream example artwork or LPC image asset
is copied into these outputs.
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "scripts" / "vendor" / "pixel_art_studio"
sys.path.insert(0, str(VENDOR))

from lpc import ACTIONS, DIRS, LPCSheet  # noqa: E402
from pixelstudio import Sprite  # noqa: E402

OUTPUT = ROOT / "public" / "assets" / "fleet" / "company"

TEAM_STYLES = {
    "mini": {
        "skin": "#e8c9a0",
        "hair": "#183342",
        "shadow": "#101f2b",
        "coat": "#e8e2c8",
        "coat_dark": "#829c9b",
        "accent": "#49d2de",
        "badge": "#ffd66b",
    },
    "mac-studio": {
        "skin": "#d8ae85",
        "hair": "#26342f",
        "shadow": "#14221e",
        "coat": "#407b62",
        "coat_dark": "#28503f",
        "accent": "#60d192",
        "badge": "#b9f6d2",
    },
    "ice": {
        "skin": "#e2bd9b",
        "hair": "#31284a",
        "shadow": "#1c1730",
        "coat": "#73569d",
        "coat_dark": "#4b376e",
        "accent": "#b48def",
        "badge": "#e5d3ff",
    },
}


def draw_pm(team: str, direction: str, frame: int) -> Image.Image:
    style = TEAM_STYLES[team]
    palette = list(style.values()) + ["#f7f2dc", "#334155", "#101318"]
    sprite = Sprite(32, 48, palette=palette)

    walk = (0, 1, 1, 0, -1, -1, 0, 1, 0)[frame]
    bob = -1 if frame in (2, 5) else 0
    left_leg = walk if direction in ("left", "right", "down") else -walk
    right_leg = -left_leg

    # Legs and shoes: separate clusters make the walk readable at 1x.
    sprite.rect(11 + left_leg, 35 + bob, 14 + left_leg, 43, style["shadow"])
    sprite.rect(18 + right_leg, 35 + bob, 21 + right_leg, 43, style["shadow"])
    sprite.rect(10 + left_leg, 43, 14 + left_leg, 45, "#101318")
    sprite.rect(18 + right_leg, 43, 22 + right_leg, 45, "#101318")

    # Torso, coat and team stripe.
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

    # Head silhouette, stepped hair, ears and neck.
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
        sprite.rect(9, 12 + bob, 10, 17 + bob, style["accent"])
    elif direction == "left":
        sprite.px(11, 14 + bob, "#101318")
        sprite.rect(9, 12 + bob, 10, 17 + bob, style["accent"])
        sprite.line(9, 17 + bob, 11, 19 + bob, style["accent"])
    elif direction == "right":
        sprite.px(21, 14 + bob, "#101318")
        sprite.rect(22, 12 + bob, 23, 17 + bob, style["accent"])
        sprite.line(23, 17 + bob, 21, 19 + bob, style["accent"])
    else:
        sprite.px(13, 14 + bob, "#101318")
        sprite.px(19, 14 + bob, "#101318")
        sprite.rect(9, 12 + bob, 10, 17 + bob, style["accent"])
        sprite.line(10, 17 + bob, 12, 19 + bob, style["accent"])

    # Team-specific PM tool is attached to the leading hand, not floating.
    marker_x = 24 if direction != "left" else 5
    if team == "mini":
        sprite.rect(marker_x, 27 + bob, marker_x + 3, 34 + bob, style["badge"])
        sprite.rect(marker_x + 1, 28 + bob, marker_x + 2, 32 + bob, "#334155")
        sprite.px(marker_x + 1, 26 + bob, style["badge"])
    elif team == "mac-studio":
        sprite.rect(marker_x, 28 + bob, marker_x + 3, 34 + bob, style["badge"])
        sprite.rect(marker_x + 1, 29 + bob, marker_x + 2, 32 + bob, "#334155")
        sprite.px(marker_x + 1, 33 + bob, style["accent"])
        sprite.px(marker_x + 2, 33 + bob, style["accent"])
    else:
        sprite.rect(marker_x + 1, 28 + bob, marker_x + 3, 34 + bob, style["badge"])
        sprite.rect(marker_x + 2, 29 + bob, marker_x + 2, 32 + bob, "#334155")
        sprite.px(marker_x + 2, 33 + bob, style["accent"])

    return sprite.composite(1)


def build_sheet(team: str) -> tuple[Path, LPCSheet]:
    sheet = LPCSheet()
    for direction in DIRS:
        for frame in range(ACTIONS["walk"]["frames"]):
            sheet.place("walk", direction, frame, draw_pm(team, direction, frame))
    path = OUTPUT / f"{team}-pm-lpc.png"
    sheet.save(path)
    sheet.gif(OUTPUT / f"{team}-pm-walk-down.gif", "walk", "down", scale=3)
    return path, sheet


def build_qa(sheets: dict[str, LPCSheet]) -> Path:
    scale = 3
    cell = 64 * scale
    margin = 18
    label_h = 26
    canvas = Image.new(
        "RGBA",
        (margin * 2 + cell * 3, margin * 2 + (cell + label_h) * 4),
        (15, 24, 30, 255),
    )
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()
    for column, team in enumerate(TEAM_STYLES):
        draw.text(
            (margin + column * cell + 8, 4),
            team.upper(),
            fill=TEAM_STYLES[team]["accent"],
            font=font,
        )
        for row, direction in enumerate(DIRS):
            frame = sheets[team].cell("walk", direction, 4)
            frame = frame.resize((cell, cell), Image.Resampling.NEAREST)
            x = margin + column * cell
            y = margin + row * (cell + label_h)
            canvas.alpha_composite(frame, (x, y))
            draw.text((x + 6, y + cell + 4), direction, fill="#cbd8d2", font=font)
    path = OUTPUT / "company-pm-sprites-qa.png"
    canvas.save(path)
    return path


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    sheets: dict[str, LPCSheet] = {}
    for team in TEAM_STYLES:
        _, sheets[team] = build_sheet(team)
    qa = build_qa(sheets)
    print(f"qa -> {qa}")


if __name__ == "__main__":
    main()
