# AI Office release gate

The repository-wide lint, typecheck, and test suites contain known failures outside AI Office. AI Office therefore uses a strict focused gate in `.github/workflows/ci.yml` plus a baseline-delta gate that rejects any increase in the broader debt.

## Automated CI checks

The `ai-office-quality` job fails closed on:

1. Missing/untracked workflow inputs.
2. Fleet and Company Vitest regressions.
3. Fleet collector and asset-builder Python regressions.
4. Focused AI Office coverage below the configured statement, branch, function, or line thresholds.
5. ESLint errors in Fleet/Company implementation, configs, and acceptance/gate scripts.
6. TypeScript errors in the AI Office compilation boundary.
7. Invalid Fleet runtime assets, hashes, size bounds, technical QA, or provenance metadata.
8. Secret-like material in lines added relative to the PR/push base, including untracked files during local verification.
9. Any increase over the documented repository-wide Vitest failed-file/test, TypeScript diagnostic, or ESLint error/warning baseline.
10. Production dependency advisories at high or critical severity.
11. Production build failure or JavaScript bundle-budget breach.
12. Fleet Playwright acceptance failures on desktop, touch/mobile, stale/degraded sources, reduced motion, keyboard operation, lazy campus loading, or the deterministic 1,152-job scheduler load.
13. Standalone semantic/mobile acceptance or standalone 1,152-job load failure against the production preview.

The gate uses Node 22, pnpm 10, Python 3.12, a frozen lockfile, Playwright-managed Chromium, pinned Fleet asset-verification dependencies, and a 4 GiB Node heap limit. CI uploads coverage, browser traces/reports, preview logs, and load metrics even when a later gate fails.

## Local commands

```bash
pnpm install --frozen-lockfile
python3 -m pip install -r scripts/requirements-fleet-assets.txt

pnpm exec vitest run \
  src/screens/fleet \
  src/server/company \
  src/lib/company \
  src/lib/fleet-state.test.ts \
  src/routes/api/-fleet-state.test.ts

python3 -m unittest scripts.tests.test_fleet_node_collector
python3 -m unittest scripts.tests.test_fleet_asset_builders
pnpm test:ai-office:coverage

pnpm exec eslint \
  src/screens/fleet \
  'src/server/company-*.ts' \
  'src/lib/company-*.ts' \
  src/lib/fleet-state.ts \
  src/lib/provider-usage-types.ts \
  src/routes/api/-fleet-state.test.ts \
  e2e/fleet-observatory.spec.ts \
  playwright.config.ts \
  scripts/fleet-e2e.mjs \
  scripts/fleet-load-e2e.mjs \
  scripts/verify-fleet-assets.mjs \
  scripts/verify-bundle-budgets.mjs \
  scripts/verify-ai-office-baseline.mjs \
  scripts/check-added-secrets.mjs \
  vitest.ai-office.config.ts

pnpm typecheck:ai-office
pnpm verify:fleet-assets:technical
pnpm check:added-secrets -- <integration-base-sha>
pnpm verify:ai-office-baseline
pnpm audit --prod --audit-level high
pnpm build
pnpm verify:bundle-budgets
pnpm test:fleet:e2e

# With a built preview or managed development server available:
FLEET_URL=http://127.0.0.1:4174/fleet pnpm test:fleet:standalone
FLEET_URL=http://127.0.0.1:4174/fleet pnpm test:fleet:load
```

## Technical gate versus production-art approval

`pnpm verify:fleet-assets:technical` is the automated CI gate. It validates the runtime allowlist, hashes, byte/file budgets, deterministic rebuild evidence, and technical QA without pretending that a human approved the art.

`pnpm verify:fleet-assets` is the strict production-release gate. It additionally requires an independent art-checker pass and explicit user visual approval in every provenance manifest. A technically green CI run does not satisfy or manufacture that approval.

Source masters, reference images, contact sheets, and QA animations live under `assets/fleet-source/`; only runtime deliverables and their necessary manifests may live under `public/assets/fleet/`.

## Security and write posture

A green observability gate does **not** enable Company Board writes. `writeEnabled` remains false until authenticated per-worker intents, role/task/review authorization, projection-before-ACK durability, host fencing, stale-lock recovery, final integrated review, and security checks are verified together.

Credentials and worker authentication keys must never be committed. Local key material is generated at runtime, selected only after validating the claimed worker ID, and stored with owner-only permissions.

## Broader baseline

`docs/ai-office-baseline.json` records known repository debt in consistent units. The Vitest metric is the count of `testResults` entries whose file status is `failed`, not Vitest's differently defined `numFailedTestSuites` field. The gate permits improvements but rejects increases; it never rewrites the baseline from the current run.
