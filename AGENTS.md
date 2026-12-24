# AGENTS.md

Agent Meters — one Omarchy shell bar widget for the AI agents a machine
actually uses (OpenRouter, OpenCode, Grok, Codex, Claude and Antigravity). It
reuses the collectors and marks of the three single-agent plugins it replaces,
adds Codex, Claude and Antigravity, and keeps agents with no plan, key or usage
out of the bar.

## Layout

- `manifest.json` — plugin id `crueber.agent-meters`, bar-widget entry, settings.
- `Panel.qml` — bar chips and the unified panel; fetch/cache lifecycle; the
  tabbed settings view (General, Agents, Thresholds, Advanced, About).
- `ProviderMark.qml` — resolves and themes `marks/<Provider>Mark.qml`.
- `Model.js` — pure helpers: parsing, window/state computation,
  pace evaluation and locks, merge (including paused/expired stale
  preservation), OpenRouter cycle history, cache, poll coordination
  (`canFetch`).
- `marks/` — monochrome vector marks, each taking `markSize` and `color`
  (`OpenRouterMark`, `OpencodeMark`, `GrokMark`, `CodexMark`, `ClaudeMark`,
  `AntigravityMark`).
- `scripts/collect.js` — the single collector. Enforces `USAGE_HOSTS` on every
  authenticated HTTPS request, tries direct-first HTTPS reads where supported,
  and normalizes every provider to `{ id, name, available, tier, status, hint,
  error, source, limits[], activity, money, budgets[] }`.
- `scripts/claude.js` — Claude helper: saved OAuth credential read (never
  refreshed), usage payload → session/weekly/model-scoped limits, incremental
  transcript activity scan and cache (`~/.cache/agent-meters/claude-activity.json`,
  offsets/counts/hashes only).
- `scripts/grok.js` — Grok log/session/Bot reader (also required by
  `collect.js`); reports a Grok Bot-only reading (`source: "grok-bot"`) with
  only the Bot meter (no empty 0% placeholder).
- `scripts/antigravity.js` — Antigravity collector: local `language_server`
  discovery via `ps` + Linux `/proc` sockets → read-only OAuth from Secret
  Service (`service=gemini username=antigravity`) or local credential files
  against `daily-cloudcode-pa.googleapis.com` → `agy -p /usage` fallback (at
  most once every 10 minutes via non-secret memo file) when lapsed & renewable.
- `scripts/set-management-key.sh` — stores/removes the OpenRouter management
  key (Secret Service, or the 0600 file); reads it from stdin/tty only.
- `scripts/test-model.js`, `scripts/test-collect.js` — offline tests;
  `scripts/test-https-stub.js` is the `node -r` preload that answers HTTPS
  requests in tests (never shipped).
- `scripts/install.sh`, `scripts/validate.sh`.

## Data sources

| Provider | Source |
| --- | --- |
| Claude | Direct first: `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json` OAuth access token (read-only, unexpired) → `GET https://api.anthropic.com/api/oauth/usage` (`anthropic-beta: oauth-2025-04-20`), plan label from `~/.claude.json`/`.credentials.json`; activity from `projects/**/*.jsonl`; falls back to `omarchy-agent-usage-claude --limits-only` and `~/.local/state/omarchy/agents/usage/claude.json` |
| Codex | Direct first: `$CODEX_HOME/auth.json` ChatGPT JWT (file store, unexpired) → `GET https://chatgpt.com/backend-api/wham/usage`; falls back to `omarchy-agent-usage-codex --limits-only` and `~/.local/state/omarchy/agents/usage/codex.json` |
| Grok | Direct first: `$GROK_HOME/auth.json` (`https://auth.x.ai`, unexpired) → `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits` (tier and `ver` from newest log line) and, for a unified-billing account, `GET /v1/billing` (`monthlyLimit` / `used` / `billingPeriodEnd`), showing only the weekly/monthly windows the account has; falls back to `scripts/grok.js` over `~/.grok`, Grok Bot `*.blob` / `*.kblob`, and Omarchy `grok.json` |
| OpenCode | Direct first: active `opencode` credential from `opencode.db` (`sqlite3 -readonly -json`) → `GET https://opencode.ai/zen/go/v1/usage` + `{server}/api/policies/current-budgets`; falls back to `opencode api --standalone GET /api/experimental/usage/limits` (and plain `api` only when `opencode service status` prints a URL) |
| Antigravity | Local `language_server` via `ps` + `/proc` sockets → loopback `127.0.0.1` Connect-RPC; else read-only Secret Service (`service=gemini username=antigravity`) or `antigravity-oauth-token` / `oauth_creds.json` under `antigravityHome` / `$ANTIGRAVITY_HOME` / `~/.gemini/antigravity*` → `POST https://daily-cloudcode-pa.googleapis.com/v1internal:{loadCodeAssist,retrieveUserQuotaSummary,fetchAvailableModels,retrieveUserQuota}` (`User-Agent: antigravity/acp/2.0.0`); else when lapsed & renewable (*Limits paused*), `agy -p /usage --output-format json` (at most every 10 min) and re-read credentials |
| OpenRouter | Management key (`OPENROUTER_MANAGEMENT_KEY` → `secret-tool lookup service agent-meters account openrouter-management` → `$XDG_DATA_HOME/agent-meters/openrouter-management-key`, 0600 in 0700, no symlinks): `/api/v1/keys`, `/api/v1/credits`, `/api/v1/analytics/meta`, `POST /api/v1/analytics/query`. Else `OPENROUTER_API_KEY`, `auth.json`, or `opencode auth export`, then `/api/v1/key` + `/api/v1/credits` |

Claude's direct payload is already percentages: `five_hour` → `session`,
`seven_day` → `weekly`, the `limits[]` array's model-scoped entries and
non-null legacy `seven_day_<model>` buckets → one row per model (key = model
slug, plus the window when it is not weekly), matching The Agentic Apple's
`Claude.swift`. Omarchy's record labels carry the same model/window shape
(`Fable Weekly`, `Opus 5 (1M context) Session`), and its payload is scaled by
100 when all values are ≤ 1.5. Direct and record paths dedupe by key and rank
session, weekly, model-scoped, monthly, other. Transcript activity counts typed
prompts (no tool results/meta/sidechains/local commands) and assistant tokens
(x4 usage fields) once per message+request in local-day buckets.

Codex comes from its app-server RPC: a window's length names it as Codex's
`/status` does (`codexWindowSpan`, ±5%: 5 h, day, week, 30 days, 365 days →
`session`, `daily`, `weekly`, `monthly`, `annual`; others `Nh window`, and
Omarchy's `Nh window` labels are renamed the same way by `codexNamedLabel`).
A Business seat can report `Spend limit`, and a model's own allowance carries
its name in `title` (`o3 Weekly`), which maps to a `scoped-` key.
`CODEX_BASE_ORDER` sorts the general windows and review before the scoped
ones. Any window may be absent (Pro and Business Premium: weekly only; a Free
account was seen with one monthly window). The tier is `codexTierName` (direct) or `codexTierFromLabel`
(Omarchy's `tierLabel`): the plan plus ` · shared with ChatGPT` for
`CODEX_SHARED_PLANS` (Plus, Pro, Business), whose allowance ChatGPT and Codex
share since December 2026; the wire has no flag for it. The Agentic Apple's
`Codex.swift` mirrors this exactly. An API-key sign-in has no plan limits and
stays hidden.

## Pace

Dynamic thresholds (`dynamicThresholds`) color each window by pace, the share
used over the share of its time gone. `Model.pace*` evaluates it;
`Model.paceText` adds the caption. Every collector reports a window's length as
`windowMs` (milliseconds; 0 = unknown, at most 400 days) and may report its own
`readAt`:

- **OpenRouter** key rows from their reset interval (`intervalMs`); the
  account-wide month from `money.resetInterval` + `money.resetsAt`.
- **OpenCode** session 5 h, week 7 d, month the calendar month ending at
  `resetsAt`; Console budgets are monthly and carry `resetsAt` when the route
  provides it.
- **Grok** plan: `resetsAt - periodStart` when both are known, else month to
  reset, day 1 d, otherwise 7 d; Grok Bot is 7 d with the Bot reading's own
  `readAt`.
- **Codex** `windowDurationMins * 60_000`; a seat's spend cap is the month to
  its reset.
- **Claude** session 5 h, weekly 7 d, model-scoped windows by their window
  (Session 5 h, Weekly 7 d, Monthly the calendar month to its reset), account
  monthly the calendar month to its reset.
- **Antigravity** session/weekly/daily/monthly have windows; model-config
  quotas have none.

The usage cache remembers the reading from just before each window's lock point
as `paceLocks` (`{ provider, key, resetsAt, percent, elapsed }`, at most 96,
sanitized), so the last `paceLockTimePercent` of a window holds its color.

## Invariants

1. Never print, cache, renew, or pass a key/token on a command line. Saved
   agent tokens (OpenRouter, Claude, Codex, Grok, OpenCode, Antigravity) are
   read-only and transient: never refreshed (agents use single-use refresh
   tokens), sent only in an HTTPS `Authorization` header, and only to a host in
   `USAGE_HOSTS` (enforced by `httpsRequest`). Claude's saved token comes only
   from `.credentials.json` under `CLAUDE_CONFIG_DIR`/`~/.claude`; its
   activity cache holds offsets, counts and hashes, never transcript text.
   The OpenRouter management key additionally
   never goes into settings, manifest defaults, IPC output, the collector's
   JSON or error text (`scrub`); `collect.js` deletes
   `OPENROUTER_MANAGEMENT_KEY` from its environment before spawning anything.
   The one input for it is the panel's masked field: it lives only in
   `keyDraft`/`keyProc.pending`, goes to `scripts/set-management-key.sh` on
   stdin, and is cleared on submit, Esc, leaving the Advanced tab, and process
   exit (the field's own text is cleared too: typing breaks its binding).
   Never put it in a `setting()` key (that flows into `shell.json`), an IPC
   payload, a command line, the cache or the logs. Do not add a configurable
   API host or base URL
   (that would redirect where keys are sent). Tests stub HTTPS with
   `node -r scripts/test-https-stub.js`, never with a production override.
2. `available` decides the bar. Do not add a provider that has neither a
   plan/limits nor a detected credential.
3. Limits are clamped 0–100 and resets are epoch milliseconds.
4. OpenRouter history keeps one current and up to 12 completed cycles (most
   recent first, `previous` = the first) and a `scope` (`key` or `account`);
   a completed cycle is only kept when observed within six hours of its end,
   and a change of scope starts a new series. 1.1 caches (`previous` only)
   migrate in `normalizeHistory`; do not bump `CACHE_VERSION` for this.
5. Failed provider reads keep their last good numbers and gain `error`; paused
   or expired reads (*Sign-in expired*, *Limits paused*) keep previous limits
   marked `stale` (`Model.mergeProviders`).
6. Any text from a file or network goes through `plain()` before display;
   `plain()` also strips C0/C1 control characters (except newline and tab), so
   labels cannot carry terminal escapes into the `text` IPC. Collector stderr
   goes through `scrubText()` before it is shown or cached.
7. `availableProviders` is every available agent in `providerOrder` order;
   `visibleProviders` removes the ones whose `show<Agent>` setting is false
   from `availableProviders`; `panelProviders` lists `visibleProviders` (hidden
   agents leave the main panel too; unkeyed OpenRouter is appended only when at
   least one agent is shown and `showOpenrouter` is not false);
   `settingsProviders` lists `availableProviders` plus unkeyed OpenRouter so
   hidden agents can always be re-enabled in the settings view (`settingsOpen`,
   the hero gear). Per-agent switches call
   `omarchy bar set crueber.agent-meters show<Agent> true|false --json`.
8. Manual refresh cooldown (30 s) is tracked separately from automatic polls
   (`lastManualAttemptMs` / `refreshCoolingDown`) so a background poll never
   swallows a manual click. A missing cache must fetch once leadership settles;
   do not leave the first read to the five-minute poll. `Component.onCompleted`
   and the five-second election timer both ask for the read when no provider is
   loaded.
9. Bar order is the widget's `providerOrder` setting (comma-separated ids).
   The panel's drag handle reports a drop index in section coordinates;
   `Model.reorderInsert` returns the full order (keeping hidden agents in
   place) and the panel persists it through
   `omarchy bar set crueber.agent-meters providerOrder ...`. `orderedProviders`
   appends any unnamed agent in the default order, so new providers appear
   without a settings edit.
10. A management key takes precedence over the inference key, and a failing
   or unreadable one (HTTP error, refused key file, Secret Service timeout)
   reports its error with no fallback. Account-wide money has
   `scope: "account"`; its rows are `limits` (`credits`, then `key-…`, value
   rows carry `amount`). The collector always returns up to 12 key rows;
   `openrouterKeyRows` is applied in `Model.windowsFor` only. The bar shows the
   credits figure and only the month meter (`barWindows`).
11. The analytics baseline is `money.baseline` `{ month, months, average,
   checkedAt }` (average 0 = unavailable). The widget passes it back with
   `--openrouter-baseline` so analytics is asked at most once per (month, N)
   (failures: once a day); `openrouterAverageMonths` 0 makes no analytics
   call. A setting change goes through `requestFetch("auto")`, never
   `spawnFetch`. The baseline is used only for the month of
   `money.resetsAt - 1` and the current N; otherwise the account-scoped
   history is averaged.
12. Dynamic thresholds are all or nothing and on by default: with
   `dynamicThresholds` every window is colored by pace or none is, and
   `warnPercent`/`criticalPercent` are then unused. Pace is used ÷ elapsed
   (the share of the window used over the share of its time gone): warn 100
   and critical 150 by default (settings 50–400). A limited window and a
   capped window at 100% are always critical.
   Below `paceIgnoreUsagePercent` (15, 0–60) nothing is colored, and over the
   last `paceLockTimePercent` (15, 0–50) the state comes from the remembered
   pre-lock reading (`held`). `windowMs` (0 = unknown,
   ≤ 400 days) and `readAt` (> 0) are validated, and a window's own `readAt`
   wins over the provider's. Locks (`{ provider, key, resetsAt, percent,
   elapsed }`, at most 96) are recorded after every merge, even in static
   mode, and persist as top-level `paceLocks` in the usage cache; old caches
   load with none and `CACHE_VERSION` does not change. Derived
   `pace`/`paceLocked` are never persisted.

## Testing

```bash
./scripts/validate.sh
node scripts/test-model.js
node scripts/test-collect.js
omarchy plugin validate ~/.config/omarchy/plugins/crueber.agent-meters
omarchy-shell shell rescanPlugins
omarchy-shell agent-meters text
```

`test-model.js` should cover pace evaluation, the gate and hold, lock recording
and the `paceLocks` cache round-trip; `test-collect.js` should assert each
provider's `windowMs` and `readAt`.

Cache: `~/.cache/agent-meters/usage.json` and
`~/.cache/agent-meters/claude-activity.json`; neither may contain key material
or prompt text, and Clear Cache removes both. The Claude activity cache is
`0700` directory/`0600` file. Logs: `journalctl --user -t omarchy-shell --since "-2 min" | grep -i agent-meters`.
