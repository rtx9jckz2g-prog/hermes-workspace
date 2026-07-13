# Company AI Board worker action sprites

Every canonical worker now owns a unique identity/action atlas. The Dashboard no longer chooses art by role, so two developers on different machines do not appear as the same person.

## Canonical cast

- Mini team: `mini`, `builder-mini`, `reviewer-mini`, `qa-mini`, `researcher-mini`, `km-mini`
- Mac Studio: `mac-pm`, `codex-mac`, `ollama-mac`
- Ice: `ice`, `ice-page-ops`, `codex-ice`

## Hybrid production workflow

1. ChatGPT/Codex OAuth with `gpt-image-2-high` generated three original action masters in the user-approved anime-chibi visual language.
2. The masters define six authored states per identity: distinctive idle, front, back, left, right and computer workstation.
3. `scripts/build_company_worker_sprites.py` uses the vendored Pixel Art Studio block cleanup from pinned upstream commit `f8c246635c4621a6c2b427833149afdc3dc3c719`.
4. The deterministic builder removes the white background, crops, normalizes anchors, palette-locks and exports 64×64 cells into 832×1344 atlases.
5. Runtime mapping is stable by exact worker ID in `src/screens/fleet/company-worker-texture.ts`.

## State truth contract

- `idle`, `resting`, `reviewing`, `offline`, `blocked`: authored identity-specific idle pose; no generic standing/bounce.
- `working` in the furnished office: authored handheld/role pose beside the background-owned workstation; no duplicated desk/monitor.
- Self-contained seated computer crops: retained losslessly for furniture-free scenes and QA only; they are not overlaid on the furnished office background.
- `walking`: four-direction walk frames; played only for walking telemetry.
- Reduced Motion: the matching static state frame remains visible, with animation disabled.
- No random walking, fake typing, decorative bounce or invented task activity.

## QA artifacts

- `company-worker-actions-qa.png`: all 12 idle and computer poses.
- `company-worker-silhouettes-qa.png`: idle silhouette separation.
- `company-worker-walk-qa.gif`: deterministic walk preview; this is a QA artifact, not runtime evidence of current work.
- `ASSET-PROVENANCE.json`: source hashes, worker IDs, atlas contract and generated checksums.

The generated masters are original project artwork. Pixel Art Studio tooling is MIT-licensed; its vendored license and upstream metadata remain under `scripts/vendor/pixel_art_studio/`.
