# Company Board local telemetry

`company_local_telemetry.ts` is a local, fail-closed producer for certified Mini worker intents. It does not publish a page, contact a broker, acquire a production host lease, ingest/ACK events, or enable Board writes.

## Consumer

```bash
pnpm company:consumer
```

The consumer claims or renews a Mini-only local lease, drains pending intents in lexical lifecycle order, commits authoritative events, rebuilds `tasks.json` by replaying the complete event history, and ACKs intents idempotently. It refuses takeover while another host has an active lease. Remote dispatch and Board UI writes remain disabled.

Run continuously with the installed `company-local-consumer-mini` Hermes cron watchdog; successful ticks are silent and failures alert the origin chat.

## Commands

```bash
pnpm company:telemetry page-start \
  --task-id page-ops-YYYYMMDD-am \
  --run-id page-ops-run-YYYYMMDD-am \
  --title "Prepare AI Creator page draft"

pnpm company:telemetry page-review \
  --task-id page-ops-YYYYMMDD-am \
  --run-id page-ops-run-YYYYMMDD-am

pnpm company:telemetry heartbeat --worker mini --status ready
pnpm company:telemetry status
```

Use `--state-dir /tmp/sandbox` for smoke tests. Production defaults to the Hermes workspace state directory.

## Page Ops lifecycle

`page-start` emits:

1. `task.created`
2. `task.assigned`
3. `queued → claimed`
4. `claimed → planning`
5. `planning → working`
6. `worker.heartbeat(working)`

`page-review` emits:

1. `working → review_requested`
2. `review.requested(pm)`
3. `worker.heartbeat(reviewing)`

It deliberately does not emit `approved`, `done`, or a publish result. Those require a real reviewer/publisher outcome.

## Safety boundary

- Intents are checksum-signed, allowlisted, idempotent and stored with mode `0600`.
- The CLI only queues local intents. A lease-authorized writer must ingest them later.
- Mini is the only Page Ops owner accepted by this adapter.
- Mac/Ice trading telemetry is not emitted from Mini. It must be produced on the owning node after onboarding.
- Live trading and broker credentials are out of scope. Start with market monitoring/paper trading after the remote worker contract is approved.
