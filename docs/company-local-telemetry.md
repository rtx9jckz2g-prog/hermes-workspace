# Company Board local telemetry

`company_local_telemetry.ts` is a local, fail-closed producer for certified Mini worker intents. It does not publish a page, contact a broker, acquire a production host lease, ingest/ACK events, or enable Board writes.

## Consumer

```bash
pnpm company:consumer
```

The consumer claims or renews a Mini-only local lease and drains pending intents in lexical lifecycle order. For every intent it authenticates and semantically projects the candidate event before reserving sequence state or appending history. It writes `tasks.json` from that validated candidate projection and only then ACKs the source intent. If task persistence fails after history commit, the pending intent is replayed idempotently on the next drain without allocating another event. Event history is loaded once per batch rather than rescanned for each intent. It refuses takeover while another host has an active lease. Remote dispatch and Board UI writes remain disabled.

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

- Intents use HMAC-SHA256 with a distinct 32-byte key per worker under `worker-intent-keys/<workerId>.key`; key and intent files are mode `0600`. The consumer selects the verification key from the claimed worker identity, so a Builder key cannot authenticate an intent claiming to be Mini. Producers create only the key material they are authorized to hold, while consumers fail closed if a required key is absent, corrupt, or has unsafe permissions. There is no shared-key or unkeyed-checksum fallback.
- Authenticated `actorId` must equal the registered worker. Team, execution node, certification, role, capability, task ownership, and review-stage authority are checked before durable commit. Team reviewers may decide the PM review stage; only Mini/Senior PM may decide the final Mini stage.
- Invalid or unauthorized intents are moved to the non-ACK `rejected/` spool before sequence reservation; they cannot append history, update tasks, or block later valid intents.
- The sequence writer lock records machine host, Board host, PID, lease epoch, and creation time. Fresh/live, foreign-host, or newer-epoch locks fence writers; only a stale lock from a dead PID on the same machine/host and an equal-or-older epoch is recoverable.
- The CLI only queues local intents. A lease-authorized writer must ingest them later.
- Mini is the only Page Ops owner accepted by this adapter.
- Mac/Ice trading telemetry is not emitted from Mini. It must be produced on the owning node after onboarding.
- The workspace owner account remains the installation-administrator trust boundary and can read all local key files. Untrusted worker code must receive only its own key and run under OS/process isolation; do not treat per-worker HMAC as a sandbox against compromise of that administrator account.
- Live trading and broker credentials are out of scope. Start with market monitoring/paper trading after the remote worker contract is approved.
