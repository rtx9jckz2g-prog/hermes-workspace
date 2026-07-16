# MINI-TEAM-004 real role-run evidence

This evidence closes the gap between deterministic workflow fixtures and an explicit bounded local run using real Builder, Reviewer, Researcher, QA, and KM wrappers plus Mini PM/final gates.

## Certified run

- Task: `MINI-TEAM-004-REAL-001`
- Run: `mini-real-roles-20260716`
- Fixture: `false`
- Board UI write: `false`
- Remote dispatch: `false`
- Receipts: 12 ordered, exact-key validated
- Wrapper executions: 7 secret-safe provenance attestations bound to certified runtime/model/provider/node identity
- Authoritative events: 20
- Actors: `builder-mini`, `reviewer-mini`, `researcher-mini`, `qa-mini`, `km-mini`, `mini`
- Final event: `mac-studio:1:20`, `review.approved`, stage `mini`
- Replay: `mac-studio:1:11`; event history stayed 20 → 20
- Canonical evidence digest: `36cd5cb9e432efa8fd961ee8bda8d253c21bcfbcb5dce0fb8850e43b8da837af`
- Stored evidence JSON SHA-256: `7165b0e0c63d5fc92c99e7d02a50c4353b35ffd0d38de2bb5b0e73946bb82f7b`
- Canonical wrapper provenance digest: `2583c8f71e951b7beea80b7fc1caa32aaf57c8e457d16a30465691cb7a8ed517`
- Stored wrapper provenance JSON SHA-256: `7677c97c5b15ab9f71a23cf918e8868c1c6e68801acb09848ff2250cca2c66f3`

## Safety and lineage

`validateCompanyRoleRunSequence()` requires the exact 12-step order, fixed revision chain (`0` initial work, `1` rework through final approval), strictly increasing canonical timestamps, one task/run lineage, and `succeeded` outcome for every certifiable receipt. The adapter rejects every individual successful receipt and accepts success only through an atomic complete-sequence boundary that also validates the bound wrapper provenance before enqueueing any intent. Duplicate intent IDs or any preflight conflict reject the batch without leaving partial pending intents. Failed or timeout receipts can emit only a blocked heartbeat and cannot enter a certified run.

`wrapper-provenance.json` records seven non-empty exit-0 wrapper executions and binds each step to the certified worker registry's runtime, model, provider, execution node, completion timestamp, output byte count, and digest-only artifact reference. Receipts store only bounded role/task/run metadata and digest-only artifact handles. Prompts, raw wrapper output, credentials, secrets, tool transcripts, browser data, and worker private keys are not persisted here. The isolated state directory and per-worker signing keys remain temporary and are not production Board state.

## Review and tests

- Independent Reviewer revision 9 source gate: `APPROVE`, no P0/P1.
- Receipt-producing QA revision 10: `PASS`, 22/22 focused tests.
- KM revision 9 lineage gate: `PASS` for receipts 00–09 and certified runtime lineage.
- Certifier execution: passed with 7 wrapper attestations, 12 receipts, 20 authoritative events, six actors, Mini final approval, and idempotent full-sequence replay.

The committed proof binds observed local wrapper outputs to the receipt-to-intent-to-authoritative-event path. It does not persist raw wrapper content and does not enable Board UI writes, production publishing, remote dispatch, failover, or installation side effects.
