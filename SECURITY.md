# Security

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on this repository
(Security → Report a vulnerability) instead of a public issue. Include the
plugin version, your Omarchy version, what you observed, and the smallest
reproduction you can. You should get an acknowledgement within a few days.

## Trust model

Omarchy shell plugins run as unsandboxed code inside the long-lived
`omarchy-shell` process. Install Agent Meters from this repository or the
Omarchy marketplace, and review changes like any other shell plugin.

## What this plugin reads

- `OPENROUTER_API_KEY`, the OpenCode credential file (`auth.json`), or the
  output of `opencode auth export`.
- An OpenRouter **management key**, from `OPENROUTER_MANAGEMENT_KEY`, the
  Secret Service (`secret-tool lookup service agent-meters account
  openrouter-management`), or
  `${XDG_DATA_HOME:-~/.local/share}/agent-meters/openrouter-management-key`.
- OpenCode's SQLite store (`opencode.db`, read-only via `sqlite3 -readonly
  -json`) for the active `opencode` sign-in and today's prompt/token counts,
  and as fallback OpenCode's local API through `opencode api --standalone`
  (or `opencode api` only when `opencode service status` says it is already
  running).
- `~/.grok/auth.json` (read-only: `key`, `expires_at` and `user_id` of the
  `https://auth.x.ai` entry for the direct billing call), `~/.grok` billing
  logs and per-turn session ledgers, and the Grok Bot app's small cached JSON
  blob.
- `$CODEX_HOME/auth.json` and `config.toml` (read-only: file-stored ChatGPT
  access token and account ID for the direct usage call), and as fallback
  `omarchy-agent-usage-codex` / `~/.local/state/omarchy/agents/usage/codex.json`.
- Claude Code's saved sign-in (`<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`,
  read-only: access token, expiry and plan type, never refreshed), its profile
  (`~/.claude.json` / config dir) for the plan label, and its transcripts
  (`projects/**/*.jsonl`, read locally only to count typed prompts and
  assistant tokens; nothing but counts, offsets and hashes is cached).
- Omarchy's display-ready agent records under
  `~/.local/state/omarchy/agents/usage/`, and the output of
  `omarchy-agent-usage-claude` (fallback when the direct Claude read is unusable)
  and `omarchy-agent-usage-codex`.
- Google Antigravity: running `language_server` processes via `ps` and Linux
  `/proc` socket inspection (sockets only; loopback `127.0.0.1` Connect-RPC);
  when not running, read-only OAuth credentials from the Secret Service
  (`service=gemini username=antigravity`) or `antigravity-oauth-token` /
  `oauth_creds.json` under `~/.gemini/antigravity*` (`ANTIGRAVITY_HOME` /
  `antigravityHome`); and only when that sign-in is lapsed but renewable
  (*Limits paused*), `agy -p /usage --output-format json` in an empty temporary
  directory at most once every 10 minutes.

No prompt or response text is written into the widget's cache or displayed.
Claude Code's transcript lines are read locally in memory only to count typed
prompts and assistant tokens; the cache stores hashes, offsets and counts.
The only account-level labels shown and cached are the OpenCode workspace name
(displayed as that agent's tier, with the plan beside it, e.g. `workspace ·
Go`), Omarchy's Claude plan label, and — with a management key — OpenRouter key
names, spend and limits (see [Secrets](#secrets)). Saved agent tokens are
strictly read-only and are never refreshed or written back.

## Network access

Every HTTPS request carrying an `Authorization` header is checked against a
fixed exact-host allowlist (`USAGE_HOSTS` in `scripts/collect.js`; HTTPS only,
default port 443, no userinfo, no redirects) and refused for any other host:

- `https://openrouter.ai`: per-key `GET /api/v1/key` and `GET /api/v1/credits`
  (optional); management-key `GET /api/v1/keys?offset=N` (at most 10 pages),
  `GET /api/v1/credits`, and `GET /api/v1/analytics/meta` + `POST
  /api/v1/analytics/query` (at most once per month and averaging window for a
  good answer, at most once a day after a failed one, and never when
  `openrouterAverageMonths` is 0).
- `https://api.anthropic.com`: `GET /api/oauth/usage` (Claude direct read with
  the saved Claude Code OAuth token, `anthropic-beta: oauth-2025-04-20`;
  skipped when the token is expired).
- `https://chatgpt.com`: `GET /backend-api/wham/usage` (Codex direct read with
  the saved ChatGPT access token).
- `https://cli-chat-proxy.grok.com`: `GET /v1/billing?format=credits` (Grok
  direct read with the saved CLI token for the current period's included
  usage), and `GET /v1/billing` for a unified-billing account's monthly included
  quota.
- `https://opencode.ai`: `GET /zen/go/v1/usage` and
  `GET /console/api/policies/current-budgets` (OpenCode direct read with the
  saved sign-in; any non-`opencode.ai` server address in `opencode.db` is
  refused).
- `https://daily-cloudcode-pa.googleapis.com`: `POST /v1internal:{loadCodeAssist,retrieveUserQuotaSummary,
  fetchAvailableModels,retrieveUserQuota}` (Antigravity read-only OAuth
  fallback).
- Loopback `127.0.0.1` only: Connect-RPC POST to a running local Antigravity
  `language_server` (self-signed TLS accepted strictly for `127.0.0.1`).

Every HTTPS request has a 15-second timeout, a 1 MB response cap, and a 16 KB
request-body cap (4 KB for OpenRouter analytics), and scrubs credentials from
any transport error. Codex's fallback app-server RPC is made by Omarchy's
collector.

There is no telemetry and no analytics.

## Secrets

- Keys and tokens are never printed, renewed, cached in the widget's cache,
  written to `shell.json`, or passed on a command line.
- Saved tokens are re-read at request time and dropped after the request.
- The cache at `~/.cache/agent-meters/usage.json` (mode `0600` in a mode-`0700`
  directory), the Claude transcript scan at
  `~/.cache/agent-meters/claude-activity.json` (mode `0600`; only day, file
  offsets/counts, prompt/reply 64-bit hashes and anonymous counts, never text
  or token ids), and the non-secret `~/.cache/agent-meters/antigravity-cli.json`
  10-minute cooldown memo (mode `0600`, written atomically) contain only
  displayed numbers, reset times, window lengths, the pace locks (the pre-hold
  reading of each threshold window), the masked OpenRouter key label,
  OpenRouter cycle history/analytics average, and (with a management key)
  listed key names, spend and limits.

### The OpenRouter management key

A management key can create and delete the account's API keys, so it gets the
strictest handling in the plugin.

**Storage, in the order the collector looks:**

1. `OPENROUTER_MANAGEMENT_KEY` in the collector's environment. The collector
   copies it once at start-up and deletes it from its own environment before
   it starts any other program (`opencode`, `secret-tool`, the Omarchy
   collectors, `grok.js`), so no child inherits it.
2. The freedesktop Secret Service (gnome-keyring on Omarchy), item
   `service=agent-meters account=openrouter-management`, read with
   `secret-tool lookup` (only those attributes are on its command line; the
   secret comes back on stdout; 3-second timeout, stderr discarded — the same
   pattern Omarchy's own `omarchy-agent-usage-agy` uses).
3. `${XDG_DATA_HOME:-~/.local/share}/agent-meters/openrouter-management-key`.
   The directory is checked with `lstat` (a real directory, owned by you, mode
   `0700`); the file is opened with `O_NOFOLLOW | O_NONBLOCK` and checked
   through the open descriptor (a regular file, owned by you, no group or other
   permission bits, at most 4 KB). Anything else is refused with an error and
   no other key is tried. The file sits under `~/.local/share` rather than
   `~/.config` because Omarchy treats `~/.config` as user configuration that
   people version and sync as dotfiles, and its own plans keep delete-capable
   credentials out of it.

Omarchy's default keyring is created **without a password**
(`install/user/default-keyring.sh`), so on a stock install neither option
encrypts the key at rest beyond full-disk encryption; both are readable by
processes running as you, which is the plugin's trust boundary anyway.

**Writing it.** `scripts/set-management-key.sh` reads the key from the
terminal with echo off (or from a pipe), never from its arguments (it refuses
any unknown argument without echoing it), validates its shape, and passes it
to `secret-tool store` on stdin through a shell builtin, so it never appears
in any process's argv (`/proc/<pid>/cmdline` is world-readable). With
`--file`, or when no Secret Service answers, it writes the file through a
`0600` temporary file in the `0700` directory and renames it into place. It
removes the copy in the other location so only one remains. `--remove`
deletes both.

The panel's settings view (the gear) runs the same helper. Its masked
`TextField` holds the key only in a transient QML property (never in a
`setting()` key, which is what flows into `shell.json`); on submit the property
is handed to the helper's stdin and cleared, the field is hidden, and only the
helper's exit status is read. The panel never displays or logs the key. The
generic widget-settings page (and `shell.json`) still has no field for it. As
with any password typed into a window, a screen recorder or a screenshot taken
while the field is revealed can capture it, which is why the field starts
masked and is cleared on submit or Esc, when the settings view closes, and
when leaving the Advanced tab.

**Use.** The key is sent only to `https://openrouter.ai` in the
`Authorization: Bearer` header. Error messages from the network or from
OpenRouter are scrubbed of the key (and of anything shaped like an
`sk-or-…` key or a `Bearer` value) before they reach the output.

**Never stored or shown:** not in `shell.json`, widget settings or manifest
defaults; not in the cache; not in the collector's JSON output, the logs or
stderr; not in `omarchy-shell agent-meters text|providers`; not on any
command line. The output and the panel only say where the key came from
(`env`, `Secret Service` or `file`). A failing management key keeps the last
good account-wide numbers with its error and never silently falls back to the
inference key.

## Text and inputs

All strings that come from a file or a network response are neutralised before
display, percentages are clamped to 0–100, collection sizes are bounded (at
most 1,000 listed keys and 12 key rows), and HTTP responses are size- and
time-limited. OpenRouter analytics answers are parsed strictly: an unexpected
row count, a negative or non-numeric figure, a date outside the asked range or
a truncated answer all mean "no baseline". The analytics baseline the widget
passes back to the collector on its command line is display data only
(month, months, average, time checked) and is validated by a strict pattern. Plugin settings are read through
Omarchy's widget API and never interpolated into a shell command without
quoting.

## Preview images

`preview.png`, `screenshots/settings.png` and `screenshots/bar.png` are composed
offline from invented data. No real key, account, workspace, spend, credit or
usage figure appears in them. The repository ships no demo or screenshot-capture
script, so there is no code path that copies live caches or settings into a
temporary directory.

## Supported versions

Fixes land on `main` and in the latest release. The marketplace version is the
supported one; older checkouts should be updated with
`omarchy plugin update crueber.agent-meters`.
