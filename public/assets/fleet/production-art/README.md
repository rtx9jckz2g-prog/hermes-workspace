# AI Fleet Production Art

This directory contains the accepted generated room masters and the deterministic game-ready composite.

## Build

```bash
python3 scripts/build_fleet_lpc_scene.py
python3 scripts/build_production_fleet_scene.py
```

Output: `fleet-office-production-bg.png` (`1240×720`).

The generated source images under `source/` are fixed maker artifacts. `build_production_fleet_scene.py` crops, grades, quantizes to a shared pixel grid, and composites them into the canonical office geometry. Phaser owns all labels, workers, selection and live/last-known state; the background contains no runtime text or characters.

See `ASSET-PROVENANCE.json` for provider, seeds, prompt constraints, output hash and safety notes.
