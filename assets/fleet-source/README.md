# Fleet source and provenance archive

This directory retains lossless generation inputs and QA artifacts that are not
required by the shipped Phaser scene. Moving them outside `public` reduces the
Vite public-copy footprint while preserving source hashes and review history.

- `chatgpt-art/source`: generated scene and character masters
- `production-art/source`: production-art source crops
- `references`: approved visual references
- `company-qa`: contact/animation QA outputs
- `reserve`: non-runtime reserve poses (`front`, `back`, `left`, `computer`) and
  the reserve contact sheet

The public runtime keeps `idle` and `right` reserve poses. Provenance JSON paths
point to this archive and all 216 reserve pose hashes remain recorded.

The existing generation scripts predate this public/source split and stage their
inputs under `public/assets/fleet`. Before intentionally regenerating artwork,
copy the relevant archived source/reference files to those expected staging
paths; generated runtime outputs should remain under `public/assets/fleet`, and
source inputs should be moved back here before committing.
