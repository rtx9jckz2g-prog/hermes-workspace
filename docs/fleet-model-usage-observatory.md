# Fleet Model Usage Observatory

The AI Office `/fleet` view shows a read-only Model Usage Observatory between the office status strip and Scheduler Observatory.

## Data shown

Each node publishes a secret-safe 30-day aggregate from its local Hermes `~/.hermes/state.db` session ledger:

- session and API-call counts
- input, output, reasoning, cache-read, and cache-write tokens
- up to eight model/provider aggregate lines
- collection timestamp, status, and provenance

`Non-cache tokens · 30d` means `input + output + reasoning`. Cache reads and writes are displayed separately and are not added to the non-cache headline.

The Codex quota strip comes from `/api/provider-usage`. It is explicitly account-wide and must not be interpreted as team allocation, an API invoice, or subscription cost. One slow provider times out independently so it cannot make the whole provider usage endpoint return 503.

## Security boundary

Collectors query aggregate counters only. Snapshots never contain prompts, messages, commands, environment variables, delivery targets, access tokens, refresh tokens, API keys, or credentials.

Schema and API validation reject unknown fields recursively at the usage and model-line levels. Model/provider metadata is canonicalized through a strict identifier grammar and known-prefix/provider allowlist; token-shaped, prompt-like, or credential-like labels become the fixed value `other`. The public Fleet state projects only validated fields.

## Truth and freshness

- `reported`: counters read from the owner node's Hermes ledger.
- `unavailable`: no compatible ledger could be read; all counters and model lines must be empty.
- The UI computes usage freshness independently from node presence and scheduler freshness.
- Usage is fail-closed: if the owner-node snapshot or usage sample is older than the two-minute live window, malformed, offline, or future-skewed, the public projection replaces it with zeroed `unavailable` data and renders no counters/models.
- No cross-node or per-worker usage split is estimated.
- No token count is labeled as actual billed cost.

## Deployment

Deploy `scripts/fleet_node_collector.py` to each node and run its existing scheduled collector. During rolling deployment, old snapshots without `usage` remain valid and render `unavailable` until the node upgrades.
