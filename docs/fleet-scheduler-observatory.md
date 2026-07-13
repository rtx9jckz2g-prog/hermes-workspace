# Fleet Scheduler Observatory

The Fleet page consumes secret-safe scheduler summaries from each node snapshot. It never copies prompts, command bodies, environment variables, OAuth credentials, delivery targets or Windows task actions.

## Supported scheduler sources

- **Hermes Cron** — reads `~/.hermes/cron/jobs.json` locally and projects safe job metadata only.
- **OpenClaw Cron** — calls the supported `openclaw cron list` CLI surface. Current OpenClaw stores live cron data in SQLite; do not parse or edit its legacy `jobs.json` path.
- **Windows Task Scheduler** — queries `Get-ScheduledTask` and `Get-ScheduledTaskInfo`. Only non-Microsoft tasks whose name/path contains `OpenClaw`, `Hermes`, `Minisoft` or `AI-`/`AI_` are projected.

Each job reports scheduler, owning node/team, enabled state, schedule, last run, next run and last status. A stale/offline node keeps last-known rows visibly marked stale; it never presents them as live.

## Ice installation

Prerequisites on Ice:

- Python available as `python`
- the workspace repository checked out locally
- OpenClaw CLI authenticated and its Gateway running if OpenClaw schedules are used

From PowerShell in the repository:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install_fleet_collector_windows.ps1
```

This creates the current-user task `Minisoft AI Fleet Node Collector`, runs it every minute, triggers one immediate smoke run, and writes:

```text
%USERPROFILE%\.hermes\fleet\nodes\ice.json
```

Verify without exposing task actions or credentials:

```powershell
python .\scripts\fleet_node_collector.py --node-id ice
Get-Content "$HOME\.hermes\fleet\nodes\ice.json" | ConvertFrom-Json |
  Select-Object id, collectedAt, schedulers
```

If `OpenClaw Cron` reports `unavailable`, verify `openclaw` is on the PATH of the same Windows user running the collector task. If it reports `error`, run `openclaw cron list --json` interactively and repair Gateway/auth connectivity; the collector remains read-only and fail-closed.

## Snapshot safety

- snapshot directory mode is private where the OS supports POSIX modes
- writes are atomic
- maximum 128 jobs per scheduler
- API validation rejects cross-team jobs, unknown fields at every snapshot level, malformed/future-skewed collection timestamps and unsupported scheduler/status values
- scheduler freshness is evaluated separately from node health, so a live node cannot make an old scheduler snapshot look live
- remote nodes send summaries only; Mini must not copy Ice's OpenClaw database or Windows Task Scheduler database
