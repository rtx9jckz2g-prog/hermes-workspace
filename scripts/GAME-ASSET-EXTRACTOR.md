# Lossless Game Asset Extractor

`extract_game_assets.py` separates a sprite sheet into individual transparent PNG assets without resizing, smoothing, redrawing, or generating pixels.

## Install

```bash
python3 -m venv .venv-game-assets
.venv-game-assets/bin/python -m pip install -r scripts/requirements-game-assets.txt
```

## Automatic export

```bash
.venv-game-assets/bin/python scripts/extract_game_assets.py sheet.png \
  --output game-assets \
  --default-category npc
```

The output contains category directories, `metadata.json`, `preview-contact-sheet.png`, `review-crops.html`, and `game-assets.zip`.

Useful controls:

- `--padding 6` — exact transparent padding around every crop.
- `--join-gap 12` — maximum distance for attaching a small weapon, prop, or shadow to a main sprite.
- `--min-area 8` — ignore smaller isolated noise components.
- `--background-tolerance 22` — tolerance for edge-connected white/gray checker colors.
- `--default-category player|npc|enemies|bosses|props` — semantic category when it cannot be inferred safely from the filename.

## Manual review gate

When two complete sprites are close enough to be ambiguous, the script stops before exporting PNGs and writes:

- `review-crops.html`
- `review-required.json`

Open the HTML file, move/resize boxes, assign categories, and download `edited-regions.json`. Then export the reviewed boxes:

```bash
.venv-game-assets/bin/python scripts/extract_game_assets.py sheet.png \
  --output game-assets \
  --regions edited-regions.json
```

`--force` is available for CI or a visually verified automatic result; it should not be used to bypass an unresolved warning.

## Pixel integrity contract

- Pillow opens/writes RGBA files and performs exact-coordinate crops only.
- OpenCV detects the background, connected components, and grouping masks only.
- Source pixels inside each crop are byte-identical RGBA after background alpha removal.
- No resize, blur, antialiasing, smoothing, palette conversion, redraw, or Generative AI operation is performed.
- Transparent padding is exactly 6 px by default.
