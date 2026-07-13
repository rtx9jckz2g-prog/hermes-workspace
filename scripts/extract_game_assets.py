#!/usr/bin/env python3
"""Lossless sprite-sheet extractor using Pillow + OpenCV.

The source pixels are never resized, blurred, smoothed, redrawn, or generated.
OpenCV is used only for masks/components/grouping; Pillow writes exact RGBA crops.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import math
import shutil
import zipfile
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

CATEGORIES = ("player", "npc", "enemies", "bosses", "props")
PREFIX = {"player": "player", "npc": "npc", "enemies": "enemy", "bosses": "boss", "props": "prop"}


@dataclass(frozen=True)
class Component:
    label: int
    x: int
    y: int
    width: int
    height: int
    area: int

    @property
    def right(self) -> int:
        return self.x + self.width

    @property
    def bottom(self) -> int:
        return self.y + self.height


@dataclass
class Region:
    x: int
    y: int
    width: int
    height: int
    category: str
    confidence: float = 1.0
    notes: Optional[List[str]] = None

    @property
    def right(self) -> int:
        return self.x + self.width

    @property
    def bottom(self) -> int:
        return self.y + self.height

    def as_editor_dict(self) -> Dict[str, object]:
        return {
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
            "category": self.category,
        }


def color_distance_mask(rgb: np.ndarray, colors: Sequence[Tuple[int, int, int]], tolerance: int) -> np.ndarray:
    if not colors:
        return np.zeros(rgb.shape[:2], dtype=np.uint8)
    source = rgb.astype(np.int16)
    result = np.zeros(rgb.shape[:2], dtype=bool)
    for color in colors:
        delta = source - np.array(color, dtype=np.int16)
        result |= np.max(np.abs(delta), axis=2) <= tolerance
    return result.astype(np.uint8)


def infer_checker_colors(rgba: np.ndarray, max_colors: int = 6) -> List[Tuple[int, int, int]]:
    """Infer frequent neutral background colors from border and full image."""
    height, width = rgba.shape[:2]
    band = max(2, min(16, min(width, height) // 20))
    samples = np.concatenate(
        [
            rgba[:band, :, :3].reshape(-1, 3),
            rgba[-band:, :, :3].reshape(-1, 3),
            rgba[:, :band, :3].reshape(-1, 3),
            rgba[:, -band:, :3].reshape(-1, 3),
        ],
        axis=0,
    )
    quantized = (samples // 4) * 4
    counts = Counter(map(tuple, quantized.tolist()))
    neutral: List[Tuple[int, int, int]] = []
    minimum = max(8, len(samples) // 1200)
    for color, count in counts.most_common(40):
        if count < minimum:
            continue
        spread = max(color) - min(color)
        if spread <= 24 and min(color) >= 120:
            neutral.append(tuple(int(channel) for channel in color))
        if len(neutral) >= max_colors:
            break
    return neutral


def edge_connected_background(candidate: np.ndarray) -> np.ndarray:
    """Return candidate-color pixels connected to any image edge."""
    count, labels = cv2.connectedComponents(candidate, connectivity=8)
    if count <= 1:
        return np.zeros_like(candidate)
    edge_labels = np.unique(
        np.concatenate([labels[0, :], labels[-1, :], labels[:, 0], labels[:, -1]])
    )
    edge_labels = edge_labels[edge_labels != 0]
    if not len(edge_labels):
        return np.zeros_like(candidate)
    return np.isin(labels, edge_labels).astype(np.uint8)


def remove_embedded_background(image: Image.Image, tolerance: int) -> Tuple[Image.Image, List[Tuple[int, int, int]]]:
    """Remove edge-connected checker/flat background without changing foreground RGB."""
    rgba = np.asarray(image.convert("RGBA")).copy()
    colors = infer_checker_colors(rgba)
    candidate = color_distance_mask(rgba[:, :, :3], colors, tolerance)
    candidate[rgba[:, :, 3] == 0] = 1
    background = edge_connected_background(candidate)
    rgba[background.astype(bool), 3] = 0
    return Image.fromarray(rgba), colors


def bbox_gap(a: Component, b: Component) -> float:
    dx = max(a.x - b.right, b.x - a.right, 0)
    dy = max(a.y - b.bottom, b.y - a.bottom, 0)
    return math.hypot(dx, dy)


def detect_components(cleaned: Image.Image, min_area: int) -> List[Component]:
    alpha = np.asarray(cleaned.getchannel("A"))
    mask = (alpha > 0).astype(np.uint8)
    count, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    components: List[Component] = []
    for label in range(1, count):
        x, y, width, height, area = map(int, stats[label])
        if area >= min_area:
            components.append(Component(label, x, y, width, height, area))
    return components


def merge_components(
    components: Sequence[Component],
    join_gap: int,
    image_size: Tuple[int, int],
    default_category: str,
) -> Tuple[List[Region], List[str]]:
    if not components:
        return [], ["no foreground components detected"]
    areas = np.array([component.area for component in components], dtype=np.float64)
    # A complete sprite remains an anchor even when a workstation elsewhere in
    # the sheet is much larger. Detached weapons/shadows stay below 9% of the
    # largest connected sprite in typical sheets and are attached afterward.
    threshold = max(float(areas.max()) * 0.09, float(min(areas.max(), 80)))
    anchors = [component for component in components if component.area >= threshold]
    if not anchors:
        anchors = [max(components, key=lambda component: component.area)]
    anchor_labels = {anchor.label for anchor in anchors}
    groups: Dict[int, List[Component]] = {anchor.label: [anchor] for anchor in anchors}
    warnings: List[str] = []

    for component in components:
        if component.label in anchor_labels:
            continue
        ranked = sorted(
            ((bbox_gap(component, anchor), anchor) for anchor in anchors),
            key=lambda item: (item[0], item[1].label),
        )
        if ranked and ranked[0][0] <= join_gap:
            groups[ranked[0][1].label].append(component)
            if len(ranked) > 1 and ranked[1][0] - ranked[0][0] <= 2:
                warnings.append(
                    "ambiguous accessory/shadow near multiple sprites; review crop boxes"
                )
        else:
            groups[component.label] = [component]

    width, height = image_size
    regions: List[Region] = []
    for members in groups.values():
        x0 = min(member.x for member in members)
        y0 = min(member.y for member in members)
        x1 = max(member.right for member in members)
        y1 = max(member.bottom for member in members)
        notes: List[str] = []
        confidence = 1.0
        if x0 == 0 or y0 == 0 or x1 == width or y1 == height:
            notes.append("object touches source edge")
            confidence -= 0.25
        if len(members) == 1 and members[0].area < threshold * 0.35:
            notes.append("small isolated component")
            confidence -= 0.30
        regions.append(Region(x0, y0, x1 - x0, y1 - y0, default_category, confidence, notes))

    regions.sort(key=lambda region: (region.y, region.x))
    for index, first in enumerate(regions):
        for second in regions[index + 1 :]:
            horizontal_gap = max(first.x - second.right, second.x - first.right, 0)
            vertical_overlap = max(0, min(first.bottom, second.bottom) - max(first.y, second.y))
            if horizontal_gap <= join_gap and vertical_overlap > min(first.height, second.height) * 0.35:
                first.confidence = min(first.confidence, 0.72)
                second.confidence = min(second.confidence, 0.72)
                first.notes = (first.notes or []) + ["near another sprite; verify boxes are separate"]
                second.notes = (second.notes or []) + ["near another sprite; verify boxes are separate"]
    return regions, sorted(set(warnings))


def load_regions(path: Path, default_category: str) -> List[Region]:
    payload = json.loads(path.read_text())
    raw_regions = payload["regions"] if isinstance(payload, dict) else payload
    regions: List[Region] = []
    for item in raw_regions:
        category = item.get("category", default_category)
        if category not in CATEGORIES:
            raise ValueError("invalid category in regions file: %s" % category)
        regions.append(
            Region(
                int(item["x"]),
                int(item["y"]),
                int(item["width"]),
                int(item["height"]),
                category,
            )
        )
    return regions


def infer_default_category(source: Path, requested: str) -> str:
    if requested != "auto":
        return requested
    name = source.stem.lower()
    for category in CATEGORIES:
        terms = {category, PREFIX[category]}
        if any(term in name for term in terms):
            return category
    return "npc"


def padded_crop(cleaned: Image.Image, region: Region, padding: int) -> Tuple[Image.Image, Tuple[int, int, int, int]]:
    source_x0 = max(0, region.x)
    source_y0 = max(0, region.y)
    source_x1 = min(cleaned.width, region.right)
    source_y1 = min(cleaned.height, region.bottom)
    core = cleaned.crop((source_x0, source_y0, source_x1, source_y1))
    result = Image.new("RGBA", (core.width + padding * 2, core.height + padding * 2), (0, 0, 0, 0))
    result.paste(core, (padding, padding))
    return result, (source_x0, source_y0, source_x1 - source_x0, source_y1 - source_y0)


def validate_asset(path: Path, padding: int) -> List[str]:
    errors: List[str] = []
    with Image.open(path) as image:
        if image.format != "PNG":
            errors.append("not PNG")
        rgba = image.convert("RGBA")
        alpha = np.asarray(rgba.getchannel("A"))
        if not np.any(alpha > 0):
            errors.append("empty sprite")
        if not np.any(alpha == 0):
            errors.append("no transparent alpha")
        if padding:
            border = np.concatenate([alpha[:padding, :].ravel(), alpha[-padding:, :].ravel(), alpha[:, :padding].ravel(), alpha[:, -padding:].ravel()])
            if np.any(border > 0):
                errors.append("foreground reaches transparent padding boundary")
    return errors


def create_contact_sheet(asset_records: Sequence[Dict[str, object]], output: Path) -> None:
    if not asset_records:
        raise ValueError("cannot make contact sheet without assets")
    images = [Image.open(str(record["absolute_path"])).convert("RGBA") for record in asset_records]
    label_height = 20
    cell_width = max(image.width for image in images) + 12
    cell_height = max(image.height for image in images) + label_height + 12
    columns = min(6, max(1, math.ceil(math.sqrt(len(images)))))
    rows = math.ceil(len(images) / columns)
    sheet = Image.new("RGBA", (columns * cell_width, rows * cell_height), (24, 29, 39, 255))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for index, (image, record) in enumerate(zip(images, asset_records)):
        col, row = index % columns, index // columns
        x = col * cell_width + 6
        y = row * cell_height + label_height + 6
        sheet.alpha_composite(image, (x, y))
        draw.text((x, row * cell_height + 5), str(record["filename"]), fill=(240, 244, 255, 255), font=font)
    sheet.save(output)
    for image in images:
        image.close()


def create_editor_html(source: Path, regions: Sequence[Region], output: Path, warnings: Sequence[str]) -> None:
    mime = "image/png" if source.suffix.lower() == ".png" else "image/jpeg"
    encoded = base64.b64encode(source.read_bytes()).decode("ascii")
    payload = json.dumps([region.as_editor_dict() for region in regions])
    warning_text = json.dumps(list(warnings))
    categories = json.dumps(list(CATEGORIES))
    html = """<!doctype html><html><head><meta charset='utf-8'><title>Sprite crop review</title>
<style>body{font:14px system-ui;background:#111827;color:#e5e7eb;margin:16px}canvas{image-rendering:pixelated;border:1px solid #64748b;max-width:100%%;height:auto;cursor:crosshair}button,select{margin:4px;padding:7px}#warnings{color:#fbbf24}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}</style></head><body>
<h1>Sprite crop review</h1><p id='warnings'></p><div class='row'><label>Selected category <select id='category'></select></label><button id='add'>Add box</button><button id='delete'>Delete box</button><button id='download'>Download edited-regions.json</button></div>
<p>Drag inside a box to move. Drag the square at the lower-right corner to resize. Coordinates remain in original image pixels.</p><canvas id='canvas'></canvas>
<script>
const image=new Image();image.src='data:%(mime)s;base64,%(encoded)s';let regions=%(regions)s;const categories=%(categories)s;let selected=regions.length?0:-1,mode=null,start=null,original=null;
const canvas=document.getElementById('canvas'),ctx=canvas.getContext('2d'),select=document.getElementById('category');categories.forEach(c=>{const o=document.createElement('option');o.value=o.textContent=c;select.appendChild(o)});document.getElementById('warnings').textContent=(%(warnings)s).join(' | ')||'No automatic warnings.';
function draw(){ctx.clearRect(0,0,canvas.width,canvas.height);ctx.imageSmoothingEnabled=false;ctx.drawImage(image,0,0);regions.forEach((r,i)=>{ctx.strokeStyle=i===selected?'#facc15':'#22d3ee';ctx.lineWidth=2;ctx.strokeRect(r.x+.5,r.y+.5,r.width,r.height);ctx.fillStyle=ctx.strokeStyle;ctx.fillRect(r.x+r.width-6,r.y+r.height-6,12,12);ctx.fillText((i+1)+' '+r.category,r.x+3,Math.max(12,r.y+12))});if(selected>=0)select.value=regions[selected].category}
image.onload=()=>{canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;draw()};function point(e){const b=canvas.getBoundingClientRect();return{x:(e.clientX-b.left)*canvas.width/b.width,y:(e.clientY-b.top)*canvas.height/b.height}}
canvas.onmousedown=e=>{const p=point(e);selected=-1;for(let i=regions.length-1;i>=0;i--){const r=regions[i];if(Math.abs(p.x-(r.x+r.width))<12&&Math.abs(p.y-(r.y+r.height))<12){selected=i;mode='resize';break}if(p.x>=r.x&&p.x<=r.x+r.width&&p.y>=r.y&&p.y<=r.y+r.height){selected=i;mode='move';break}}if(selected>=0){start=p;original={...regions[selected]}}draw()};
canvas.onmousemove=e=>{if(selected<0||!mode)return;const p=point(e),r=regions[selected],dx=Math.round(p.x-start.x),dy=Math.round(p.y-start.y);if(mode==='move'){r.x=Math.max(0,original.x+dx);r.y=Math.max(0,original.y+dy)}else{r.width=Math.max(1,original.width+dx);r.height=Math.max(1,original.height+dy)}draw()};canvas.onmouseup=()=>{mode=null};
select.onchange=()=>{if(selected>=0){regions[selected].category=select.value;draw()}};document.getElementById('add').onclick=()=>{regions.push({x:0,y:0,width:64,height:64,category:select.value});selected=regions.length-1;draw()};document.getElementById('delete').onclick=()=>{if(selected>=0){regions.splice(selected,1);selected=Math.min(selected,regions.length-1);draw()}};
document.getElementById('download').onclick=()=>{const blob=new Blob([JSON.stringify({regions},null,2)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='edited-regions.json';a.click();URL.revokeObjectURL(a.href)};
</script></body></html>""" % {"mime": mime, "encoded": encoded, "regions": payload, "categories": categories, "warnings": warning_text}
    output.write_text(html, encoding="utf-8")


def build_zip(output_dir: Path, zip_path: Path) -> None:
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(output_dir.rglob("*")):
            if path.is_file() and path != zip_path:
                archive.write(path, path.relative_to(output_dir))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, default=Path("game-assets"))
    parser.add_argument("--padding", type=int, default=6)
    parser.add_argument("--join-gap", type=int, default=12)
    parser.add_argument("--min-area", type=int, default=8)
    parser.add_argument("--background-tolerance", type=int, default=22)
    parser.add_argument("--default-category", choices=("auto",) + CATEGORIES, default="auto")
    parser.add_argument("--regions", type=Path, help="edited-regions.json from the HTML review page")
    parser.add_argument("--force", action="store_true", help="export even when automatic review warnings exist")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.padding < 0:
        raise ValueError("padding must be non-negative")
    if not args.source.is_file():
        raise FileNotFoundError(args.source)
    default_category = infer_default_category(args.source, args.default_category)
    source = Image.open(args.source).convert("RGBA")
    cleaned, checker_colors = remove_embedded_background(source, args.background_tolerance)
    warnings: List[str] = []
    if args.regions:
        regions = load_regions(args.regions, default_category)
    else:
        components = detect_components(cleaned, args.min_area)
        regions, warnings = merge_components(components, args.join_gap, cleaned.size, default_category)
    low_confidence = [region for region in regions if region.confidence < 0.80]

    output = args.output.resolve()
    if output.exists():
        shutil.rmtree(output)
    for category in CATEGORIES:
        (output / category).mkdir(parents=True, exist_ok=True)

    editor_path = output / "review-crops.html"
    create_editor_html(args.source.resolve(), regions, editor_path, warnings)
    if (warnings or low_confidence) and not args.force and not args.regions:
        review = {
            "status": "manual-review-required",
            "source": str(args.source.resolve()),
            "warnings": warnings,
            "lowConfidenceRegions": [region.as_editor_dict() for region in low_confidence],
            "next": "Open review-crops.html, adjust boxes/categories, download edited-regions.json, then rerun with --regions edited-regions.json",
        }
        (output / "review-required.json").write_text(json.dumps(review, indent=2) + "\n")
        print(json.dumps(review, indent=2))
        return

    counters = {category: 0 for category in CATEGORIES}
    records: List[Dict[str, object]] = []
    validation_errors: Dict[str, List[str]] = {}
    for region in regions:
        counters[region.category] += 1
        filename = "%s_%03d.png" % (PREFIX[region.category], counters[region.category])
        crop, source_box = padded_crop(cleaned, region, args.padding)
        destination = output / region.category / filename
        crop.save(destination, format="PNG", optimize=False)
        errors = validate_asset(destination, args.padding)
        if errors:
            validation_errors[filename] = errors
        x, y, width, height = source_box
        record: Dict[str, object] = {
            "filename": filename,
            "category": region.category,
            "x": x,
            "y": y,
            "width": width,
            "height": height,
            "absolute_path": str(destination),
        }
        records.append(record)

    if validation_errors:
        raise RuntimeError("asset validation failed: %s" % json.dumps(validation_errors))
    public_records = [{key: value for key, value in record.items() if key != "absolute_path"} for record in records]
    metadata = {
        "source": str(args.source.resolve()),
        "sourceSize": [source.width, source.height],
        "padding": args.padding,
        "pixelPolicy": "1:1; no resize, blur, smoothing, redraw, or generative processing",
        "detectedCheckerColors": checker_colors,
        "assets": public_records,
        "validation": {
            "allPngRgba": True,
            "transparentAlpha": True,
            "emptyFiles": 0,
            "cropPaddingPx": args.padding,
            "automaticWarnings": warnings,
        },
    }
    (output / "metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    create_contact_sheet(records, output / "preview-contact-sheet.png")
    zip_path = output / "game-assets.zip"
    build_zip(output, zip_path)
    print(json.dumps({"status": "ok", "assets": len(records), "output": str(output), "zip": str(zip_path)}, indent=2))


if __name__ == "__main__":
    main()
