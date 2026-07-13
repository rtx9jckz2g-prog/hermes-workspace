# Company AI Board worker sprites

Generated deterministically with the current Pixel Art Studio tall-tactical workflow:

```bash
python3 scripts/build_company_worker_sprites.py
python3 scripts/validate_company_asset_manifest.py
```

## Upstream tool provenance

- Pixel Art Studio: https://github.com/Gamezxz/pixel-art-studio
- Pinned source commit: `f8c246635c4621a6c2b427833149afdc3dc3c719`
- Tool license: MIT, copyright 2026 Gamezxz
- Vendored subset and license: `scripts/vendor/pixel_art_studio/`

The artwork is original to the Company AI Board. The current workflow follows the linked studio rules: silhouette-first construction, 48–64px tall-tactical 4–5-head anatomy, fixed palettes, one-source cel shading, explicit paired anatomy, three visual review passes, parametric LPC movement and deterministic rebuilds. No upstream example pixels or third-party LPC artwork are copied.

## Outputs

- `<team>-<role>-lpc.png` plus matching `.json` atlas metadata for each of three teams and seven canonical roles.
- `company-worker-sprites-qa.png` — enlarged down-facing color/contact sheet.
- `company-worker-silhouettes-qa.png` — color-free silhouette gate.
- `company-worker-walk-qa.gif` — all seven roles walking together for pivot/pop/prop QA.
- `ASSET-PROVENANCE.json` — machine-readable source pin, workflow, hashes and QA state.

Roles are `senior-pm`, `pm`, `developer`, `reviewer`, `qa`, `researcher`, and `ops`. Each role has a structural silhouette and prop rather than a palette-only cue: approval coat/clipboard, field jacket/headset tablet, hoodie/laptop pack, high collar/diff lens, hazard vest/scanner wand, long coat/source book, or utility rig/status console. Team palettes provide a secondary cue only. Mini remains the dedicated runtime robot mascot.

Each sheet is 832×1344 with 64×64 LPC cells. The production candidate populates frame 0 standing idle and frames 1–8 of the four-direction walk cycle. Runtime animation is only played when truthful telemetry reports `walking`; idle agents remain still.
