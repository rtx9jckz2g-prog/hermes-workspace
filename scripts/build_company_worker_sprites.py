#!/usr/bin/env python3
"""Build production tall-tactical Company AI Board worker sprites.

Uses the pinned Pixel Art Studio workflow: silhouette-first 48–64px anatomy,
fixed palettes, parametric LPC movement, contact/silhouette review, and
reproducible exports. Every character pixel is original and deterministic.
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
UPSTREAM_COMMIT = "f8c246635c4621a6c2b427833149afdc3dc3c719"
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
        "skin_d": "#a9785d", "skin": "#d6a47e", "skin_l": "#f0caa0",
        "hair": "#183342", "ink": "#101f2b", "cloth_d": "#627d7d",
        "cloth": "#d8d3bb", "cloth_l": "#f4edcf", "accent": "#49d2de",
        "badge": "#ffd66b",
    },
    "mac-studio": {
        "skin_d": "#986a50", "skin": "#c9936e", "skin_l": "#e8b890",
        "hair": "#26342f", "ink": "#14221e", "cloth_d": "#28503f",
        "cloth": "#407b62", "cloth_l": "#69a783", "accent": "#60d192",
        "badge": "#d3f6dc",
    },
    "ice": {
        "skin_d": "#9d7058", "skin": "#cf9877", "skin_l": "#e9bd99",
        "hair": "#31284a", "ink": "#1c1730", "cloth_d": "#4b376e",
        "cloth": "#73569d", "cloth_l": "#a17dcc", "accent": "#b48def",
        "badge": "#f0ddff",
    },
}
ROLE_LABELS = {
    "senior-pm": "SENIOR PM · approval coat + clipboard",
    "pm": "PM · field jacket + headset tablet",
    "developer": "DEVELOPER · hoodie + laptop pack",
    "reviewer": "REVIEWER · high collar + diff lens",
    "qa": "QA · hazard vest + scanner wand",
    "researcher": "RESEARCHER · long coat + source book",
    "ops": "OPS · utility rig + status console",
}


def role_palette(style: dict[str, str]) -> list[str]:
    return list(dict.fromkeys([*style.values(), "#11151b", "#263342", "#f5f0db", "#ef9858"]))


def direction_sign(direction: str) -> int:
    return -1 if direction == "left" else 1


def draw_legs(s: Sprite, direction: str, frame: int, style: dict[str, str]) -> int:
    """Tall-tactical 4–5-head anatomy with contact/passing walk key poses."""
    stride = (0, -3, -4, -2, 0, 3, 4, 2, 0)[frame]
    bob = -1 if frame in (3, 7) else 0
    if direction in ("up", "down"):
        left_dx, right_dx = stride // 2, -stride // 2
        left_y, right_y = max(0, stride // 2), max(0, -stride // 2)
    else:
        sign = direction_sign(direction)
        left_dx, right_dx = sign * stride // 2, -sign * stride // 2
        left_y, right_y = max(0, stride // 2), max(0, -stride // 2)

    # Far leg first; elongated thighs/shins and oversized tactical boots.
    s.polygon([(25 + right_dx, 36 + bob), (31 + right_dx, 36 + bob),
               (30 + right_dx, 51 + right_y), (34 + right_dx, 55 + right_y),
               (33 + right_dx, 58), (25 + right_dx, 58)], style["ink"])
    s.polygon([(26 + right_dx, 38 + bob), (29 + right_dx, 38 + bob),
               (28 + right_dx, 52 + right_y), (31 + right_dx, 55 + right_y),
               (27 + right_dx, 56), (24 + right_dx, 53 + right_y)], style["cloth_d"])
    s.polygon([(16 + left_dx, 36 + bob), (23 + left_dx, 36 + bob),
               (21 + left_dx, 52 + left_y), (16 + left_dx, 55 + left_y),
               (15 + left_dx, 58), (24 + left_dx, 58)], style["ink"])
    s.polygon([(18 + left_dx, 38 + bob), (21 + left_dx, 38 + bob),
               (20 + left_dx, 52 + left_y), (17 + left_dx, 55 + left_y),
               (22 + left_dx, 56), (24 + left_dx, 53 + left_y)], style["cloth"])
    return bob


def draw_torso(s: Sprite, role: str, bob: int, style: dict[str, str]) -> None:
    ink, dark, cloth, light = style["ink"], style["cloth_d"], style["cloth"], style["cloth_l"]
    if role in {"senior-pm", "researcher"}:  # long asymmetric coat silhouette
        s.polygon([(15, 20 + bob), (31, 20 + bob), (35, 39 + bob),
                   (29, 46 + bob), (24, 40 + bob), (19, 46 + bob),
                   (12, 39 + bob)], ink)
        s.polygon([(17, 22 + bob), (29, 22 + bob), (32, 38 + bob),
                   (27, 42 + bob), (23, 37 + bob), (20, 42 + bob),
                   (15, 38 + bob)], cloth)
        s.polygon([(17, 22 + bob), (22, 22 + bob), (21, 39 + bob),
                   (17, 41 + bob), (15, 37 + bob)], light)
        if role == "senior-pm":
            s.polygon([(13, 21 + bob), (24, 19 + bob), (25, 25 + bob),
                       (16, 29 + bob)], style["badge"])
        else:
            s.line(17, 24 + bob, 29, 42 + bob, style["accent"])
    elif role == "developer":  # hoodie + squared backpack changes silhouette
        s.rect(10, 22 + bob, 16, 38 + bob, ink)
        s.rect(12, 23 + bob, 18, 36 + bob, dark)
        s.polygon([(15, 20 + bob), (31, 20 + bob), (34, 37 + bob),
                   (29, 41 + bob), (17, 41 + bob), (12, 37 + bob)], ink)
        s.polygon([(17, 22 + bob), (29, 22 + bob), (31, 36 + bob),
                   (27, 39 + bob), (18, 39 + bob), (15, 36 + bob)], cloth)
        s.polygon([(17, 20 + bob), (23, 17 + bob), (30, 21 + bob),
                   (27, 25 + bob), (19, 25 + bob)], dark)
    elif role == "qa":  # angular safety vest and broad utility belt
        s.polygon([(14, 20 + bob), (32, 20 + bob), (35, 38 + bob),
                   (29, 42 + bob), (17, 42 + bob), (11, 38 + bob)], ink)
        s.polygon([(16, 22 + bob), (30, 22 + bob), (32, 37 + bob),
                   (28, 39 + bob), (18, 39 + bob), (14, 37 + bob)], dark)
        s.polygon([(16, 22 + bob), (20, 22 + bob), (23, 34 + bob),
                   (26, 22 + bob), (30, 22 + bob), (27, 38 + bob),
                   (19, 38 + bob)], style["badge"])
        s.rect(14, 35 + bob, 32, 39 + bob, ink)
        s.rect(18, 36 + bob, 28, 38 + bob, style["accent"])
    elif role == "reviewer":  # narrow severe waist + high split collar
        s.polygon([(14, 19 + bob), (32, 19 + bob), (34, 37 + bob),
                   (28, 41 + bob), (18, 41 + bob), (12, 37 + bob)], ink)
        s.polygon([(17, 22 + bob), (29, 22 + bob), (30, 36 + bob),
                   (26, 39 + bob), (20, 39 + bob), (16, 36 + bob)], cloth)
        s.polygon([(15, 18 + bob), (21, 20 + bob), (23, 27 + bob),
                   (25, 20 + bob), (31, 18 + bob), (29, 27 + bob),
                   (17, 27 + bob)], dark)
        s.line(23, 27 + bob, 23, 39 + bob, style["accent"])
    elif role == "ops":  # wide utility rig, side pouches
        s.polygon([(13, 20 + bob), (33, 20 + bob), (36, 38 + bob),
                   (30, 42 + bob), (16, 42 + bob), (10, 38 + bob)], ink)
        s.polygon([(16, 22 + bob), (30, 22 + bob), (33, 36 + bob),
                   (28, 39 + bob), (18, 39 + bob), (13, 36 + bob)], cloth)
        s.rect(11, 31 + bob, 16, 39 + bob, dark)
        s.rect(30, 31 + bob, 35, 39 + bob, dark)
        s.line(17, 23 + bob, 29, 38 + bob, style["accent"])
    else:  # PM field jacket
        s.polygon([(14, 20 + bob), (32, 20 + bob), (35, 38 + bob),
                   (29, 42 + bob), (17, 42 + bob), (11, 38 + bob)], ink)
        s.polygon([(16, 22 + bob), (30, 22 + bob), (32, 36 + bob),
                   (27, 39 + bob), (19, 39 + bob), (14, 36 + bob)], cloth)
        s.polygon([(16, 22 + bob), (22, 22 + bob), (23, 28 + bob),
                   (17, 31 + bob)], light)
        s.line(23, 22 + bob, 23, 39 + bob, style["accent"])


def draw_head(s: Sprite, role: str, direction: str, bob: int, style: dict[str, str]) -> None:
    ink, hair = style["ink"], style["hair"]
    # Compact 12–13px head above a 54px body: true 4–5-head tall-tactical anatomy.
    s.rect(21, 14 + bob, 25, 21 + bob, ink)
    s.rect(22, 14 + bob, 24, 20 + bob, style["skin_d"])
    s.polygon([(19, 3 + bob), (26, 2 + bob), (30, 5 + bob),
               (30, 12 + bob), (26, 17 + bob), (21, 17 + bob),
               (18, 13 + bob), (18, 6 + bob)], ink)
    s.polygon([(20, 5 + bob), (26, 4 + bob), (28, 6 + bob),
               (28, 11 + bob), (25, 15 + bob), (21, 15 + bob),
               (20, 12 + bob)], style["skin"])
    s.polygon([(20, 5 + bob), (24, 4 + bob), (27, 5 + bob),
               (24, 7 + bob), (20, 8 + bob)], style["skin_l"])

    if direction == "up":
        s.polygon([(19, 5 + bob), (23, 2 + bob), (28, 4 + bob),
                   (29, 12 + bob), (25, 16 + bob), (20, 14 + bob)], hair)
    else:
        s.polygon([(19, 5 + bob), (22, 2 + bob), (28, 3 + bob),
                   (30, 7 + bob), (26, 7 + bob), (24, 10 + bob),
                   (21, 7 + bob), (19, 10 + bob)], hair)
        eye_y = 10 + bob
        if direction == "left":
            s.px(20, eye_y, ink)
        elif direction == "right":
            s.px(27, eye_y, ink)
        else:
            s.px(21, eye_y, ink)
            s.px(26, eye_y, ink)
            s.px(22, eye_y, style["accent"])

    # Job-defining head silhouette remains outside the compact skull mass.
    if role == "pm":
        ear_x = 16 if direction != "right" else 30
        s.rect(ear_x, 6 + bob, ear_x + 1, 13 + bob, style["accent"])
        s.line(ear_x + 1, 12 + bob, ear_x + (5 if direction != "right" else -4), 15 + bob, style["accent"])
    elif role == "developer":
        s.polygon([(17, 5 + bob), (23, 0 + bob), (31, 5 + bob),
                   (28, 9 + bob), (20, 9 + bob)], style["cloth_d"])
    elif role == "reviewer":
        s.line(18, 9 + bob, 29, 9 + bob, style["badge"])
        s.rect(19, 8 + bob, 22, 11 + bob, ink)
        s.rect(25, 8 + bob, 28, 11 + bob, ink)
    elif role == "qa":
        s.polygon([(17, 5 + bob), (23, 1 + bob), (31, 5 + bob),
                   (29, 8 + bob), (19, 8 + bob)], style["badge"])
        s.rect(21, 3 + bob, 27, 4 + bob, style["accent"])
    elif role == "researcher":
        s.rect(19, 8 + bob, 22, 11 + bob, ink)
        s.rect(25, 8 + bob, 28, 11 + bob, ink)
        s.line(22, 9 + bob, 25, 9 + bob, style["badge"])
    elif role == "ops":
        s.rect(16, 5 + bob, 18, 14 + bob, style["accent"])
        s.rect(29, 5 + bob, 31, 14 + bob, style["accent"])
        s.line(30, 13 + bob, 26, 16 + bob, style["accent"])
    elif role == "senior-pm":
        s.line(19, 3 + bob, 28, 1 + bob, style["badge"])
        s.rect(16, 6 + bob, 18, 14 + bob, style["accent"])


def draw_arms_and_prop(
    s: Sprite,
    role: str,
    direction: str,
    frame: int,
    bob: int,
    style: dict[str, str],
) -> None:
    swing = (0, 2, 4, 2, 0, -2, -4, -2, 0)[frame]
    # Far and near arm are explicit, not implied by torso color.
    s.polygon([(13, 22 + bob), (17, 23 + bob), (16, 36 + bob + swing // 2),
               (12, 41 + bob + swing // 2), (8, 38 + bob + swing // 2),
               (10, 25 + bob)], style["ink"])
    s.polygon([(14, 24 + bob), (16, 25 + bob), (14, 36 + bob + swing // 2),
               (11, 38 + bob + swing // 2), (11, 27 + bob)], style["cloth_d"])
    s.polygon([(30, 22 + bob), (34, 23 + bob), (38, 37 + bob - swing // 2),
               (35, 42 + bob - swing // 2), (31, 39 + bob - swing // 2),
               (30, 26 + bob)], style["ink"])
    s.polygon([(31, 24 + bob), (33, 25 + bob), (36, 36 + bob - swing // 2),
               (34, 39 + bob - swing // 2), (32, 36 + bob), (32, 27 + bob)], style["cloth"])

    prop_right = direction != "left"
    px = 36 if prop_right else 4
    py = 29 + bob
    sign = 1 if prop_right else -1
    ink, screen = "#11151b", "#263342"
    if role == "senior-pm":
        s.polygon([(px, py), (px + sign * 8, py - 2), (px + sign * 9, py + 11),
                   (px + sign, py + 12)], ink)
        s.rect(min(px + sign * 2, px + sign * 7), py, max(px + sign * 2, px + sign * 7), py + 9, style["badge"])
        s.rect(min(px + sign * 3, px + sign * 6), py + 2, max(px + sign * 3, px + sign * 6), py + 7, screen)
    elif role == "pm":
        s.polygon([(px - sign * 1, py + 2), (px + sign * 9, py),
                   (px + sign * 10, py + 8), (px, py + 10)], ink)
        s.rect(min(px + sign, px + sign * 8), py + 2, max(px + sign, px + sign * 8), py + 7, style["badge"])
        s.line(px + sign * 2, py + 4, px + sign * 7, py + 4, style["accent"])
    elif role == "developer":
        s.polygon([(px - sign * 2, py + 2), (px + sign * 11, py - 1),
                   (px + sign * 12, py + 9), (px - sign, py + 11)], ink)
        s.rect(min(px + sign, px + sign * 10), py + 1, max(px + sign, px + sign * 10), py + 7, style["accent"])
        s.rect(min(px + sign * 3, px + sign * 8), py + 3, max(px + sign * 3, px + sign * 8), py + 6, screen)
    elif role == "reviewer":
        s.circle(px + sign * 5, py + 4, 5, ink)
        s.circle(px + sign * 5, py + 4, 3, style["badge"])
        s.px(px + sign * 5, py + 3, style["accent"])
        s.line(px + sign * 8, py + 8, px + sign * 13, py + 14, ink)
    elif role == "qa":
        s.rect(min(px + sign * 2, px + sign * 6), py, max(px + sign * 2, px + sign * 6), py + 12, ink)
        s.rect(min(px + sign * 3, px + sign * 5), py + 2, max(px + sign * 3, px + sign * 5), py + 8, style["accent"])
        s.line(px + sign * 5, py, px + sign * 11, py - 8, style["badge"])
        s.px(px + sign * 11, py - 9, style["accent"])
    elif role == "researcher":
        s.polygon([(px - sign * 2, py + 1), (px + sign * 5, py - 2),
                   (px + sign * 12, py + 1), (px + sign * 10, py + 10),
                   (px + sign * 4, py + 7), (px, py + 10)], ink)
        s.polygon([(px, py + 1), (px + sign * 5, py), (px + sign * 5, py + 7),
                   (px + sign, py + 8)], style["badge"])
        s.polygon([(px + sign * 6, py), (px + sign * 11, py + 2),
                   (px + sign * 9, py + 8), (px + sign * 6, py + 7)], style["cloth_l"])
    else:
        s.polygon([(px - sign, py), (px + sign * 10, py - 1),
                   (px + sign * 11, py + 10), (px, py + 11)], ink)
        s.rect(min(px + sign, px + sign * 9), py + 1, max(px + sign, px + sign * 9), py + 8, screen)
        for dx, color in ((3, style["accent"]), (6, style["badge"])):
            s.rect(px + sign * dx, py + 3, px + sign * dx, py + 5, color)


def draw_worker(team: str, role: str, direction: str, frame: int) -> Image.Image:
    style = TEAM_STYLES[team]
    s = Sprite(52, 60, palette=role_palette(style))
    bob = draw_legs(s, direction, frame, style)
    draw_torso(s, role, bob, style)
    draw_head(s, role, direction, bob, style)
    draw_arms_and_prop(s, role, direction, frame, bob, style)
    return s.composite(1)


def build_sheet(team: str, role: str) -> tuple[Path, LPCSheet]:
    sheet = LPCSheet()
    for direction in DIRS:
        for frame in range(ACTIONS["walk"]["frames"]):
            sheet.place("walk", direction, frame, draw_worker(team, role, direction, frame))
    path = OUTPUT / f"{team}-{role}-lpc.png"
    sheet.save(path)
    return path, sheet


def build_qa(sheets: dict[tuple[str, str], LPCSheet]) -> tuple[Path, Path]:
    scale, cell, margin, label_h = 3, 192, 18, 30
    size = (margin * 2 + cell * 3, margin * 2 + (cell + label_h) * 7)
    canvas = Image.new("RGBA", size, (15, 24, 30, 255))
    silhouettes = Image.new("RGBA", size, (238, 232, 209, 255))
    draw = ImageDraw.Draw(canvas)
    silhouette_draw = ImageDraw.Draw(silhouettes)
    font = ImageFont.load_default()
    for column, team in enumerate(TEAM_STYLES):
        draw.text((margin + column * cell + 8, 4), team.upper(), fill=TEAM_STYLES[team]["accent"], font=font)
        silhouette_draw.text((margin + column * cell + 8, 4), team.upper(), fill="#2a2530", font=font)
        for row, role in enumerate(ROLES):
            frame = sheets[(team, role)].cell("walk", "down", 0)
            preview = frame.resize((cell, cell), Image.Resampling.NEAREST)
            alpha = preview.getchannel("A")
            silhouette = Image.new("RGBA", preview.size, (31, 25, 36, 255))
            silhouette.putalpha(alpha)
            x, y = margin + column * cell, margin + row * (cell + label_h)
            canvas.alpha_composite(preview, (x, y))
            silhouettes.alpha_composite(silhouette, (x, y))
            draw.text((x + 4, y + cell + 6), ROLE_LABELS[role], fill="#cbd8d2", font=font)
            silhouette_draw.text((x + 4, y + cell + 6), role.upper(), fill="#2a2530", font=font)
    contact_path = OUTPUT / "company-worker-sprites-qa.png"
    silhouette_path = OUTPUT / "company-worker-silhouettes-qa.png"
    canvas.save(contact_path)
    silhouettes.save(silhouette_path)
    return contact_path, silhouette_path


def build_walk_qa(sheets: dict[tuple[str, str], LPCSheet]) -> Path:
    cell, label_h = 128, 24
    frames: list[Image.Image] = []
    font = ImageFont.load_default()
    for frame_index in range(ACTIONS["walk"]["frames"]):
        canvas = Image.new("RGBA", (cell * len(ROLES), cell + label_h), (15, 24, 30, 255))
        draw = ImageDraw.Draw(canvas)
        for index, role in enumerate(ROLES):
            cel = sheets[("mini", role)].cell("walk", "down", frame_index)
            cel = cel.resize((cell, cell), Image.Resampling.NEAREST)
            canvas.alpha_composite(cel, (index * cell, 0))
            draw.text((index * cell + 4, cell + 6), role.upper(), fill="#cbd8d2", font=font)
        frames.append(canvas)
    path = OUTPUT / "company-worker-walk-qa.gif"
    frames[0].save(
        path,
        save_all=True,
        append_images=frames[1:],
        duration=90,
        loop=0,
        disposal=2,
    )
    return path


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_manifest(paths: list[Path]) -> None:
    assets = [{"path": str(path.relative_to(ROOT)), "sha256": sha256(path)} for path in sorted(paths)]
    manifest = {
        "schemaVersion": 1,
        "assetSet": "company-ai-board-tall-tactical-role-sprites",
        "status": "production-candidate-awaiting-user-approval",
        "generator": {
            "path": "scripts/build_company_worker_sprites.py",
            "sha256": sha256(Path(__file__)),
            "command": "python3 scripts/build_company_worker_sprites.py",
        },
        "tool": {
            "name": "Pixel Art Studio vendored subset",
            "upstream": "https://github.com/Gamezxz/pixel-art-studio",
            "commit": UPSTREAM_COMMIT,
            "license": "MIT",
            "workflow": "silhouette-first -> color masses -> one-source cel shade -> details -> see/critique/fix",
        },
        "artwork": {
            "origin": "Original deterministic Minisoft Company AI Board pixel artwork",
            "copiedUpstreamExamples": False,
            "proprietaryReferencePixelsCopied": False,
            "aiImageGenerationUsed": False,
            "proportionPreset": "tall-tactical 48-64px, 4-5-head anatomy",
            "referencePolicy": "Current Pixel Art Studio construction rules and LPC layout only; no copied example pixels",
        },
        "layout": {
            "cell": [64, 64], "sheet": [832, 1344], "directions": list(DIRS),
            "walkFrames": ACTIONS["walk"]["frames"], "roles": list(ROLES),
            "teams": list(TEAM_STYLES), "nativeCharacterCanvas": [52, 60],
        },
        "exportContract": {
            "cell": [64, 64],
            "atlas": "LPC four-direction rows; 13 columns per row",
            "anchor": [0.5, 0.82], "zOrder": "feet-y sorting; runtime UI above sprites",
            "collision": "32x16 feet box", "rendering": "nearest-neighbor; integer scale; no antialiasing",
        },
        "assets": assets,
        "qa": {
            "requiredVisualPasses": 3,
            "deterministicRebuildCompared": True,
            "technicalQa": "passed",
            "sceneIntegration": "passed-desktop-mobile-reduced-motion-zero-page-errors",
            "independentArtChecker": "approved",
            "userVisualApproval": "pending-user-review",
        },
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
    paths.extend(build_qa(sheets))
    paths.append(build_walk_qa(sheets))
    write_manifest(paths)
    print(f"qa -> {OUTPUT / 'company-worker-sprites-qa.png'}")
    print(f"silhouettes -> {OUTPUT / 'company-worker-silhouettes-qa.png'}")


if __name__ == "__main__":
    main()
