# Fleet Phaser quality and production audit

## Runtime quality changes

- Initial Phaser preload is limited to the office background, fallback texture,
  canonical workers present in the registry, and the `idle`/`right` poses for
  reserve identities assigned to the current roster.
- Registry additions queue only newly assigned reserve textures through the
  Phaser loader. Missing or failed files render `art-pending`; failed keys are
  not retried in a render loop.
- Worker placement is deterministic by node and worker ID and supports the 12
  canonical workers plus all 36 reserve identities without reusing positions.
- Reduced-motion mode disables walking animation and position tweens, including
  live preference changes.
- `Ellipse` objects are typed as Phaser ellipses rather than arcs.

## Production dependency audit (2026-07-14)

Command: `pnpm audit --prod --json`

| Severity | Before | After |
| -------- | -----: | ----: |
| Critical |      0 |     0 |
| High     |      3 |     0 |
| Moderate |     22 |    20 |
| Low      |      8 |     6 |

All three high advisories were in `undici@7.24.1` through
`@tanstack/react-start -> @tanstack/start-plugin-core -> cheerio`. A scoped pnpm
override updates only Cheerio's supported `undici` range to `7.28.0`; it does
not force a broad TanStack or application dependency upgrade. Remaining
advisories are moderate/low transitive findings and should be handled in a
separate dependency-upgrade lane.

## Shipping footprint

`public/assets/fleet` decreased from about 37 MiB to about 5 MiB. The roughly
32 MiB source/provenance archive remains tracked under `assets/fleet-source` and
is excluded from Vite's verbatim public copy. Manifest tests enforce that public
reserve PNGs are exactly the 72 runtime poses and that source/QA artifacts do
not drift back into the shipping directory.
