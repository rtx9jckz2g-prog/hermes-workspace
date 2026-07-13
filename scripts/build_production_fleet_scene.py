#!/usr/bin/env python3
"""Build the production-art AI Fleet office from approved generated room sources.

The generated sources are fixed inputs. This script owns deterministic cropping,
color treatment, compositing, and the final game-ready PNG.
"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "public/assets/fleet"
BASE = ASSETS / "lpc/fleet-office-bg.png"
SOURCE = ASSETS / "production-art/source"
OUTPUT = ASSETS / "production-art/fleet-office-production-bg.png"

ROOMS = (
    (SOURCE / "mini-review-source.jpg", (209, 98, 536, 294)),
    (SOURCE / "mac-build-source.jpg", (704, 98, 1031, 294)),
    (SOURCE / "ice-page-ops-source.jpg", (434, 449, 806, 677)),
)


def grade(image: Image.Image) -> Image.Image:
    image = ImageEnhance.Contrast(image.convert("RGB")).enhance(1.08)
    return ImageEnhance.Color(image).enhance(1.05)


def room_layer(path: Path, size: tuple[int, int]) -> Image.Image:
    source = Image.open(path).convert("RGB")
    target_ratio = size[0] / size[1]
    source_ratio = source.width / source.height
    if source_ratio > target_ratio:
        width = round(source.height * target_ratio)
        left = (source.width - width) // 2
        source = source.crop((left, 0, left + width, source.height))
    else:
        height = round(source.width / target_ratio)
        top = (source.height - height) // 2
        source = source.crop((0, top, source.width, top + height))
    source = source.resize(size, Image.Resampling.LANCZOS)
    source = grade(source)
    # Normalize generated art into the office's coarse pixel grid and fixed palette.
    pixel_size = (max(1, size[0] // 2), max(1, size[1] // 2))
    source = source.resize(pixel_size, Image.Resampling.BOX)
    source = source.quantize(colors=24, method=Image.Quantize.MEDIANCUT).convert("RGB")
    return source.resize(size, Image.Resampling.NEAREST)


def add_role_props(canvas: Image.Image) -> None:
    """Add crisp semantic props so rooms read without relying on labels."""
    draw = ImageDraw.Draw(canvas)

    # Mini review wall: cyan review board, cards, and final-gate marker.
    draw.rectangle((238, 114, 310, 143), fill=(17, 42, 51), outline=(84, 220, 226), width=2)
    for index, color in enumerate(((242, 225, 180), (91, 214, 224), (244, 190, 86))):
        x = 246 + index * 19
        draw.rectangle((x, 122, x + 11, 132), fill=color)
    draw.rectangle((300, 119, 304, 138), fill=(84, 220, 226))
    draw.rectangle((295, 126, 310, 131), fill=(84, 220, 226))

    # Mac build rhythm: server rack, status lamps, and staged build bars.
    draw.rectangle((985, 118, 1014, 229), fill=(15, 34, 31), outline=(95, 212, 146), width=2)
    for y in range(127, 218, 16):
        draw.rectangle((991, y, 1008, y + 8), fill=(31, 65, 52), outline=(75, 143, 104))
        draw.rectangle((994, y + 3, 997, y + 5), fill=(100, 230, 160))
        draw.rectangle((1000, y + 3, 1003, y + 5), fill=(240, 191, 85))
    for index, width in enumerate((20, 34, 50)):
        draw.rectangle((735, 118 + index * 10, 735 + width, 123 + index * 10), fill=(95, 212, 146))

    # Ice page ops: purple device rack, phone screens, and content-card grid.
    draw.rectangle((751, 485, 784, 584), fill=(28, 24, 40), outline=(180, 135, 239), width=2)
    for y, color in ((494, (94, 214, 225)), (523, (244, 190, 86)), (552, (186, 142, 244))):
        draw.rectangle((758, y, 777, y + 17), fill=(24, 46, 58), outline=color, width=2)
        draw.rectangle((763, y + 5, 772, y + 12), fill=color)
    for row in range(2):
        for col in range(3):
            x, y = 475 + col * 18, 486 + row * 16
            draw.rectangle((x, y, x + 11, y + 9), fill=(95 + col * 25, 75, 130 + row * 30))


def main() -> None:
    canvas = Image.open(BASE).convert("RGB")
    for path, box in ROOMS:
        width, height = box[2] - box[0], box[3] - box[1]
        canvas.paste(room_layer(path, (width, height)), box)
    add_role_props(canvas)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(OUTPUT, optimize=True)
    print(OUTPUT)


if __name__ == "__main__":
    main()
