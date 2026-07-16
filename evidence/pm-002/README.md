# PM-002 onboarding certification evidence

Generated: 2026-07-15T11:14:20.000Z

These immutable, secret-safe artifacts prove that the Mini, Mac PM, and Ice PM identities each completed the deterministic `PM-002` local sandbox workflow:

1. Mini creates company lineage.
2. The owning Team PM assigns a distinct same-team worker.
3. The worker requests review.
4. The owning PM rejects once with a reason.
5. The worker completes revision 1 and requests review again.
6. The owning PM approves the team gate.
7. Exact Mini senior-PM identity approves the final gate and closes the task.

Each directory contains a canonical manifest, ordered transcript, and receipt. The server verifies all hashes, the observation registry, exact identities, and the independently owner-approved certification-set digest before exposing any PM certification timestamp to the read-only Company Board projection. The installation owner approved digest `d7fc0a2d539d92c67a27d2ab1631b6ecf505e3828cfdb1aea429cf8b07412b9f` in the originating Telegram conversation on 2026-07-15.

## Scope limits

- Mode: `local-sandbox-no-network`
- Company Board writes: disabled
- Remote dispatch: disabled
- No heartbeat or liveness claim
- No production state directory or host lease
- PM-002 does not alter subordinate onboarding authority: `codex-mac` and `ice-page-ops` remain uncertified, while `builder-mini` retains its pre-existing certification metadata
- Remote contract acknowledgements are represented by bounded structured observations and safe handles; raw prompts, unbounded tool logs, credentials, and session data are intentionally excluded

## Verification

```bash
pnpm exec vitest run \
  src/server/company-pm-onboarding-certification.test.ts \
  src/server/company-pm-onboarding-certification-evidence.test.ts \
  src/lib/company-board-view.test.ts
pnpm test:ai-office
pnpm typecheck:ai-office
pnpm check:added-secrets
pnpm build
```
