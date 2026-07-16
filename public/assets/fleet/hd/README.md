# AI Office HD background R1

A smooth, high-definition replacement for the rejected coarse pixel-art office.

- Runtime texture: `ai-office-hd-bg.webp` — 1240×720, 159,394 bytes
- Phaser world display: 1240×720 (no per-frame texture downscale)
- Source master: `evidence/fleet-hd/source/ai-office-hd-master-r1.png` (kept outside Vite public assets)
- Rendering: antialiasing enabled, linear browser scaling, no runtime network fetch
- Truth boundary: background contains no workers, names, statuses, tasks, telemetry, or live labels
- Performance budget: one flattened WebP background under 200 KiB; no per-frame background resampling, shader, particle, or animation cost added

The asset remains a candidate until runtime screenshots, independent Art/Technical review, and user visual approval pass.
