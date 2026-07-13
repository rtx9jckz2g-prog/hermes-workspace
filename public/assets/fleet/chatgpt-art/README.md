# ChatGPT/Codex production art

This directory contains the user-approved AI Fleet visual remake.

## Pipeline

1. User-approved visual reference: `../references/user-approved-ai-office-ops.jpg`.
2. `gpt-image-2-high` via Hermes `openai-codex` generated an original office master by editing the canonical runtime composition.
3. `scripts/build_chatgpt_fleet_scene.py` deterministically resizes and palette-locks the master to `1240×720` / 128 colors.
4. Phaser owns workers, team labels, selection, tasks, status and animation. No operational truth is baked into the background.

## Files

- `source/office-master-r1.png` — high-resolution source master.
- `source/character-cast-master-r1.png` — seven-role identity master.
- `source/character-turnaround-r2.png` — approved 7×4 directional turnaround.
- `source/mini-mascot-turnaround-r1.png` — dedicated Mini mascot direction.
- `source/mini-team-worker-actions-r1.png` — six unique Mini-team identities with idle, directional, and computer poses.
- `source/mac-team-worker-actions-r1.png` — three unique Mac Studio worker action sets.
- `source/ice-team-worker-actions-r1.png` — three unique Ice worker action sets.
- `source/mini-reserve-actions-a-r1.png`, `source/mini-reserve-actions-b-r1.png` — twelve Mini reserve identities.
- `source/mac-reserve-actions-a-r1.png`, `source/mac-reserve-actions-b-r1.png` — twelve Mac Studio reserve identities.
- `source/ice-reserve-actions-a-r1.png`, `source/ice-reserve-actions-b-r1.png` — twelve Ice reserve identities.
- `../reserve/CHARACTER-POOL.json` — 48-character capacity registry with 36 unassigned reserve identities and no-reuse allocation policy.
- `fleet-office-chatgpt-bg.png` — deterministic runtime background.
- `SCENE-PROVENANCE.json` — source/output checksums and runtime ownership.

The source art is original generated output guided by a user-provided AI-generated reference. Pixel cleanup tooling is separately licensed under the vendored Pixel Art Studio MIT license.
