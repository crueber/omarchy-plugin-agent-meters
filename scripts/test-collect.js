#!/usr/bin/env node
'use strict'

// Offline tests for the unified collector: fake opencode/claude/codex and
// secret-tool binaries, a temporary HOME, and OpenRouter answered by
// scripts/test-https-stub.js. No network and no real credential: the keys
// below are invented.

const assert = require('assert')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const repo = path.resolve(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-meters-'))
const home = path.join(tmp, 'home')
const bin = path.join(tmp, 'bin')
const grokHome = path.join(tmp, 'grok')
const emptyBot = path.join(tmp, 'no-bot')
const emptyAntigravity = path.join(tmp, 'no-antigravity')
fs.mkdirSync(path.join(home, '.local/state/omarchy/agents/usage'), { recursive: true })
fs.mkdirSync(path.join(home, '.config'), { recursive: true })
fs.mkdirSync(path.join(home, '.cache'), { recursive: true })
fs.mkdirSync(bin, { recursive: true })
fs.mkdirSync(grokHome, { recursive: true })
fs.mkdirSync(emptyBot, { recursive: true })

const MGMT = 'sk-or-v1-demo-management-key-9999'
const INFERENCE = 'sk-or-v1-demo-inference-key-01b2'
const FULL_LABEL = 'sk-or-v1-0e6...1c96'
const NOW = Date.UTC(2026, 10, 19, 12) // Thursday 2026-11-19 12:00 UTC
const SESSION_MS = 5 * 3600000
const DAY_MS = 86400000
const WEEK_MS = 7 * DAY_MS
const API = 'https://openrouter.ai/api/v1'
const KEYS0 = 'GET ' + API + '/keys?offset=0'
const CREDITS = 'GET ' + API + '/credits'
const META = 'GET ' + API + '/analytics/meta'
const QUERY = 'POST ' + API + '/analytics/query'
const KEY = 'GET ' + API + '/key'

function script(name, body) {
  const file = path.join(bin, name)
  fs.writeFileSync(file, '#!/bin/sh\n' + body + '\n')
  fs.chmodSync(file, 0o755)
  return file
}

const inheritLog = path.join(tmp, 'inherited.log')
const opencodeLog = path.join(tmp, 'opencode.log')
const opencode = script('opencode', `
printf '%s\\n' "\${OPENROUTER_MANAGEMENT_KEY:-unset}" >> "${inheritLog}"
printf '%s\\n' "\${OPENROUTER_API_KEY:-unset}" >> "${inheritLog}"
printf '%s\\n' "\${CODEX_ACCESS_TOKEN:-unset}" >> "${inheritLog}"
printf '%s\\n' "$*" >> "${opencodeLog}"
if [ "$1" = "service" ] && [ "$2" = "status" ]; then
  if [ "\${FAKE_OPENCODE_SERVICE:-0}" = "1" ]; then
    echo "http://127.0.0.1:4096"
    exit 0
  fi
  exit 1
fi
if [ "$1" = "api" ]; then
  if [ "\${FAKE_OPENCODE_STANDALONE_FAIL:-0}" = "1" ] && [ "$2" = "--standalone" ]; then
    exit 1
  fi
  cat <<'JSON'
{"data":{"workspace":{"id":"w1","name":"work"},"go":{"rolling":{"percent":10,"limited":false,"resetsAt":1000},"weekly":{"percent":20,"limited":false,"resetsAt":2000},"monthly":{"percent":30,"limited":true,"resetsAt":3000}},"budgets":[{"id":"console","limit":10,"spent":2.5,"resetsAt":4000}]}}
JSON
else
  echo '[]'
fi`)

const codexLog = path.join(tmp, 'codex.log')
const codex = script('codex', `
printf '%s\\n' "$*" >> "${codexLog}"
cat <<'JSON'
{"tierLabel":"Plus","usageStatusText":"","authHelpText":"Run \`codex login\` to authenticate.","todayPrompts":1,"todayTotalTokens":400,
 "limits":[{"label":"5h window","percent":0.25,"resetsAt":"2026-11-15T20:00:00Z"},
           {"label":"Weekly (7-day)","percent":0.5,"resetsAt":"2026-11-20T00:00:00Z"},
           {"label":"Code review","percent":0.1,"resetsAt":"2026-11-20T00:00:00Z"},
           {"label":"o3 Weekly","title":"o3 Weekly","percent":0.08,"resetsAt":"2026-11-20T00:00:00Z"}]}
JSON`)

const claude = script('claude', `
cat <<'JSON'
{"tierLabel":"Max 5x","usageStatusText":"","todayPrompts":3,"todayTotalTokens":1200,"totalPrompts":9,
 "limits":[{"label":"Session (5-hour)","percent":0.12,"resetsAt":"2026-11-15T18:00:00Z"},
           {"label":"Weekly (7-day)","percent":0.45,"resetsAt":"2026-11-20T00:00:00Z"},
           {"label":"Fable Weekly","percent":0.08,"resetsAt":"2026-11-20T00:00:00Z"},
           {"label":"Monthly","percent":0.3,"resetsAt":"2026-12-01T00:00:00Z"}]}
JSON`)

// Isolate offline tests from any host language_server processes.
script('ps', 'printf "%s" "${FAKE_PS_OUTPUT:-}"')

const agyLog = path.join(tmp, 'agy.log')
script('agy', `
printf '%s\\n' "$*" >> "${agyLog}"
if [ -n "\${FAKE_AGY_RENEW_FILE:-}" ] && [ -n "\${FAKE_AGY_RENEW_BODY:-}" ]; then
  printf '%s' "$FAKE_AGY_RENEW_BODY" > "$FAKE_AGY_RENEW_FILE"
fi
if [ -n "\${FAKE_AGY_OUTPUT:-}" ]; then
  printf '%s\\n' "$FAKE_AGY_OUTPUT"
  exit 0
fi
exit 1`)

// A fake Secret Service client: logs its argv and stdin, answers by mode.
const secretLog = path.join(tmp, 'secret-tool.log')
script('secret-tool', `
printf '%s\\n' "$*" >> "${secretLog}"
case "$1" in
  lookup)
    if [ "$3" = "gemini" ]; then
      if [ -n "\${FAKE_AG_SECRET:-}" ]; then
        printf '%s\\n' "$FAKE_AG_SECRET"
        exit 0
      fi
      exit 1
    fi
    case "$FAKE_SECRET_MODE" in
      key) printf '%s\\n' "$FAKE_SECRET_VALUE"; exit 0 ;;
      hang) sleep 10; exit 0 ;;
      *) exit 1 ;;
    esac ;;
  store) cat > "${path.join(tmp, 'secret-store.stdin')}"; exit "\${FAKE_STORE_STATUS:-0}" ;;
  clear) exit 0 ;;
esac
exit 1`)
// The helper wraps secret-tool in coreutils timeout; macOS has none.
script('timeout', 'shift; exec "$@"')

const baseEnv = Object.assign({}, process.env, {
  HOME: home,
  XDG_STATE_HOME: path.join(home, '.local/state'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_DATA_HOME: path.join(home, '.local/share'),
  XDG_CACHE_HOME: path.join(home, '.cache'),
  PATH: bin + ':/usr/bin:/bin'
})
for (const name of ['OPENROUTER_API_KEY', 'OPENROUTER_AUTH_FILE', 'OPENROUTER_MANAGEMENT_KEY', 'GROK_HOME', 'GROK_BOT_HOME',
  'CODEX_HOME', 'CODEX_ACCESS_TOKEN', 'ANTIGRAVITY_HOME', 'FAKE_SECRET_MODE', 'FAKE_SECRET_VALUE',
  'FAKE_AG_SECRET', 'FAKE_PS_OUTPUT', 'FAKE_AGY_OUTPUT', 'FAKE_AGY_RENEW_FILE', 'FAKE_AGY_RENEW_BODY',
  'FAKE_OPENCODE_SERVICE', 'FAKE_OPENCODE_STANDALONE_FAIL', 'STUB_ROUTES', 'STUB_LOG', 'STUB_NOW']) {
  delete baseEnv[name]
}

let runCount = 0
function run(options) {
  const opts = options || {}
  runCount += 1
  const routesFile = path.join(tmp, 'routes-' + runCount + '.json')
  const logFile = path.join(tmp, 'calls-' + runCount + '.log')
  fs.writeFileSync(routesFile, JSON.stringify(opts.routes || {}))
  fs.writeFileSync(logFile, '')
  fs.writeFileSync(secretLog, '')
  fs.writeFileSync(inheritLog, '')
  fs.writeFileSync(opencodeLog, '')
  fs.writeFileSync(codexLog, '')
  fs.writeFileSync(agyLog, '')
  const env = Object.assign({}, baseEnv, opts.env || {}, {
    STUB_ROUTES: routesFile,
    STUB_LOG: logFile,
    STUB_NOW: String(opts.now || NOW)
  })
  const args = ['-r', path.join(repo, 'scripts/test-https-stub.js'), path.join(repo, 'scripts/collect.js'),
    '--opencode', opencode, '--claude', claude, '--codex', opts.codex || codex,
    '--grok-home', opts.grokHome || grokHome, '--bot-home', opts.botHome || emptyBot,
    '--antigravity-home', opts.antigravityHome || emptyAntigravity].concat(opts.args || [])
  const output = execFileSync(process.execPath, args, { encoding: 'utf8', env: env, timeout: 30000 })
  const doc = JSON.parse(output)
  const byId = {}
  for (const provider of doc.providers) byId[provider.id] = provider
  const calls = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(function(line) { return JSON.parse(line) })
  const secretCalls = fs.readFileSync(secretLog, 'utf8').split('\n').filter(Boolean)
  const opencodeCalls = fs.readFileSync(opencodeLog, 'utf8').split('\n').filter(Boolean)
  const codexCalls = fs.readFileSync(codexLog, 'utf8').split('\n').filter(Boolean)
  const agyCalls = fs.readFileSync(agyLog, 'utf8').split('\n').filter(Boolean)
  return {
    output: output, doc: doc, byId: byId, or: byId.openrouter,
    calls: calls, secretCalls: secretCalls, opencodeCalls: opencodeCalls, codexCalls: codexCalls, agyCalls: agyCalls
  }
}

function urls(result) {
  return result.calls.map(function(call) { return call.method + ' ' + call.url })
}

function test(name, fn) {
  fn()
  process.stdout.write('ok — ' + name + '\n')
}

function keyJSON(fields) {
  return Object.assign({
    hash: 'h', name: null, label: FULL_LABEL, disabled: false, limit: null, limit_remaining: null, limit_reset: null,
    include_byok_in_limit: false, usage: 1, usage_daily: 0.5, usage_weekly: 2, usage_monthly: 4,
    byok_usage: 0, created_at: '2026-01-01T00:00:00Z', updated_at: null, expires_at: null,
    creator_user_id: 'user_demo', workspace_id: 'ws_demo'
  }, fields)
}

const KEYS = { data: [
  keyJSON({ hash: 'f01d4a2b99c3', name: 'My Production Key', limit: 100, limit_remaining: 74.5, limit_reset: 'monthly', usage_monthly: 25.5 }),
  keyJSON({ hash: 'a1b2c3d4e5f6', name: null, label: 'sk-or-v1-abc...beef', limit: 10, limit_reset: 'weekly', usage_weekly: 9, usage_monthly: 12 }),
  keyJSON({ hash: '0000aaaa1111', name: 'Bot <b>\u001b[2J\u0007', limit: 5, limit_remaining: 0, limit_reset: 'daily', usage_monthly: 3 }),
  keyJSON({ hash: '9999ffff', name: 'Lifetime', limit: 4, usage: 2, usage_monthly: 1, expires_at: '2027-01-01T00:00:00Z' }),
  keyJSON({ hash: 'nolimit01', name: 'Unlimited', usage_monthly: 0.25 }),
  keyJSON({ hash: 'zerouse01', name: 'Idle', limit: 10, limit_remaining: 10, limit_reset: 'monthly', usage_monthly: 0 }),
  keyJSON({ hash: 'disabled01', name: 'Old', disabled: true, limit: 1, limit_remaining: 0, usage_monthly: 50 }),
  keyJSON({ hash: 'expired001', name: 'Gone', limit: 1, limit_remaining: 0, usage_monthly: 70, expires_at: '2026-11-01T00:00:00Z' })
] }
const CREDITS_OK = { data: { total_credits: 100.5, total_usage: 25.75 } }
const META_OK = { data: { metrics: [
  { name: 'requests', display_label: 'Requests', is_rate: false, display_format: 'number' },
  { name: 'byok_cost', display_label: 'BYOK cost', is_rate: false, display_format: 'currency' },
  { name: 'cost', display_label: 'Cost', is_rate: false, display_format: 'currency' }
] } }
const QUERY_OK = { data: { data: [
  { date: '2026-09-01T00:00:00Z', cost: 60 },
  { date: '2026-10-01T00:00:00Z', cost: 62.4 }
], metadata: { row_count: 2, truncated: false } } }
const ACCOUNT_ROUTES = {}
ACCOUNT_ROUTES[KEYS0] = { status: 200, body: KEYS }
ACCOUNT_ROUTES[CREDITS] = { status: 200, body: CREDITS_OK }
ACCOUNT_ROUTES[META] = { status: 200, body: META_OK }
ACCOUNT_ROUTES[QUERY] = { status: 200, body: QUERY_OK }

function routes(extra) {
  return Object.assign({}, ACCOUNT_ROUTES, extra || {})
}

function assertNoKey(result) {
  for (const secret of [MGMT, INFERENCE, FULL_LABEL, 'sk-or-v1-from']) {
    assert.strictEqual(result.output.indexOf(secret), -1, 'collector output carries no key: ' + secret.slice(0, 8))
  }
  for (const line of result.secretCalls) assert.strictEqual(line.indexOf('sk-or'), -1, 'no key on secret-tool argv')
}

function managementDir() {
  return path.join(home, '.local/share/agent-meters')
}

function writeKeyFile(content, dirMode, fileMode) {
  const dir = managementDir()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.chmodSync(dir, dirMode)
  const file = path.join(dir, 'openrouter-management-key')
  fs.writeFileSync(file, content)
  fs.chmodSync(file, fileMode)
  return file
}

function clearKeyFile() {
  fs.rmSync(managementDir(), { recursive: true, force: true })
}

try {
  test('collects every local agent with no OpenRouter key', function() {
    const r = run()
    const byId = r.byId
    assert.strictEqual(r.doc.ok, true)
    assert.ok(byId.claude, 'claude provider present')
    assert.strictEqual(byId.claude.available, true)
    assert.strictEqual(byId.claude.limits.length, 4)
    assert.strictEqual(byId.claude.limits[0].key, 'session')
    assert.strictEqual(byId.claude.limits[0].percent, 12)
    assert.strictEqual(byId.claude.limits[1].key, 'weekly')
    assert.strictEqual(byId.claude.limits[1].percent, 45)
    assert.strictEqual(byId.claude.limits[2].key, 'fable')
    assert.strictEqual(byId.claude.limits[2].percent, 8)
    assert.strictEqual(byId.claude.limits[0].windowMs, SESSION_MS, 'session: 5 hours')
    assert.strictEqual(byId.claude.limits[1].windowMs, WEEK_MS, 'weekly: 7 days')
    assert.strictEqual(byId.claude.limits[2].windowMs, WEEK_MS, 'a scoped weekly window names its length')
    assert.strictEqual(byId.claude.limits[3].key, 'monthly')
    assert.strictEqual(byId.claude.limits[3].windowMs, 30 * DAY_MS, 'monthly: the month to its reset (Nov 1 → Dec 1)')
    assert.strictEqual(byId.claude.activity.prompts, 3)
    assert.strictEqual(byId.claude.activity.tokens, 1200)

    assert.ok(byId.codex, 'codex provider present')
    assert.strictEqual(byId.codex.available, true)
    assert.strictEqual(byId.codex.tier, 'Plus · shared with ChatGPT')
    assert.strictEqual(byId.codex.limits.length, 4)
    assert.strictEqual(byId.codex.limits[0].key, 'session')
    assert.strictEqual(byId.codex.limits[0].percent, 25)
    assert.strictEqual(byId.codex.limits[1].key, 'weekly')
    assert.strictEqual(byId.codex.limits[1].percent, 50)
    assert.strictEqual(byId.codex.limits[2].key, 'review')
    assert.strictEqual(byId.codex.limits[3].key, 'scoped-weekly')
    assert.strictEqual(byId.codex.limits[3].detail, 'o3 Weekly')
    assert.ok(byId.codex.limits.every(function(l) { return l.windowMs === 0 }),
      'the CLI record carries no window length')

    assert.ok(byId.opencode, 'opencode provider present')
    assert.strictEqual(byId.opencode.available, true)
    assert.strictEqual(byId.opencode.limits.length, 3)
    assert.strictEqual(byId.opencode.limits[1].percent, 20)
    assert.deepStrictEqual(byId.opencode.limits.map(function(l) { return l.windowMs }),
      [SESSION_MS, WEEK_MS, 31 * DAY_MS], '5 h, 7 d, the month to its reset')
    assert.strictEqual(byId.opencode.budgets.length, 1)
    assert.strictEqual(byId.opencode.budgets[0].percent, 25)
    assert.strictEqual(byId.opencode.budgets[0].resetsAt, 4000000)
    assert.strictEqual(byId.opencode.budgets[0].windowMs, 31 * DAY_MS, 'console budgets are monthly')

    assert.ok(byId.grok, 'grok record present')
    assert.strictEqual(byId.grok.available, false)

    assert.ok(r.or, 'openrouter record present')
    assert.strictEqual(r.or.available, false)
    assert.strictEqual(r.or.keySource, '')
    assert.ok(r.or.hint.indexOf('management key') >= 0, 'the panel explains how to add one')
    assert.deepStrictEqual(r.calls, [], 'no request without a key')
    assert.deepStrictEqual(r.secretCalls, ['lookup service agent-meters account openrouter-management'],
      'one Secret Service lookup, attributes only')
    assert.strictEqual(r.output.indexOf('sk-or-'), -1)
  })

  test('Claude direct-first reads the OAuth usage endpoint and model-scoped allowances', function() {
    const claudeDir = path.join(home, '.claude')
    fs.mkdirSync(claudeDir, { recursive: true })
    const token = 'sk-ant-oat-SYNTHETIC-claude-token'
    fs.writeFileSync(path.join(claudeDir, '.credentials.json'), JSON.stringify({
      claudeAiOauth: {
        accessToken: token,
        expiresAt: NOW + 3600000,
        refreshTokenExpiresAt: NOW + 86400000,
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_5x'
      }
    }))
    const usage = {
      five_hour: { utilization: 12.0, resets_at: '2026-11-17T15:00:00.412345+00:00' },
      seven_day: { utilization: 45, resets_at: '2026-11-20T08:00:00+00:00' },
      seven_day_oauth_apps: { utilization: 70, resets_at: null },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: '30%', resets_at: 1795334400 },
      seven_day_fable: { utilization: 99, resets_at: null },
      limits: [
        { kind: 'weekly_scoped', percent: 8, resets_at: '2026-11-21T00:00:00Z',
          scope: { model: { id: 'claude-fable-x', display_name: 'Fable' } } },
        { kind: 'weekly_scoped', percent: 50,
          scope: { model: { id: 'claude-fable-x', display_name: 'Fable' } } },
        { kind: 'five_hour_scoped', percent: 0.6,
          scope: { model: { id: 'claude-zephyr-1', display_name: '' } } },
        { kind: 'weekly', percent: 20, scope: { workspace: { id: 'ws' } } },
        { kind: 'weekly_scoped', percent: null, scope: { model: { display_name: 'Nullmodel' } } }
      ]
    }
    const extra = {}
    extra['GET https://api.anthropic.com/api/oauth/usage'] = { status: 200, body: usage }
    try {
      const r = run({ routes: extra })
      const p = r.byId.claude
      assert.strictEqual(p.source, 'anthropic-oauth')
      assert.strictEqual(p.available, true)
      assert.strictEqual(p.tier, 'Max 5x')
      assert.strictEqual(p.status, '')
      assert.strictEqual(p.error, '')
      assert.strictEqual(r.output.indexOf(token), -1, 'the Claude token never reaches the output')
      assert.deepStrictEqual(p.limits.map(function(l) { return l.key }),
        ['session', 'weekly', 'fable', 'claude-zephyr-1-session', 'sonnet'])
      assert.deepStrictEqual(p.limits.map(function(l) { return l.label }),
        ['Session (5-hour)', 'Weekly (7-day)', 'Fable Weekly', 'claude-zephyr-1 Session', 'Sonnet Weekly'])
      assert.deepStrictEqual(p.limits.map(function(l) { return l.short }),
        ['5h', '7d', 'fable', 'claude-zephy', 'sonnet'])
      assert.deepStrictEqual(p.limits.map(function(l) { return l.percent }), [12, 45, 8, 0.6, 30])
      assert.strictEqual(p.limits[0].resetsAt, Date.parse('2026-11-17T15:00:00.412345+00:00'))
      assert.strictEqual(p.limits[2].resetsAt, Date.parse('2026-11-21T00:00:00Z'))
      assert.strictEqual(p.limits[4].resetsAt, 1795334400 * 1000)
      assert.strictEqual(p.limits[0].windowMs, SESSION_MS)
      assert.strictEqual(p.limits[1].windowMs, WEEK_MS)
      assert.strictEqual(p.limits[2].windowMs, WEEK_MS)
      assert.strictEqual(p.limits[3].windowMs, SESSION_MS)
      const probe = r.calls.find(function(call) { return call.url === 'https://api.anthropic.com/api/oauth/usage' })
      assert.ok(probe, 'the usage endpoint was called')
      assert.strictEqual(probe.authorization, 'Bearer ' + token)
      assert.strictEqual(probe.headers['anthropic-beta'], 'oauth-2025-04-20')
    } finally {
      fs.rmSync(claudeDir, { recursive: true, force: true })
      const profile = path.join(home, '.claude.json')
      if (fs.existsSync(profile)) fs.rmSync(profile)
    }
  })

  test('per-key mode is unchanged without a management key', function() {
    const extra = {}
    extra[KEY] = { status: 200, body: { data: { label: 'sk-or-v1-123...01b2', limit: 20, limit_reset: 'daily', usage_daily: 5, usage_monthly: 9 } } }
    extra[CREDITS] = { status: 200, body: CREDITS_OK }
    const r = run({ env: { OPENROUTER_API_KEY: INFERENCE }, routes: extra })
    assert.deepStrictEqual(urls(r), [KEY, CREDITS])
    assert.ok(r.calls.every(function(call) { return call.authorization === 'Bearer ' + INFERENCE }))
    assert.strictEqual(r.or.source, 'openrouter-api')
    assert.strictEqual(r.or.money.scope, 'key')
    assert.strictEqual(r.or.money.label, 'key …1b2')
    assert.strictEqual(r.or.money.spend, 5, 'a daily limit reads usage_daily ("daily" has no "day")')
    assert.strictEqual(r.or.money.credits.remaining, 74.75)
    assert.strictEqual(r.or.limits.length, 0)
    assertNoKey(r)
  })

  test('a management key from the environment wins over the inference key', function() {
    const r = run({ env: { OPENROUTER_API_KEY: INFERENCE, OPENROUTER_MANAGEMENT_KEY: '  ' + MGMT + '\n' }, routes: routes() })
    assert.deepStrictEqual(urls(r), [KEYS0, CREDITS, META, QUERY], 'keys, credits, analytics; never /key')
    assert.ok(r.calls.every(function(call) { return call.authorization === 'Bearer ' + MGMT }), 'trimmed management key, header only')
    assert.deepStrictEqual(r.secretCalls, [], 'the Secret Service is not asked when the variable is set')
    const inherited = fs.readFileSync(inheritLog, 'utf8').split('\n').filter(Boolean)
    assert.ok(inherited.length > 0 && inherited.every(function(line) { return line === 'unset' }),
      'child programs never inherit OPENROUTER_MANAGEMENT_KEY')
    const p = r.or
    assert.strictEqual(p.available, true)
    assert.strictEqual(p.error, '')
    assert.strictEqual(p.tier, 'Management key')
    assert.strictEqual(p.status, '6 keys', 'enabled, unexpired keys')
    assert.strictEqual(p.source, 'openrouter-management')
    assert.strictEqual(p.keySource, 'env')
    assert.strictEqual(p.money.scope, 'account')
    assert.strictEqual(p.money.label, 'All keys')
    assert.strictEqual(p.money.limit, null)
    assert.ok(Math.abs(p.money.spend - (25.5 + 12 + 3 + 1 + 0.25)) < 1e-9, 'sum of usage_monthly over active keys')
    assert.deepStrictEqual(p.money.credits, { remaining: 74.75 }, 'credits left only, no lifetime totals')
    assert.strictEqual(p.money.resetsAt, Date.UTC(2026, 11, 1))
    assert.deepStrictEqual(p.money.baseline, { month: '2026-11', months: 2, average: 61.2, checkedAt: NOW })

    assert.deepStrictEqual(p.limits.map(function(l) { return l.key }),
      ['credits', 'key-f01d4a2b', 'key-a1b2c3d4', 'key-0000aaaa', 'key-9999ffff', 'key-nolimit0'],
      'credits first, then keys by spend this month; idle, disabled and expired keys left out')
    const byKey = {}
    p.limits.forEach(function(l) { byKey[l.key] = l })
    assert.strictEqual(byKey.credits.amount, 74.75)
    assert.strictEqual(byKey.credits.label, 'Credits')
    assert.strictEqual(byKey['key-f01d4a2b'].amount, null, 'a limited key is a meter')
    assert.strictEqual(byKey['key-f01d4a2b'].percent, 25.5, 'from limit_remaining')
    assert.strictEqual(byKey['key-f01d4a2b'].resetsAt, Date.UTC(2026, 11, 1), 'monthly reset')
    assert.strictEqual(byKey['key-a1b2c3d4'].percent, 90, 'from usage_weekly')
    assert.strictEqual(byKey['key-a1b2c3d4'].resetsAt, Date.UTC(2026, 10, 23), 'weekly: next Monday')
    assert.strictEqual(byKey['key-a1b2c3d4'].label, 'Key …beef', 'fallback name: last four of the label')
    assert.strictEqual(byKey['key-0000aaaa'].limited, true, 'exhausted key is limited')
    assert.strictEqual(byKey['key-0000aaaa'].resetsAt, Date.UTC(2026, 10, 20), 'daily: next midnight UTC')
    assert.strictEqual(byKey['key-0000aaaa'].label, 'Bot ‹b› [2J', 'names are sanitised: angle brackets and terminal escapes')
    assert.strictEqual(byKey['key-9999ffff'].percent, 50, 'no reset: usage / limit')
    assert.strictEqual(byKey['key-9999ffff'].resetsAt, 0)
    assert.strictEqual(byKey['key-nolimit0'].amount, 0.25, 'an unlimited key: this month\'s spend')
    assert.strictEqual(byKey['key-f01d4a2b'].windowMs, 30 * DAY_MS, 'a monthly key: the month to its reset')
    assert.strictEqual(byKey['key-a1b2c3d4'].windowMs, WEEK_MS, 'a weekly key')
    assert.strictEqual(byKey['key-0000aaaa'].windowMs, DAY_MS, 'a daily key')
    assert.strictEqual(byKey['key-9999ffff'].windowMs, 0, 'a lifetime cap names no interval')
    assert.strictEqual(byKey['key-nolimit0'].windowMs, 0, 'a value row has no window')
    assert.strictEqual(byKey.credits.windowMs, 0, 'credits are a balance, not a window')
    assert.ok(p.limits.every(function(l) { return l.label.indexOf('sk-or') < 0 }))

    const query = r.calls[3]
    assert.strictEqual(query.contentType, 'application/json')
    assert.strictEqual(query.body,
      '{"metrics":["cost"],"granularity":"month","time_range":{"start":"2026-09-01T00:00:00Z","end":"2026-11-01T00:00:00Z"}}')
    assertNoKey(r)
  })

  test('the cached baseline for this (month, N) skips analytics; N=0 never asks', function() {
    const env = { OPENROUTER_MANAGEMENT_KEY: MGMT }
    const cached = run({ env: env, routes: routes(), args: ['--openrouter-average-months', '2', '--openrouter-baseline', '2026-11:2:61.2000:' + NOW] })
    assert.deepStrictEqual(urls(cached), [KEYS0, CREDITS])
    assert.strictEqual(cached.or.money.baseline.average, 61.2)

    const otherN = run({ env: env, routes: routes(), args: ['--openrouter-average-months', '3', '--openrouter-baseline', '2026-11:2:61.2000:' + NOW] })
    assert.deepStrictEqual(urls(otherN), [KEYS0, CREDITS, META, QUERY], 'a new N asks again')
    assert.ok(otherN.calls[3].body.indexOf('"start":"2026-08-01T00:00:00Z"') > 0)
    assert.strictEqual(otherN.or.money.baseline.months, 3)
    assert.strictEqual(otherN.or.money.baseline.average, 40.8, 'complete answer with two rows: the missing month counts as 0')

    const lastMonth = run({ env: env, routes: routes(), args: ['--openrouter-baseline', '2026-10:2:50:' + (NOW - 30 * 86400000)] })
    assert.deepStrictEqual(urls(lastMonth), [KEYS0, CREDITS, META, QUERY], 'last month\'s baseline is stale')

    const off = run({ env: env, routes: routes(), args: ['--openrouter-average-months', '0'] })
    assert.deepStrictEqual(urls(off), [KEYS0, CREDITS], 'N=0: no analytics request')
    assert.strictEqual(off.or.money.baseline, null)

    const junk = run({ env: env, routes: routes(), args: ['--openrouter-average-months', 'lots', '--openrouter-baseline', '2026-11:2:x:1'] })
    assert.deepStrictEqual(urls(junk), [KEYS0, CREDITS, META, QUERY], 'malformed arguments: defaults, fresh query')
  })

  test('unavailable analytics is silent and retried at most once a day', function() {
    const env = { OPENROUTER_MANAGEMENT_KEY: MGMT }
    const cases = {}
    cases['meta 404'] = {}; cases['meta 404'][META] = { status: 404, body: {} }
    cases['no cost metric'] = {}; cases['no cost metric'][META] = { status: 200, body: { data: { metrics: [{ name: 'requests', display_format: 'number' }] } } }
    cases['query 500'] = {}; cases['query 500'][QUERY] = { status: 500, body: {} }
    cases['odd rows'] = {}; cases['odd rows'][QUERY] = { status: 200, body: { data: { data: [{ cost: 1 }, { cost: 2 }, { cost: 3 }] } } }
    cases['offline'] = {}; cases['offline'][QUERY] = { fail: 'offline' }
    for (const name of Object.keys(cases)) {
      const r = run({ env: env, routes: routes(cases[name]) })
      assert.strictEqual(r.or.error, '', name + ': not an error')
      assert.strictEqual(r.or.money.baseline.average, 0, name + ': no baseline')
      assert.strictEqual(r.or.money.baseline.checkedAt, NOW)
      assert.ok(Math.abs(r.or.money.spend - 41.75) < 1e-9, name + ': the rest still works')
    }
    const failed = '2026-11:2:0.0000:' + (NOW - 3600000)
    const soon = run({ env: env, routes: routes(), args: ['--openrouter-baseline', failed] })
    assert.deepStrictEqual(urls(soon), [KEYS0, CREDITS], 'a failed attempt is remembered for a day')
    assert.strictEqual(soon.or.money.baseline.checkedAt, NOW - 3600000)
    const later = run({ env: env, routes: routes(), args: ['--openrouter-baseline', '2026-11:2:0:' + (NOW - 25 * 3600000)] })
    assert.deepStrictEqual(urls(later), [KEYS0, CREDITS, META, QUERY], 'and retried after it')
  })

  test('management key errors: plain wording, no fallback, no key', function() {
    const env = { OPENROUTER_API_KEY: INFERENCE, OPENROUTER_MANAGEMENT_KEY: MGMT }
    const r401 = {}
    r401[KEYS0] = { status: 401, body: { error: { code: 401, message: 'API key expired ' + MGMT } } }
    const p401 = run({ env: env, routes: r401 })
    assert.deepStrictEqual(urls(p401), [KEYS0], 'no /key, no /credits after a 401')
    assert.strictEqual(p401.or.available, true)
    assert.strictEqual(p401.or.status, 'Management key expired or invalid')
    assert.ok(p401.or.error.indexOf('HTTP 401') >= 0)
    assert.ok(p401.or.error.indexOf('openrouter.ai/settings/management-keys') >= 0, 'says where to get a new key')
    assert.ok(p401.or.error.indexOf("The inference key isn't used while a management key is set.") >= 0)
    assert.strictEqual(p401.or.money, null)
    assert.deepStrictEqual(p401.or.limits, [])
    assertNoKey(p401)

    const r403 = {}
    r403[KEYS0] = { status: 403, body: { error: { message: 'Forbidden' } } }
    assert.ok(run({ env: env, routes: r403 }).or.error.indexOf("This management key isn't allowed to read the account's keys (HTTP 403).") === 0)
    const r404 = {}
    r404[KEYS0] = { status: 404, body: {} }
    const p404 = run({ env: env, routes: r404 })
    assert.ok(p404.or.error.indexOf("This management key can't list keys (personal accounts may need an organization).") === 0)
    assert.strictEqual(p404.or.status, "Management key can't list keys")
    const rNet = {}
    rNet[KEYS0] = { fail: 'connect ECONNREFUSED with Bearer ' + MGMT }
    const pNet = run({ env: env, routes: rNet })
    assert.ok(pNet.or.error.indexOf('connect ECONNREFUSED') === 0, pNet.or.error)
    assertNoKey(pNet)
    const r500 = {}
    r500[KEYS0] = { status: 500, body: { error: { message: 'boom' } } }
    assert.ok(run({ env: env, routes: r500 }).or.error.indexOf('boom (HTTP 500)') === 0)
    const rBad = {}
    rBad[KEYS0] = { status: 200, body: 'nope' }
    assert.ok(run({ env: env, routes: rBad }).or.error.indexOf('invalid JSON from OpenRouter') === 0)

    const noCredits = routes()
    noCredits[CREDITS] = { status: 404, body: {} }
    const pNoCredits = run({ env: env, routes: noCredits })
    assert.strictEqual(pNoCredits.or.error, '', 'credits 404 is tolerated')
    assert.strictEqual(pNoCredits.or.money.credits, null)
    assert.strictEqual(pNoCredits.or.limits[0].key, 'key-f01d4a2b', 'no Credits row')
    const credits401 = routes()
    credits401[CREDITS] = { status: 401, body: {} }
    const pCredits401 = run({ env: env, routes: credits401 })
    assert.strictEqual(pCredits401.or.status, 'Management key expired or invalid')
    assert.strictEqual(pCredits401.or.money, null, 'no partial numbers')
  })

  test('pagination follows full pages and stops at ten', function() {
    const env = { OPENROUTER_MANAGEMENT_KEY: MGMT }
    const page0 = { data: [] }
    for (let i = 0; i < 100; i++) page0.data.push(keyJSON({ hash: 'p0' + String(i).padStart(6, '0'), name: 'k' + i, usage_monthly: 0.01 }))
    const two = { }
    two[KEYS0] = { status: 200, body: page0 }
    two['GET ' + API + '/keys?offset=100'] = { status: 200, body: { data: [keyJSON({ hash: 'p1last', name: 'last', limit: 2, limit_remaining: 1, limit_reset: 'monthly', usage_monthly: 1 })] } }
    two[CREDITS] = { status: 200, body: CREDITS_OK }
    const p = run({ env: env, routes: two, args: ['--openrouter-average-months', '0'] })
    assert.deepStrictEqual(urls(p), [KEYS0, 'GET ' + API + '/keys?offset=100', CREDITS])
    assert.strictEqual(p.or.status, '101 keys')
    assert.strictEqual(p.or.limits.length, 13, 'credits + at most twelve keys')
    assert.strictEqual(p.or.limits[1].key, 'key-p1last', 'most spend first, across pages')

    const capped = {}
    for (let i = 0; i < 12; i++) capped['GET ' + API + '/keys?offset=' + (i * 100)] = { status: 200, body: page0 }
    capped[CREDITS] = { status: 200, body: CREDITS_OK }
    const pc = run({ env: env, routes: capped, args: ['--openrouter-average-months', '0'] })
    assert.strictEqual(pc.calls.filter(function(c) { return c.url.indexOf('/keys') >= 0 }).length, 10, 'at most ten pages')
    assert.strictEqual(pc.or.status, '1000 keys')
  })

  test('the Secret Service is used next, the file last', function() {
    const viaSecret = run({ env: { FAKE_SECRET_MODE: 'key', FAKE_SECRET_VALUE: 'sk-or-v1-from-secret-service-0001' }, routes: routes() })
    assert.strictEqual(viaSecret.or.keySource, 'secret-service')
    assert.strictEqual(viaSecret.calls[0].authorization, 'Bearer sk-or-v1-from-secret-service-0001')
    assert.deepStrictEqual(viaSecret.secretCalls, ['lookup service agent-meters account openrouter-management'])
    assertNoKey(viaSecret)

    writeKeyFile('sk-or-v1-from-file-key-00000002\n', 0o700, 0o600)
    const viaFile = run({ env: { OPENROUTER_API_KEY: INFERENCE }, routes: routes() })
    assert.strictEqual(viaFile.or.keySource, 'file')
    assert.strictEqual(viaFile.calls[0].authorization, 'Bearer sk-or-v1-from-file-key-00000002')
    assertNoKey(viaFile)

    const secretFirst = run({ env: { FAKE_SECRET_MODE: 'key', FAKE_SECRET_VALUE: 'sk-or-v1-from-secret-service-0001' }, routes: routes() })
    assert.strictEqual(secretFirst.or.keySource, 'secret-service', 'Secret Service before the file')

    const junk = run({ env: { FAKE_SECRET_MODE: 'key', FAKE_SECRET_VALUE: 'not a key' }, routes: routes() })
    assert.strictEqual(junk.or.keySource, 'file', 'a malformed Secret Service item lets the valid file serve')
    clearKeyFile()
  })

  test('an unsafe key file is refused with a clear error and no fallback', function() {
    const env = { OPENROUTER_API_KEY: INFERENCE }
    writeKeyFile(MGMT + '\n', 0o700, 0o644)
    const loose = run({ env: env, routes: routes() })
    assert.strictEqual(loose.or.available, true, 'a refused key file is shown')
    assert.strictEqual(loose.or.keySource, 'file')
    assert.ok(loose.or.error.indexOf('must be mode 0600') >= 0, loose.or.error)
    assert.ok(loose.or.error.indexOf("refused. The inference key isn't used") >= 0, 'the two sentences are separated')
    assert.deepStrictEqual(loose.calls, [], 'no request at all, not even with the inference key')
    assertNoKey(loose)

    writeKeyFile(MGMT + '\n', 0o755, 0o600)
    const openDir = run({ env: env, routes: routes() })
    assert.ok(openDir.or.error.indexOf('must be mode 0700') >= 0, openDir.or.error)
    assert.deepStrictEqual(openDir.calls, [])

    const target = path.join(tmp, 'elsewhere-key')
    fs.writeFileSync(target, MGMT + '\n')
    fs.chmodSync(target, 0o600)
    const file = writeKeyFile('x', 0o700, 0o600)
    fs.rmSync(file)
    fs.symlinkSync(target, file)
    const linked = run({ env: env, routes: routes() })
    assert.ok(linked.or.error.indexOf('is a symlink') >= 0, linked.or.error)
    assert.deepStrictEqual(linked.calls, [])
    assertNoKey(linked)

    clearKeyFile()
    fs.mkdirSync(path.join(home, '.local/share'), { recursive: true })
    const realDir = path.join(tmp, 'real-dir')
    fs.mkdirSync(realDir, { mode: 0o700 })
    fs.writeFileSync(path.join(realDir, 'openrouter-management-key'), MGMT, { mode: 0o600 })
    fs.symlinkSync(realDir, managementDir())
    const linkedDir = run({ env: env, routes: routes() })
    assert.ok(linkedDir.or.error.indexOf('not a plain directory') >= 0, linkedDir.or.error)
    assert.deepStrictEqual(linkedDir.calls, [])
    fs.rmSync(managementDir())

    writeKeyFile('not a key\n', 0o700, 0o600)
    const garbage = run({ env: env, routes: routes() })
    assert.ok(garbage.or.error.indexOf('does not hold a valid management key') >= 0, garbage.or.error)
    clearKeyFile()
  })

  test('a Secret Service that does not answer is an error, not "no key"', function() {
    const r = run({ env: { OPENROUTER_API_KEY: INFERENCE, FAKE_SECRET_MODE: 'hang' }, routes: routes() })
    assert.strictEqual(r.or.available, true)
    assert.strictEqual(r.or.keySource, 'secret-service')
    assert.ok(r.or.error.indexOf('did not answer') >= 0, r.or.error)
    assert.deepStrictEqual(r.calls, [], 'no fallback to the inference key')

    writeKeyFile('sk-or-v1-from-file-key-00000002\n', 0o700, 0o600)
    const withFile = run({ env: { FAKE_SECRET_MODE: 'hang' }, routes: routes() })
    assert.strictEqual(withFile.or.keySource, 'file', 'the file still serves when the keyring hangs')
    clearKeyFile()
  })

  test('a malformed Secret Service item is an error, not "no key"', function() {
    clearKeyFile()
    const r = run({ env: { OPENROUTER_API_KEY: INFERENCE, FAKE_SECRET_MODE: 'key', FAKE_SECRET_VALUE: 'not a key' }, routes: routes() })
    assert.strictEqual(r.or.available, true)
    assert.strictEqual(r.or.keySource, 'secret-service')
    assert.ok(r.or.error.indexOf('does not hold a valid management key') >= 0, r.or.error)
    assert.ok(r.or.error.indexOf("The inference key isn't used") >= 0)
    assert.deepStrictEqual(r.calls, [], 'no fallback to the inference key')
    assertNoKey(r)
  })

  test('agent keys are used but never inherited by children', function() {
    const extra = {}
    extra[KEY] = { status: 200, body: { data: { label: 'sk-or-v1-123...01b2', limit: null, limit_reset: 'monthly', usage_monthly: 1 } } }
    extra[CREDITS] = { status: 200, body: CREDITS_OK }
    const r = run({ env: { OPENROUTER_API_KEY: INFERENCE, CODEX_ACCESS_TOKEN: 'codex-env-token-0001' }, routes: extra })
    assert.ok(r.calls.every(function(call) { return call.authorization === 'Bearer ' + INFERENCE }), 'the inference key still works')
    assert.strictEqual(r.or.keySource, '')
    const inherited = fs.readFileSync(inheritLog, 'utf8').split('\n').filter(Boolean)
    assert.ok(inherited.length > 0, 'a child ran')
    assert.ok(inherited.every(function(line) { return line === 'unset' }),
      'no child inherits OPENROUTER_API_KEY or CODEX_ACCESS_TOKEN')
    assertNoKey(r)
  })

  test('oversized local JSON files are ignored instead of read into memory', function() {
    const usageFile = path.join(home, '.local/state/omarchy/agents/usage/openrouter.json')
    fs.writeFileSync(usageFile, '{"todayPrompts":' + ' '.repeat(1024 * 1024) + '9}')
    const authFile = path.join(tmp, 'huge-auth.json')
    fs.writeFileSync(authFile, '{"openrouter":{"key":"sk-or-v1-huge-auth-key-0001","pad":"' + 'x'.repeat(1024 * 1024) + '"}}')
    try {
      const r = run({ args: ['--auth-file', authFile] })
      assert.strictEqual(r.or.available, false, 'no key from a file over 1 MiB')
      assert.strictEqual(r.or.keySource, '')
      assert.deepStrictEqual(r.calls, [], 'no request with a key read from a huge file')
      assert.strictEqual(r.or.activity.prompts, 0, 'a usage record over 1 MiB is ignored')
    } finally {
      fs.rmSync(usageFile, { force: true })
    }
  })

  test('Grok Bot alone shows only Grok Bot weekly (no empty 0% placeholder)', function() {
    const botDir = path.join(tmp, 'bot')
    fs.mkdirSync(botDir, { recursive: true })
    const later = Math.max(Date.now(), NOW) + 3 * 86400000
    fs.writeFileSync(path.join(botDir, 'usage.blob'), JSON.stringify({
      value: { expiresAtMs: later, reading: { readAtMs: NOW - 60000, usage: { percentUsed: 42, nextResetMs: later, grokPlanLabel: 'SuperGrok' } } }
    }))
    const r = run({ botHome: botDir })
    const grok = r.byId.grok
    assert.strictEqual(grok.available, true)
    assert.strictEqual(grok.error, '')
    assert.strictEqual(grok.source, 'grok-bot')
    assert.strictEqual(grok.tier, 'SuperGrok', 'plan label from the Bot reading')
    assert.deepStrictEqual(grok.limits.map(function(l) { return l.key }), ['bot'])
    assert.strictEqual(grok.limits[0].detail, 'Grok Bot weekly')
    assert.strictEqual(grok.limits[0].percent, 42)
    assert.strictEqual(grok.limits[0].stale, false)
    assert.strictEqual(grok.limits[0].windowMs, WEEK_MS, 'Grok Bot is weekly')
    assert.strictEqual(grok.limits[0].readAt, NOW - 60000, 'the Bot reading\'s own time, not the CLI snapshot\'s')

    // Current Grok Bot builds write digest-framed .kblob files: a JSON key
    // line, then a newline, then the value document. Only the weekly-usage
    // cache key is considered, even if another slice has a usage-shaped value.
    const framedBotDir = path.join(tmp, 'bot-framed')
    fs.mkdirSync(framedBotDir, { recursive: true })
    fs.writeFileSync(path.join(framedBotDir, 'weekly.kblob'),
      JSON.stringify('sand.client.slice.account.google-oauth2%7Cuser_1.weekly-usage.cache') + '\n' +
      JSON.stringify({
        schemaVersion: 3,
        value: {
          kind: 'present',
          expiresAtMs: later + 86400000,
          reading: { readAtMs: NOW - 5000, usage: { percentUsed: 7, nextResetMs: later, grokPlanLabel: 'Grok Bot Plan' } }
        }
      }))
    fs.writeFileSync(path.join(framedBotDir, 'other.kblob'),
      JSON.stringify('sand.client.slice.account.google-oauth2%7Cuser_1.transcript.replicas.abc') + '\n' +
      JSON.stringify({
        schemaVersion: 3,
        value: { reading: { readAtMs: NOW, usage: { percentUsed: 99, nextResetMs: later, grokPlanLabel: 'Wrong' } } }
      }))
    const framed = run({ botHome: framedBotDir }).byId.grok
    assert.strictEqual(framed.source, 'grok-bot')
    assert.strictEqual(framed.tier, 'Grok Bot Plan')
    assert.deepStrictEqual(framed.limits.map(function(l) { return l.key }), ['bot'])
    assert.strictEqual(framed.limits[0].percent, 7, 'reads the .kblob weekly-usage.cache value')
    assert.strictEqual(framed.limits[0].stale, false)
    assert.strictEqual(framed.limits[0].readAt, NOW - 5000)

    // A stale, expired CLI plan snapshot from an older entitlement does not
    // add a second bar beside the fresh Bot allowance.
    const staleGrok = path.join(tmp, 'grok-stale-log')
    fs.mkdirSync(path.join(staleGrok, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(staleGrok, 'logs', 'unified.jsonl'), JSON.stringify({
      msg: 'billing: fetched credits config',
      ver: '1.0.77',
      ts: new Date(NOW - 30 * DAY_MS).toISOString(),
      ctx: {
        subscriptionTier: 'SuperGrok',
        config: {
          creditUsagePercent: 2,
          isUnifiedBillingUser: true,
          currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: new Date(NOW - 5 * DAY_MS).toISOString() }
        }
      }
    }) + '\n')
    const one = run({ botHome: botDir, grokHome: staleGrok })
    assert.strictEqual(one.byId.grok.source, 'grok-bot')
    assert.deepStrictEqual(one.byId.grok.limits.map(function(l) { return l.key }), ['bot'],
      'only the current Grok Bot bar remains')
    const oneFramed = run({ botHome: framedBotDir, grokHome: staleGrok })
    assert.strictEqual(oneFramed.byId.grok.source, 'grok-bot')
    assert.deepStrictEqual(oneFramed.byId.grok.limits.map(function(l) { return l.key }), ['bot'],
      'a .kblob Bot reading also supersedes the expired CLI window')

    // Even after Grok Bot's 24-hour cache TTL lapses (stale: true while its
    // weekly reset is still in the future), an expired CLI log AND a stale
    // Omarchy record still stay superseded instead of resurrecting a second bar.
    const ttlBotDir = path.join(tmp, 'bot-ttl-expired')
    fs.mkdirSync(ttlBotDir, { recursive: true })
    fs.writeFileSync(path.join(ttlBotDir, 'usage.blob'), JSON.stringify({
      value: {
        expiresAtMs: NOW - 4 * 3600000,
        reading: { readAtMs: NOW - 28 * 3600000, usage: { percentUsed: 84, nextResetMs: later, grokPlanLabel: 'Grok Bot Plan' } }
      }
    }))
    const staleRecHome = path.join(tmp, 'grok-stale-record-home')
    fs.mkdirSync(path.join(staleRecHome, '.local/state/omarchy/agents/usage'), { recursive: true })
    fs.writeFileSync(path.join(staleRecHome, '.local/state/omarchy/agents/usage/grok.json'), JSON.stringify({
      tierLabel: 'SuperGrok',
      updatedAt: new Date(NOW - 30 * DAY_MS).toISOString(),
      limitsFetchedAt: NOW - 30 * DAY_MS,
      limitsStale: true,
      limits: [{ label: 'Weekly', percent: 0.02, resetsAt: new Date(NOW - 25 * DAY_MS).toISOString() }]
    }))
    const ttlEnv = {
      HOME: staleRecHome,
      XDG_STATE_HOME: path.join(staleRecHome, '.local/state'),
      XDG_CONFIG_HOME: path.join(staleRecHome, '.config'),
      XDG_DATA_HOME: path.join(staleRecHome, '.local/share'),
      XDG_CACHE_HOME: path.join(staleRecHome, '.cache')
    }
    const ttlOnly = run({ botHome: ttlBotDir, grokHome: staleGrok, env: ttlEnv })
    assert.strictEqual(ttlOnly.byId.grok.source, 'grok-bot')
    assert.strictEqual(ttlOnly.byId.grok.tier, 'Grok Bot Plan')
    assert.deepStrictEqual(ttlOnly.byId.grok.limits.map(function(l) { return l.key }), ['bot'],
      'TTL-expired Bot still suppresses expired CLI log and stale Omarchy record')
    assert.strictEqual(ttlOnly.byId.grok.limits[0].stale, true, 'Bot reading itself stays marked stale')

    // Even after the Bot's own weekly window elapses, it still supersedes an
    // older expired CLI snapshot and stale Omarchy record.
    const elapsedBotDir = path.join(tmp, 'bot-elapsed-newer')
    fs.mkdirSync(elapsedBotDir, { recursive: true })
    fs.writeFileSync(path.join(elapsedBotDir, 'usage.blob'), JSON.stringify({
      value: {
        expiresAtMs: NOW - 2 * DAY_MS,
        reading: { readAtMs: NOW - 3 * DAY_MS, usage: { percentUsed: 84, nextResetMs: NOW - DAY_MS, grokPlanLabel: 'Grok Bot Plan' } }
      }
    }))
    const elapsedOnly = run({ botHome: elapsedBotDir, grokHome: staleGrok, env: ttlEnv })
    assert.strictEqual(elapsedOnly.byId.grok.source, 'grok-bot')
    assert.deepStrictEqual(elapsedOnly.byId.grok.limits.map(function(l) { return l.key }), ['bot'],
      'newer elapsed Bot still suppresses an older expired CLI window')

    // An active CLI window still stands alongside a TTL-expired Bot bar.
    const activeGrok = path.join(tmp, 'grok-active-log')
    fs.mkdirSync(path.join(activeGrok, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(activeGrok, 'logs', 'unified.jsonl'), JSON.stringify({
      msg: 'billing: fetched credits config',
      ver: '1.0.77',
      ts: new Date(NOW - 3600000).toISOString(),
      ctx: {
        subscriptionTier: 'SuperGrok',
        config: {
          creditUsagePercent: 15,
          currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: new Date(later).toISOString() }
        }
      }
    }) + '\n')
    const bothActive = run({ botHome: ttlBotDir, grokHome: activeGrok })
    assert.strictEqual(bothActive.byId.grok.source, 'grok-log')
    assert.deepStrictEqual(bothActive.byId.grok.limits.map(function(l) { return l.key }), ['weekly', 'bot'],
      'active CLI window stays beside the Bot bar')
  })

  test('Codex direct-first reads chatgpt.com/backend-api/wham/usage with parity and falls back when expired', function() {
    const codexDir = path.join(tmp, 'codex-home')
    fs.mkdirSync(codexDir, { recursive: true })
    const makeJwt = function(expSec) {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url')
      const p = Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')
      return h + '.' + p + '.sig'
    }
    const validToken = makeJwt(Math.floor((NOW + 3600000) / 1000))
    fs.writeFileSync(path.join(codexDir, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: validToken, account_id: 'acct_demo' }
    }))
    const whamUrl = 'GET https://chatgpt.com/backend-api/wham/usage'
    const r = run({
      env: { CODEX_HOME: codexDir },
      routes: {
        [whamUrl]: {
          status: 200,
          body: {
            plan_type: 'plus',
            rate_limit: {
              primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: Math.floor(Date.UTC(2026, 10, 15, 20) / 1000) },
              secondary_window: { used_percent: 50, limit_window_seconds: 604800, reset_at: Math.floor(Date.UTC(2026, 10, 20) / 1000) }
            },
            code_review_rate_limit: {
              primary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: Math.floor(Date.UTC(2026, 10, 20) / 1000) }
            },
            additional_rate_limits: [{
              limit_name: 'o3',
              metered_feature: 'o3',
              rate_limit: { primary_window: { used_percent: 8, limit_window_seconds: 604800, reset_at: Math.floor(Date.UTC(2026, 10, 20) / 1000) } }
            }]
          }
        }
      }
    })
    assert.strictEqual(r.byId.codex.source, 'codex-direct')
    assert.strictEqual(r.byId.codex.tier, 'Plus · shared with ChatGPT')
    assert.deepStrictEqual(r.byId.codex.limits.map(function(l) { return l.key }), ['session', 'weekly', 'scoped-weekly', 'scoped-review'])
    assert.strictEqual(r.byId.codex.limits[0].detail, 'Session (5-hour)')
    assert.strictEqual(r.byId.codex.limits[1].detail, 'Weekly (7-day)')
    assert.strictEqual(r.byId.codex.limits[2].detail, 'o3 Weekly')
    assert.strictEqual(r.byId.codex.limits[3].detail, 'Code review Weekly')
    assert.deepStrictEqual(r.byId.codex.limits.map(function(l) { return l.windowMs }),
      [SESSION_MS, WEEK_MS, WEEK_MS, WEEK_MS], 'limit_window_seconds in ms')
    assert.deepStrictEqual(r.codexCalls, [], 'no codex subprocess on direct hit')
    assert.strictEqual(r.calls[0].headers['chatgpt-account-id'], 'acct_demo')
    assert.strictEqual(r.calls[0].headers['user-agent'], 'omarchy-agent-meters/1.4')
    assert.strictEqual(r.output.indexOf(validToken), -1, 'token never appears in output')

    // A seat's spend cap is billed monthly: the month ending at its reset.
    const spend = run({
      env: { CODEX_HOME: codexDir },
      routes: {
        [whamUrl]: {
          status: 200,
          body: {
            plan_type: 'team',
            rate_limit: { primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: Math.floor(Date.UTC(2026, 10, 15, 20) / 1000) } },
            spend_control: { individual_limit: { limit: 100, used: 40, reset_at: Math.floor(Date.UTC(2026, 11, 1) / 1000) } }
          }
        }
      }
    })
    const spendLimit = spend.byId.codex.limits.filter(function(l) { return l.detail === 'Spend limit' })[0]
    assert.ok(spendLimit, 'a Business seat spend cap is a limit')
    assert.strictEqual(spend.byId.codex.tier, 'Business · shared with ChatGPT')
    assert.strictEqual(spendLimit.resetsAt, Date.UTC(2026, 11, 1))
    assert.strictEqual(spendLimit.windowMs, 30 * DAY_MS, 'monthly: the month to its reset (Nov 1 → Dec 1)')

    // Expired JWT skips direct and falls back to the CLI without touching the network.
    const expiredToken = makeJwt(Math.floor((NOW + 30000) / 1000))
    fs.writeFileSync(path.join(codexDir, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: expiredToken }
    }))
    const fallback = run({ env: { CODEX_HOME: codexDir }, routes: {} })
    assert.strictEqual(fallback.byId.codex.source, 'omarchy-agent-usage')
    assert.strictEqual(fallback.calls.length, 0, 'expired JWT makes no HTTP call')
    assert.strictEqual(fallback.codexCalls.length, 1, 'falls back to omarchy-agent-usage-codex')

    // CODEX_ACCESS_TOKEN is read once at start-up and deleted, but it still
    // means "no direct read": only the CLI record, no network.
    fs.writeFileSync(path.join(codexDir, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: validToken, account_id: 'acct_demo' }
    }))
    const envToken = run({ env: { CODEX_HOME: codexDir, CODEX_ACCESS_TOKEN: 'codex-env-token-0001' }, routes: {} })
    assert.strictEqual(envToken.byId.codex.source, 'omarchy-agent-usage')
    assert.strictEqual(envToken.calls.length, 0, 'a token in the environment still disables the direct read')
  })

  test('Codex shared ChatGPT allowance: weekly-only plans, a monthly Free window, /status window names', function() {
    const codexDir = path.join(tmp, 'codex-shared')
    fs.mkdirSync(codexDir, { recursive: true })
    const p = Buffer.from(JSON.stringify({ exp: Math.floor((NOW + 3600000) / 1000) })).toString('base64url')
    fs.writeFileSync(path.join(codexDir, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: 'eyJhbGciOiJSUzI1NiJ9.' + p + '.sig', account_id: 'acct_demo' }
    }))
    const whamUrl = 'GET https://chatgpt.com/backend-api/wham/usage'
    const reset = Math.floor(Date.UTC(2026, 10, 20) / 1000)
    const win = function(used, seconds) { return { used_percent: used, limit_window_seconds: seconds, reset_at: reset } }
    const read = function(body) {
      return run({ env: { CODEX_HOME: codexDir }, routes: { [whamUrl]: { status: 200, body: body } } }).byId.codex
    }
    const cases = [
      ['weekly only (Pro)', { plan_type: 'pro', rate_limit: { primary_window: win(37, 604800), secondary_window: null }, code_review_rate_limit: null },
        ['weekly'], ['Weekly (7-day)'], ['7d'], [WEEK_MS], 'Pro 200 · shared with ChatGPT'],
      ['weekly in secondary (Business Premium)', { plan_type: 'self_serve_business_prolite', rate_limit: { primary_window: null, secondary_window: win(44, 604800) } },
        ['weekly'], ['Weekly (7-day)'], ['7d'], [WEEK_MS], 'Business Premium · shared with ChatGPT'],
      ['monthly (Free)', { plan_type: 'free', rate_limit: { primary_window: win(12, 2592000), secondary_window: null } },
        ['monthly'], ['Monthly'], ['1m'], [30 * DAY_MS], 'Free'],
      ['daily, annual, ±5% session', { plan_type: 'sci', rate_limit: { primary_window: win(5, 86400), secondary_window: win(30, 31536000) },
        additional_rate_limits: [{ limit_name: 'o3', metered_feature: 'codex_o3', rate_limit: { primary_window: win(20, 17400) } }] },
        ['daily', 'annual', 'scoped-session'], ['Daily', 'Annual', 'o3 Session'], ['1d', '1y', '5h'], [DAY_MS, 365 * DAY_MS, 290 * 60000], 'Academic Researchers']
    ]
    for (const c of cases) {
      const codex = read(c[1])
      assert.strictEqual(codex.source, 'codex-direct', c[0] + ': direct')
      assert.deepStrictEqual(codex.limits.map(function(l) { return l.key }), c[2], c[0] + ': keys')
      assert.deepStrictEqual(codex.limits.map(function(l) { return l.detail }), c[3], c[0] + ': labels')
      assert.deepStrictEqual(codex.limits.map(function(l) { return l.short }), c[4], c[0] + ': shorts')
      assert.deepStrictEqual(codex.limits.map(function(l) { return l.windowMs }), c[5], c[0] + ': window lengths')
      assert.strictEqual(codex.tier, c[6], c[0] + ': tier')
    }

    // Omarchy's record: "720h window" is Monthly, and its plan name gets the note.
    const omarchy = script('codex-monthly', `
cat <<'JSON'
{"tierLabel":"Pro 200","usageStatusText":"","authHelpText":"","limits":[{"label":"720h window","percent":0.12,"resetsAt":"2026-11-20T00:00:00Z"}]}
JSON`)
    const fallback = run({ codex: omarchy, routes: {} }).byId.codex
    assert.strictEqual(fallback.source, 'omarchy-agent-usage')
    assert.deepStrictEqual(fallback.limits.map(function(l) { return l.key }), ['monthly'])
    assert.deepStrictEqual(fallback.limits.map(function(l) { return l.detail }), ['Monthly'])
    assert.strictEqual(fallback.tier, 'Pro 200 · shared with ChatGPT')
  })

  test('Grok direct-first reads cli-chat-proxy.grok.com and borrows tier/version from the log', function() {
    const gDir = path.join(tmp, 'grok-direct')
    fs.mkdirSync(path.join(gDir, 'logs'), { recursive: true })
    const grokSecret = 'xai-demo-secret-token-12345'
    fs.writeFileSync(path.join(gDir, 'auth.json'), JSON.stringify({
      'https://auth.x.ai': { key: grokSecret, expires_at: new Date(NOW + 3600000).toISOString(), user_id: 'user_42' }
    }))
    fs.writeFileSync(path.join(gDir, 'logs', 'unified.jsonl'), JSON.stringify({
      msg: 'billing: fetched credits config',
      ver: '0.9.1',
      ts: new Date(NOW - 3600000).toISOString(),
      ctx: {
        subscriptionTier: 'SuperGrok',
        config: { creditUsagePercent: 10, currentPeriod: { type: 'WEEK', start: new Date(NOW - 86400000).toISOString(), end: new Date(NOW + 5 * 86400000).toISOString() } }
      }
    }) + '\n')
    const billingUrl = 'GET https://cli-chat-proxy.grok.com/v1/billing?format=credits'
    const r = run({
      grokHome: gDir,
      routes: {
        [billingUrl]: {
          status: 200,
          body: {
            config: {
              creditUsagePercent: 37,
              currentPeriod: { type: 'WEEK', start: new Date(NOW - 86400000).toISOString(), end: new Date(NOW + 5 * 86400000).toISOString() }
            }
          }
        }
      }
    })
    assert.strictEqual(r.byId.grok.source, 'grok-direct')
    assert.strictEqual(r.byId.grok.tier, 'SuperGrok', 'tier borrowed from newest log line')
    assert.strictEqual(r.byId.grok.limits[0].percent, 37)
    assert.strictEqual(r.byId.grok.limits[0].windowMs, 6 * DAY_MS, 'the snapshot\'s own start to its end')
    assert.strictEqual(r.calls[0].headers['x-xai-token-auth'], 'xai-grok-cli')
    assert.strictEqual(r.calls[0].headers['x-userid'], 'user_42')
    assert.strictEqual(r.calls[0].headers['x-grok-client-version'], '0.9.1')
    assert.strictEqual(r.output.indexOf(grokSecret), -1, 'grok token never leaks')

    // The period type sizes the pool when the snapshot omits its start.
    const monthPeriod = run({
      grokHome: gDir,
      routes: {
        [billingUrl]: {
          status: 200,
          body: { config: { creditUsagePercent: 5, currentPeriod: { type: 'MONTH', end: new Date(NOW + 10 * 86400000).toISOString() } } }
        }
      }
    })
    assert.strictEqual(monthPeriod.byId.grok.limits[0].windowMs, 31 * DAY_MS, 'a month period: the month to its reset')
    const dayPeriod = run({
      grokHome: gDir,
      routes: {
        [billingUrl]: {
          status: 200,
          body: { config: { creditUsagePercent: 5, currentPeriod: { type: 'DAY', end: new Date(NOW + 6 * 3600000).toISOString() } } }
        }
      }
    })
    assert.strictEqual(dayPeriod.byId.grok.limits[0].windowMs, DAY_MS, 'a day period: one day')

    // Expired Grok token skips direct and falls back to the log line (10%).
    fs.writeFileSync(path.join(gDir, 'auth.json'), JSON.stringify({
      'https://auth.x.ai': { key: grokSecret, expires_at: new Date(NOW - 1000).toISOString(), user_id: 'user_42' }
    }))
    const fb = run({ grokHome: gDir, routes: {} })
    assert.strictEqual(fb.byId.grok.source, 'grok-log')
    assert.strictEqual(fb.byId.grok.limits[0].percent, 10)
    assert.strictEqual(fb.byId.grok.limits[0].windowMs, 6 * DAY_MS, 'the log snapshot keeps its own span')
    assert.strictEqual(fb.calls.length, 0)
  })

  test('Grok unified billing: monthly-only, both windows, and zero monthly quota', function() {
    const gDir = path.join(tmp, 'grok-unified')
    fs.mkdirSync(path.join(gDir, 'logs'), { recursive: true })
    const grokSecret = 'xai-demo-unified-token-98765'
    fs.writeFileSync(path.join(gDir, 'auth.json'), JSON.stringify({
      'https://auth.x.ai': { key: grokSecret, expires_at: new Date(NOW + 3600000).toISOString(), user_id: 'user_42' }
    }))
    fs.writeFileSync(path.join(gDir, 'logs', 'unified.jsonl'), JSON.stringify({
      msg: 'billing: fetched credits config',
      ver: '1.0.116',
      ts: new Date(NOW - 60000).toISOString(),
      ctx: { subscriptionTier: 'SuperGrok' }
    }) + '\n')
    const creditsUrl = 'GET https://cli-chat-proxy.grok.com/v1/billing?format=credits'
    const monthlyUrl = 'GET https://cli-chat-proxy.grok.com/v1/billing'
    const periodEnd = new Date(NOW + 10 * DAY_MS).toISOString()
    const monthEnd = new Date(NOW + 18 * DAY_MS).toISOString()
    const creditsConfig = function(extra) {
      return { config: Object.assign({
        isUnifiedBillingUser: true,
        currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: new Date(NOW - 2 * DAY_MS).toISOString(), end: periodEnd }
      }, extra || {}) }
    }
    const monthlyDoc = function(quota, used) {
      return { config: {
        monthlyLimit: { val: quota }, used: { val: used },
        billingPeriodStart: new Date(NOW - 10 * DAY_MS).toISOString(), billingPeriodEnd: monthEnd
      } }
    }
    const read = function(routes) { return run({ grokHome: gDir, routes: routes }).byId.grok }

    // New unified-billing account: no weekly credits window, only the monthly
    // included quota. Just one bar.
    const rMonthly = run({ grokHome: gDir, routes: { [creditsUrl]: { status: 200, body: creditsConfig() }, [monthlyUrl]: { status: 200, body: monthlyDoc(1000, 250) } } })
    const monthly = rMonthly.byId.grok
    assert.strictEqual(monthly.source, 'grok-direct')
    assert.strictEqual(monthly.tier, 'SuperGrok')
    assert.deepStrictEqual(urls(rMonthly), [creditsUrl, monthlyUrl], 'credits then monthly')
    assert.deepStrictEqual(monthly.limits.map(function(l) { return l.key }), ['monthly'], 'only the monthly bar')
    assert.strictEqual(monthly.limits[0].label, 'Monthly')
    assert.strictEqual(monthly.limits[0].detail, 'Monthly limit')
    assert.strictEqual(monthly.limits[0].short, 'mo')
    assert.strictEqual(monthly.limits[0].percent, 25)
    assert.strictEqual(monthly.limits[0].resetsAt, Date.parse(monthEnd))
    assert.ok(monthly.limits[0].windowMs > 27 * DAY_MS, 'the billing period is carried')

    // A unified account that still has weekly credits shows both side by side.
    const both = read({ [creditsUrl]: { status: 200, body: creditsConfig({ creditUsagePercent: 10 }) }, [monthlyUrl]: { status: 200, body: monthlyDoc(1000, 500) } })
    assert.deepStrictEqual(both.limits.map(function(l) { return l.key }), ['weekly', 'monthly'])
    assert.deepStrictEqual(both.limits.map(function(l) { return l.percent }), [10, 50])

    // A new unified account with no monthly quota yet has 0% weekly usage.
    const zero = read({ [creditsUrl]: { status: 200, body: creditsConfig() }, [monthlyUrl]: { status: 200, body: monthlyDoc(0, 0) } })
    assert.deepStrictEqual(zero.limits.map(function(l) { return l.key }), ['weekly'])
    assert.strictEqual(zero.limits[0].percent, 0)

    // Old non-unified plan: weekly only, no monthly request.
    const oldRun = run({ grokHome: gDir, routes: { [creditsUrl]: { status: 200, body: { config: { creditUsagePercent: 12, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: periodEnd } } } } } })
    assert.deepStrictEqual(urls(oldRun), [creditsUrl], 'no monthly request for an old plan')
    assert.deepStrictEqual(oldRun.byId.grok.limits.map(function(l) { return l.key }), ['weekly'])
    assert.strictEqual(oldRun.byId.grok.limits[0].label, 'Weekly')
    assert.strictEqual(oldRun.byId.grok.limits[0].percent, 12)
  })

  test('Grok Omarchy record maps Weekly and Monthly labels without fabricating a weekly bar', function() {
    const empty = path.join(tmp, 'grok-record-home')
    const gHome = path.join(empty, 'grok')
    fs.mkdirSync(path.join(empty, '.local/state/omarchy/agents/usage'), { recursive: true })
    fs.writeFileSync(path.join(empty, '.local/state/omarchy/agents/usage/grok.json'), JSON.stringify({
      tierLabel: 'SuperGrok',
      usageStatusText: '',
      authHelpText: '',
      limits: [{ label: 'Monthly', percent: 0.25, resetsAt: new Date(NOW + 10 * DAY_MS).toISOString() }]
    }))
    const r = run({
      env: { HOME: empty, XDG_STATE_HOME: path.join(empty, '.local/state'), XDG_CONFIG_HOME: path.join(empty, '.config'), XDG_DATA_HOME: path.join(empty, '.local/share'), XDG_CACHE_HOME: path.join(empty, '.cache') },
      grokHome: gHome, botHome: path.join(empty, 'no-bot')
    })
    const grok = r.byId.grok
    assert.strictEqual(grok.source, 'omarchy-agent-usage')
    assert.deepStrictEqual(grok.limits.map(function(l) { return l.key }), ['monthly'], 'one monthly bar, no weekly placeholder')
    assert.strictEqual(grok.limits[0].detail, 'Monthly limit')
    assert.strictEqual(grok.limits[0].percent, 25)
    assert.strictEqual(grok.limits[0].short, 'mo')

    // When Omarchy's record already includes Grok Bot weekly alongside a local
    // Bot blob, the Bot row is deduplicated rather than shown twice.
    const dupBotDir = path.join(tmp, 'grok-record-dup-bot')
    fs.mkdirSync(dupBotDir, { recursive: true })
    const botReset = Math.max(Date.now(), NOW) + 4 * DAY_MS
    fs.writeFileSync(path.join(dupBotDir, 'usage.blob'), JSON.stringify({
      value: { expiresAtMs: botReset, reading: { readAtMs: NOW - 120000, usage: { percentUsed: 61, nextResetMs: botReset, grokPlanLabel: 'Grok Bot Plan' } } }
    }))
    fs.writeFileSync(path.join(empty, '.local/state/omarchy/agents/usage/grok.json'), JSON.stringify({
      tierLabel: 'SuperGrok',
      limits: [
        { label: 'Monthly', percent: 0.25, resetsAt: new Date(NOW + 10 * DAY_MS).toISOString() },
        { label: 'Grok Bot weekly', percent: 0.55, resetsAt: new Date(botReset).toISOString() }
      ]
    }))
    const dedup = run({
      env: { HOME: empty, XDG_STATE_HOME: path.join(empty, '.local/state'), XDG_CONFIG_HOME: path.join(empty, '.config'), XDG_DATA_HOME: path.join(empty, '.local/share'), XDG_CACHE_HOME: path.join(empty, '.cache') },
      grokHome: gHome, botHome: dupBotDir
    }).byId.grok
    assert.deepStrictEqual(dedup.limits.map(function(l) { return l.key }), ['monthly', 'bot'],
      'Bot bar from Omarchy record is not duplicated beside local Bot blob')
    assert.strictEqual(dedup.limits[1].percent, 61, 'local Bot blob wins with its own reading')
    assert.strictEqual(dedup.limits[1].readAt, NOW - 120000)
  })

  test('OpenCode uses --standalone first, checks service status before plain api, and supports direct SQLite reads', function() {
    const ocApi = function(r) { return r.opencodeCalls.filter(function(c) { return c !== 'auth export' }) }
    // 1. CLI path runs --standalone first and never auto-starts the shared service.
    const rCli = run()
    assert.strictEqual(rCli.byId.opencode.source, 'opencode-api')
    assert.strictEqual(rCli.byId.opencode.limits[2].limited, true, 'limited flag preserved')
    assert.deepStrictEqual(ocApi(rCli), ['api --standalone GET /api/experimental/usage/limits'])

    // 2. When --standalone fails and service is NOT running, plain `api` is never called.
    const rStopped = run({ env: { FAKE_OPENCODE_STANDALONE_FAIL: '1', FAKE_OPENCODE_SERVICE: '0' } })
    assert.strictEqual(rStopped.byId.opencode.available, false)
    assert.deepStrictEqual(ocApi(rStopped), ['api --standalone GET /api/experimental/usage/limits', 'service status'])

    // 3. When --standalone fails and service IS running, plain `api` succeeds.
    const rRunning = run({ env: { FAKE_OPENCODE_STANDALONE_FAIL: '1', FAKE_OPENCODE_SERVICE: '1' } })
    assert.strictEqual(rRunning.byId.opencode.available, true)
    assert.deepStrictEqual(ocApi(rRunning), [
      'api --standalone GET /api/experimental/usage/limits',
      'service status',
      'api GET /api/experimental/usage/limits'
    ])

    // 4. Direct path via opencode.db (when sqlite3 is installed) skips opencode subprocess entirely.
    const dbDir = path.join(home, '.local/share/opencode')
    fs.mkdirSync(dbDir, { recursive: true })
    const dbFile = path.join(dbDir, 'opencode.db')
    const ocToken = 'oc-demo-access-token-999'
    const credJson = JSON.stringify({
      access: ocToken,
      expires: NOW + 3600000,
      metadata: { server: 'https://console.opencode.ai', orgID: 'org_demo', orgName: 'work' }
    })
    execFileSync('sqlite3', [dbFile,
      'create table credential (integration_id text, active integer, value text);' +
      "insert into credential values ('opencode', 1, '" + credJson.replace(/'/g, "''") + "');"
    ])
    const rDirect = run({
      routes: {
        'GET https://opencode.ai/zen/go/v1/usage': {
          status: 200,
          body: {
            usage: {
              rolling: { status: 'ok', percent: 10, resetsAt: new Date(NOW + 3600000).toISOString() },
              weekly: { status: 'ok', percent: 20, resetsAt: new Date(NOW + 86400000).toISOString() },
              monthly: { status: 'rate-limited', percent: 100, resetsAt: new Date(NOW + 10 * 86400000).toISOString() }
            }
          }
        },
        'GET https://opencode.ai/console/api/policies/current-budgets': {
          status: 200,
          body: [
            { ruleID: 'console', limitDollars: 10, spentDollars: 2.5, resetsAt: new Date(NOW + 86400000).toISOString() },
            { ruleID: 'noreset', limitDollars: 5, spentDollars: 1 }
          ]
        }
      }
    })
    assert.strictEqual(rDirect.byId.opencode.source, 'opencode-direct')
    assert.strictEqual(rDirect.byId.opencode.tier, 'work')
    assert.strictEqual(rDirect.byId.opencode.limits.length, 3)
    assert.strictEqual(rDirect.byId.opencode.limits[2].limited, true)
    assert.deepStrictEqual(rDirect.byId.opencode.limits.map(function(l) { return l.windowMs }),
      [SESSION_MS, WEEK_MS, 31 * DAY_MS], '5 h, 7 d, the month to its reset')
    assert.strictEqual(rDirect.byId.opencode.limits[2].resetsAt, NOW + 10 * 86400000)
    assert.strictEqual(rDirect.byId.opencode.budgets[0].id, 'console')
    assert.strictEqual(rDirect.byId.opencode.budgets[0].percent, 25)
    assert.strictEqual(rDirect.byId.opencode.budgets[0].resetsAt, NOW + 86400000)
    assert.strictEqual(rDirect.byId.opencode.budgets[0].windowMs, 31 * DAY_MS, 'a monthly budget: Oct 20 → Nov 20')
    assert.strictEqual(rDirect.byId.opencode.budgets[1].resetsAt, 0, 'no reset from the route')
    assert.strictEqual(rDirect.byId.opencode.budgets[1].windowMs, 0, 'no reset, no length')
    assert.deepStrictEqual(ocApi(rDirect), [], 'no opencode usage process spawned on direct hit')
    assert.strictEqual(rDirect.output.indexOf(ocToken), -1, 'opencode token never leaks')
    fs.rmSync(dbDir, { recursive: true, force: true })
  })

  test('Antigravity: Cloud Code OAuth with versioned ACP User-Agent, disabled bucket, and agy CLI fallback with 10m memo', function() {
    const agDir = path.join(tmp, 'antigravity-home')
    fs.mkdirSync(agDir, { recursive: true })
    const agToken = 'ya29.demo-antigravity-token-111'
    fs.writeFileSync(path.join(agDir, 'antigravity-oauth-token'), JSON.stringify({
      token: { access_token: agToken, refresh_token: '1//demo-refresh', expiry: new Date(NOW + 3600000).toISOString() }
    }))
    const loadUrl = 'POST https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'
    const sumUrl = 'POST https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary'
    const rCloud = run({
      antigravityHome: agDir,
      routes: {
        [loadUrl]: { status: 200, body: { paidTier: { id: 'g1-pro-tier' }, cloudaicompanionProject: 'proj-demo' } },
        [sumUrl]: {
          status: 200,
          body: {
            groups: [
              {
                displayName: 'Gemini Models',
                buckets: [
                  { bucketId: 'gemini-weekly', displayName: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.75, resetTime: '2026-11-26T00:00:00Z' },
                  { bucketId: 'gemini-5h', displayName: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.9, resetTime: '2026-11-19T17:00:00Z' }
                ]
              },
              {
                displayName: 'Claude and GPT models',
                buckets: [
                  { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1, resetTime: '1970-01-01T00:00:00Z' },
                  { bucketId: '3p-daily', window: 'daily', remainingFraction: 0.9, resetTime: '2026-11-20T00:00:00Z' },
                  { bucketId: '3p-monthly', window: 'monthly', remainingFraction: 0.8, resetTime: '2026-12-01T00:00:00Z' }
                ]
              }
            ]
          }
        }
      }
    })
    assert.strictEqual(rCloud.byId.antigravity.available, true)
    assert.strictEqual(rCloud.byId.antigravity.tier, 'Google AI Pro')
    assert.strictEqual(rCloud.byId.antigravity.source, 'antigravity-oauth (credentials-file)')
    assert.deepStrictEqual(rCloud.byId.antigravity.limits.map(function(l) { return l.key }),
      ['session', 'weekly', 'claude-gpt-daily', 'claude-gpt-monthly'])
    assert.strictEqual(rCloud.byId.antigravity.limits[0].label, 'Session (5-hour)')
    assert.ok(Math.abs(rCloud.byId.antigravity.limits[0].percent - 10) < 1e-6)
    assert.strictEqual(rCloud.byId.antigravity.limits[1].label, 'Weekly (7-day)')
    assert.ok(Math.abs(rCloud.byId.antigravity.limits[1].percent - 25) < 1e-6)
    assert.deepStrictEqual(rCloud.byId.antigravity.limits.map(function(l) { return l.windowMs }),
      [SESSION_MS, WEEK_MS, DAY_MS, 30 * DAY_MS], '5-hour, weekly, daily, the month to its reset')
    assert.strictEqual(rCloud.calls[0].headers['user-agent'], 'antigravity/acp/2.0.0')
    assert.strictEqual(rCloud.output.indexOf(agToken), -1)

    // Per-model quotas (available models / model configs) name no window.
    const modelOnly = run({
      antigravityHome: agDir,
      routes: {
        [loadUrl]: { status: 200, body: { paidTier: { id: 'g1-pro-tier' }, cloudaicompanionProject: 'proj-demo' } },
        [sumUrl]: { status: 200, body: {} },
        'POST https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels': {
          status: 200,
          body: { models: [{ id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', quotaInfo: { remainingFraction: 0.5, resetTime: '2026-11-26T00:00:00Z' } }] }
        }
      }
    })
    assert.deepStrictEqual(modelOnly.byId.antigravity.limits.map(function(l) { return l.key }), ['gemini-pro'])
    assert.strictEqual(modelOnly.byId.antigravity.limits[0].windowMs, 0, 'a per-model quota names no window')

    // Lapsed renewable token ("Limits paused") invokes `agy -p /usage` once, re-reads if renewed, and respects 10m memo.
    const lapsedToken = 'ya29.lapsed-token-222'
    const tokenFile = path.join(agDir, 'antigravity-oauth-token')
    fs.writeFileSync(tokenFile, JSON.stringify({
      token: { access_token: lapsedToken, refresh_token: '1//demo-refresh', expiry: new Date(NOW - 60000).toISOString() }
    }))
    const cliAnswer = JSON.stringify({
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-5h', name: 'Five Hour', window: '5h', remaining_fraction: 0.85, reset_time: '2026-11-19T17:00:00Z' },
                { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.6, reset_time: '2026-11-26T00:00:00Z', disabled: true }
              ]
            }
          ]
        }
      }
    })
    const rCli1 = run({ antigravityHome: agDir, env: { FAKE_AGY_OUTPUT: cliAnswer } })
    assert.strictEqual(rCli1.byId.antigravity.available, true)
    assert.strictEqual(rCli1.byId.antigravity.source, 'antigravity-cli')
    assert.strictEqual(rCli1.agyCalls.length, 1, 'agy ran once for lapsed renewable sign-in')
    assert.ok(Math.abs(rCli1.byId.antigravity.limits[0].percent - 15) < 1e-6)
    assert.strictEqual(rCli1.byId.antigravity.limits[1].percent, 100, 'disabled bucket counts as 100% used')
    assert.strictEqual(rCli1.byId.antigravity.limits[1].limited, true)
    assert.deepStrictEqual(rCli1.byId.antigravity.limits.map(function(l) { return l.windowMs }),
      [SESSION_MS, WEEK_MS], 'the CLI answer names the same windows')

    // Within 10 minutes, the memo answers without spawning agy again.
    const rCli2 = run({ antigravityHome: agDir, now: NOW + 60000, env: { FAKE_AGY_OUTPUT: cliAnswer } })
    assert.strictEqual(rCli2.byId.antigravity.source, 'antigravity-cli')
    assert.deepStrictEqual(rCli2.agyCalls, [], 'memo prevents re-running agy inside 10 minutes')

    // A refused token (401) NEVER spawns agy.
    fs.writeFileSync(tokenFile, JSON.stringify({
      token: { access_token: agToken, refresh_token: '1//demo-refresh', expiry: new Date(NOW + 3600000).toISOString() }
    }))
    const rRefused = run({
      antigravityHome: agDir,
      now: NOW + 20 * 60000,
      env: { FAKE_AGY_OUTPUT: cliAnswer },
      routes: { [loadUrl]: { status: 401, body: {} } }
    })
    assert.strictEqual(rRefused.byId.antigravity.status, 'Sign-in expired')
    assert.deepStrictEqual(rRefused.agyCalls, [], 'refused sign-in never starts agy')
  })

  test('set-management-key.sh stores via stdin only and refuses arguments', function() {
    const helper = path.join(repo, 'scripts/set-management-key.sh')
    const env = Object.assign({}, baseEnv)
    const storeIn = path.join(tmp, 'secret-store.stdin')
    let out = execFileSync('bash', [helper], { input: '  ' + MGMT + '\n', env: env, encoding: 'utf8' })
    assert.ok(out.indexOf('Secret Service') >= 0)
    assert.strictEqual(out.indexOf(MGMT), -1, 'never printed')
    assert.strictEqual(fs.readFileSync(storeIn, 'utf8'), MGMT, 'the key reached secret-tool on stdin, trimmed')
    const log = fs.readFileSync(secretLog, 'utf8')
    assert.ok(log.indexOf('store --label=Agent Meters: OpenRouter management key service agent-meters account openrouter-management') >= 0, log)
    assert.strictEqual(log.indexOf(MGMT), -1, 'never on secret-tool argv')

    out = execFileSync('bash', [helper, '--file'], { input: MGMT + '\n', env: env, encoding: 'utf8' })
    const file = path.join(managementDir(), 'openrouter-management-key')
    assert.strictEqual(fs.readFileSync(file, 'utf8'), MGMT + '\n')
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600)
    assert.strictEqual(fs.statSync(managementDir()).mode & 0o777, 0o700)
    assert.strictEqual(out.indexOf(MGMT), -1)
    const collected = run({ routes: routes() })
    assert.strictEqual(collected.or.keySource, 'file', 'the collector accepts what the helper wrote')

    execFileSync('bash', [helper, '--remove'], { env: env, encoding: 'utf8' })
    assert.ok(!fs.existsSync(file), 'removed')
    assert.ok(fs.readFileSync(secretLog, 'utf8').indexOf('clear service agent-meters account openrouter-management') >= 0)

    let refused = false
    try {
      execFileSync('bash', [helper, MGMT], { env: env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      refused = e.status === 2 && String(e.stderr).indexOf(MGMT) < 0
    }
    assert.ok(refused, 'a key on the command line is refused without echoing it')
    let rejected = false
    try {
      execFileSync('bash', [helper, '--file'], { input: 'short\n', env: env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      rejected = e.status === 1
    }
    assert.ok(rejected && !fs.existsSync(file), 'a malformed key is not stored')
    clearKeyFile()
  })
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

// Pure helpers, with explicit times.
const C = require('./collect.js')

test('reset helpers land on UTC boundaries', function() {
  const u = function(y, m, d, h, mi, s) { return Date.UTC(y, m - 1, d, h || 0, mi || 0, s || 0) }
  assert.strictEqual(C.nextDailyReset(u(2026, 11, 19, 23, 59, 59)), u(2026, 11, 20))
  assert.strictEqual(C.nextDailyReset(u(2026, 11, 20)), u(2026, 11, 21), 'exact midnight: the next one')
  assert.strictEqual(C.nextDailyReset(u(2026, 12, 31, 18)), u(2027, 1, 1))
  assert.strictEqual(C.nextWeeklyReset(u(2026, 11, 19, 12)), u(2026, 11, 23), 'Thursday: Monday')
  assert.strictEqual(C.nextWeeklyReset(u(2026, 11, 22, 23, 59)), u(2026, 11, 23), 'Sunday night: Monday')
  assert.strictEqual(C.nextWeeklyReset(u(2026, 11, 23)), u(2026, 11, 30), 'Monday 00:00: next Monday')
  assert.strictEqual(C.nextWeeklyReset(u(2026, 12, 31, 8)), u(2027, 1, 4))
  assert.strictEqual(C.nextMonthlyReset(u(2026, 11, 19, 12)), u(2026, 12, 1))
  assert.strictEqual(C.nextMonthlyReset(u(2026, 12, 1)), u(2027, 1, 1), 'exact 1st: next month')
  assert.strictEqual(C.nextMonthlyReset(u(2026, 12, 31, 23, 59, 59)), u(2027, 1, 1))
  assert.strictEqual(C.nextReset('Weekly', u(2026, 11, 19, 12)), u(2026, 11, 23))
  assert.strictEqual(C.nextReset(null, u(2026, 11, 19, 12)), 0)
  assert.strictEqual(C.nextReset('yearly', u(2026, 11, 19, 12)), 0)
})

test('window lengths: the month to a reset, intervals and the 400-day bound', function() {
  const at = function(y, m, d) { return Date.UTC(y, m - 1, d || 1) }
  assert.strictEqual(C.monthMs(0), 30 * DAY_MS, 'unknown reset: 30 days')
  assert.strictEqual(C.monthMs(at(2026, 12)), 30 * DAY_MS, 'Nov 1 → Dec 1')
  assert.strictEqual(C.monthMs(at(2026, 12, 15)), 30 * DAY_MS)
  assert.strictEqual(C.monthMs(at(2027, 1)), 31 * DAY_MS, 'Dec 1 → Jan 1')
  assert.strictEqual(C.monthMs(at(2026, 3)), 28 * DAY_MS, 'Feb 1 → Mar 1')
  assert.strictEqual(C.monthMs(at(2026, 3, 31)), 31 * DAY_MS, 'the shorter month clamps the day')
  assert.strictEqual(C.intervalMs('monthly', at(2026, 12)), 30 * DAY_MS)
  assert.strictEqual(C.intervalMs('Weekly', 0), WEEK_MS)
  assert.strictEqual(C.intervalMs('daily', 0), DAY_MS)
  assert.strictEqual(C.intervalMs('yearly', 0), 0, 'an unknown interval has no length')
  assert.strictEqual(C.windowLength(SESSION_MS), SESSION_MS)
  assert.strictEqual(C.windowLength(400 * DAY_MS), 400 * DAY_MS, '400 days is allowed')
  assert.strictEqual(C.windowLength(400 * DAY_MS + 1), 0, 'at most 400 days')
  assert.strictEqual(C.windowLength(0), 0)
  assert.strictEqual(C.windowLength(-1), 0)
  assert.strictEqual(C.windowLength(NaN), 0)
  assert.strictEqual(C.windowLength(Infinity), 0)
  assert.strictEqual(C.windowLength('18000000'), SESSION_MS, 'a numeric string is fine')
})

test('analytics: metric selection, request body and strict parsing', function() {
  const metric = function(name, label, format, rate) {
    return { name: name, display_label: label || '', display_format: format || 'currency', is_rate: rate === true }
  }
  const meta = function(list) { return { data: { metrics: list } } }
  assert.strictEqual(C.pickCostMetric(meta([metric('requests', 'Requests', 'number'), metric('cost', 'Cost')])), 'cost')
  assert.strictEqual(C.pickCostMetric(meta([metric('cost_per_token', 'Cost per token', 'currency', true),
    metric('byok_cost', 'BYOK cost'), metric('total_usage', 'Usage')])), 'total_usage', 'no rates, no BYOK')
  assert.strictEqual(C.pickCostMetric(meta([metric('upstream_spend', 'Upstream spend'), metric('billed', 'Billed cost')])), 'billed')
  assert.strictEqual(C.pickCostMetric(meta([metric('latency', 'Latency', 'latency'), metric('tokens', '', 'number')])), null)
  assert.strictEqual(C.pickCostMetric(meta([metric('cost"} evil', 'Cost')])), null, 'odd names never reach a body')
  assert.strictEqual(C.pickCostMetric({ data: {} }), null)

  const at = function(y, m, d) { return Date.UTC(y, m - 1, d || 1) }
  assert.strictEqual(C.queryBody('cost', at(2027, 1, 15), 2),
    '{"metrics":["cost"],"granularity":"month","time_range":{"start":"2026-11-01T00:00:00Z","end":"2027-01-01T00:00:00Z"}}')
  assert.strictEqual(C.queryBody('cost', at(2026, 11, 19), 1),
    '{"metrics":["cost"],"granularity":"month","time_range":{"start":"2026-10-01T00:00:00Z","end":"2026-11-01T00:00:00Z"}}')
  assert.strictEqual(C.queryBody('cost', at(2026, 11, 19), 0), null)
  assert.strictEqual(C.queryBody('bad name', at(2026, 11, 19), 2), null)
  assert.strictEqual(C.monthKey(Date.UTC(2027, 0, 31, 23)), '2027-01')

  const start = at(2026, 9), end = at(2026, 11)
  const parse = function(doc) { return C.parseTotal(doc, 'cost', start, end, 2) }
  assert.strictEqual(parse({ data: { data: [{ date: '2026-09-01T00:00:00Z', cost: 60 }, { date: '2026-10-01', cost: '62.4' }], metadata: { row_count: 2, truncated: false } } }), 122.4)
  assert.strictEqual(parse({ data: { data: [{ cost: 60, x: 1 }, { cost: 62.4 }] } }), 122.4, 'two rows, no buckets')
  assert.strictEqual(parse({ data: { data: [{ month: '2026-10', cost: 50 }], metadata: { row_count: 1, truncated: false } } }), 50, 'complete answer: missing month is 0')
  assert.strictEqual(parse({ data: { data: [{ cost: 50 }], metadata: { row_count: 1, truncated: false } } }), null, 'one row without a bucket')
  assert.strictEqual(parse({ data: { data: [{ month: '2026-10', cost: 50 }] } }), null, 'one row, no metadata')
  assert.strictEqual(parse({ data: { data: [{ cost: 1 }, { cost: 2 }], metadata: { truncated: true } } }), null, 'truncated')
  assert.strictEqual(parse({ data: { data: [{ cost: 1 }, { cost: 2 }, { cost: 3 }] } }), null, 'too many rows')
  assert.strictEqual(parse({ data: { data: [{ cost: -1 }, { cost: 2 }] } }), null, 'negative')
  assert.strictEqual(parse({ data: { data: [{ spend: 1 }, { cost: 2 }] } }), null, 'metric missing')
  assert.strictEqual(parse({ data: { data: [{ date: '2026-08-01', cost: 1 }, { cost: 2 }] } }), null, 'bucket outside the range')
  assert.strictEqual(parse({ data: { data: [{ date: '2026-10-01', cost: 1 }, { date: '2026-10-15', cost: 2 }] } }), null, 'same month twice')
  assert.strictEqual(parse({ data: [] }), null)
  assert.strictEqual(parse({ data: { data: [], metadata: { row_count: 0, truncated: false } } }), 0)
  assert.strictEqual(parse({ data: { data: [{ id: '1', cost: 1 }, { cost: 2 }] } }), 3, 'a number-like string is not a date')
  assert.strictEqual(C.bucketDateMs('1'), null)
  assert.strictEqual(C.bucketDateMs('2026-13'), null)
  assert.strictEqual(C.bucketDateMs('2026-10-01 00:00:00'), Date.UTC(2026, 9, 1), 'no zone: UTC')

  assert.deepStrictEqual(C.parseBaselineArg('2026-11:2:61.2000:1794571200000'), { month: '2026-11', months: 2, average: 61.2, checkedAt: 1794571200000 })
  assert.strictEqual(C.parseBaselineArg('2026-11:13:1:1'), null)
  assert.strictEqual(C.parseBaselineArg('2026-11:2:-1:1'), null)
  assert.strictEqual(C.parseBaselineArg('$(rm -rf):2:1:1'), null)
})

test('key names never carry the full label; scrub removes keys from text', function() {
  assert.strictEqual(C.keyName({ name: '  ', label: 'sk-or-v1-abc...beef' }), 'Key …beef')
  assert.strictEqual(C.keyName({ name: null, label: '...' }), 'Key')
  const scrubbed = C.scrub('failed for sk-or-v1-0123456789abcdef with Bearer sk-or-v1-zzzzzzzzzzzz and secret-value-123456', 'secret-value-123456')
  assert.strictEqual(scrubbed.indexOf('sk-or-v1-0123'), -1)
  assert.strictEqual(scrubbed.indexOf('zzzz'), -1)
  assert.strictEqual(scrubbed.indexOf('secret-value'), -1)
  assert.strictEqual(C.normalizeManagementKey(' sk-or-v1-0123456789abcdef \n'), 'sk-or-v1-0123456789abcdef')
  assert.strictEqual(C.normalizeManagementKey('sk-or-v1 0123456789abcdef'), '')
  assert.strictEqual(C.normalizeManagementKey('short'), '')
  assert.strictEqual(C.pickMoney({ data: { label: 'x', limit: 10, limit_reset: 'daily', usage_daily: 2, usage_monthly: 9 } }).spend, 2)
})

test('labels never carry C0/C1 control characters', function() {
  assert.strictEqual(C.plain('red \u001b[31mtext\u0007'), 'red  [31mtext ', 'ESC and BEL are neutralised')
  assert.strictEqual(C.plain('a\u009b2Jb'), 'a 2Jb', 'a C1 CSI is stripped too')
  assert.strictEqual(C.plain('a\nb\tc'), 'a\nb\tc', 'newline and tab are kept')
  assert.strictEqual(C.plain('a\rb\u000bc\u000cd'), 'a b c d', 'CR, VT and FF are stripped')
  assert.strictEqual(C.plain('<b>'), '‹b›', 'angle brackets are still neutralised')
  assert.strictEqual(C.plain('\u001b'.repeat(10) + 'abc', 3), '   ', 'the truncation limit is unchanged')
  assert.strictEqual(C.text('x\u0000y', 10), 'x y')
})

test('local JSON reads are bounded at 1 MiB', function() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-meters-json-'))
  try {
    const small = path.join(dir, 'small.json')
    fs.writeFileSync(small, '{"tierLabel":"Plus"}')
    assert.deepStrictEqual(C.readJsonBounded(small, 1024 * 1024), { tierLabel: 'Plus' })
    const huge = path.join(dir, 'huge.json')
    fs.writeFileSync(huge, '{"tierLabel":"' + 'x'.repeat(1024 * 1024) + '"}')
    assert.strictEqual(C.readJsonBounded(huge, 1024 * 1024), null, 'over 1 MiB is refused')
    assert.strictEqual(C.readJsonBounded(path.join(dir, 'missing.json'), 1024 * 1024), null, 'missing stays null')
    fs.writeFileSync(small, '{not json')
    assert.strictEqual(C.readJsonBounded(small, 1024 * 1024), null, 'invalid JSON stays null')
    assert.strictEqual(C.readJsonBounded(dir, 1024 * 1024), null, 'a directory is not a readable file')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const AG = require('./antigravity.js')
const CH = require('./claude.js')

test('UsageHosts allows only fixed HTTPS hosts for credentials', function() {
  for (const host of ['openrouter.ai', 'api.anthropic.com', 'chatgpt.com', 'cli-chat-proxy.grok.com', 'opencode.ai', 'daily-cloudcode-pa.googleapis.com']) {
    assert.strictEqual(C.isAllowedUsageHost('https://' + host + '/v1/test'), true, host + ' allowed')
  }
  assert.strictEqual(C.isAllowedUsageHost('https://cloudcode-pa.googleapis.com/v1/test'), false, 'Antigravity uses the daily- host')
  assert.strictEqual(C.isAllowedUsageHost('http://openrouter.ai/api/v1/key'), false, 'plain http refused')
  assert.strictEqual(C.isAllowedUsageHost('https://evil.example/v1/usage'), false, 'unknown host refused')
  assert.strictEqual(C.isAllowedUsageHost('https://openrouter.ai.evil.example/v1'), false, 'subdomain spoof refused')
  assert.strictEqual(C.isAllowedUsageHost('https://user@openrouter.ai/v1'), false, 'userinfo refused')
  assert.strictEqual(C.isAllowedUsageHost('https://openrouter.ai:8443/v1'), false, 'custom port refused')
})

test('Antigravity pure helpers: keyring unwrapping, process/proc parsing, disabled buckets', function() {
  const payload = JSON.stringify({ access_token: 'ya29.abc', refresh_token: '1//r', expiry_date: NOW + 1000 })
  const b64 = 'go-keyring-base64:' + Buffer.from(payload, 'utf8').toString('base64')
  const fromB64 = AG.parseCredentials(b64, 'secret-service')
  assert.strictEqual(fromB64.accessToken, 'ya29.abc')
  assert.strictEqual(fromB64.hasRefreshToken, true)

  const hex = Buffer.from(b64, 'utf8').toString('hex')
  const fromHex = AG.parseCredentials(hex, 'secret-service')
  assert.strictEqual(fromHex.accessToken, 'ya29.abc')

  const bare = AG.parseCredentials('ya29.baretoken', 'credentials-file')
  assert.strictEqual(bare.accessToken, 'ya29.baretoken')

  const procs = AG.parseProcessList([
    '100 /usr/bin/node something',
    '200 /opt/Antigravity/resources/bin/language_server --app_data_dir antigravity --https_server_port 41234',
    '201 /opt/Antigravity/language_server_linux_x64 --csrf_token tok123 --app_data_dir antigravity --server_port 41235'
  ].join('\n'))
  assert.strictEqual(procs.length, 2)
  assert.strictEqual(procs[0].pid, 201, 'csrf_token process ranked first')
  assert.strictEqual(procs[0].csrfToken, 'tok123')
  assert.deepStrictEqual(procs[0].hintPorts, [41235])

  const tcp = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:97CD 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55555 1 0',
    '   1: 0A00000A:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 66666 1 0'
  ].join('\n')
  const map = AG.parseProcNetTable(tcp, false)
  assert.strictEqual(map.get('55555'), 0x97CD)
  assert.strictEqual(map.has('66666'), false, 'non-loopback address ignored')

  const dis = AG.usedPercent({ remainingFraction: 0.9, disabled: true })
  assert.deepStrictEqual(dis, { percent: 100, limited: true }, 'disabled bucket counts as used up')
})

test('Antigravity: CLI memo refuses symlinks and shared files, and writes atomically', function() {
  const savedCache = process.env.XDG_CACHE_HOME
  const memoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-meters-memo-'))
  process.env.XDG_CACHE_HOME = memoRoot
  try {
    const memoDir = path.join(memoRoot, 'agent-meters')
    const target = path.join(memoDir, 'antigravity-cli.json')
    assert.strictEqual(AG.readCliMemo(), null, 'no memo before the first run')
    assert.strictEqual(AG.writeCliMemo(NOW, [{ key: 'weekly', percent: 20 }]), true)
    assert.deepStrictEqual(fs.readdirSync(memoDir), ['antigravity-cli.json'], 'no temp file left behind')
    assert.strictEqual(fs.lstatSync(memoDir).mode & 0o777, 0o700, 'private memo directory')
    assert.strictEqual(fs.lstatSync(target).mode & 0o777, 0o600, 'private memo file')
    assert.deepStrictEqual(AG.readCliMemo(), { ranAt: NOW, limits: [{ key: 'weekly', percent: 20 }] }, 'memo round-trips')

    // A planted symlink is neither read through nor replaced.
    fs.rmSync(target)
    const outside = path.join(memoRoot, 'outside-memo.json')
    fs.writeFileSync(outside, JSON.stringify({ ranAt: NOW - 60000, limits: [{ key: 'session', percent: 1 }] }))
    fs.symlinkSync(outside, target)
    assert.strictEqual(AG.readCliMemo(), null, 'symlinked memo ignored')
    assert.strictEqual(AG.writeCliMemo(NOW, [{ key: 'session', percent: 2 }]), false, 'symlink refused')
    assert.strictEqual(fs.lstatSync(target).isSymbolicLink(), true, 'symlink left in place')
    assert.strictEqual(JSON.parse(fs.readFileSync(outside, 'utf8')).limits[0].percent, 1, 'link target untouched')
    assert.deepStrictEqual(fs.readdirSync(memoDir), ['antigravity-cli.json'], 'a refused write leaves no temp file')
    fs.rmSync(target)

    // A group/world-writable memo belongs to nobody in particular: ignore it.
    fs.writeFileSync(target, JSON.stringify({ ranAt: NOW, limits: [] }))
    fs.chmodSync(target, 0o666)
    assert.strictEqual(AG.readCliMemo(), null, 'shared memo ignored')
    fs.chmodSync(target, 0o600)
    assert.strictEqual(AG.readCliMemo().ranAt, NOW, 'a private memo is read')

    // A directory at the memo path is not replaced either.
    fs.rmSync(target)
    fs.mkdirSync(target)
    assert.strictEqual(AG.writeCliMemo(NOW, []), false, 'directory refused')
    assert.strictEqual(fs.lstatSync(target).isDirectory(), true)
  } finally {
    if (savedCache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = savedCache
    fs.rmSync(memoRoot, { recursive: true, force: true })
  }
})

test('Antigravity: agy runs in a unique 0700 temp dir removed after each run', function() {
  const savedPath = process.env.PATH
  const savedOutput = process.env.FAKE_AGY_OUTPUT
  const savedLog = process.env.FAKE_AGY_CWD_LOG
  const agyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-meters-agy-bin-'))
  const cwdLog = path.join(agyBin, 'cwd.log')
  const fake = path.join(agyBin, 'agy')
  fs.writeFileSync(fake, '#!/bin/sh\n'
    + 'printf \'%s %s\\n\' "$(pwd -P)" "$(stat -c %a .)" >> "$FAKE_AGY_CWD_LOG"\n'
    + 'printf \'%s\\n\' "$FAKE_AGY_OUTPUT"\n')
  fs.chmodSync(fake, 0o755)
  process.env.PATH = agyBin + ':/usr/bin:/bin'
  process.env.FAKE_AGY_CWD_LOG = cwdLog
  process.env.FAKE_AGY_OUTPUT = JSON.stringify({
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', name: 'Five Hour', window: '5h', remaining_fraction: 0.5 }] }
    ] } }
  })
  try {
    const first = AG.defaultUsageRunner()
    const second = AG.defaultUsageRunner()
    assert.strictEqual(AG.limitsFromCLIUsage(first)[0].percent, 50, 'the same arguments and output as before')
    assert.strictEqual(typeof second, 'string')
    const seen = fs.readFileSync(cwdLog, 'utf8').split('\n').filter(Boolean).map(function(line) { return line.split(' ') })
    assert.strictEqual(seen.length, 2, 'two runs, two working directories')
    assert.notStrictEqual(seen[0][0], seen[1][0], 'a fresh directory per run')
    const realTmp = fs.realpathSync(os.tmpdir())
    for (const row of seen) {
      assert.strictEqual(path.dirname(row[0]), realTmp, 'under the temp directory: ' + row[0])
      assert.strictEqual(path.basename(row[0]).indexOf('agent-meters-agy-'), 0, 'mkdtemp prefix')
      assert.strictEqual(row[1], '700', 'private mode')
      assert.strictEqual(fs.existsSync(row[0]), false, 'removed after the run')
    }
  } finally {
    process.env.PATH = savedPath
    if (savedOutput === undefined) delete process.env.FAKE_AGY_OUTPUT
    else process.env.FAKE_AGY_OUTPUT = savedOutput
    if (savedLog === undefined) delete process.env.FAKE_AGY_CWD_LOG
    else process.env.FAKE_AGY_CWD_LOG = savedLog
    fs.rmSync(agyBin, { recursive: true, force: true })
  }
})

test('Claude activity helpers and cache work like the app', function() {
  const plan = CH.planLabel
  assert.strictEqual(plan('default_claude_max_20x', 'max'), 'Max 20x')
  assert.strictEqual(plan('default_claude_ai', 'pro'), 'Pro')
  assert.strictEqual(plan('default_claude_max_5x', 'team'), 'Team 5x')
  assert.strictEqual(plan('default_claude_max_5x', ''), 'Max 5x')
  assert.strictEqual(plan('', ''), '')
  assert.strictEqual(CH.utilization(0.6), 0.6)
  assert.strictEqual(CH.utilization('45%'), 45)
  assert.strictEqual(CH.utilization(150), 100)
  assert.strictEqual(CH.utilization(null), null)
  assert.strictEqual(CH.utilization(-1), null)
  assert.strictEqual(CH.utilization('abc'), null)
  assert.strictEqual(CH.utilization(true), null)

  const scoped = CH.limitsFromPayload({ limits: [
    { kind: 'monthly_scoped', percent: 5, scope: { model: { display_name: 'Opus 5 (1M context)' } } },
    { kind: 'weekly_scoped', percent: 7, scope: { model: { display_name: 'Opus 5 (1M context)' } } },
    { kind: 'five_hour_scoped', percent: 9, scope: { model: { display_name: 'Opus 5 (1M context)' } } }
  ], seven_day: { utilization: 1 } })
  assert.deepStrictEqual(scoped.map(function(l) { return l.key }),
    ['weekly', 'opus-5-1m-context', 'opus-5-1m-context-session', 'opus-5-1m-context-monthly'])
  assert.deepStrictEqual(scoped.map(function(l) { return l.label }),
    ['Weekly (7-day)', 'Opus 5 (1M context) Weekly', 'Opus 5 (1M context) Session', 'Opus 5 (1M context) Monthly'])
  assert.deepStrictEqual(scoped.slice(0, 3).map(function(l) { return l.windowMs }),
    [WEEK_MS, WEEK_MS, SESSION_MS])
  assert.strictEqual(scoped[3].windowMs, 30 * DAY_MS)

  const clash = CH.limitsFromPayload({
    limits: [
      { kind: 'weekly_scoped', percent: 3, scope: { model: { display_name: 'Sonnet 4' } } },
      { kind: 'seven_day_scoped', percent: 4, scope: { model: { display_name: 'Sonnet 4' } } },
      { kind: '', percent: 6, scope: { model: { display_name: 'Fable' } } },
      { kind: 'weekly_scoped', percent: 7, scope: { model: { display_name: 'Fable' } } }
    ],
    seven_day_sonnet: { utilization: 40 },
    seven_day_haiku: { utilization: 2 }
  })
  assert.deepStrictEqual(clash.map(function(l) { return l.key }), ['sonnet-4', 'fable', 'haiku'])
  assert.deepStrictEqual(clash.map(function(l) { return l.percent }), [3, 6, 2])

  const creds = {
    accessToken: 'tok', expiresAt: 0, refreshTokenExpiresAt: 0,
    subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x'
  }
  assert.strictEqual(CH.credentialStatus(creds, NOW).status, '')
  assert.strictEqual(CH.credentialStatus(Object.assign({}, creds, { expiresAt: NOW - 1, refreshTokenExpiresAt: NOW + 1000 }), NOW).status, 'Limits paused')
  assert.strictEqual(CH.credentialStatus(Object.assign({}, creds, { expiresAt: NOW - 1, refreshTokenExpiresAt: NOW - 1 }), NOW).status, 'Sign-in expired')
  assert.strictEqual(CH.credentialStatus(Object.assign({}, creds, { accessToken: '' }), NOW).status, 'Waiting for auth')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-meters-claude-'))
  try {
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    const now = dayStart.getTime() + 12 * 3600000
    const early = dayStart.getTime() + 3600000
    const later = dayStart.getTime() + 11 * 3600000
    const yesterday = dayStart.getTime() - 3600000
    const iso = function(ms) { return new Date(ms).toISOString() }
    const json = function(obj) { return JSON.stringify(obj) }
    const user = function(uuid, at, content, extra) {
      return json(Object.assign({
        type: 'user', uuid: uuid, timestamp: iso(at),
        message: { role: 'user', content: content }
      }, extra || {}))
    }
    const assistant = function(uuid, at, id, request, input, output, opts) {
      opts = opts || {}
      return json({
        type: 'assistant', uuid: uuid, timestamp: iso(at), requestId: request,
        isSidechain: opts.sidechain === true,
        message: {
          id: id, role: 'assistant', model: opts.model || 'claude-fable-x',
          usage: {
            input_tokens: input, output_tokens: output,
            cache_read_input_tokens: opts.cacheRead || 0,
            cache_creation_input_tokens: opts.cacheWrite || 0
          }
        }
      })
    }
    const projects = path.join(root, 'projects')
    const proj = path.join(projects, 'proj')
    const sub = path.join(proj, 'session-a', 'subagents')
    fs.mkdirSync(sub, { recursive: true })
    const main = [
      user('u0', yesterday, "yesterday's prompt"),
      assistant('a0', yesterday, 'msg_y', 'req_y', 999, 999),
      user('u1', early, 'fix the bug'),
      assistant('a1', early, 'msg_1', 'req_1', 100, 20, { cacheRead: 300, cacheWrite: 80 }),
      assistant('a1b', early, 'msg_1', 'req_1', 100, 20, { cacheRead: 300, cacheWrite: 80 }),
      user('u2', early, [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
      user('u3', early, [{ type: 'text', text: 'and add a test' }]),
      user('u4', early, '<command-name>/clear</command-name>'),
      user('u5', early, '<local-command-stdout></local-command-stdout>'),
      user('u6', early, '<command-name>/review</command-name>'),
      user('u7', early, 'Caveat: ...', { isMeta: true }),
      user('u8', early, 'summary', { isCompactSummary: true }),
      user('u9', early, '[Request interrupted by user]'),
      assistant('a2', later, 'msg_2', 'req_2', 10, 5),
      assistant('a3', later, 'msg_s', 'req_s', 1, 1, { model: '<synthetic>' }),
      'not json at all',
      user('u10', later, '/model fable')
    ].join('\n') + '\n'
    fs.writeFileSync(path.join(proj, 'session-a.jsonl'), main)
    const resumed = [
      user('u1', early, 'fix the bug'),
      assistant('a1', early, 'msg_1', 'req_1', 100, 20, { cacheRead: 300, cacheWrite: 80 }),
      user('u11', later, 'next step')
    ].join('\n')
    fs.writeFileSync(path.join(proj, 'session-b.jsonl'), resumed)
    fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), [
      user('s1', later, 'do the subtask', { isSidechain: true }),
      assistant('s2', later, 'msg_a', 'req_a', 7, 3, { sidechain: true })
    ].join('\n') + '\n')
    const stale = path.join(proj, 'old.jsonl')
    fs.writeFileSync(stale, user('o1', later, 'ghost') + '\n')
    fs.utimesSync(stale, new Date(yesterday - 86400000), new Date(yesterday - 86400000))
    fs.writeFileSync(path.join(proj, 'notes.txt'), user('x1', later, 'ghost') + '\n')

    const cacheUrl = path.join(root, 'cache', 'sub', 'claude-activity.json')
    const store = new CH.ClaudeActivityStore(cacheUrl)
    const a = store.scan(projects, now)
    assert.strictEqual(a.period, 'today')
    assert.strictEqual(a.prompts, 4, 'typed prompts today, deduplicated')
    assert.strictEqual(a.tokens, 525, 'tokens today, deduplicated by message+request')
    assert.strictEqual(fs.statSync(path.dirname(cacheUrl)).mode & 0o777, 0o700, 'cache dir 0700')
    assert.strictEqual(fs.statSync(cacheUrl).mode & 0o777, 0o600, 'cache file 0600')
    const raw = fs.readFileSync(cacheUrl, 'utf8')
    assert.ok(raw.indexOf('fix the bug') < 0 && raw.indexOf('"msg_1:req_1"') < 0, 'no prompt text or raw ids cached')

    // Growth is read from the offset, not from 0; a truncated file re-reads
    // from 0 while dedupe keeps replies counted once; a partial line waits.
    const line = function(lines) { return lines.join('\n') + '\n' }
    // Use a fresh project root so unrelated fixtures do not add to the counts.
    const pCacheUrl = path.join(root, 'cache', 'persist.json')
    const pStore = new CH.ClaudeActivityStore(pCacheUrl)
    const pRoot = path.join(root, 'persist')
    fs.mkdirSync(pRoot, { recursive: true })
    const pFile = path.join(pRoot, 's.jsonl')
    fs.writeFileSync(pFile, line([user('p1', early, 'one'), assistant('m1', early, 'msg_m1', 'req_m1', 10, 1)]))
    let pa = pStore.scan(pRoot, now)
    assert.deepStrictEqual([pa.prompts, pa.tokens], [1, 11])
    fs.appendFileSync(pFile, line([
      assistant('m2', early, 'msg_m1', 'req_m1', 10, 1),
      user('p2', early, 'two'), assistant('m3', early, 'msg_m2', 'req_m2', 100, 0)
    ]))
    pa = pStore.scan(pRoot, now)
    assert.deepStrictEqual([pa.prompts, pa.tokens], [2, 111])
    const stateAfter = JSON.parse(fs.readFileSync(pCacheUrl, 'utf8'))
    const fileState = stateAfter.files[pFile]
    assert.strictEqual(fileState.offset, fs.statSync(pFile).size, 'offset at end')

    // Rewrite the first uuid in place and append p3: a re-read from 0 would
    // count the replacement uuid too.
    let text = fs.readFileSync(pFile, 'utf8').replace('"uuid":"p1"', '"uuid":"z1"')
    fs.writeFileSync(pFile, text)
    fs.appendFileSync(pFile, line([user('p3', early, 'three')]))
    pa = pStore.scan(pRoot, now)
    assert.strictEqual(pa.prompts, 3, 'growth read from the offset only')

    // Truncate to a new prompt: re-read from 0, dedupe keeps earlier replies.
    fs.writeFileSync(pFile, line([user('p4', early, 'four')]))
    pa = pStore.scan(pRoot, now)
    assert.strictEqual(pa.prompts, 4)
    assert.strictEqual(pa.tokens, 111)

    // Same-size rewrite with a new mtime re-reads from 0; an anonymous
    // prompt has no uuid, so per-file counting avoids doubling it.
    const anonLine = user('', early, 'anon') + '\n'
    // Write the exact anonymous line, scan, then touch mtime without changing size.
    fs.writeFileSync(pFile, anonLine)
    pa = pStore.scan(pRoot, now)
    const beforeAnon = pa.prompts
    fs.utimesSync(pFile, new Date(now + 1000), new Date(now + 1000))
    pa = pStore.scan(pRoot, now)
    assert.strictEqual(pa.prompts, beforeAnon, 'anonymous prompt counted once after mtime change')

    // Day rollover resets the cache and drops yesterday's files.
    const tomorrow = now + 86400000
    const next = pStore.scan(pRoot, tomorrow)
    assert.deepStrictEqual(next, { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 })
    const reloaded = JSON.parse(fs.readFileSync(pCacheUrl, 'utf8'))
    assert.deepStrictEqual(Object.keys(reloaded.files), [])
    assert.deepStrictEqual(Object.keys(reloaded.prompts), [])

    // A trailing line still being written is not consumed until whole.
    const partialRoot = path.join(root, 'partial')
    fs.mkdirSync(partialRoot, { recursive: true })
    const partialFile = path.join(partialRoot, 's.jsonl')
    const whole = user('q1', early, 'whole')
    const half = user('q2', early, 'half')
    fs.writeFileSync(partialFile, whole + '\n' + half.slice(0, 30))
    const partialStore = new CH.ClaudeActivityStore('')
    assert.strictEqual(partialStore.scan(partialRoot, now).prompts, 1)
    fs.writeFileSync(partialFile, whole + '\n' + half + '\n')
    assert.strictEqual(partialStore.scan(partialRoot, now).prompts, 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

process.stdout.write('all collector tests passed\n')
