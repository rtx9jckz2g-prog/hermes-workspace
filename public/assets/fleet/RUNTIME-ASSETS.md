# Fleet runtime assets

Only files required by the shipped Phaser scene live under `public/assets/fleet`.
Vite copies this directory verbatim into production builds.

Runtime inventory:

- `chatgpt-art/fleet-office-chatgpt-bg.png`: office background
- `company/worker-*-lpc.png`: canonical worker sprite sheets
- `lpc/lpc-male-full.png`: safe fallback texture
- `reserve/<node>/<character>/{idle,right}.png`: reserve poses used by the scene
- JSON, README, credits, and license files: provenance and attribution

Source masters, review references, visual-QA outputs, and reserve poses not used by
the runtime are retained in `assets/fleet-source`. They are deliberately outside
`public` so Vite does not copy them into every production build. See
`assets/fleet-source/README.md` for the archive layout and regeneration note.
