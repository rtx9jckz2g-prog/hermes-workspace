# Company AI Board PM sprites

Generated deterministically by:

```bash
python3 scripts/build_company_worker_sprites.py
```

## Upstream tool provenance

- Pixel Art Studio: https://github.com/Gamezxz/pixel-art-studio
- Pinned source commit: `b0f060b660a98fac93414c38d69a712afc4e2dc3`
- Tool license: MIT, copyright 2026 Gamezxz
- Vendored subset and license: `scripts/vendor/pixel_art_studio/`

The PM sprite artwork and build script are original to the Company AI Board. They use the vendored deterministic drawing primitives and LPC grid-layout adapter; no upstream example image or third-party LPC artwork is copied into these outputs.

## Outputs

- `mini-pm-lpc.png` — Mini/Senior PM cream-cyan clipboard variant
- `mac-studio-pm-lpc.png` — Mac PM green compute-tablet variant
- `ice-pm-lpc.png` — Ice PM purple page-phone variant
- matching `.json` metadata and walk-down GIFs
- `company-pm-sprites-qa.png` — four-direction QA contact sheet
- `ASSET-PROVENANCE.json` — machine-readable generator/tool/reference policy, approved current file hashes and QA/approval state

Each sheet is 832×1344 with 64×64 LPC-compatible cells. Only the walk rows are populated in this pilot. Do not replace production characters until scene-level visual QA and user approval pass.
