# PM-003 Worker Installation Request

PM-003 is a proposal and approval contract only. It never runs a package manager, shell command, installer, network request, Board mutation, or remote dispatch.

## Contract

- Runtime validator: `src/server/company-worker-installation-request.ts`
- JSON Schema: `schemas/company-worker-installation-request.v1.schema.json`
- Security/approval tests: `src/server/company-worker-installation-request.test.ts`

A request must match the full pinned PM-002 identity: worker ID, role, team, home node, execution node, runtime, model, provider, and certification timestamp. The proposed worker must remain in that PM's team, name that PM as manager, use a new non-registered Worker ID, and cannot create another PM identity (PM onboarding remains a separate workflow).

Every proposal records pinned source/version, cost class, license, risk, allowlisted permissions, smoke criteria, uninstall criteria, risks, and mitigations. Unknown cost or license is high risk. Descriptive fields reject command-like values; executable command/script fields are forbidden.

Approval is a separate digest-bound review. Only certified Mini authority can approve a request for a later **manual** installation, and approval must resolve in the source-pinned authenticated owner-attestation registry at `evidence/pm-003/owner-approvals.json`. The current registry is intentionally empty, so callers cannot mint approval by injecting a verifier. Approval still records:

- `installationExecuted: false`
- `boardWriteEnabled: false`
- `remoteDispatch: false`

No real worker or tool installation evidence is bundled here because no installation was requested or executed during PM-003 implementation.
