# Company AI Board worker sprites

Generated deterministically by:

```bash
python3 scripts/build_company_worker_sprites.py
python3 scripts/validate_company_asset_manifest.py
```

## Upstream tool provenance

- Pixel Art Studio: https://github.com/Gamezxz/pixel-art-studio
- Pinned source commit: `b0f060b660a98fac93414c38d69a712afc4e2dc3`
- Tool license: MIT, copyright 2026 Gamezxz
- Vendored subset and license: `scripts/vendor/pixel_art_studio/`

The worker artwork and build script are original to the Company AI Board. They use
vendored deterministic drawing primitives and an LPC grid-layout adapter; no
upstream example image or third-party LPC artwork is copied into these outputs.

## Outputs

- `<team>-<role>-lpc.png` plus matching `.json` atlas metadata for each of the
  three teams and seven canonical roles.
- `company-worker-sprites-qa.png` — enlarged down-facing contact sheet for
  silhouette/prop QA.
- `ASSET-PROVENANCE.json` — machine-readable generator/tool/reference policy,
  current output hashes, and QA/approval state.

Roles are `senior-pm`, `pm`, `developer`, `reviewer`, `qa`, `researcher`, and
`ops`. Each role has an attached, distinct role prop or silhouette cue (clipboard,
headset/tablet, laptop, diff tablet/collar, scanner vest, source book/glasses, or
monitor console); teams use their Art Bible palette without becoming palette-only
clones. Mini remains the runtime `mini-robot` mascot; its generated Senior PM sheet
is retained in the pilot asset set for contact-sheet and provenance coverage.

Each sheet is 832×1344 with 64×64 LPC-compatible cells. Only walk rows are
populated in this pilot. These are pilot assets: do not replace production
characters until scene-level visual QA and user approval pass.
