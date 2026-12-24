# Agent Meters

One Omarchy bar widget for every AI agent this machine actually uses.
**OpenRouter, OpenCode, Grok, Codex, Claude and Antigravity** each keep their
own mark and their own limit meters; an agent you have no plan, key or usage
for simply stays out of the bar. That is also the default bar order.

![Agent Meters in the Omarchy bar and its panel](preview.png)

All images in this repository are composed from invented data: no real key,
account, workspace, spend, credits or usage figure is shown.

Meters are colored by each window's **pace** by default — the share used
divided by the share of its time gone — so a window that is quietly running
out turns orange or red before it is nearly full. A switch on the Thresholds
tab colors by fullness instead.

Agent Meters is the unified successor to three separate widgets — [OpenRouter
Usage](#predecessors), [OpenCode Go Usage](#predecessors) and [Grok
Usage](#predecessors) — with Codex, Claude and Antigravity added. The
individual plugins remain available if you prefer one agent per widget.

## Contents

- [What you get](#what-you-get)
- [Automatic selection](#automatic-selection)
- [Order, switches and dragging](#order-switches-and-dragging)
- [Each agent in detail](#each-agent-in-detail)
- [How it fetches](#how-it-fetches)
- [Colors and thresholds](#colors-and-thresholds)
- [Install](#install)
- [Use](#use)
- [Settings](#settings)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [Remove](#remove)
- [Predecessors](#predecessors)
- [Development](#development)
- [Marketplace capability notes](#marketplace-capability-notes)
- [Marketplace facts](#marketplace-facts)
- [License](#license)

## What you get

| Agent | Bar | Panel rows |
| --- | --- | --- |
| **OpenRouter** | OpenRouter mark + meter, or dollars; with a management key, the credits left and this month's meter | This cycle's spend against the key's own limit, previous cycle, credits, reset; with a management key, the top keys by spend |
| **OpenCode** | OpenCode mark + up to three meters | 5-hour session, weekly, monthly, Console budgets, today's activity |
| **Grok** | Grok mark + plan and Bot meters | Weekly or monthly plan limit (only the windows the account has), Grok Bot's separate weekly allowance, this week's local activity |
| **Codex** | Codex mark + up to three meters | Session, weekly (shared with ChatGPT on Plus, Pro and Business), monthly, code review, model-scoped allowances, a Business seat's spend cap |
| **Claude** | Anthropic asterisk + up to three meters | Session (5-hour), weekly (7-day), any model-scoped allowance (such as Fable weekly), today's activity |
| **Antigravity** | Antigravity arch + up to three meters | Session (5-hour), weekly (7-day), third-party quota buckets when used |

Every agent gets:

- its mark drawn as a monochrome QML vector, so it follows the theme foreground
  and stays crisp at bar sizes;
- one meter per limit window, colored by that window's pace by default (or by
  how full it is, if you switch pace off), with a caption and tooltip line
  that say the pace;
- a panel section with percentages, meters, reset countdowns and captions;
- an optional local-activity line (today, or this week for Grok);
- a row in the panel's settings with a show switch, and a drag handle in the
  agent list.

The agent marks are deliberately **not** tinted by state. When something is at
its limit, the meter, the percentage and the bar's active state turn urgent;
the mark stays in the theme foreground beside its neighbours.

## Automatic selection

The collector runs once per refresh and reports what each agent's own source
says. The bar only draws the agents that pass:

- **OpenRouter** — appears when a key is found: a [management
  key](#openrouter-management-key) for the whole account, else an inference
  key in `OPENROUTER_API_KEY`, the OpenCode `auth.json`, or OpenCode 2's
  credential store (`opencode auth export`). Keys are never cached by the
  widget.
- **OpenCode** — appears when the installed `opencode` answers with a Go
  allowance.
- **Grok** — appears when Grok's billing service or local snapshot has a
  weekly or monthly reading, or when only the Grok Bot desktop app has a
  reading.
- **Codex** — appears when Codex CLI is signed in to a plan with rate limits.
  An API-key sign-in has no plan limits and stays out of the bar. Since
  December 2026, Plus, Pro and Business share one allowance between ChatGPT
  and Codex, so on those plans the meters count ChatGPT use too and the plan
  reads *Plus · shared with ChatGPT*.
- **Claude** — appears when Claude Code has a plan or limits. The collector
  asks Anthropic's OAuth usage endpoint directly with the saved sign-in in
  `~/.claude/.credentials.json` (or `$CLAUDE_CONFIG_DIR`), falling back to
  `omarchy-agent-usage-claude`. An expired sign-in still appears, labeled
  *Sign-in expired* or *Limits paused*, with the collector's hint.
- **Antigravity** — appears when Google Antigravity (IDE, Desktop App or CLI)
  is running or has a saved OAuth sign-in on this machine.

An agent with no plan, no key and no usage is left out rather than shown as an
empty shell. Detection is per machine: a plugin copied to another computer
shows that computer's agents.

## Order, switches and dragging

- **Default order:** OpenRouter, OpenCode, Grok, Codex, Claude, Antigravity. A
  saved `providerOrder` wins; agents missing from it are appended in the
  default order, so a newly supported agent appears without a settings edit.
- **Drag to reorder:** grab an agent row by the `⠿` grip and drop it where you
  want it. A ghost follows the pointer, an accent line shows the insertion
  point, and the bar icons follow immediately. Dropping on the last row's lower
  half moves the agent to the end.
- **Show switches:** in the panel's settings (the gear), every detected agent
  has a switch, on by default. Turning one off removes it from both the bar and
  the main dropdown panel to save space; re-enable any hidden agent from
  Settings. The hero reports how many agents are hidden, and if every detected
  agent is switched off, the panel offers an **Open Settings…** button.
- Both controls write the same widget settings the settings page exposes
  (`providerOrder`, `show<Agent>`), so the panel and `shell.json` never drift.

## Each agent in detail

### OpenRouter

OpenRouter has no subscription. The widget asks OpenRouter for the key's own
budget with `GET https://openrouter.ai/api/v1/key`; the key is used only in an
HTTPS `Authorization` header. Account credits come from
`GET /api/v1/credits` when OpenRouter reports them.

- **Limited key:** a meter of current cycle spend against the key's limit.
- **No key limit:** the spend in dollars. Once one completed cycle has been
  observed, the previous cycle's spend becomes the effective limit and a meter
  appears. Going over it switches back to dollars and turns yellow.
- **Zero spend:** only the mark is drawn; the popup still opens with the
  zero-spend cycle, limit and reset details.
- **Previous cycle:** exactly one current and one previous cycle are kept. A
  previous cycle is used only when it was observed close to its reset, so a
  partial or missed cycle cannot become a misleading baseline.
- **Reset:** the key's own reset interval and date, monthly by default.

#### OpenRouter management key

An inference key only sees itself. A **management key** sees the whole
account: create one at
[openrouter.ai/settings/management-keys](https://openrouter.ai/settings/management-keys)
and set it from the panel or store it with the helper. Management keys cannot
run completions, but they **can create and delete your API keys**, so the
widget treats one as a credential, not a setting.

From the panel: open Agent Meters, click the gear, and set the key there (the
OpenRouter block on the settings view's Advanced tab). The field is masked
(the eye button reveals it), Enter or the check button stores it, Esc cancels.
The status then says *Management key: set (Secret Service) · Verified · 6 keys*
(or names the error when the account cannot be read) or *set (file)*, and a
trash button removes it. The key never goes into the widget's settings; it is
handed to the helper below on stdin and the field is cleared.

The same thing from a terminal:

```bash
~/.config/omarchy/plugins/crueber.agent-meters/scripts/set-management-key.sh           # paste at the hidden prompt
wl-paste | ~/.config/omarchy/plugins/crueber.agent-meters/scripts/set-management-key.sh  # or pipe it in
~/.config/omarchy/plugins/crueber.agent-meters/scripts/set-management-key.sh --status   # where is it stored?
~/.config/omarchy/plugins/crueber.agent-meters/scripts/set-management-key.sh --remove   # back to the per-key view
```

The helper never takes the key as an argument (argv is readable by every
process through `/proc`), never prints it, and hands it to `secret-tool` on
stdin. The collector looks for a key in this order:

1. `OPENROUTER_MANAGEMENT_KEY` in the environment the shell runs the collector
   with (your login shell);
2. the freedesktop **Secret Service** — gnome-keyring on Omarchy — as the item
   `service=agent-meters account=openrouter-management`
   (`secret-tool lookup service agent-meters account openrouter-management`),
   which is where the helper stores it;
3. the file `${XDG_DATA_HOME:-~/.local/share}/agent-meters/openrouter-management-key`,
   written by `set-management-key.sh --file` (or when no Secret Service
   answers). The directory must be `0700` and the file `0600`, both owned by
   you and neither a symlink; anything else is refused with an error that
   says why. It deliberately lives outside `~/.config`, which many people sync
   as dotfiles.

Note that Omarchy's default keyring is set up **without a password**, so the
Secret Service does not encrypt the key at rest any more than the `0600` file
does (the keyring itself is a file under `~/.local/share/keyrings`); full-disk
encryption covers both. If you protect your keyring with a password, the
Secret Service copy is encrypted while the keyring is locked.

**When a management key is found it takes over** — the inference key is not
used at all. The collector reads `GET /api/v1/keys` (enabled, unexpired keys,
100 per page, at most 10 pages) and `GET /api/v1/credits`, and shows:

- **Bar:** the OpenRouter mark, the credits left (`$20.81`) and one meter —
  this month's spend against the average monthly spend of the previous N full
  calendar months (UTC). Without a baseline there is no meter, only the
  dollars; if OpenRouter does not report credits for the account, the dollars
  are this month's spend. Text style: `$20.81 · 82%`.
- **All keys · this month** — the sum of every key's `usage_monthly`, as a
  meter captioned like *$49.93 of $61.20 avg (Sep–Oct) · Resets in 11d 7h*
  (*(Oct)* for one month, *avg (2 of 3 months)* when fewer months are known).
  Over the average it turns yellow, shows the real percent (say 120%) and says
  *over the 2-month average* (or *over last month*).
- **Credits** — *$20.81 left*: a plain figure, no meter, and no lifetime
  purchase or usage totals.
- **The top N keys by spend this month** (`openrouterKeyRows`, default 3).
  Keys with no spend this month are left out. A key with a spending limit is a
  meter against it with its reset (daily at 00:00 UTC, weekly on Monday 00:00
  UTC, monthly on the 1st); a key without one is *$X.XX this month*. Rows use
  the key's name, else *Key …* and four characters — never OpenRouter's full
  key label.
- **The average** comes from OpenRouter's analytics (`GET
  /api/v1/analytics/meta` to find the cost metric, then one `POST
  /api/v1/analytics/query` for the N months). The answer is parsed strictly;
  anything unexpected means "no analytics", silently. A good answer is cached
  with the widget's numbers and asked again only next month or when N
  changes; an unavailable one is retried at most once a day. Without
  analytics, the widget averages the months it has observed itself (it keeps
  up to twelve completed months). `openrouterAverageMonths` 0 turns the meter
  off and makes no analytics request at all.
- **Errors:** an expired or revoked key (*Management key expired or
  invalid*, with the link to create a new one), a key that is not allowed
  (HTTP 403), an account whose key cannot list keys (HTTP 404, *personal
  accounts may need an organization*), or no network. The widget keeps the
  last good numbers with the error and **does not fall back to the inference
  key**; fix or remove the management key.

The Advanced tab shows *Management key: set (Secret Service | file | env) ·
Verified · N keys* or the reason it could not read the account, or *not set*.
The key button sets or changes it (a masked field; Esc cancels) and the trash
button removes it; the key is never shown again and is not a setting. When the
key comes from `OPENROUTER_MANAGEMENT_KEY`, the panel says so and leaves it to
the environment.

### OpenCode

The collector asks OpenCode's service directly first, using the active
`opencode` sign-in already saved in `~/.local/share/opencode/opencode.db`
(read-only via `sqlite3 -readonly -json`, never renewed): `GET
https://opencode.ai/zen/go/v1/usage` and
`GET {server}/api/policies/current-budgets` (refusing any host other than
`opencode.ai`). On a normal refresh no `opencode` process is started.

When the direct path cannot be used (missing or expired sign-in), it falls back
to `opencode api --standalone GET /api/experimental/usage/limits` — a private
server that exits with the request — and only talks to the shared service if
`opencode service status` confirms it is already running.

The widget shows the 5-hour session, weekly and monthly windows (honoring
`rate-limited` status), any Console budgets, and today's prompts/tokens from
the local OpenCode record or `opencode.db`.

### Grok

The collector asks Grok's billing service directly first using the saved
sign-in in `~/.grok/auth.json` (read-only, never renewed) and takes the plan
label and client version from the newest billing line in
`~/.grok/logs/unified.jsonl`:

- `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits` carries the
  current period's included-usage window (a **Weekly limit** for a grandfathered
  weekly plan, or a **Monthly limit** when that is the period). Its absence of
  `creditUsagePercent` on a unified-billing account means usage is counted
  against the monthly quota instead.
- `GET https://cli-chat-proxy.grok.com/v1/billing` carries a unified-billing
  account's monthly included quota (`monthlyLimit` against `used`, ending at
  `billingPeriodEnd`). If that is the account's only window, the widget shows
  just that one **Monthly limit** bar; if the account still carries both the
  weekly credits and the monthly quota, both are shown side by side. A unified
  account with no monthly quota yet keeps its 0% weekly window.

When the direct path cannot be used (missing or expired token), it falls back
to the log snapshot and then to Omarchy's Grok record (`Weekly` / `Monthly`
labels map to one bar each). Per-turn ledgers under
`~/.grok/sessions/<workspace>/<session>/usage.json` supply local activity.

**Grok Bot** has a separate weekly allowance. Its desktop app caches the reading
under `~/.config/Grok Bot/sand-client-persistence/`: older builds write a small
`<key>.blob` JSON document and current builds write a digest-framed
`<digest>.kblob` whose first line is the JSON key (`…weekly-usage.cache`) and
whose remaining text is that same JSON value. The widget reads the newest small
weekly-usage cache for `percentUsed` and `nextResetMs`. Open Grok Bot to refresh
that cache. A Bot reading past its expiry is shown as stale with an em dash.

Grok Bot on its own is enough: without a Grok CLI snapshot, Grok shows **Grok
Bot weekly** alone (with the plan label from the Bot's reading), without
fabricating an empty 0% weekly row. A current or newer Bot reading also
supersedes an expired/stale CLI plan snapshot or Omarchy record (even after
Grok Bot's 24-hour cache TTL lapses), so an account with just the Bot allowance
shows its one bar rather than an old weekly window beside it.

### Codex

The collector asks Codex's usage endpoint directly first
(`GET https://chatgpt.com/backend-api/wham/usage`) using the ChatGPT sign-in
saved in `$CODEX_HOME/auth.json` (file store, unexpired JWT, read-only, never
renewed). When that cannot be used, it falls back to Omarchy's
`omarchy-agent-usage-codex --limits-only` (Codex app-server RPC). Both paths
produce the same rows:

- the general windows, named by length as Codex's `/status` names them (each
  within 5%): **session** (5 hours), **daily**, **weekly**, **monthly** (30 days)
  and **annual**; Omarchy's `720h window` is read as Monthly. Any of them may be
  missing: Pro and Business Premium have a weekly window only, and a Free
  account has been seen with a single monthly one;
- **code-review** windows when the account has them;
- a **model's own allowance**, titled with its model (`o3 Weekly`), kept as a
  separate row;
- a Business seat's **spend cap** when that is what the service reports;
- the plan, followed by *shared with ChatGPT* on the plans whose allowance
  ChatGPT and Codex share (Plus, Pro and Business, per OpenAI's
  [shared usage limits](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits)).
  The usage response carries no flag for this, so the plan decides.

An API-key sign-in has no plan limits and stays out of the bar. Run
`codex login` to use a subscription plan.

### Claude

Claude's limits come from the same OAuth usage endpoint Claude Code's `/usage`
uses, with Omarchy's collector as the fallback:

```text
GET https://api.anthropic.com/api/oauth/usage
```

The saved sign-in is read from `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`,
used only in that request's `Authorization` header, and never renewed or written
back (Claude Code's refresh tokens are single-use). When it is missing, expired
or the request fails, the collector falls back to
`omarchy-agent-usage-claude --limits-only` and
`~/.local/state/omarchy/agents/usage/claude.json`. The plan label comes from
Claude Code's profile (`~/.claude.json` / `CLAUDE_CONFIG_DIR`) or the
credentials (`Max 5x`, `Pro`, `Team 5x`, …).

- **Session (5-hour)** and **Weekly (7-day)**.
- **Model-scoped allowances** — any model's own allowance the endpoint reports
  in its `limits[]` array or legacy `seven_day_<model>` buckets, each as its
  own meter and row (for example **Fable Weekly**, **Opus 5 (1M context)
  Session**, **Sonnet Weekly**).
- **Today's activity** — typed prompts and assistant tokens from Claude Code's
  transcripts under `~/.claude/projects/**/*.jsonl`. Tool results, subagent
  tasks, meta lines, compaction summaries and local commands such as `/clear`
  are not prompts; replies are counted once across resumed transcripts. The
  scan is incremental and cached in `~/.cache/agent-meters/claude-activity.json`
  with offsets, counts and 64-bit hashes only — no prompt text. Omarchy's
  record activity is used when it has counts.

Sign-in states stay visible in the bar with the last numbers marked stale:
*Limits paused* (the access token lapsed but can still be refreshed by Claude
Code), *Sign-in expired* (run `claude auth login`), and *Waiting for auth*
when `~/.claude` exists without a sign-in. A machine with several Claude
accounts can still use Omarchy's active account selection through the fallback.

### Antigravity

Google Antigravity (IDE, Desktop App and CLI) is read in three tiers:

1. **Running local language server:** discovers a running `language_server` via
   `ps` and Linux `/proc` socket inspection (sockets only) and calls its
   loopback (`127.0.0.1`) Connect-RPC (`GetUserStatus`,
   `RetrieveUserQuotaSummary`, `GetCommandModelConfigs`).
2. **Read-only OAuth fallback:** when no local server answers and Antigravity
   is installed, reads the Secret Service item (`service=gemini
   username=antigravity`, unwrapping `go-keyring-base64:` and hex blobs) or
   local `antigravity-oauth-token` / `oauth_creds.json` under
   `~/.gemini/antigravity-cli` / `~/.gemini/antigravity` (or `antigravityHome`
   / `ANTIGRAVITY_HOME`; later expiry wins) and queries
   `https://daily-cloudcode-pa.googleapis.com` with
   `User-Agent: antigravity/acp/2.0.0`. Primary **Gemini Models** buckets map
   to **Session (5-hour)** (`5h`) and **Weekly (7-day)** (`7d`); untouched 0%
   third-party (`Claude & GPT`) buckets are omitted when the primary limits are
   present, and disabled buckets count as used up (100%, limited).
3. **`agy` CLI fallback when paused:** only when the saved sign-in is lapsed
   but renewable (*Limits paused*), runs `agy -p /usage --output-format json`
   (a client command that uses no model turn) in an empty temporary directory
   at most once every 10 minutes, then re-reads the sign-in in case `agy`
   renewed it. A missing or refused sign-in never starts `agy`.

## How it fetches

One collector process feeds the whole widget. Each provider keeps its own
source, and the collector normalizes them into the same shape:

| Agent | Source |
| --- | --- |
| OpenRouter | Management key (`OPENROUTER_MANAGEMENT_KEY`, `secret-tool`, or the `0600` key file): `/api/v1/keys`, `/api/v1/credits`, `/api/v1/analytics/meta`, `POST /api/v1/analytics/query`. Otherwise `OPENROUTER_API_KEY`, OpenCode `auth.json`, or `opencode auth export`; then `/api/v1/key` and `/api/v1/credits` |
| OpenCode | Direct: `opencode.db` sign-in → `opencode.ai/zen/go/v1/usage` + Console budgets; fallback: `opencode api --standalone GET /api/experimental/usage/limits` (and plain `api` only if `opencode service status` reports it running) |
| Grok | Direct: `~/.grok/auth.json` → `cli-chat-proxy.grok.com/v1/billing?format=credits` (period window; tier/version from newest log line), plus `GET /v1/billing` for a unified-billing account's monthly quota; fallback: `scripts/grok.js` over `~/.grok`, Grok Bot cache, Omarchy `grok.json` |
| Codex | Direct: `$CODEX_HOME/auth.json` → `chatgpt.com/backend-api/wham/usage`; fallback: `omarchy-agent-usage-codex --limits-only` and `~/.local/state/omarchy/agents/usage/codex.json` |
| Claude | Direct: `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json` → `api.anthropic.com/api/oauth/usage`, activity from `projects/**/*.jsonl`; fallback: `omarchy-agent-usage-claude --limits-only` and `~/.local/state/omarchy/agents/usage/claude.json` |
| Antigravity | Local `language_server` loopback Connect-RPC → read-only OAuth (`secret-tool` / `antigravity-oauth-token` / `oauth_creds.json`) against `daily-cloudcode-pa.googleapis.com` → `agy -p /usage` when *Limits paused* (≤ once per 10 min) |

Schedule and caching:

- Automatic refresh: `refreshIntervalSec`, default **5 minutes** (60–3600).
- Manual refresh (Refresh button, middle click, `r`, IPC): at most once every
  **30 seconds**, tracked separately from automatic polls so a background poll
  never blocks a manual click. The Refresh button visibly disables during
  cooldown.
- Failed reads back off from **1 minute up to 10 minutes**.
- The last good result is cached at `~/.cache/agent-meters/usage.json` and
  painted immediately on shell restart; the cache waits out the rest of the
  refresh interval instead of re-reading. It also holds each window's length,
  reading time and the pre-lock pace readings, so pace colors survive a
  restart; a cache from an older version is upgraded on the next read.
- One bar surface exists per monitor, but only an elected leader fetches; the
  other surfaces paint the same cache when they start.
- A failed provider keeps its last good numbers and gains an error; a paused or
  expired read keeps previous limits marked stale. One endpoint being down
  never blanks the other agents.

Claude asks Anthropic directly when its saved sign-in is usable and falls back
to `claudeCommand` when it is not; Codex asks its client config (`codexCommand`
when its collector is used). Set `nodeCommand`, `opencodeCommand`,
`codexCommand` or `claudeCommand` if your shell needs an absolute path.

## Colors and thresholds

Each meter follows its own window. The panel's **Thresholds** tab colors every
window one of two ways — all by how full they are, or all by their pace, never
a mix.

**How full they are** (static, `dynamicThresholds` off):

1. **Red / urgent** — at or above `criticalPercent` (default 90), or a window
   the source marks as limited.
2. **Orange** — at or above `warnPercent` (default 70).
3. **Yellow** — OpenRouter only: the current cycle is over the previous
   completed cycle (with a management key: this month is over the N-month
   average).
4. **Foreground** — everything else.

**Their pace** (dynamic, the default): pace is the share of a window
used divided by the share of its time gone. At 100% the window runs out
exactly when it resets; 40% used two days into a week is a pace of 140%.

1. **Red / urgent** — a capped window at 100%, one the source marks as
   limited, or a pace at or above `paceCriticalPercent` (default 150).
2. **Orange** — a pace at or above `paceWarnPercent` (default 100).
3. **Foreground** — until `paceIgnoreUsagePercent` (default 15) of the window
   is used, so a quick start doesn't light it up, and for a window whose length
   or reset time is unknown, which stays uncolored.
4. Over the last `paceLockTimePercent` (default 15) of a window's time — the
   last 45 minutes of a 5-hour session, the last 25.2 hours of a week — the
   color holds at the reading from just before that point, so spending what is
   left at the end neither colors nor clears it.
5. **Yellow** — OpenRouter, as above. Its month (spend against the average) is
   paced over the calendar month, and a key limit over its own reset period.

Every window's length comes from its source: 5-hour sessions, 7-day weeks,
Codex's own window minutes, Grok's period start and end, and the calendar month
up to a monthly reset. A Codex seat's spend cap and OpenCode's console budgets
are monthly; Antigravity quotas read from its model list carry no window, so
they stay uncolored unless full. The panel's caption and the
agent tooltip show each window's pace (`pace 140%`, `pace 140% (held)` over the
last stretch); a window the source marks as limited says so, and a window with
no known length says that pace is unavailable.

Both pace thresholds are adjustable (50–400), as are the 15% usage gate and the
15% hold. `warningColor` and `criticalColor` override the theme; empty values
keep the theme foreground and urgent color. Agent marks are always the theme
foreground.

## Install

Install it the standard Omarchy way:

```bash
omarchy plugin add https://github.com/crueber/omarchy-plugin-agent-meters --enable
```

The command validates the manifest before installing and enables the widget in
the right bar section.

From a local checkout, the installer does the same deployment:

```bash
cd /path/to/omarchy-plugin-agent-meters
./scripts/install.sh
```

The installer copies the runtime files to
`~/.config/omarchy/plugins/crueber.agent-meters/`, validates the plugin, rescans
the shell, and enables it. Pass a section as the first argument (`left`,
`centerBegin`, `center`, `centerEnd`, `right`) or place it afterwards:

```bash
omarchy plugin enable crueber.agent-meters --section right --after nino.tailscale
omarchy bar move crueber.agent-meters --section right --index 0
```

Saving a runtime file asks the shell to rescan, but QML/JS modules can stay
cached. If the bar keeps showing an older build — most often after changing
`Panel.qml`, `Model.js` or a mark — restart the shell once with
`omarchy restart shell`.

### Requirements

- Omarchy Quattro with the Omarchy shell bar and its Agents panel present.
- Node.js for the collector (`node` on the login-shell PATH, or set
  `nodeCommand`).
- At least one of:
  - an OpenRouter key (`OPENROUTER_API_KEY`, or signed in to OpenRouter through
    OpenCode), or an OpenRouter management key stored with
    `scripts/set-management-key.sh` (uses `secret-tool` from `libsecret`,
    which Omarchy installs, when available);
  - OpenCode v2.x signed in to a workspace with a Go plan
    (`opencode auth list`);
  - Grok CLI with an existing login and at least one session;
  - Codex CLI signed in to a subscription plan (`codex login`);
  - Claude Code signed in (`claude auth login`, or `omarchy agent account list claude`);
  - Google Antigravity (IDE, Desktop App or `agy` CLI) running or signed in.

No elevated privileges, no extra services and no daemon of its own.

## Use

- **Left click** — open or close the panel.
- **Middle click** — refresh every agent now.
- **Right click** — open this plugin's page, or run `onRightClick` if set.
- **Gear** — open the panel's settings (General, Agents, Thresholds, Advanced,
  About); the back arrow returns to the agents.
- **`r`** — refresh while the panel is open.
- **Escape** — close the panel (in settings, go back first).
- **Tab / Shift+Tab** — switch settings tabs while the settings view is open.
- **Drag the `⠿` grip** — reorder agents.
- **Settings switches** — show or hide an agent in the bar.

IPC, useful for scripts and diagnostics:

```bash
omarchy-shell agent-meters text       # one line per visible agent
omarchy-shell agent-meters providers  # visible providers as JSON
omarchy-shell agent-meters refresh
omarchy-shell agent-meters toggle
omarchy-shell agent-meters move grok -1
omarchy-shell agent-meters setupKey   # open settings with the key field focused
```

## Settings

Settings live inline on the widget's `shell.json` entry and are described in
`manifest.json`. Change them from the widget settings UI or with:

```bash
omarchy bar set crueber.agent-meters refreshIntervalSec 600
omarchy bar set crueber.agent-meters barStyle text
omarchy bar set crueber.agent-meters showCodex false --json
```

The panel's settings view (the gear in the panel) has five tabs:

| Tab | What it holds |
| --- | --- |
| **General** | Bar style (Bars, Text, Marks), the refresh interval, the local-activity line |
| **Agents** | Every detected agent with a drag handle and show switch, plus **Reset Order** (bar order can also be changed by dragging in the main panel) |
| **Thresholds** | The mode (**Their pace**, the default, or **How full they are**); the pace or warning/critical sliders; the warning and critical colors (**Use Default** clears them); a live preview |
| **Advanced** | The OpenRouter management key and account view (`openrouterKeyRows`, `openrouterAverageMonths`), the optional paths and commands (Grok home, Grok Bot cache, Antigravity home, OpenCode auth file, Node, OpenCode, Codex, Claude) with a folder/file picker, and a cache row (path, open cache folder, clear cache, refresh) |
| **About** | Plugin name and version, homepage, cache path, license and the read-status line |

![The panel's Thresholds tab: pace mode, the four pace sliders, colors and a live preview](screenshots/settings.png)

The tabs' controls write the same keys to `shell.json` — `barStyle`,
`refreshIntervalSec`, `showActivity`, `show<Agent>`, `providerOrder`, the
threshold and color keys, and the OpenRouter account view — so the panel and
the widget settings UI never drift.

| Key | Default | Meaning |
| --- | --- | --- |
| `barStyle` | `bars` | `bars`, `text` (short percentages per agent) or `icon` |
| `showOpenrouter` | `true` | Show OpenRouter in the bar |
| `showOpencode` | `true` | Show OpenCode in the bar |
| `showGrok` | `true` | Show Grok in the bar |
| `showCodex` | `true` | Show Codex in the bar and panel |
| `showClaude` | `true` | Show Claude in the bar and panel |
| `showAntigravity` | `true` | Show Antigravity in the bar and panel |
| `providerOrder` | `""` | Drag-and-drop order, comma-separated ids; empty uses OpenRouter, OpenCode, Grok, Codex, Claude, Antigravity |
| `refreshIntervalSec` | `300` | Refresh interval (60–3600) |
| `warnPercent` | `70` | Static thresholds: warning at this fullness (pace off) |
| `criticalPercent` | `90` | Static thresholds: critical at this fullness (pace off) |
| `warningColor` | `#f67400` | Empty keeps the theme foreground |
| `criticalColor` | `""` | Empty uses the theme urgent color |
| `nodeCommand` | `""` | Optional path to `node` |
| `authFile` | `""` | Optional OpenCode 1 auth file for the OpenRouter key |
| `grokHome` | `""` | Optional Grok home; default `$GROK_HOME` or `~/.grok` |
| `botHome` | `""` | Optional Grok Bot cache directory |
| `antigravityHome` | `""` | Optional Antigravity home; default `$ANTIGRAVITY_HOME`, `~/.gemini/antigravity-cli`, `~/.gemini/antigravity` |
| `opencodeCommand` | `""` | Optional path to `opencode` |
| `codexCommand` | `""` | Optional path to `omarchy-agent-usage-codex` |
| `claudeCommand` | `""` | Optional path to `omarchy-agent-usage-claude` |
| `showActivity` | `true` | Show the local-activity line per agent |
| `openrouterKeyRows` | `3` | Management key only: how many of the keys with the most spend this month the panel lists (0–12) |
| `openrouterAverageMonths` | `2` | Management key only: months the usage meter averages (0–12; 0 = dollars only, no analytics request) |
| `onRightClick` | `""` | Optional shell command for right click |

The dynamic-threshold keys are:

| Key | Default | Meaning |
| --- | --- | --- |
| `dynamicThresholds` | `true` | Color every window by its pace instead of how full it is ([Colors and thresholds](#colors-and-thresholds)); turn it off for fullness |
| `paceWarnPercent` | `100` | Pace that turns a window orange (50–400) |
| `paceCriticalPercent` | `150` | Pace that turns a window red / urgent (50–400) |
| `paceIgnoreUsagePercent` | `15` | Share of a window used before pace can color it (0–60) |
| `paceLockTimePercent` | `15` | Last share of a window's time over which the color holds (0–50) |

The Agents tab's switches are the same `show<Agent>` keys, written with
`--json` so `shell.json` stores real booleans. Dragging a row's `⠿` handle
reorders the saved `providerOrder`; **Reset Order** clears it back to the
default order.

Each color field accepts a hex value; **Use Default** (the trash button) clears
it to the theme's warning or urgent color. Path fields have a folder/file
picker button when `zenity` or `kdialog` is available; typing a path and
pressing Enter works without them.

The OpenRouter management key is **not** a setting and never goes into
`shell.json`; set it from the Advanced tab or with
`scripts/set-management-key.sh` (see [OpenRouter management
key](#openrouter-management-key)). The Advanced tab's account-view steppers
write `openrouterKeyRows` and `openrouterAverageMonths`; changing the first
redraws immediately, and changing the second redraws from the observed months
at once and asks analytics for the new window on the next allowed refresh.

## Privacy and security

- **Keys are never cached, logged, printed or passed on a command line.** The
  OpenRouter key is used only in an HTTPS `Authorization` header at request
  time. It is read from `OPENROUTER_API_KEY`, OpenCode's credential file, or
  `opencode auth export`.
- **The OpenRouter management key** (which can create and delete API keys) is
  read only from `OPENROUTER_MANAGEMENT_KEY`, the Secret Service, or a `0600`
  file in a `0700` directory (symlinks and loose modes refused). The collector
  removes it from its own environment before starting any other program, sends
  it only to `openrouter.ai` in the `Authorization` header, and scrubs it from
  any error text. It is never in `shell.json`, the widget settings, the cache,
  the IPC output, the collector's JSON or the logs. The only place to type one
  is the panel's masked key field, which hands it to
  `scripts/set-management-key.sh` on stdin and clears it immediately.
- **Local reads:** `~/.grok` (including `auth.json` read-only for the direct
  billing call), the Grok Bot app cache, `$CODEX_HOME/auth.json` and
  `config.toml` (read-only), OpenCode's `opencode.db` (read-only via `sqlite3`)
  and local CLI fallback, Antigravity's running `language_server` on
  `127.0.0.1` and read-only OAuth store (`secret-tool` /
  `antigravity-oauth-token` / `oauth_creds.json`), Claude Code's saved sign-in
  (`<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`, read-only) and
  `~/.claude.json`, Claude Code's transcript files (`projects/**/*.jsonl`, read
  locally only for typed-prompt and token counts), and Omarchy's usage records.
- **Network reads by this plugin:** every authenticated HTTPS request is
  checked against a fixed exact-host allowlist (`openrouter.ai`,
  `api.anthropic.com`, `chatgpt.com`, `cli-chat-proxy.grok.com`, `opencode.ai`,
  `daily-cloudcode-pa.googleapis.com`) and refused for any other host. Saved
  agent sign-ins are strictly read-only and are never renewed. Codex's fallback
  app-server RPC and Claude's fallback are performed by Omarchy's collectors.
- **Cache:** `~/.cache/agent-meters/usage.json` and
  `~/.cache/agent-meters/claude-activity.json` in a mode-`0700` directory,
  written `0600`. `usage.json` holds displayed numbers, reset times, window
  lengths and reading times, the pre-lock pace readings, the masked OpenRouter
  key label, and the OpenRouter cycle history and analytics average. With a
  management key it also holds the per-key rows (key names, spend, limits).
  `claude-activity.json` holds only transcript offsets, counts and 64-bit
  hashes of message/prompt ids for today. No prompts, responses, session text,
  tokens or keys. The only identity it holds is the OpenCode workspace name
  shown as that agent's tier (and, with a management key, the listed OpenRouter
  key names). Delete it at any time.
- **Untrusted text:** every string from a file or network is neutralized before
  display (markup and control characters are stripped, and collector stderr is
  scrubbed of key-shaped strings), percentages are clamped to 0–100, and
  response sizes are bounded.
- The plugin keeps nothing outside
  `~/.config/omarchy/plugins/crueber.agent-meters/` and
  `~/.cache/agent-meters/`; bar layout and settings live in `shell.json`,
  managed by Omarchy. The Antigravity fallback runs `agy` in a private,
  per-run temporary directory under `$TMPDIR` and removes it afterwards. Only
  the helper you run yourself writes the management key (to the Secret Service
  or `~/.local/share/agent-meters/`).

See `SECURITY.md` for reporting and the full data-flow notes.

## Troubleshooting

**No agents in the bar.** Run `omarchy-shell agent-meters text`. If it prints
`no agents`, none of the six sources is configured on this machine. The
panel's empty state names the sign-in paths. If it lists agents but the bar is
empty, check the show switches — the hero reports hidden agents.

**An agent should appear but does not.**

| Agent | Check |
| --- | --- |
| OpenRouter | `opencode auth export` contains an `openrouter` credential, or `OPENROUTER_API_KEY` is set; then `omarchy-shell agent-meters refresh` |
| OpenCode | `opencode auth list`; `opencode api GET /api/experimental/usage/limits` answers |
| Grok | `~/.grok/logs/unified.jsonl` exists; run `grok` once and open `/usage` |
| Codex | `codex login`; an API-key sign-in intentionally has no plan limits |
| Claude | `claude auth login` / `~/.claude/.credentials.json`; `omarchy agent account list claude` for multi-account fallback |
| Antigravity | Open Antigravity or sign in with `agy` / `antigravity`; set `antigravityHome` if credentials live outside `~/.gemini/antigravity*` |

**Claude says "Sign-in expired" or "Limits paused".** Run `claude auth login`
(or start Claude Code, which renews its own sign-in). *Limits paused* means
the access token lapsed but can still be refreshed by starting Claude Code;
*Sign-in expired* needs a new sign-in. The agent stays visible so the meters
return as soon as the sign-in is fixed. If the direct read cannot be used, the
collector falls back to Omarchy's Claude record.

**Grok Bot shows an em dash or "stale reading".** Its cached reading has
expired. Open the Grok Bot desktop app to refresh it.

**OpenCode did not answer.** The endpoint is experimental. Confirm the CLI
works with `opencode api GET /api/experimental/usage/limits`; the collector
also retries once with `--standalone`.

**OpenRouter says "Management key expired or invalid".** Create a new key at
[openrouter.ai/settings/management-keys](https://openrouter.ai/settings/management-keys)
and set it again from the panel's OpenRouter section (or with
`scripts/set-management-key.sh`), or remove it with the trash button (or
`--remove`) to go back to the per-key view. The widget does not switch to the
inference key on its own.

**"…can't list keys (personal accounts may need an organization)".**
OpenRouter answered HTTP 404 for `/api/v1/keys`; remove the management key
with `set-management-key.sh --remove` to use the per-key view.

**"…must be mode 0600" / "…is a symlink" / "…must be mode 0700".** The key
file is refused until it is a regular file you own with
`chmod 600 ~/.local/share/agent-meters/openrouter-management-key` inside
`chmod 700 ~/.local/share/agent-meters`. Rerunning
`set-management-key.sh --file` rewrites both correctly.

**"The Secret Service did not answer".** `secret-tool lookup` took more than
3 seconds, usually because the keyring is locked. Unlock it (Omarchy's default
keyring has no password, so this should not happen there), or store the key
with `set-management-key.sh --file`.

**No usage meter with a management key.** There is no baseline yet: analytics
was unavailable and the widget has not observed a full month. The meter
appears after the first completed month, or set `openrouterAverageMonths` to
`0` to keep dollars only on purpose.

**OpenRouter says "no OpenRouter key found".** Set `OPENROUTER_API_KEY`, sign
in to OpenRouter in OpenCode (`opencode auth login`), or point `authFile` at an
OpenCode 1 credential file. OpenCode 2 users need no extra step: the collector
reads `opencode auth export`.

**"node not found; set the Node executable".** Set `nodeCommand` to the absolute
path of `node`.

**Numbers look old.** Open the panel or run
`omarchy-shell agent-meters refresh`; check `showActivity` and the footer's
"Updated …". Failed checks back off up to 10 minutes.

**The bar still shows an older build after an update.** Restart the shell once:
`omarchy restart shell`.

## Remove

```bash
omarchy plugin disable crueber.agent-meters
~/.config/omarchy/plugins/crueber.agent-meters/scripts/set-management-key.sh --remove  # before removing, if you stored one
omarchy plugin remove crueber.agent-meters --yes
rm -rf ~/.cache/agent-meters
```

The `rm` is optional — it only discards the cached numbers so they do not linger
on disk. A clone of the repository can be deleted as well. The plugin writes
nothing else persistent.

## Predecessors

Agent Meters is the unified version of three plugins that remain available on
their own:

| Predecessor | What it contributes |
| --- | --- |
| [OpenRouter Usage](https://github.com/crueber/omarchy-plugin-openrouter-usage) | Key-limit and dollar modes, previous-cycle comparison, account credits, OpenCode credential handling |
| [OpenCode Go Usage](https://github.com/crueber/omarchy-plugin-opencode-usage) | Session/weekly/monthly Go meters, Console budgets, local activity, standalone retry |
| [Grok Usage](https://github.com/crueber/omarchy-plugin-grok-usage) | Weekly plan meter, Grok Bot's separate allowance, local session ledgers, snapshot age |

The unified widget adds Codex and Claude, one panel instead of three popups,
automatic detection, per-agent switches and drag-to-reorder. In exchange it
shows one compact activity line per agent instead of the individual plugins'
longer 30-day and billing sections — install a predecessor if you want that
deeper local detail for a single agent.

## Development

The repository is the source of truth; the live plugin is
`~/.config/omarchy/plugins/crueber.agent-meters/` and should be updated with
`./scripts/install.sh` rather than edited in place. `AGENTS.md` documents the
architecture and invariants for anyone — human or agent — changing the plugin.

```bash
./scripts/validate.sh     # manifest, required files, offline tests, plugin validate
node scripts/test-model.js
node scripts/test-collect.js
./scripts/install.sh
```

The tests are offline: `test-model.js` covers parsing, window/state math,
pace thresholds and locks, OpenRouter cycle history, ordering, switches and
cache round-trips; `test-collect.js` drives the collector with fake `opencode`,
`claude`, `codex` and `secret-tool` binaries, a temporary HOME, and OpenRouter/
Anthropic answered by `scripts/test-https-stub.js` (preloaded with `node -r`),
so CI needs no real account and no network.

Layout:

```text
manifest.json          plugin id, bar-widget entry point, settings schema
Panel.qml              bar chips, unified panel, tabbed settings, fetch/cache lifecycle
ProviderMark.qml       resolves and themes marks/<Provider>Mark.qml
Model.js               pure parsing, windows, pace, state, cache, poll coordination
marks/                 monochrome vector marks (OpenRouter, OpenCode, Grok, Codex, Claude, Antigravity)
scripts/collect.js     one collector, six provider sources (direct-first + fallbacks)
scripts/claude.js      Claude OAuth probe, model-scoped allowances, transcript activity cache
scripts/grok.js        Grok log/session/Bot reader
scripts/antigravity.js Antigravity local server, Cloud Code OAuth and agy CLI collector
scripts/set-management-key.sh  store/remove the OpenRouter management key (stdin only)
scripts/test-https-stub.js     offline HTTPS answers for the collector tests
scripts/install.sh     deploy to the live plugin directory
scripts/validate.sh    manifest + files + tests + omarchy plugin validate
```

## Marketplace capability notes

This repository ships one installer and no screenshot or demo-capture script.

- **Installer (`installer` capability).** `scripts/install.sh` copies the
  reviewed runtime files into
  `~/.config/omarchy/plugins/crueber.agent-meters/`, validates the manifest,
  rescans the shell and enables the widget. It uses no sudo, no network and no
  build step, and writes nowhere else.
- **No remote build.** The documented install is `omarchy plugin add`; the
  plugin does not fetch or execute code from the network.
- **Local executables.** Runtime reads use only `node`, `sqlite3`, `ps`,
  `opencode`, `agy` (only when Antigravity's sign-in is lapsed & renewable),
  `omarchy-agent-usage-claude` and `omarchy-agent-usage-codex` (each
  configurable, and Claude still reads its own saved sign-in directly first),
  and `secret-tool lookup` (from `libsecret`, 3-second timeout; skipped when
  not installed), plus the local files described above. The optional
  `scripts/set-management-key.sh` helper, run only by the user, calls
  `secret-tool store|clear` and writes nothing but
  `~/.local/share/agent-meters/openrouter-management-key`.
- **Network.** Only the fixed HTTPS allowlist (`openrouter.ai`,
  `api.anthropic.com`, `chatgpt.com`, `cli-chat-proxy.grok.com`, `opencode.ai`,
  `daily-cloudcode-pa.googleapis.com`), always with credentials only in an
  HTTPS `Authorization` header, plus loopback `127.0.0.1` Connect-RPC to a
  running local Antigravity `language_server`.
- **Previews.** `preview.png`, `screenshots/settings.png` and
  `screenshots/bar.png` are composed offline from a synthetic fixture. No real
  key, account, workspace, spend, credits or usage appears. There is no demo or
  capture script to run, and therefore no temporary copies of live caches or
  settings.

## Marketplace facts

- **Plugin id:** `crueber.agent-meters`
- **Name:** Agent Meters
- **Version:** 1.5.0
- **Kind:** `bar-widget` (`Panel.qml`)
- **Category:** AI
- **Aliases:** `agent-meters`, `agents`, `ai-agents`, `openrouter`, `opencode`,
  `grok`, `codex`, `claude`, `antigravity`
- **Default section:** `right`
- **IPC target:** `agent-meters`
- **License:** MIT
- **Source:** https://github.com/crueber/omarchy-plugin-agent-meters
- **Preview:** `preview.png` (bar and panel), `screenshots/settings.png`
  (the tabbed settings view) and `screenshots/bar.png`
- **Validation:** `./scripts/validate.sh` and `omarchy plugin validate`
- **Install / remove:** standard `omarchy plugin add` / `omarchy plugin remove`

## License

MIT. Claude and Anthropic are trademarks of Anthropic; Codex and OpenAI are
trademarks of OpenAI; Grok and xAI are trademarks of their respective owner;
Google and Antigravity are trademarks of Google; OpenCode and OpenRouter are
trademarks of their respective owners. The marks in this repository are traced
monochrome geometry used only to identify the service each meter belongs to.
