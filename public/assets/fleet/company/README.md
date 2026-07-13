# Company AI Board worker sprites

Production sprites use a hybrid workflow:

1. **ChatGPT/Codex OAuth + `gpt-image-2-high`** creates the original seven-role identity master and exact 7×4 directional turnaround.
2. **Pixel Art Studio** pinned at `f8c246635c4621a6c2b427833149afdc3dc3c719` performs deterministic block recovery, alpha hardening, despeckling, color dedupe, dehalo and palette reduction.
3. `scripts/build_company_worker_sprites.py` crops the master into 64×64 LPC cells and emits 21 role/team atlases.
4. Runtime animation plays only when actual telemetry says `walking`; idle workers remain truthful and still.

```bash
python3 scripts/build_company_worker_sprites.py
python3 scripts/validate_company_asset_manifest.py
```

## Runtime contract

- 64×64 cells; 832×1344 LPC atlas.
- Walk rows: up 8, left 9, down 10, right 11.
- Standing frame: first frame of each walk row.
- Seven distinct role identities: Senior PM, PM, Developer, Reviewer, QA, Researcher and Ops.
- Only worker ID `mini` uses the dedicated cream-cyan ChatGPT Mini mascot.
- Team placement comes from Board truth; no activity is invented.

## QA evidence

- `company-worker-sprites-qa.png`
- `company-worker-silhouettes-qa.png`
- `company-worker-walk-qa.gif`
- `ASSET-PROVENANCE.json`

Pixel Art Studio is MIT licensed; see `scripts/vendor/pixel_art_studio/LICENSE`.
