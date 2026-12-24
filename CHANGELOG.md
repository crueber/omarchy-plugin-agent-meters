# Changelog

## Unreleased

- **Grok Bot's current persistence format.** Grok Bot 1.15+ writes each cache
  entry as a digest-framed `*.kblob` (a JSON key line followed by the JSON
  value) instead of a plain `*.blob`, so the collector now reads both and only
  accepts the `…weekly-usage.cache` slice. Without this a running Grok Bot was
  invisible and an old expired CLI weekly reading stayed shown as stale.
- **Grok's latest unified-billing usage bar.** The collector now reads the
  current Grok billing shape: the credits endpoint's included-usage window
  (`Weekly` or `Monthly`, or absent on a unified-billing account) plus the
  unified account's monthly included quota from `GET /v1/billing`
  (`monthlyLimit` / `used` / `billingPeriodEnd`). An account with only the
  monthly quota shows just that one **Monthly limit** bar; a grandfathered
  weekly account keeps its **Weekly limit** bar; an account that carries both
  shows both side by side. A unified account with no monthly quota yet stays
  on its 0% weekly window, and Omarchy's record maps `Monthly` and `Weekly`
  labels without inventing a second bar. A current or newer Grok Bot reading
  supersedes an expired, stale CLI plan window or Omarchy record — even after
  Grok Bot's 24-hour cache TTL lapses — and deduplicates any `Grok Bot` entry
  already in Omarchy's record.

## 1.5.0 — 2026-12-20

- **Claude asks Anthropic directly first.** The collector reads Claude Code's
  saved sign-in (`~/.claude/.credentials.json`, or under `CLAUDE_CONFIG_DIR`),
  asks `GET https://api.anthropic.com/api/oauth/usage` with it (read-only,
  never renewed) and falls back to `omarchy-agent-usage-claude --limits-only`
  / `~/.local/state/omarchy/agents/usage/claude.json`. The plan label comes
  from Claude Code's profile (`~/.claude.json`) or the credentials, and the
  token never reaches the output or cache.
- **Every model-scoped Claude allowance gets its own row.** Both the direct
  `limits[]` array and legacy `seven_day_<model>` buckets map to unique
  slugged keys (`Session`, `Weekly`, `Opus 5 (1M context) Weekly`, `Fable
  Weekly`, …), deduplicated and ranked after the account windows. The Omarchy
  record path uses the same mapping.
- **Claude's today activity is scanned from its own transcripts.** Typed
  prompts and assistant tokens under `~/.claude/projects/**/*.jsonl` are
  counted incrementally (local day, tool results/meta/subagents/local commands
  excluded, replies deduplicated), kept in
  `~/.cache/agent-meters/claude-activity.json` (0700/0600) with only offsets,
  counts and 64-bit hashes — no prompt text or message ids. Omarchy's record
  activity still wins when present; cache clearing removes this file too.
- **Settings parity with The Agentic Apple.** Settings → Agents now has a drag
  handle per row and **Reset Order**; Thresholds lists **Their pace** first
  and each color has a **Use Default** button; every path/command field has a
  picker button (zenity or kdialog); Advanced can open the cache folder; the
  management key status reports the verified key count or the failure reason.
- **No more percentage in the panel header.** The single highest window across
  all agents read like an overall total and made one full window say 100%;
  each agent's own percentage stays beside its name.
- **Codex and ChatGPT share one allowance.** Since December 2026, OpenAI
  counts ChatGPT and Codex use against the same limits on Plus, Pro and
  Business. On those plans the Codex row now reads *Plus · shared with
  ChatGPT*, from the direct read and from Omarchy's record alike, and a
  weekly-only plan (Pro, Business Premium) shows just its weekly meter.
- Codex windows are named by their length, as Codex's own `/status` names
  them: a 30-day window (seen on a Free account) is **Monthly** instead of *720h window*, and
  daily and annual windows get their own names.
- Codex recognizes more plans: the Enterprise variants `hc_consumption`, `law`
  and `finserv`, and Academic Researchers (`sci`, `sci_plus`).

## 1.4.0 — 2026-12-13

- **Dynamic thresholds.** The panel's Thresholds tab can now color every window
  by its pace instead of how full it is: the share of the window used divided
  by the share of its time gone. A window turns orange at a pace of 100% (on
  course to run out exactly at its reset) and red at 150%; both are
  adjustable (50–400). Nothing is colored until 15% of a window is used, and
  over the last 15% of its time the color holds at the reading from just before
  that point, so spending what is left at the end neither colors nor clears it;
  the gate (0–60) and the hold (0–50) are adjustable too. It is all or nothing
  — `dynamicThresholds`, on by default: either every window is colored by pace
  or none is — and `warnPercent`/`criticalPercent` still drive the static mode
  unchanged. New settings: `paceWarnPercent` (default 100),
  `paceCriticalPercent` (150), `paceIgnoreUsagePercent` (15) and
  `paceLockTimePercent` (15).
- **Every window reports its length.** Each collector now sets `windowMs` —
  5-hour sessions, 7-day weeks, Codex's own window minutes, Grok's plan period,
  the calendar month up to a monthly reset — and `readAt` where the reading
  time differs. A Codex seat's spend cap and OpenCode's Console budgets are
  monthly; Antigravity's model-config quotas carry no window. The cache keeps
  the window lengths and reading times, and remembers the pre-lock readings
  (`paceLocks`, at most 96 entries, recorded on every merge). Old caches load
  with no locks, caches written by 1.4 restore them, and the cache version is
  unchanged.
- **The pace is visible.** In dynamic mode the panel caption and the agent
  tooltip show each window's pace (`pace 140%`, `pace 140% (held)` over the
  last stretch); a window the source marks as limited says so, and a window
  with no known length says that pace is unavailable. OpenRouter stays yellow
  when it is over the previous cycle or average.
- **Tabbed settings.** The panel's settings view now has five tabs: **General**
  (bar style, refresh interval, local activity), **Agents** (show switches and
  drag order), **Thresholds** (mode, sliders and colors, a live preview),
  **Advanced** (the OpenRouter management key and account view, optional paths
  and commands, cache path, clear cache and refresh) and **About** (version,
  homepage, cache path, license, read status). The hero shows a state dot
  beside its mark when a window is warning or critical; Esc cancels an edit,
  the agent list keeps its scroll position, and a failed write is shown on the
  settings page.
- **Security hardening.** The management-key field clears its own text on
  every exit path (submit, Esc, closing settings, leaving the Advanced tab).
  The Antigravity `agy` fallback runs in a unique
  private `0700` temporary directory that is removed afterwards, and its memo
  is written atomically with an owner/mode check and never through a symlink.
  Local JSON reads are capped at 1 MiB; labels are stripped of control
  characters; collector stderr is scrubbed of key-shaped strings before it is
  shown or cached; the cache file is written `0600`; `OPENROUTER_API_KEY` and
  `CODEX_ACCESS_TOKEN` are removed from the collector's environment before any
  child runs; the credential host allowlist is exactly the five hosts used; a
  malformed keyring item is an error instead of a silent fallback; pace locks
  are bounded to 400 days and provider arrays to 32 entries.
- American English spelling in the README and the panel's display text.

## 1.3.0 — 2026-12-01

- **Antigravity support.** Added Google Antigravity (IDE, Desktop App and CLI)
  with its own monochrome arch mark (`marks/AntigravityMark.qml`), bar meters,
  panel section, `showAntigravity` switch and `antigravityHome` override
  (`ANTIGRAVITY_HOME`):
  - prefers a running local Antigravity `language_server` discovered via `ps`
    and Linux `/proc` socket inspection (sockets only) over loopback
    (`127.0.0.1`) Connect-RPC (`GetUserStatus`, `RetrieveUserQuotaSummary`,
    `GetCommandModelConfigs`);
  - falls back read-only when installed to Linux Secret Service
    (`service=gemini username=antigravity`, unwrapping `go-keyring-base64:` and
    hex blobs) or local `antigravity-oauth-token` / `oauth_creds.json` under
    `~/.gemini/antigravity*` against `daily-cloudcode-pa.googleapis.com` with
    versioned ACP `User-Agent: antigravity/acp/2.0.0`, mapping primary
    **Session (5-hour)** (`5h`) and **Weekly (7-day)** (`7d`) limits and
    omitting untouched 0% third-party (`Claude & GPT`) buckets; a disabled
    quota bucket counts as used up (100%, limited) rather than free;
  - when the saved sign-in is lapsed but renewable (*Limits paused*), falls
    back to `agy -p /usage --output-format json --print-timeout 20s` in an
    empty temporary directory at most once every 10 minutes (tracked by a
    non-secret memo file), then re-reads the sign-in in case `agy` renewed it;
    a missing or refused sign-in never starts `agy`.
- **Codex, Grok and OpenCode now ask their services directly.** Each makes the
  same usage request the agent itself makes using its saved sign-in (read-only,
  never renewed) and falls back to the local CLI/log path when that cannot be
  used:
  - **Codex:** `GET https://chatgpt.com/backend-api/wham/usage` with the
    ChatGPT sign-in in `$CODEX_HOME/auth.json`; falls back to
    `omarchy-agent-usage-codex --limits-only`.
  - **Grok:** `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits`
    with the sign-in in `$GROK_HOME/auth.json` (borrowing `subscriptionTier`
    and client version from the newest billing log line); falls back to the
    billing log snapshot.
  - **OpenCode:** `GET https://opencode.ai/zen/go/v1/usage` and
    `{server}/api/policies/current-budgets` with the active `opencode` sign-in
    from `opencode.db` (`sqlite3 -readonly -json`), plus today's SQLite
    activity fallback. When falling back to the CLI, runs
    `opencode api --standalone` first and only talks to the shared service if
    `opencode service status` says it is already running (never auto-starting
    it). Preserves the `limited` flag on rate-limited windows.
- **A token can only reach its own service.** Every HTTPS request carrying an
  `Authorization` header is checked against a fixed exact-host allowlist
  (`USAGE_HOSTS`: `openrouter.ai`, `api.anthropic.com`, `chatgpt.com`,
  `cli-chat-proxy.grok.com`, `opencode.ai`, `cloudcode-pa.googleapis.com`,
  `daily-cloudcode-pa.googleapis.com`) and refused otherwise.
- **No empty `0%` Grok placeholder.** When only Grok Bot is present (without a
  Grok CLI billing snapshot), Grok now shows **Grok Bot weekly** alone instead
  of fabricating an empty `0%` **Weekly limit** row.
- **Hidden agents leave the dropdown panel too.** Switching an agent off in
  Settings now hides it from both the bar and the main dropdown panel;
  re-enable hidden agents from Settings (the gear). If every detected agent is
  switched off, the panel shows an *All agents hidden* state with a direct
  **Open Settings…** button.
- **Manual refresh is never blocked by automatic polls.** Manual refresh now
  tracks its 30-second cooldown separately from background polls, and the
  panel's Refresh button visibly disables with a tooltip during cooldown.
- **Paused/expired limits stay visible as stale.** Merging a fresh *Sign-in
  expired* or *Limits paused* reading over previous limits now keeps those
  limits marked stale until the agent refreshes its own sign-in.

## 1.2.0 — 2026-11-19

- **OpenRouter account-wide with a management key.** Store a key from
  openrouter.ai/settings/management-keys with
  `scripts/set-management-key.sh` (or export `OPENROUTER_MANAGEMENT_KEY`) and
  OpenRouter covers every key on the account:
  - the bar shows the credits left (`$20.81`) and one meter — this month's
    spend against the average monthly spend of the previous N calendar months
    (UTC), yellow with the real percent when over; dollars only without a
    baseline, and this month's spend when OpenRouter reports no credits;
  - the panel shows **All keys · this month** (*$49.93 of $61.20 avg
    (Sep–Oct) · Resets in 11d 7h*), **Credits** (*$20.81 left*, no lifetime
    totals) and the top N keys by spend this month — a meter against a key's
    limit with its daily/weekly/monthly UTC reset, or *$X.XX this month*;
  - the average comes from OpenRouter's analytics, parsed strictly and asked
    at most once per month and window, else from up to twelve months the
    widget has observed itself;
  - new settings `openrouterKeyRows` (default 3, 0–12) and
    `openrouterAverageMonths` (default 2, 0–12; 0 = no meter and no analytics
    request);
  - a failing management key (expired, not allowed, cannot list keys,
    offline) is reported with the last numbers kept, and never silently
    replaced by the inference key.
- **The management key is handled as a credential.** It is read from the
  environment, the Secret Service (`secret-tool`, gnome-keyring on Omarchy),
  or a `0600` file in a `0700` directory under `~/.local/share/agent-meters`
  (loose modes, other owners and symlinks are refused). It is never on a
  command line, in `shell.json`, the cache, IPC output, the collector's JSON
  or error text; the collector removes it from its environment before starting
  any other program. The panel's settings view sets, changes and removes it: a
  masked field hands it to the helper on stdin and is cleared, so it never
  becomes a setting. The settings page still has no field for it.
- **The panel's settings view.** A gear in the panel hero opens a settings
  page with the per-agent show switches (moved out of the agent rows, which no
  longer spend a row on a percentage and a toggle), the OpenRouter management
  key, and steppers for `openrouterKeyRows` and `openrouterAverageMonths`.
  Escape goes back to the agents.
- **Grok Bot without the Grok CLI.** Grok now appears when only the Grok Bot
  desktop app has a reading, with both meters: the plan's **Weekly limit**
  (empty) and **Grok Bot weekly**, and the plan label from the Bot's reading.
- A key with a daily reset is named *Daily* (it read *Monthly*), and a
  per-key daily limit now meters `usage_daily`.
- OpenRouter's cycle history keeps up to twelve completed cycles (a 1.1
  cache's previous cycle carries over) and is kept separately for the per-key
  and account-wide views.
- Every OpenRouter request shares an overall time budget; POST requests have
  the same size and time bounds as GET.
- Offline tests now stub OpenRouter over HTTPS and fake `secret-tool`.

## 1.1.1 — 2026-11-15

- An OpenCode window at its limit is no longer marked stale: it keeps its
  percentage and colour instead of turning into an em dash.
- Grok's plan window is labelled from its own period (daily, weekly or
  monthly) instead of always saying "Weekly limit".
- README rewritten as the full user guide, with predecessor links,
  troubleshooting and marketplace facts; SECURITY.md added.
- `claudeCommand` setting for an absolute path to the Claude collector.
- The OpenRouter key label is reduced to a three-character tail (`key …2eb`),
  including in the cache and screenshots; the API's masked prefix is no longer
  displayed.
- The panel can grow to fit four agents without scrolling on a normal screen.
- Preview is one unified image: the bar meters above the panel, in the style
  of the three predecessor plugins, and it uses invented data only.
- No demo or capture script ships, so there is no temporary copy of live
  caches or settings; marketplace capability notes document the installer and
  runtime scope.
- A fresh install with no cache now fetches as soon as leadership settles
  instead of waiting for the next five-minute poll.
- The panel height cap accommodates five agents on a large screen and still
  clamps to smaller ones.

## 1.1.0 — 2026-11-15

- Codex support: session and weekly limits, code-review windows, model-scoped
  allowances and a Business seat's spend cap, read through Omarchy's Codex
  app-server collector.
- Default bar order is now OpenRouter, OpenCode, Grok, Codex, Claude.
- Per-agent switches in the panel hide an agent from the bar while keeping its
  row and limits readable.
- Drag a row by its grip to reorder the bar; the order is saved with the
  widget.
- Agent marks stay in the theme foreground; meters and percentages keep their
  warning and critical colours.

## 1.0.0 — 2026-11-15

- One bar widget for every AI agent in use: Claude, Grok, OpenCode and
  OpenRouter, each with its own mark and limit meters.
- Automatic selection: an agent appears only when it has a plan, a key or
  usage; per-agent toggles can hide it anyway.
- Claude support with the session (5-hour), weekly (7-day) and Fable weekly
  allowance, read through Omarchy's Claude collector.
- Unified panel with per-agent windows, reset clocks, local activity,
  OpenRouter credits and cycle comparison, and OpenCode Console budgets.
- Provider reads are isolated: one failing endpoint keeps the last good
  numbers and reports its error without blanking the other agents.
- Keys are never cached, logged or passed on a command line.
