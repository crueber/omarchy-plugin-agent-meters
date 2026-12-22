#!/usr/bin/env node
'use strict'

// One collector for every agent the widget can show. Each provider keeps its
// own source, but they all leave here in the same shape so the QML side stays
// small:
//
//   { id, name, available, tier, status, error, source,
//     limits: [{ key, label, short, detail, percent, resetsAt, stale }],
//     activity: { todayPrompts, todayTokens, totalPrompts, accounts },
//     money: { label, limit, spend, credits, resetInterval, resetsAt } | null,
//     budgets: [...] }
//
// `available` is what makes the widget automatic: an agent with no plan, no
// key and no usage is simply left out of the bar. The collector always prints
// one JSON object and exits 0, like the collectors it replaces.

const { execFileSync } = require('child_process')
const fs = require('fs')
const https = require('https')
const path = require('path')
const grokHelper = require('./grok.js')
const antigravityHelper = require('./antigravity.js')
const claudeHelper = require('./claude.js')

const MAX_BODY = 1024 * 1024
const MAX_HTTP_REQUEST_BODY = 16 * 1024
const HTTP_TIMEOUT_MS = 15000
const EXEC_TIMEOUT_MS = 25000
const MAX_EXEC_BUFFER = 8 * 1024 * 1024
const MAX_LOCAL_JSON = 1024 * 1024
const COLLECTOR_USER_AGENT = 'omarchy-agent-meters/1.4'
const DIRECT_EXPIRY_MARGIN_MS = 60000

// The only hosts that may receive an agent's saved sign-in or key: exact host
// match, HTTPS, default port, no user info. Enforced on every HTTPS request
// carrying an Authorization header, so a server address read from a file
// (such as OpenCode's console server) can never carry a token anywhere else.
// Exactly the hosts a request below sends a token to; do not add one that only
// looks plausible.
const USAGE_HOSTS = new Set([
  'openrouter.ai',
  'api.anthropic.com',
  'chatgpt.com',
  'cli-chat-proxy.grok.com',
  'opencode.ai',
  'daily-cloudcode-pa.googleapis.com'
])

function isAllowedUsageHost(urlString) {
  let u
  try {
    u = new URL(urlString)
  } catch (e) {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  if (u.port && u.port !== '443') return false
  return USAGE_HOSTS.has(u.hostname.toLowerCase())
}

function carriesCredentials(headers) {
  if (!headers || typeof headers !== 'object') return false
  return Object.keys(headers).some(function(k) { return k.toLowerCase() === 'authorization' })
}

function expandHome(value) {
  const raw = String(value || '').trim()
  const home = process.env.HOME || ''
  if (raw === '~') return home
  if (raw.indexOf('~/') === 0 && home) return path.join(home, raw.slice(2))
  return raw
}

function readJsonBounded(file, maxBytes) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size <= 0 || stat.size > (maxBytes || MAX_BODY)) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return null
  }
}

function nonEmpty(value) {
  return typeof value === 'string' && value !== '' ? value : ''
}

// Both keys are read once, here, and removed from this process's environment
// before any child is spawned (opencode, secret-tool, the Omarchy collectors,
// sqlite3, ps, agy), so none of them inherits a token. The same rule already
// applies to OPENROUTER_MANAGEMENT_KEY below.
const inferenceKeyFromEnv = nonEmpty(process.env.OPENROUTER_API_KEY).trim()
delete process.env.OPENROUTER_API_KEY
const codexTokenFromEnv = nonEmpty(process.env.CODEX_ACCESS_TOKEN)
delete process.env.CODEX_ACCESS_TOKEN

function jwtExpiryMs(token) {
  if (typeof token !== 'string') return 0
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return 0
  try {
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    while (b64.length % 4 !== 0) b64 += '='
    const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))
    const exp = payload && typeof payload === 'object' ? number(payload.exp) : null
    return exp !== null && exp > 0 ? Math.round(exp * 1000) : 0
  } catch (e) {
    return 0
  }
}

function headerSafe(value) {
  const s = text(value, 80)
  return s !== '' && /^[A-Za-z0-9._+-]+$/.test(s) ? s : ''
}

function argValue(name) {
  const i = process.argv.indexOf(name)
  if (i < 0) return ''
  return process.argv[i + 1] || ''
}

function number(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

// C0/C1 controls other than tab and newline: a label from a file or an API must
// not carry terminal escapes (CSI, OSC, BEL …) into the panel.
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g

function text(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(CONTROL_CHARS, ' ').slice(0, max || 200)
}

function plain(value, max) {
  return text(value, max).replace(/</g, '\u2039').replace(/>/g, '\u203a')
}

function dateMs(value) {
  const n = Number(value)
  if (Number.isFinite(n) && n > 0) return n <= 1e12 ? Math.round(n * 1000) : Math.round(n)
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

// ----------------------------------------------------------- window lengths
//
// Every limit and budget carries the length of its window (`windowMs`, ms) so
// the panel can compare used % with the time gone (dynamic thresholds). 0 means
// the source names no length. This file stays standalone: nothing is imported
// from Model.js.

const DAY_MS = 86400000
const HOUR_MS = 3600000
const SESSION_MS = 5 * HOUR_MS
const WEEK_MS = 7 * DAY_MS
const MONTH_FALLBACK_MS = 30 * DAY_MS
const MAX_WINDOW_MS = 400 * DAY_MS

// A window length worth carrying: finite, positive, at most 400 days; else 0.
function windowLength(value) {
  const n = number(value)
  if (n === null || n <= 0 || n > MAX_WINDOW_MS) return 0
  return Math.round(n)
}

// The month ending at `resetsAt`: the same moment one calendar month earlier
// (UTC), the day clamped to the shorter month. 30 days when it is unknown.
function monthMs(endingAt) {
  const end = number(endingAt)
  if (end === null || end <= 0) return MONTH_FALLBACK_MS
  const d = new Date(end)
  const month = d.getUTCMonth()
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), month, 0)).getUTCDate()
  const start = Date.UTC(d.getUTCFullYear(), month - 1, Math.min(d.getUTCDate(), lastDay),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds())
  const span = end - start
  return span > 0 ? windowLength(span) : MONTH_FALLBACK_MS
}

// A reset interval's length ("monthly", "weekly", "daily", …); 0 when unknown.
function intervalMs(interval, resetsAt) {
  const value = String(interval || '').toLowerCase()
  if (value.indexOf('month') >= 0) return monthMs(resetsAt)
  if (value.indexOf('week') >= 0) return WEEK_MS
  if (value.indexOf('day') >= 0 || value.indexOf('daily') >= 0) return DAY_MS
  return 0
}

function stateHome() {
  const xdg = process.env.XDG_STATE_HOME || ''
  if (xdg) return xdg
  const home = process.env.HOME || ''
  return home ? path.join(home, '.local/state') : ''
}

function usageRecord(id) {
  const home = stateHome()
  return home ? readJsonBounded(path.join(home, 'omarchy/agents/usage', id + '.json'), MAX_LOCAL_JSON) : null
}

function runJson(command, args) {
  let output
  try {
    output = execFileSync(command, args, {
      encoding: 'utf8',
      timeout: EXEC_TIMEOUT_MS,
      maxBuffer: MAX_EXEC_BUFFER,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (e) {
    return null
  }
  try {
    return JSON.parse(output)
  } catch (e) {
    return null
  }
}

function activityOf(record) {
  if (!record || typeof record !== 'object') return { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 }
  return {
    period: 'today',
    prompts: Math.max(0, Math.round(number(record.todayPrompts) || 0)),
    tokens: Math.max(0, Math.round(number(record.todayTotalTokens) || 0)),
    totalPrompts: Math.max(0, Math.round(number(record.totalPrompts) || 0)),
    accounts: Array.isArray(record.accounts) ? record.accounts.length : 0
  }
}

// ------------------------------------------------------------------- Claude

// A record limit's own window length: the account-level keys first, then a
// model-scoped label's window suffix ("Fable Weekly", "Opus Session",
// "Sonnet Monthly"). A label with no window carries no length.
function claudeRecordLimit(entry, scale) {
  const label = plain(entry && entry.label, 80).trim()
  const lower = label.toLowerCase()
  const percent = clamp((number(entry && entry.percent) || 0) * scale, 0, 100)
  const resetsAt = dateMs(entry && entry.resetsAt)
  const stale = entry && entry.stale === true
  let key = ''
  let short = ''
  let detail = label
  let windowMs = 0

  if (lower === 'session (5-hour)' || lower === '5-hour session' || lower === 'session' ||
      lower === '5-hour' || lower === '5h session') {
    key = 'session'
    short = '5h'
    detail = 'Session (5-hour)'
    windowMs = SESSION_MS
  } else if (lower === 'weekly (7-day)' || lower === 'weekly' || lower === '7-day' ||
      lower === 'week' || lower === '7d') {
    key = 'weekly'
    short = '7d'
    detail = 'Weekly (7-day)'
    windowMs = WEEK_MS
  } else if (lower === 'monthly' || lower === 'month' || lower === '1m') {
    key = 'monthly'
    short = '1m'
    detail = label || 'Monthly'
    windowMs = monthMs(resetsAt)
  } else {
    const match = /^(.*?)\s+(Weekly|Session|Monthly)$/i.exec(label)
    const model = match ? match[1].trim() : label
    const window = match ? match[2].charAt(0).toUpperCase() + match[2].slice(1).toLowerCase() : ''
    if (model === '') {
      key = 'other'
      short = 'limit'
      detail = label || 'Limit'
    } else {
      key = claudeHelper.slug(model)
      if (window !== '' && window !== 'Weekly') key += '-' + window.toLowerCase()
      short = plain(model.toLowerCase().slice(0, 12), 12)
      detail = window === '' ? model : model + ' ' + window
      if (window === 'Session') windowMs = SESSION_MS
      else if (window === 'Weekly') windowMs = WEEK_MS
      else if (window === 'Monthly') windowMs = monthMs(resetsAt)
    }
  }
  return {
    key: key,
    label: detail,
    short: short,
    detail: detail,
    percent: percent,
    resetsAt: resetsAt,
    stale: stale,
    windowMs: windowLength(windowMs)
  }
}

function claudeRank(limit) {
  if (limit.key === 'session') return 0
  if (limit.key === 'weekly') return 1
  if (limit.key === 'monthly' || /-monthly$/.test(limit.key)) return 3
  if (limit.key === 'other' || limit.key === '') return 4
  return 2
}

function claudeRecordLimits(record) {
  const list = record && Array.isArray(record.limits) ? record.limits : []
  const scale = list.some(function(entry) { return (number(entry && entry.percent) || 0) > 1.5 }) ? 1 : 100
  const seen = {}
  const limits = []
  for (const entry of list) {
    if (!entry || number(entry.percent) === null) continue
    const limit = claudeRecordLimit(entry, scale)
    if (limit.key === '' || seen[limit.key]) continue
    seen[limit.key] = true
    limits.push(limit)
  }
  return limits.map(function(limit, index) { return { limit: limit, index: index } })
    .sort(function(a, b) {
      const ar = claudeRank(a.limit), br = claudeRank(b.limit)
      return ar !== br ? ar - br : a.index - b.index
    })
    .map(function(entry) { return entry.limit })
}

// Direct first: `GET https://api.anthropic.com/api/oauth/usage` with Claude
// Code's saved sign-in from `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`
// (read-only, never renewed). Returns `{ limits }` on a usable answer, else a
// classified failure for the record fallback / standalone status.
async function fetchClaudeDirect(creds, now) {
  const headers = {
    Authorization: 'Bearer ' + creds.accessToken,
    'anthropic-beta': 'oauth-2025-04-20',
    Accept: 'application/json',
    'User-Agent': COLLECTOR_USER_AGENT
  }
  const res = await httpsRequest('GET', claudeHelper.USAGE_ENDPOINT, headers, null, null, creds.accessToken)
  if (res.transport) return { failure: 'transport', message: res.transport }
  if (res.status === 401 || res.status === 403) return { failure: 'refused', status: res.status }
  if (res.status === 429) {
    return { failure: 'rate-limited', retryAfter: res.headers && res.headers['retry-after'] ? res.headers['retry-after'] : '' }
  }
  if (!(res.status >= 200 && res.status < 300)) return { failure: 'status', status: res.status }
  if (!res.doc || typeof res.doc !== 'object' || Array.isArray(res.doc)) return { failure: 'invalid' }
  const limits = claudeHelper.limitsFromPayload(res.doc)
  if (limits.length === 0) return { failure: 'empty' }
  return { limits: limits }
}

function applyClaudeFailure(provider, failure) {
  if (!failure) return
  if (failure.failure === 'refused') {
    provider.status = 'Sign-in expired'
    provider.hint = claudeHelper.REFUSED_HELP
    return
  }
  if (failure.failure === 'rate-limited') {
    provider.error = 'rate limited'
    const retry = failure.retryAfter ? ' (retry after ' + Number(failure.retryAfter) + 's)' : ''
    provider.hint = "Anthropic's usage endpoint is rate limiting checks right now" + retry +
      '. Local Claude Code stats are still shown.'
    return
  }
  if (failure.failure === 'transport') {
    provider.error = "Couldn't reach Anthropic's usage endpoint"
    provider.hint = 'Retrying shortly. Local Claude Code stats are still shown.'
    return
  }
  if (failure.failure === 'invalid') {
    provider.error = "Anthropic's usage endpoint returned an invalid answer"
    return
  }
  if (failure.failure === 'empty') {
    provider.error = "Anthropic's usage endpoint returned no limits"
    provider.status = 'Claude limits unavailable'
    return
  }
  provider.error = "Anthropic's usage endpoint returned status " + Number(failure.status || 0)
}

async function collectClaude() {
  const now = nowMs()
  const provider = {
    id: 'claude',
    name: 'Claude',
    available: false,
    tier: '',
    status: '',
    hint: '',
    error: '',
    source: 'omarchy-agent-usage',
    limits: [],
    activity: claudeHelper.emptyActivity(),
    money: null,
    budgets: []
  }

  // Today's prompts and tokens from Claude Code's transcripts, incremental
  // across refreshes. The Omarchy record may carry extra sources; use its
  // activity when it has any, else the transcript scan.
  const scanned = claudeHelper.activityToday(now)
  provider.activity = scanned

  const creds = claudeHelper.readCredentials()
  const statusInfo = claudeHelper.credentialStatus(creds, now)
  let directFailure = null
  if (creds && creds.accessToken && statusInfo.status === '') {
    const direct = await fetchClaudeDirect(creds, now)
    if (direct.limits) {
      provider.source = 'anthropic-oauth'
      provider.tier = claudeHelper.tierLabel(creds)
      provider.limits = direct.limits
      provider.readAt = now
      provider.available = provider.limits.length > 0 || provider.tier !== ''
      return provider
    }
    directFailure = direct
  }

  // Fall back to Omarchy's Claude collector and its display-ready record.
  const command = argValue('--claude') || 'omarchy-agent-usage-claude'
  let record = runJson(command, ['--limits-only'])
  if (!record) record = usageRecord('claude')

  if (record) {
    const limits = claudeRecordLimits(record)
    const recordActivity = activityOf(record)
    provider.tier = plain(record.tierLabel, 60) || (creds ? claudeHelper.tierLabel(creds) : '')
    provider.status = plain(record.usageStatusText, 120)
    provider.hint = plain(record.authHelpText, 240)
    provider.limits = limits
    if (recordActivity.prompts > 0 || recordActivity.tokens > 0 || recordActivity.totalPrompts > 0 ||
        recordActivity.accounts > 0) {
      provider.activity = recordActivity
    }
    // A plan with an expired sign-in still belongs in the bar: it tells you why
    // the meters are empty and where to fix it.
    provider.available = limits.length > 0 || provider.tier !== ''
    return provider
  }

  // No Omarchy record: report the direct credential state (or a missing
  // Claude Code config) exactly as The Agentic Apple does.
  if (creds) {
    provider.source = 'anthropic-oauth'
    provider.tier = claudeHelper.tierLabel(creds)
    if (statusInfo.status !== '') {
      provider.status = statusInfo.status
      provider.hint = statusInfo.hint
    } else {
      applyClaudeFailure(provider, directFailure)
    }
    provider.available = provider.limits.length > 0 || provider.tier !== ''
    return provider
  }

  const dir = claudeHelper.configDir()
  if (dir) {
    try {
      if (fs.statSync(dir).isDirectory()) {
        provider.status = 'Waiting for auth'
        provider.hint = claudeHelper.AUTH_HELP
        provider.error = claudeHelper.UNREADABLE
        return provider
      }
    } catch (e) {}
  }
  provider.error = 'Claude usage record not found'
  return provider
}

// -------------------------------------------------------------------- Codex

// Codex direct-first: `GET https://chatgpt.com/backend-api/wham/usage` with
// the ChatGPT sign-in Codex saved in `$CODEX_HOME/auth.json` (read-only, never
// renewed). Falls back to Omarchy's `omarchy-agent-usage-codex --limits-only`
// (app-server RPC) and `~/.local/state/omarchy/agents/usage/codex.json`.
const CODEX_USAGE_ENDPOINT = 'https://chatgpt.com/backend-api/wham/usage'
const CODEX_BASE_ORDER = { session: 0, daily: 1, weekly: 2, review: 3, spend: 4, monthly: 5, annual: 6, other: 7 }
const CODEX_PLAN_NAMES = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro 200',
  prolite: 'Pro 100',
  promax: 'Pro 500',
  team: 'Business',
  self_serve_business_usage_based: 'Business',
  self_serve_business_prolite: 'Business Premium',
  business: 'Enterprise',
  enterprise_cbp_automation: 'Enterprise (Automation)',
  enterprise_cbp_usage_based: 'Enterprise',
  ent26: 'Enterprise',
  enterprise: 'Enterprise',
  edu: 'Edu',
  edu_plus: 'Edu Plus',
  edu_pro: 'Edu Pro',
  hc_consumption: 'Enterprise',
  hc: 'Enterprise',
  law: 'Enterprise',
  finserv: 'Enterprise',
  education: 'Edu',
  sci: 'Academic Researchers',
  sci_plus: 'Academic Researchers Plus'
}

// The plans whose allowance ChatGPT and Codex share since December 2026
// (OpenAI help article 20001625: Plus, Pro and Business). The usage response
// carries no flag for it, so the plan decides.
const CODEX_SHARED_PLANS = ['plus', 'pro', 'prolite', 'promax', 'team',
  'self_serve_business_usage_based', 'self_serve_business_prolite']
const CODEX_SHARED_NOTE = 'shared with ChatGPT'
// The same plans by the names Omarchy's collector gives them (its tierLabel).
const CODEX_SHARED_PLAN_NAMES = CODEX_SHARED_PLANS.map(function(plan) { return CODEX_PLAN_NAMES[plan] })

function codexPlanName(plan) {
  const key = String(plan || '')
  if (!key) return ''
  return CODEX_PLAN_NAMES[key] || key.replace(/_/g, ' ')
}

function codexSharedTier(name) {
  return name ? name + ' · ' + CODEX_SHARED_NOTE : name
}

// The tier: the plan, plus the shared-allowance note where it applies.
function codexTierName(plan) {
  const name = codexPlanName(plan)
  return CODEX_SHARED_PLANS.indexOf(String(plan || '')) >= 0 ? codexSharedTier(name) : name
}

// Omarchy's record names the plan already (tierLabel).
function codexTierFromLabel(label) {
  return CODEX_SHARED_PLAN_NAMES.indexOf(label) >= 0 ? codexSharedTier(label) : label
}

function codexHome() {
  const env = nonEmpty(process.env.CODEX_HOME)
  if (env) return expandHome(env)
  const home = process.env.HOME || ''
  return home ? path.join(home, '.codex') : ''
}

function codexCredentialStore(homeDir) {
  if (!homeDir) return 'file'
  const file = path.join(homeDir, 'config.toml')
  if (!fs.existsSync(file)) return 'file'
  let raw = ''
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > MAX_BODY) return 'unreadable'
    raw = fs.readFileSync(file, 'utf8')
  } catch (e) {
    return 'unreadable'
  }
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.indexOf('[') === 0) break
    if (line.indexOf('cli_auth_credentials_store') !== 0) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    if (line.slice(0, eq).trim() !== 'cli_auth_credentials_store') continue
    const rhs = line.slice(eq + 1).trim()
    let val = ''
    if (rhs[0] === '"' || rhs[0] === "'") {
      const end = rhs.indexOf(rhs[0], 1)
      val = end > 0 ? rhs.slice(1, end) : rhs.slice(1)
    } else {
      const hash = rhs.indexOf('#')
      val = hash >= 0 ? rhs.slice(0, hash) : rhs
    }
    val = val.trim()
    return val === '' || val === 'file' ? 'file' : 'other'
  }
  return 'file'
}

function codexApiKeyLogin(auth) {
  if (codexTokenFromEnv !== '') return false
  if (!auth || typeof auth !== 'object') return false
  if (auth.auth_mode !== undefined && auth.auth_mode !== null) {
    return auth.auth_mode === 'apikey'
  }
  return typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY !== ''
}

function codexDirectCredentials(now) {
  if (codexTokenFromEnv !== '') return null
  const homeDir = codexHome()
  if (!homeDir || codexCredentialStore(homeDir) !== 'file') return null
  const auth = readJsonBounded(path.join(homeDir, 'auth.json'), MAX_BODY)
  if (!auth || typeof auth !== 'object' || codexApiKeyLogin(auth)) return null
  const tokens = auth.tokens && typeof auth.tokens === 'object' ? auth.tokens : null
  const accessToken = tokens && typeof tokens.access_token === 'string' ? tokens.access_token : ''
  if (!accessToken || accessToken.length > 16384) return null
  const expiry = jwtExpiryMs(accessToken)
  if (expiry > 0 && expiry <= now + DIRECT_EXPIRY_MARGIN_MS) return null
  const accountId = tokens && typeof tokens.account_id === 'string' && tokens.account_id.length <= 200
    ? tokens.account_id : ''
  return { accessToken: accessToken, accountId: accountId }
}

function codexAppServerBucket(value) {
  if (!value || typeof value !== 'object') return null
  const bucket = {}
  const pairs = [['primary_window', 'primary'], ['secondary_window', 'secondary']]
  for (const pair of pairs) {
    const w = value[pair[0]]
    if (!w || typeof w !== 'object') continue
    const used = number(w.used_percent)
    if (used === null) continue
    const out = { usedPercent: used }
    const seconds = number(w.limit_window_seconds)
    if (seconds !== null && seconds > 0) out.windowDurationMins = Math.ceil(seconds / 60)
    const reset = number(w.reset_at)
    if (reset !== null && reset > 0) out.resetsAt = reset
    bucket[pair[1]] = out
  }
  return Object.keys(bucket).length > 0 ? bucket : null
}

function codexAppServerSpendLimit(details) {
  const out = {}
  if (details.limit !== undefined) out.limit = details.limit
  if (details.used !== undefined) out.used = details.used
  if (details.remaining_percent !== undefined) out.remainingPercent = details.remaining_percent
  if (details.reset_at !== undefined) out.resetsAt = details.reset_at
  return out
}

function codexDirectBuckets(doc) {
  const buckets = []
  const general = codexAppServerBucket(doc.rate_limit) || {}
  if (doc.spend_control && doc.spend_control.individual_limit && typeof doc.spend_control.individual_limit === 'object') {
    general.individualLimit = codexAppServerSpendLimit(doc.spend_control.individual_limit)
  }
  if (Object.keys(general).length > 0) {
    if (nonEmpty(doc.plan_type)) general.planType = doc.plan_type
    buckets.push({ id: 'codex', bucket: general })
  }
  const review = codexAppServerBucket(doc.code_review_rate_limit)
  if (review) {
    review.limitName = 'Code review'
    buckets.push({ id: 'code_review', bucket: review })
  }
  const extras = Array.isArray(doc.additional_rate_limits) ? doc.additional_rate_limits.slice(0, 12) : []
  for (const extra of extras) {
    if (!extra || typeof extra !== 'object') continue
    const bucket = codexAppServerBucket(extra.rate_limit)
    if (!bucket) continue
    const name = nonEmpty(extra.limit_name) || nonEmpty(extra.metered_feature) || 'Limit'
    bucket.limitName = name
    buckets.push({ id: nonEmpty(extra.metered_feature) || name, bucket: bucket })
  }
  return buckets
}

function codexLimitWindow(window) {
  if (!window || typeof window !== 'object') return null
  const used = number(window.usedPercent)
  if (used === null) return null
  const mins = number(window.windowDurationMins) || 0
  const label = codexSpanLabel(codexWindowSpan(mins)) || codexFallbackLabel(mins)
  const reset = number(window.resetsAt) || 0
  return {
    limit: {
      label: label,
      percent: clamp(used, 0, 100),
      resetsAt: reset > 0 ? Math.round(reset * 1000) : 0,
      title: '',
      windowMs: mins > 0 ? windowLength(mins * 60000) : 0
    },
    minutes: mins
  }
}

// The window lengths Codex's own /status names (get_limits_duration in
// codex-rs): 5 hours, a day, a week, 30 days and 365 days, each within 5%.
function codexWindowSpan(minutes) {
  const near = function(expected) { return minutes >= expected * 0.95 && minutes <= expected * 1.05 }
  const day = 24 * 60
  if (near(5 * 60)) return 'session'
  if (near(day)) return 'daily'
  if (near(7 * day)) return 'weekly'
  if (near(30 * day)) return 'monthly'
  if (near(365 * day)) return 'annual'
  return ''
}

function codexSpanLabel(span) {
  return { session: '5h window', daily: 'Daily', weekly: 'Weekly (7-day)', monthly: 'Monthly', annual: 'Annual' }[span] || ''
}

// A window of no named length: its hours or minutes.
function codexFallbackLabel(mins) {
  if (mins !== 0 && mins % 60 === 0) return Math.round(mins / 60) + 'h window'
  if (mins !== 0) return (mins === Math.round(mins) ? String(Math.round(mins)) : String(mins)) + 'm window'
  return 'Limit'
}

// Omarchy's collector labels every length but a week "<hours>h window"; name
// it as the direct read does ("720h window" is Monthly).
function codexNamedLabel(label) {
  const m = /^(\d+)h window$/.exec(String(label || ''))
  return m ? (codexSpanLabel(codexWindowSpan(Number(m[1]) * 60)) || label) : label
}

function codexWindowTitle(minutes) {
  const span = codexWindowSpan(minutes)
  if (span) return { session: 'Session', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', annual: 'Annual' }[span]
  if (minutes >= 28 * 24 * 60) return 'Monthly'
  if (minutes >= 24 * 60) return 'Weekly'
  if (minutes > 0) return 'Session'
  return ''
}

function codexBucketLimits(buckets) {
  const limits = []
  for (const item of buckets) {
    const limitId = item.id
    const bucket = item.bucket
    const limitName = nonEmpty(bucket.limitName)
    const general = limitId === 'codex' || (buckets.length === 1 && !limitName)
    const name = plain(limitName || limitId, 60).trim()
    for (const rawWin of [bucket.primary, bucket.secondary]) {
      const parsed = codexLimitWindow(rawWin)
      if (!parsed) continue
      const entry = parsed.limit
      if (!general) {
        const span = codexWindowTitle(parsed.minutes)
        entry.title = span ? name + ' ' + span : name
      }
      limits.push(entry)
    }
  }
  return limits
}

function codexSpendLimit(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null
  const cap = number(snapshot.limit)
  const used = number(snapshot.used)
  const remaining = number(snapshot.remainingPercent)
  let share
  if (cap !== null && cap > 0 && used !== null) share = used / cap
  else if (remaining !== null) share = 1 - remaining / 100
  else return null
  const reset = number(snapshot.resetsAt) || 0
  // The cap names no period; a seat's spend is billed monthly, so the month to its reset.
  const resetsAt = reset > 0 ? Math.round(reset * 1000) : 0
  return {
    label: 'Spend limit',
    percent: clamp(share, 0, 1) * 100,
    resetsAt: resetsAt,
    title: 'Spend limit',
    windowMs: resetsAt > 0 ? monthMs(resetsAt) : 0
  }
}

function codexIndividualSpendLimit(buckets) {
  for (const item of buckets) {
    if (item.bucket && item.bucket.individualLimit && typeof item.bucket.individualLimit === 'object') {
      return codexSpendLimit(item.bucket.individualLimit)
    }
  }
  return null
}

function codexBase(title) {
  const lower = String(title || '').toLowerCase()
  if (lower.indexOf('review') >= 0) return 'review'
  if (lower.indexOf('session') >= 0 || lower.indexOf('5-hour') >= 0 ||
      lower.indexOf('5h') >= 0 || lower.indexOf('hour window') >= 0) return 'session'
  if (lower.indexOf('daily') >= 0) return 'daily'
  if (lower.indexOf('week') >= 0 || lower.indexOf('7-day') >= 0) return 'weekly'
  if (lower.indexOf('month') >= 0) return 'monthly'
  if (lower.indexOf('annual') >= 0) return 'annual'
  if (lower.indexOf('spend') >= 0) return 'spend'
  return 'other'
}

function codexLimit(entry, scale) {
  const label = plain(entry && entry.title, 80) || plain(entry && entry.label, 80) || 'Limit'
  const base = codexBase(label)
  const scoped = typeof (entry && entry.title) === 'string' && entry.title.trim() !== ''
  const short = base === 'session' ? '5h'
    : base === 'daily' ? '1d'
    : base === 'weekly' ? '7d'
      : base === 'monthly' ? '1m'
      : base === 'annual' ? '1y'
        : base === 'review' ? 'rev'
          : base === 'spend' ? '$'
            : (label.slice(0, 6) || 'limit')
  const detail = base === 'session' && !scoped ? 'Session (5-hour)'
    : base === 'weekly' && !scoped ? 'Weekly (7-day)'
      : label
  return {
    key: (scoped ? 'scoped-' : '') + base,
    label: detail,
    short: short,
    detail: detail,
    percent: clamp((number(entry && entry.percent) || 0) * scale, 0, 100),
    resetsAt: dateMs(entry && entry.resetsAt),
    stale: entry && entry.stale === true,
    windowMs: windowLength(entry && entry.windowMs)
  }
}

function codexRank(key) {
  const scoped = String(key || '').indexOf('scoped-') === 0
  const base = scoped ? String(key).slice(7) : String(key)
  return (scoped ? 10 : 0) + (CODEX_BASE_ORDER[base] === undefined ? 9 : CODEX_BASE_ORDER[base])
}

function codexProviderFromUsage(doc, record) {
  if (!doc || typeof doc !== 'object') return null
  const buckets = codexDirectBuckets(doc)
  const raw = codexBucketLimits(buckets)
  const spend = codexIndividualSpendLimit(buckets)
  if (spend) raw.push(spend)
  if (raw.length === 0) return null
  const limits = raw
    .map(function(entry, idx) { return { idx: idx, limit: codexLimit(entry, 1) } })
    .sort(function(a, b) {
      const ra = codexRank(a.limit.key), rb = codexRank(b.limit.key)
      return ra !== rb ? ra - rb : a.idx - b.idx
    })
    .map(function(item) { return item.limit })
  return {
    id: 'codex',
    name: 'Codex',
    available: true,
    tier: plain(codexTierName(nonEmpty(doc.plan_type)), 60),
    status: '',
    hint: '',
    error: '',
    source: 'codex-direct',
    limits: limits,
    activity: activityOf(record),
    money: null,
    budgets: []
  }
}

async function collectCodexDirect(now, record) {
  const creds = codexDirectCredentials(now)
  if (!creds) return null
  const headers = {
    Authorization: 'Bearer ' + creds.accessToken,
    Accept: 'application/json',
    'User-Agent': COLLECTOR_USER_AGENT
  }
  if (creds.accountId) headers['ChatGPT-Account-Id'] = creds.accountId
  const res = await httpsRequest('GET', CODEX_USAGE_ENDPOINT, headers, null, null, creds.accessToken)
  if (res.transport || res.status !== 200 || !res.doc) return null
  return codexProviderFromUsage(res.doc, record)
}

async function collectCodex() {
  const saved = usageRecord('codex')
  const direct = await collectCodexDirect(nowMs(), saved)
  if (direct) return direct

  const command = argValue('--codex') || 'omarchy-agent-usage-codex'
  let record = runJson(command, ['--limits-only'])
  if (!record) record = saved

  const provider = {
    id: 'codex',
    name: 'Codex',
    available: false,
    tier: '',
    status: '',
    hint: '',
    error: '',
    source: 'omarchy-agent-usage',
    limits: [],
    activity: activityOf(record),
    money: null,
    budgets: []
  }
  if (!record) {
    provider.error = 'Codex usage record not found'
    return provider
  }

  const list = Array.isArray(record.limits) ? record.limits : []
  const scale = list.some(function(entry) { return (number(entry && entry.percent) || 0) > 1.5 }) ? 1 : 100
  const limits = list
    .filter(function(entry) { return entry && number(entry.percent) !== null })
    .map(function(entry) { return Object.assign({}, entry, { label: codexNamedLabel(entry.label) }) })
    .map(function(entry, idx) { return { idx: idx, limit: codexLimit(entry, scale) } })
    .sort(function(a, b) {
      const ra = codexRank(a.limit.key), rb = codexRank(b.limit.key)
      return ra !== rb ? ra - rb : a.idx - b.idx
    })
    .map(function(item) { return item.limit })

  provider.tier = plain(codexTierFromLabel(plain(record.tierLabel, 60)), 60)
  provider.status = plain(record.usageStatusText, 120)
  provider.hint = plain(record.authHelpText, 240)
  provider.limits = limits
  provider.activity = activityOf(record)
  provider.available = limits.length > 0 || provider.tier !== ''
  return provider
}

// --------------------------------------------------------------------- Grok

const GROK_BILLING_ENDPOINT = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits'
// Unified billing counts usage against this monthly included quota; the same
// endpoint without the credits format answers it (config.monthlyLimit/used).
const GROK_MONTHLY_ENDPOINT = 'https://cli-chat-proxy.grok.com/v1/billing'
const GROK_ISSUER_PREFIX = 'https://auth.x.ai'

function grokPeriod(periodType) {
  const value = String(periodType || '').toUpperCase()
  if (value.indexOf('MONTH') >= 0) return { short: 'mo', detail: 'Monthly limit' }
  if (value.indexOf('DAY') >= 0) return { short: 'day', detail: 'Daily limit' }
  return { short: 'wk', detail: 'Weekly limit' }
}

function grokHomeDir() {
  const explicit = argValue('--grok-home')
  if (explicit) return expandHome(explicit)
  const env = process.env.GROK_HOME || ''
  if (env) return expandHome(env)
  const home = process.env.HOME || ''
  return home ? path.join(home, '.grok') : ''
}

function grokBotHomeDir() {
  const explicit = argValue('--bot-home')
  if (explicit) return expandHome(explicit)
  const env = process.env.GROK_BOT_HOME || ''
  if (env) return expandHome(env)
  const config = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || '', '.config')
  return config ? path.join(config, 'Grok Bot', 'sand-client-persistence') : ''
}

function grokDirectCredential(grokHome, now) {
  if (!grokHome) return null
  const auth = readJsonBounded(path.join(grokHome, 'auth.json'), 256 * 1024)
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null
  const keys = Object.keys(auth).sort()
  for (const k of keys) {
    if (k.indexOf(GROK_ISSUER_PREFIX) !== 0) continue
    const entry = auth[k]
    if (!entry || typeof entry !== 'object') continue
    const key = typeof entry.key === 'string' ? entry.key : ''
    if (!key || key.length > 16384) continue
    const expires = dateMs(entry.expires_at)
    if (expires > 0 && expires <= now + DIRECT_EXPIRY_MARGIN_MS) return null
    return { key: key, userId: headerSafe(entry.user_id) }
  }
  return null
}

async function fetchGrokDirect(grokHome, clientVersion, now) {
  const cred = grokDirectCredential(grokHome, now)
  if (!cred) return null
  const headers = {
    Authorization: 'Bearer ' + cred.key,
    'X-XAI-Token-Auth': 'xai-grok-cli',
    Accept: 'application/json',
    'User-Agent': COLLECTOR_USER_AGENT
  }
  if (cred.userId) headers['x-userid'] = cred.userId
  if (clientVersion) headers['x-grok-client-version'] = clientVersion
  const res = await httpsRequest('GET', GROK_BILLING_ENDPOINT, headers, null, null, cred.key)
  if (res.transport || res.status !== 200 || !res.doc || typeof res.doc !== 'object') return null
  const parsed = grokHelper.parseConfig({ ctx: res.doc, ts: new Date(now).toISOString() }, now)
  if (!parsed) return null

  const fetchMonthly = async function() {
    const mres = await httpsRequest('GET', GROK_MONTHLY_ENDPOINT, headers, null, null, cred.key)
    if (mres.transport || mres.status !== 200 || !mres.doc || typeof mres.doc !== 'object') return { ok: false }
    return { ok: true, doc: mres.doc }
  }

  const limits = []
  if (parsed.weekly) {
    limits.push(parsed.weekly)
    // A unified-billing account can carry both the weekly credits and the
    // monthly included quota; Grok's own /usage shows them side by side.
    if (parsed.unified && parsed.weekly.label === 'Weekly') {
      const monthly = await fetchMonthly()
      if (monthly.ok) {
        const window = grokHelper.monthlyWindow(monthly.doc, now)
        if (window) limits.push(window)
      }
    }
  } else {
    // Unified billing without a weekly credits window: the monthly included
    // quota is the only usage bar (unless the account has no quota yet, in
    // which case the weekly window is the 0%-used limit it has).
    const monthly = await fetchMonthly()
    if (!monthly.ok) return null
    const quota = grokHelper.monthlyQuota(monthly.doc)
    if (quota === null) return null
    if (quota <= 0) {
      const fallback = grokHelper.creditsWindow(res.doc.config, now, false)
      if (!fallback) return null
      limits.push(fallback)
    } else {
      const window = grokHelper.monthlyWindow(monthly.doc, now)
      if (!window) return null
      limits.push(window)
    }
  }
  if (limits.length === 0) return null
  return { limits: limits }
}

// The plan pool's length: its own start to its end when the snapshot has both,
// else the period type's (month to the reset, a day, a week).
function grokPeriodMs(periodType, periodStart, resetsAt) {
  const start = number(periodStart) || 0
  const end = number(resetsAt) || 0
  if (start > 0 && end > start) return windowLength(end - start)
  const value = String(periodType || '').toUpperCase()
  if (value.indexOf('MONTH') >= 0) return monthMs(end)
  if (value.indexOf('DAY') >= 0) return DAY_MS
  return WEEK_MS
}

function grokBotLimit(bot, now) {
  const expired = (number(bot.expiresAt) || 0) > 0 && now > number(bot.expiresAt)
  const elapsed = (number(bot.resetsAt) || 0) > 0 && now >= number(bot.resetsAt)
  return {
    key: 'bot',
    label: 'Grok Bot',
    short: 'bot',
    detail: 'Grok Bot weekly',
    percent: clamp(number(bot.percent) || 0, 0, 100),
    resetsAt: dateMs(bot.resetsAt),
    stale: expired || elapsed,
    // The Bot reading's own time, not the CLI snapshot's: its weekly pool.
    windowMs: WEEK_MS,
    readAt: dateMs(bot.readAt)
  }
}

function grokPlanLimit(window) {
  if (!window || number(window.usedPercent) === null) return null
  const period = grokPeriod(window.periodType)
  const label = window.label === 'Monthly' ? 'Monthly' : 'Weekly'
  return {
    key: label === 'Monthly' ? 'monthly' : 'weekly',
    label: label,
    short: period.short,
    detail: period.detail,
    percent: clamp(number(window.usedPercent) || 0, 0, 100),
    resetsAt: dateMs(window.resetsAt),
    stale: window.expired === true,
    windowMs: grokPeriodMs(window.periodType, window.periodStart, dateMs(window.resetsAt))
  }
}

// Omarchy's Grok record uses the same display labels ("Weekly", "Monthly",
// "Grok Bot weekly"). Percent values there are fractions of 1.
function grokRecordLimit(entry, record, now) {
  const label = plain(entry && entry.label, 60).trim()
  const lower = label.toLowerCase()
  const bot = lower.indexOf('bot') >= 0
  const monthly = lower.indexOf('month') >= 0
  const daily = lower.indexOf('day') >= 0
  const periodType = monthly ? 'USAGE_PERIOD_TYPE_MONTHLY' : (daily ? 'USAGE_PERIOD_TYPE_DAILY' : 'USAGE_PERIOD_TYPE_WEEKLY')
  const raw = number(entry && entry.percent)
  const percent = raw === null ? 0 : clamp(raw * (raw <= 1 ? 100 : 1), 0, 100)
  const resetsAt = dateMs(entry && entry.resetsAt)
  const period = grokPeriod(periodType)
  const elapsed = resetsAt > 0 && now >= resetsAt
  return {
    key: bot ? 'bot' : (monthly ? 'monthly' : 'weekly'),
    label: bot ? 'Grok Bot' : (label || (monthly ? 'Monthly' : 'Weekly')),
    short: bot ? 'bot' : period.short,
    detail: bot ? 'Grok Bot weekly' : period.detail,
    percent: percent,
    resetsAt: resetsAt,
    stale: (record && record.limitsStale === true) || elapsed,
    windowMs: bot ? WEEK_MS : grokPeriodMs(periodType, 0, resetsAt)
  }
}

async function collectGrok() {
  const now = nowMs()
  const grokHome = grokHomeDir()
  const botHome = grokBotHomeDir()
  const logPath = grokHome ? path.join(grokHome, 'logs', 'unified.jsonl') : ''
  const found = logPath ? grokHelper.lastBillingMessage(logPath) : { message: null, error: 'HOME is not set' }
  const botReading = grokHelper.readBotUsage(botHome)
  const record = usageRecord('grok')

  const provider = {
    id: 'grok',
    name: 'Grok',
    available: false,
    tier: '',
    status: '',
    hint: '',
    error: '',
    source: 'grok-log',
    limits: [],
    activity: { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 },
    money: null,
    budgets: []
  }

  const hasBot = !!(botReading && number(botReading.percent) !== null && botReading.hasIncluded !== false)
  const botLimit = hasBot ? grokBotLimit(botReading, now) : null
  const addBot = function() {
    if (botLimit && !provider.limits.some(function(limit) { return limit && limit.key === 'bot' })) {
      provider.limits.push(botLimit)
    }
  }
  // A Grok Bot reading supersedes an expired/stale CLI plan window whenever
  // the Bot's own reset window is still active (even if Electron's 24-hour
  // cache TTL has lapsed) or the Bot reading is newer than the dead CLI
  // window. An active CLI window always stands alongside the Bot bar.
  const botActive = !!(botLimit && botLimit.resetsAt > now)
  const botTime = botLimit ? Math.max(botLimit.readAt || 0, botLimit.resetsAt || 0) : 0
  const botSupersedes = function(resetsAt, recordedAt) {
    if (!hasBot) return false
    if (botActive) return true
    const itemTime = Math.max(dateMs(resetsAt), dateMs(recordedAt))
    return botTime > itemTime
  }

  let planWindows = null
  const clientVersion = headerSafe(found.message && found.message.ver)
  const direct = await fetchGrokDirect(grokHome, clientVersion, now)
  if (direct) {
    planWindows = direct.limits
    provider.source = 'grok-direct'
    const logTier = found.message && found.message.ctx && found.message.ctx.subscriptionTier
    provider.tier = plain(logTier || (record && record.tierLabel), 60)
  } else if (found.message) {
    const config = grokHelper.parseConfig(found.message, now)
    if (config && config.weekly) {
      planWindows = [config.weekly]
      provider.source = 'grok-log'
      provider.tier = plain(config.tier || (record && record.tierLabel), 60)
    }
  }

  const cliSnapshotAt = direct ? 0 : dateMs(found.message && found.message.ts)
  if (hasBot && planWindows) {
    planWindows = planWindows.filter(function(window) {
      return window.expired !== true || !botSupersedes(window.resetsAt, cliSnapshotAt)
    })
  }

  if (planWindows && planWindows.length > 0) {
    provider.limits = planWindows.map(grokPlanLimit).filter(Boolean)
    addBot()
    let since = 0
    for (const window of planWindows) {
      const start = number(window.periodStart) || 0
      if (start > 0 && (since === 0 || start < since)) since = start
    }
    if (!(since > 0)) since = now - 7 * DAY_MS
    const local = grokHome ? grokHelper.walkSessionUsage(path.join(grokHome, 'sessions'), since) : null
    if (local) {
      provider.activity.period = 'week'
      provider.activity.prompts = Math.max(0, Math.round(number(local.turns) || 0))
      provider.activity.tokens = Math.max(0, Math.round(number(local.tokens) || 0))
    }
    provider.available = provider.limits.length > 0 || provider.tier !== ''
    return provider
  }

  // No direct or log plan window: fall back to Omarchy's record if it has
  // non-superseded limits (avoiding a duplicate Bot bar when the local Bot
  // blob is present), then to the Grok Bot app's own reading.
  if (record && Array.isArray(record.limits) && record.limits.length > 0) {
    const recordAt = Math.max(dateMs(record.limitsFetchedAt), dateMs(record.updatedAt))
    let recordLimits = record.limits
      .filter(function(entry) { return entry && number(entry.percent) !== null })
      .map(function(entry) { return grokRecordLimit(entry, record, now) })
    if (hasBot) {
      recordLimits = recordLimits.filter(function(limit) {
        if (limit.key === 'bot') return false
        return !(limit.stale === true && botSupersedes(limit.resetsAt, recordAt))
      })
    }
    if (recordLimits.length > 0) {
      provider.source = 'omarchy-agent-usage'
      provider.tier = plain(record.tierLabel, 60) || (botReading ? plain(botReading.plan, 60) : '')
      provider.status = plain(record.usageStatusText, 120)
      provider.hint = plain(record.authHelpText, 240)
      provider.limits = recordLimits
      addBot()
      provider.activity = activityOf(record)
      provider.available = provider.limits.length > 0 || provider.tier !== ''
      return provider
    }
  }

  if (botLimit) {
    provider.source = 'grok-bot'
    provider.tier = plain(botReading.plan, 60)
    provider.limits.push(botLimit)
    provider.available = true
  }
  return provider
}

// ----------------------------------------------------------------- OpenCode

const OPENCODE_GO_USAGE_ENDPOINT = 'https://opencode.ai/zen/go/v1/usage'
const OPENCODE_DEFAULT_CONSOLE = 'https://opencode.ai/console'
const OPENCODE_BUDGETS_PATH = '/api/policies/current-budgets'
const OPENCODE_WINDOWS = [
  { key: 'session', label: 'Session', short: '5h', detail: '5-hour session', field: 'rolling' },
  { key: 'weekly', label: 'Week', short: '7d', detail: 'Weekly (7-day)', field: 'weekly' },
  { key: 'monthly', label: 'Month', short: '1m', detail: 'Monthly', field: 'monthly' }
]

function opencodeDatabasePath() {
  const candidates = []
  const xdg = nonEmpty(process.env.XDG_DATA_HOME)
  if (xdg && path.isAbsolute(xdg)) candidates.push(path.join(xdg, 'opencode/opencode.db'))
  const home = process.env.HOME || ''
  if (home) candidates.push(path.join(home, '.local/share/opencode/opencode.db'))
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return file
    } catch (e) {}
  }
  return ''
}

function runSqliteJson(dbPath, sql) {
  let output
  try {
    output = execFileSync('sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', dbPath, sql], {
      encoding: 'utf8',
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (e) {
    return []
  }
  try {
    const parsed = JSON.parse(output)
    return Array.isArray(parsed) ? parsed : []
  } catch (e) {
    return []
  }
}

function opencodeDirectCredential(now) {
  const dbPath = opencodeDatabasePath()
  if (!dbPath) return null
  const rows = runSqliteJson(dbPath, "select value from credential where integration_id='opencode' and active=1 limit 1;")
  const rawValue = rows[0] && typeof rows[0].value === 'string' ? rows[0].value : ''
  if (!rawValue || Buffer.byteLength(rawValue, 'utf8') > 65536) return null
  let value
  try { value = JSON.parse(rawValue) } catch (e) { return null }
  if (!value || typeof value !== 'object') return null
  const token = nonEmpty(value.access) || nonEmpty(value.key)
  if (!token || token.length > 16384) return null
  const expires = dateMs(value.expires)
  if (expires > 0 && expires <= now + DIRECT_EXPIRY_MARGIN_MS) return null
  const metadata = value.metadata && typeof value.metadata === 'object' ? value.metadata : {}
  const orgID = text(metadata.orgID, 200)
  if (!orgID) return null
  let server = nonEmpty(metadata.server) || OPENCODE_DEFAULT_CONSOLE
  try {
    if (new URL(server).hostname.toLowerCase() === 'console.opencode.ai') server = OPENCODE_DEFAULT_CONSOLE
  } catch (e) {
    return null
  }
  if (!isAllowedUsageHost(server)) return null
  try {
    if (new URL(server).hostname.toLowerCase() !== 'opencode.ai') return null
  } catch (e) {
    return null
  }
  return {
    token: token,
    orgID: orgID,
    orgName: text(metadata.orgName, 200),
    server: server.endsWith('/') ? server.slice(0, -1) : server
  }
}

function opencodeGoWindows(usage) {
  const go = {}
  for (const win of OPENCODE_WINDOWS) {
    const entry = usage && usage[win.field] && typeof usage[win.field] === 'object' ? usage[win.field] : null
    if (!entry) continue
    const mapped = { limited: entry.status === 'rate-limited' }
    if (entry.percent !== undefined) mapped.percent = entry.percent
    if (entry.resetsAt !== undefined) mapped.resetsAt = entry.resetsAt
    go[win.field] = mapped
  }
  return go
}

function opencodeRouteBudgets(budgets) {
  if (!Array.isArray(budgets)) return []
  return budgets.slice(0, 50)
    .filter(function(b) { return b && typeof b === 'object' })
    .map(function(b) {
      const out = {}
      if (b.ruleID !== undefined) out.id = b.ruleID
      if (b.limitDollars !== undefined) out.limit = b.limitDollars
      if (b.spentDollars !== undefined) out.spent = b.spentDollars
      const reset = dateMs(b.resetsAt)
      if (reset > 0) out.resetsAt = reset
      return out
    })
}

async function fetchOpencodeDirect(now) {
  const cred = opencodeDirectCredential(now)
  if (!cred) return null
  const headers = {
    Authorization: 'Bearer ' + cred.token,
    Accept: 'application/json',
    'User-Agent': COLLECTOR_USER_AGENT,
    'x-opencode-org-id': cred.orgID
  }
  const res = await httpsRequest('GET', OPENCODE_GO_USAGE_ENDPOINT, headers, null, null, cred.token)
  if (res.transport || res.status !== 200 || !res.doc || !res.doc.usage || typeof res.doc.usage !== 'object') {
    return null
  }
  const data = { go: opencodeGoWindows(res.doc.usage) }
  if (cred.orgName) data.workspace = { name: cred.orgName }

  const budgetHeaders = {
    Authorization: 'Bearer ' + cred.token,
    Accept: 'application/json',
    'User-Agent': COLLECTOR_USER_AGENT,
    'x-org-id': cred.orgID
  }
  const budgetRes = await httpsRequest('GET', cred.server + OPENCODE_BUDGETS_PATH, budgetHeaders, null, null, cred.token)
  if (!budgetRes.transport && budgetRes.status === 200 && Array.isArray(budgetRes.doc)) {
    data.budgets = opencodeRouteBudgets(budgetRes.doc)
  }
  return data
}

function opencodeSqliteActivity(now) {
  const dbPath = opencodeDatabasePath()
  if (!dbPath) return null
  const tables = runSqliteJson(dbPath, "select name from sqlite_master where type='table' and name in ('session_message','message');")
  const names = new Set(tables.map(function(r) { return r && r.name }).filter(Boolean))
  const d = new Date(now)
  const since = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const tokenSum = "coalesce(json_extract(data,'$.tokens.input'),0)+coalesce(json_extract(data,'$.tokens.output'),0)" +
    "+coalesce(json_extract(data,'$.tokens.reasoning'),0)+coalesce(json_extract(data,'$.tokens.cache.read'),0)" +
    "+coalesce(json_extract(data,'$.tokens.cache.write'),0)"
  let sql = ''
  if (names.has('session_message')) {
    sql = "select (select count(*) from session_message where type='user' and time_created >= " + since + ') as prompts, ' +
      '(select coalesce(sum(' + tokenSum + "),0) from session_message where type='assistant' and time_created >= " + since + ') as tokens;'
  } else if (names.has('message')) {
    sql = "select (select count(*) from message where json_extract(data,'$.role')='user' and time_created >= " + since + ') as prompts, ' +
      '(select coalesce(sum(' + tokenSum + "),0) from message where json_extract(data,'$.role')='assistant' and time_created >= " + since + ') as tokens;'
  } else {
    return null
  }
  const row = runSqliteJson(dbPath, sql)[0]
  if (!row) return null
  return {
    period: 'today',
    prompts: Math.max(0, Math.round(number(row.prompts) || 0)),
    tokens: Math.max(0, Math.round(number(row.tokens) || 0)),
    totalPrompts: 0,
    accounts: 0
  }
}

function opencodeServiceRunning(command) {
  try {
    const out = execFileSync(command, ['service', 'status'], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 64 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return String(out || '').trim().indexOf('http') === 0
  } catch (e) {
    return false
  }
}

function opencodeData(command) {
  // Prefer --standalone so we never auto-start OpenCode's long-lived background
  // service; only talk to the shared service when it is already running.
  let doc = runJson(command, ['api', '--standalone', 'GET', '/api/experimental/usage/limits'])
  if ((!doc || !Object.prototype.hasOwnProperty.call(doc, 'data')) && opencodeServiceRunning(command)) {
    doc = runJson(command, ['api', 'GET', '/api/experimental/usage/limits'])
  }
  if (!doc) return { error: 'opencode did not answer' }
  if (Object.prototype.hasOwnProperty.call(doc, 'data')) {
    if (doc.data === null) return { signedOut: true }
    if (doc.data && typeof doc.data === 'object') return { data: doc.data }
    return { error: 'opencode returned no usage data' }
  }
  return { data: doc }
}

// A window's length for dynamic thresholds: a rolling 5 h, 7 d, or the month
// to its reset.
function opencodeWindowMs(key, resetsAt) {
  if (key === 'session') return SESSION_MS
  if (key === 'weekly') return WEEK_MS
  return monthMs(resetsAt)
}

function applyOpencodeData(data, provider, record) {
  const workspace = data.workspace && typeof data.workspace === 'object' ? data.workspace : null
  provider.tier = workspace ? plain(workspace.name, 60) : ''
  provider.status = 'Go'
  provider.hint = record ? plain(record.authHelpText, 240) : ''
  const go = data.go && typeof data.go === 'object' ? data.go : null
  if (!go) {
    provider.status = 'No Go plan'
    return provider
  }

  OPENCODE_WINDOWS.forEach(function(window) {
    const entry = go[window.field]
    const percent = entry ? number(entry.percent) : null
    if (percent === null) return
    const reset = dateMs(entry.resetsAt)
    provider.limits.push({
      key: window.key,
      label: window.label,
      short: window.short,
      detail: window.detail,
      percent: clamp(percent, 0, 100),
      resetsAt: reset,
      stale: false,
      limited: entry.limited === true,
      windowMs: windowLength(opencodeWindowMs(window.key, reset))
    })
  })

  if (Array.isArray(data.budgets)) {
    provider.budgets = data.budgets
      .filter(function(entry) { return entry && number(entry.limit) > 0 })
      .slice(0, 6)
      .map(function(entry) {
        const limit = number(entry.limit) || 0
        const spent = number(entry.spent) || 0
        const reset = dateMs(entry.resetsAt)
        return {
          id: plain(entry.name || entry.id, 60),
          limit: limit,
          spent: spent,
          percent: limit > 0 ? clamp(spent / limit * 100, 0, 100) : 0,
          resetsAt: reset,
          // Console budgets are monthly; the route gives a reset when it has one.
          windowMs: reset > 0 ? monthMs(reset) : 0
        }
      })
  }

  provider.available = provider.limits.length > 0
  return provider
}

async function collectOpencode() {
  const now = nowMs()
  const command = argValue('--opencode') || 'opencode'
  const record = usageRecord('opencode')
  let activity = activityOf(record)
  if (activity.prompts === 0 && activity.tokens === 0) {
    const fromDb = opencodeSqliteActivity(now)
    if (fromDb && (fromDb.prompts > 0 || fromDb.tokens > 0)) {
      activity = Object.assign({}, activity, { prompts: fromDb.prompts, tokens: fromDb.tokens })
    }
  }

  const provider = {
    id: 'opencode',
    name: 'OpenCode',
    available: false,
    tier: '',
    status: '',
    hint: '',
    error: '',
    source: 'opencode-api',
    limits: [],
    activity: activity,
    money: null,
    budgets: []
  }

  const direct = await fetchOpencodeDirect(now)
  if (direct) {
    provider.source = 'opencode-direct'
    return applyOpencodeData(direct, provider, record)
  }

  const result = opencodeData(command)
  if (result.error) {
    provider.error = result.error
    return provider
  }
  if (result.signedOut) {
    provider.status = 'Not signed in'
    return provider
  }
  return applyOpencodeData(result.data, provider, record)
}

// --------------------------------------------------------------- OpenRouter
//
// Two modes. With a management key (account-wide) the collector lists every
// key on the account; without one it reads the inference key's own budget, as
// before. A management key can create and delete the account's API keys, so it
// is handled with more care than anything else here:
//
// - sources, in order: OPENROUTER_MANAGEMENT_KEY (captured at start-up and
//   removed from this process's environment so no child inherits it), the
//   freedesktop Secret Service through `secret-tool lookup` (attributes only on
//   argv; the secret arrives on stdout), then a 0600 file inside a 0700
//   directory under $XDG_DATA_HOME (symlinks refused);
// - it travels only in the HTTPS Authorization header to openrouter.ai;
// - it is never printed, never put in the output JSON or an error message
//   (`scrub`), and never on any command line.

const OPENROUTER_API = 'https://openrouter.ai/api/v1'
const MANAGEMENT_ENV = 'OPENROUTER_MANAGEMENT_KEY'
const MANAGEMENT_KEYS_PAGE = 'openrouter.ai/settings/management-keys'
const SECRET_ATTRIBUTES = ['service', 'agent-meters', 'account', 'openrouter-management']
const SECRET_TOOL_TIMEOUT_MS = 3000
// Omarchy keeps delete-capable credentials out of ~/.config (which people sync
// as dotfiles) and in mode-restricted files under ~/.local/share.
const MANAGEMENT_DIR_NAME = 'agent-meters'
const MANAGEMENT_FILE_NAME = 'openrouter-management-key'
const MANAGEMENT_FILE_MAX = 4096
const MANAGEMENT_KEY_MIN = 16
const MANAGEMENT_KEY_MAX = 512
const MANAGEMENT_KEY_SHAPE = /^[A-Za-z0-9\-_.~+/=:]+$/
const KEYS_PAGE_SIZE = 100
const MAX_KEY_PAGES = 10
const MAX_KEY_ROWS = 12
const MAX_AVERAGE_MONTHS = 12
const DEFAULT_AVERAGE_MONTHS = 2
const BASELINE_RETRY_MS = 24 * 3600000
const OPENROUTER_DEADLINE_MS = 45000
const MAX_REQUEST_BODY = 4096
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const NO_FALLBACK_NOTE = "The inference key isn't used while a management key is set."

const managementFromEnv = String(process.env[MANAGEMENT_ENV] || '')
delete process.env[MANAGEMENT_ENV]

function nowMs() {
  return Date.now()
}

// Wall-clock deadlines use a monotonic clock, never the (testable) Date.
function monoMs() {
  return Number(process.hrtime.bigint() / 1000000n)
}

function homeTilde(file) {
  const home = process.env.HOME || ''
  return home && String(file).indexOf(home + '/') === 0 ? '~' + String(file).slice(home.length) : String(file)
}

// Display-safe error text that can never carry a key.
function scrub(message, key) {
  let m = String(message || '')
  if (key) m = m.split(key).join('…')
  if (managementFromEnv.trim()) m = m.split(managementFromEnv.trim()).join('…')
  m = m.replace(/sk-or-[A-Za-z0-9_\-]{6,}/g, 'sk-or-…').replace(/sk-ant-[A-Za-z0-9_\-]{6,}/g, 'sk-ant-…')
    .replace(/Bearer\s+\S+/gi, 'Bearer …')
  return plain(m.trim(), 240)
}

function authFile() {
  const explicit = argValue('--auth-file')
  if (explicit) return explicit
  const env = process.env.OPENROUTER_AUTH_FILE || ''
  if (env) return env
  const home = process.env.HOME || ''
  return home ? path.join(home, '.local/share/opencode/auth.json') : ''
}

function keyFromFile(file) {
  if (!file) return ''
  const doc = readJsonBounded(file, MAX_LOCAL_JSON)
  const entry = doc && doc.openrouter && typeof doc.openrouter === 'object' ? doc.openrouter : null
  if (!entry) return ''
  if (typeof entry.key === 'string') return entry.key.trim()
  if (typeof entry.apiKey === 'string') return entry.apiKey.trim()
  return ''
}

// OpenCode 2 moved credentials into SQLite and exposes them through
// `opencode auth export`; read that documented export rather than the schema.
function keyFromOpenCodeExport() {
  let exported
  try {
    exported = execFileSync('opencode', ['auth', 'export'], {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (e) {
    return ''
  }
  let list
  try {
    list = JSON.parse(exported)
  } catch (e) {
    return ''
  }
  if (!Array.isArray(list)) return ''
  for (const item of list) {
    if (!item || item.integrationID !== 'openrouter' || item.active === false) continue
    const value = item.value
    if (!value || typeof value !== 'object') continue
    if (typeof value.key === 'string' && value.key.trim() !== '') return value.key.trim()
    if (typeof value.apiKey === 'string' && value.apiKey.trim() !== '') return value.apiKey.trim()
  }
  return ''
}

function resolveOpenRouterKey() {
  if (inferenceKeyFromEnv !== '') return inferenceKeyFromEnv
  const explicit = argValue('--auth-file') || process.env.OPENROUTER_AUTH_FILE || ''
  if (explicit !== '') return keyFromFile(explicit)
  return keyFromFile(authFile()) || keyFromOpenCodeExport()
}

// ----------------------------------------------------- management key lookup

// Trimmed key when it has a plausible shape, else ''. Never echoes the key.
function normalizeManagementKey(raw) {
  const key = String(raw || '').trim()
  if (key.length < MANAGEMENT_KEY_MIN || key.length > MANAGEMENT_KEY_MAX) return ''
  return MANAGEMENT_KEY_SHAPE.test(key) ? key : ''
}

function dataHome() {
  const xdg = process.env.XDG_DATA_HOME || ''
  if (xdg) return xdg
  const home = process.env.HOME || ''
  return home ? path.join(home, '.local/share') : ''
}

function managementKeyFile() {
  const base = dataHome()
  return base ? path.join(base, MANAGEMENT_DIR_NAME, MANAGEMENT_FILE_NAME) : ''
}

// The documented file fallback. Refused unless the directory is a real 0700
// directory and the file a real 0600 (or stricter) regular file, both owned by
// this user. The file is opened with O_NOFOLLOW and checked through its fd, so
// a swapped-in symlink cannot redirect the read.
function readManagementKeyFile(file) {
  if (!file) return { none: true }
  const dir = path.dirname(file)
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1
  let dirStat
  try {
    dirStat = fs.lstatSync(dir)
  } catch (e) {
    return e && e.code === 'ENOENT' ? { none: true } : { error: 'Could not read ' + homeTilde(dir) }
  }
  if (!dirStat.isDirectory()) {
    return { error: homeTilde(dir) + ' is not a plain directory (symlinks are refused); management key file not used' }
  }
  if (uid >= 0 && dirStat.uid !== uid) return { error: homeTilde(dir) + ' is owned by another user; management key file not used' }
  if ((dirStat.mode & 0o077) !== 0) {
    return { error: homeTilde(dir) + ' must be mode 0700 (chmod 700 ' + homeTilde(dir) + '); management key file not used' }
  }

  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  } catch (e) {
    if (e && e.code === 'ENOENT') return { none: true }
    if (e && e.code === 'ELOOP') return { error: homeTilde(file) + ' is a symlink; management key file refused' }
    return { error: 'Could not open ' + homeTilde(file) }
  }
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return { error: homeTilde(file) + ' is not a regular file; management key file refused' }
    if (uid >= 0 && stat.uid !== uid) return { error: homeTilde(file) + ' is owned by another user; management key file refused' }
    if ((stat.mode & 0o077) !== 0) {
      return { error: homeTilde(file) + ' must be mode 0600 (chmod 600 ' + homeTilde(file) + '); management key file refused' }
    }
    if (stat.size > MANAGEMENT_FILE_MAX) return { error: homeTilde(file) + ' is too large to be a key; refused' }
    const buffer = Buffer.alloc(stat.size)
    const read = stat.size > 0 ? fs.readSync(fd, buffer, 0, stat.size, 0) : 0
    const key = normalizeManagementKey(buffer.toString('utf8', 0, read))
    buffer.fill(0)
    if (!key) return { error: homeTilde(file) + ' does not hold a valid management key' }
    return { key: key }
  } catch (e) {
    return { error: 'Could not read ' + homeTilde(file) }
  } finally {
    try { fs.closeSync(fd) } catch (e) {}
  }
}

const SECRET_INVALID_MESSAGE =
  'The Secret Service item for the management key does not hold a valid management key; store it again with scripts/set-management-key.sh.'

// `secret-tool lookup` prints the secret on stdout; only the lookup
// attributes are on its command line. Missing secret-tool, no Secret Service,
// or no item all mean "not set" (secret-tool exits non-zero). A lookup that
// answers with something that is not a key is different: the item exists but is
// malformed. Only a timeout is "unreadable": the keyring exists but did not
// answer.
function secretToolLookup() {
  let out
  try {
    out = execFileSync('secret-tool', ['lookup'].concat(SECRET_ATTRIBUTES), {
      encoding: 'utf8',
      timeout: SECRET_TOOL_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (e) {
    if (e && e.code === 'ENOENT') return { none: true }
    if (e && (e.code === 'ETIMEDOUT' || (e.signal && e.status === null))) {
      return { error: 'The Secret Service did not answer within 3 seconds (is the keyring locked?)' }
    }
    return { none: true }
  }
  const key = normalizeManagementKey(out)
  out = ''
  return key ? { key: key } : { invalid: true }
}

// { key, source } | { error, source } | { none: true }
function resolveManagementKey() {
  const env = normalizeManagementKey(managementFromEnv)
  if (env) return { key: env, source: 'env' }
  const secret = secretToolLookup()
  if (secret.key) return { key: secret.key, source: 'secret-service' }
  const file = readManagementKeyFile(managementKeyFile())
  if (file.key) return { key: file.key, source: 'file' }
  if (file.error) return { error: file.error, source: 'file' }
  // An item that exists but is not a key is configured and broken: report it
  // rather than treating it as "no management key" and using the inference key.
  if (secret.invalid) return { error: SECRET_INVALID_MESSAGE, source: 'secret-service' }
  if (secret.error) return { error: secret.error, source: 'secret-service' }
  return { none: true }
}

// ------------------------------------------------------------------ HTTP

// One bounded HTTPS request. Enforces `USAGE_HOSTS` whenever an Authorization
// header is present, caps request/response sizes and timeout (bounded by
// `deadline`, a monotonic ms value), follows no redirects, and scrubs secrets
// from any transport error. Resolves { status, doc, headers } or { transport }.
function httpsRequest(method, url, rawHeaders, body, deadline, secretToScrub, maxReqBody) {
  return new Promise(function(resolve) {
    let settled = false
    let timer = null
    function done(value) {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    const headers = Object.assign({}, rawHeaders || {})
    let parsedUrl
    try {
      parsedUrl = new URL(url)
    } catch (e) {
      done({ transport: 'invalid URL' })
      return
    }
    if (parsedUrl.protocol !== 'https:') {
      done({ transport: 'invalid URL' })
      return
    }
    if (carriesCredentials(headers) && !isAllowedUsageHost(url)) {
      const host = plain(parsedUrl.hostname || '', 80)
      done({ transport: 'refused to send credentials to ' + (host || 'that address'), hostNotAllowed: true })
      return
    }
    const remaining = deadline ? deadline - monoMs() : HTTP_TIMEOUT_MS
    if (remaining <= 0) {
      done({ transport: 'request timed out' })
      return
    }
    const timeout = Math.min(HTTP_TIMEOUT_MS, remaining)
    let payload = null
    const bodyCap = maxReqBody || MAX_HTTP_REQUEST_BODY
    if (body !== null && body !== undefined) {
      payload = Buffer.from(String(body), 'utf8')
      if (payload.length > bodyCap) {
        done({ transport: 'request too large' })
        return
      }
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = payload.length
    }
    let req
    try {
      req = https.request(url, { method: method, headers: headers }, function(res) {
        let size = 0
        const chunks = []
        res.on('data', function(chunk) {
          size += chunk.length
          if (size > MAX_BODY) {
            req.destroy()
            done({ transport: 'response too large' })
            return
          }
          chunks.push(chunk)
        })
        res.on('error', function() { done({ transport: 'could not read the response' }) })
        res.on('end', function() {
          let doc = null
          try {
            doc = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch (e) {
            doc = null
          }
          const respHeaders = {}
          for (const k of Object.keys(res.headers || {})) respHeaders[k.toLowerCase()] = String(res.headers[k])
          done({ status: Number(res.statusCode) || 0, doc: doc, headers: respHeaders })
        })
      })
    } catch (e) {
      done({ transport: 'could not reach ' + plain(parsedUrl.hostname || 'service', 80) })
      return
    }
    timer = setTimeout(function() {
      try { req.destroy() } catch (e) {}
      done({ transport: 'request timed out' })
    }, timeout)
    req.on('error', function(e) {
      const fallback = 'could not reach ' + plain(parsedUrl.hostname || 'service', 80)
      done({ transport: scrub(e && e.message ? e.message : fallback, secretToScrub) || fallback })
    })
    if (payload) req.write(payload)
    req.end()
  })
}

// One bounded HTTPS request to openrouter.ai: response size, a wall-clock
// timeout (capped by `deadline`, a monotonic ms value) and the key only in the
// Authorization header. Resolves { status, doc } (doc null when not JSON) or
// { transport } with a scrubbed message; never rejects.
function requestJson(method, url, key, body, deadline) {
  if (deadline && deadline - monoMs() <= 0) {
    return Promise.resolve({ transport: 'OpenRouter took too long to answer' })
  }
  const headers = {
    Authorization: 'Bearer ' + key,
    Accept: 'application/json',
    'User-Agent': COLLECTOR_USER_AGENT
  }
  return httpsRequest(method, url, headers, body, deadline, key, MAX_REQUEST_BODY)
}

function apiMessage(doc, key) {
  const message = doc && doc.error && typeof doc.error === 'object' ? doc.error.message : null
  return typeof message === 'string' ? scrub(message.slice(0, 240), key) : ''
}

async function jsonOrThrow(result, key) {
  if (result.transport) throw new Error(result.transport)
  if (result.status >= 200 && result.status < 300) {
    if (result.doc === null || typeof result.doc !== 'object') throw new Error('invalid JSON from OpenRouter')
    return result.doc
  }
  const message = apiMessage(result.doc, key)
  throw new Error(message || 'HTTP ' + result.status)
}

async function getJson(url, key, deadline) {
  return jsonOrThrow(await requestJson('GET', url, key, null, deadline), key)
}

async function postJson(url, key, body, deadline) {
  return jsonOrThrow(await requestJson('POST', url, key, body, deadline), key)
}

// ------------------------------------------------------------ per-key mode

// Never carry an OpenRouter key's label into the UI beyond a short tail; the
// API masks it, but even the surviving prefix is more than a screenshot needs.
function maskKeyLabel(value) {
  const raw = String(value || '').trim()
  const match = raw.match(/[A-Za-z0-9]{3,}$/)
  return match ? 'key …' + match[0].slice(-3) : 'OpenRouter key'
}

function pickMoney(doc) {
  const source = doc && doc.data && typeof doc.data === 'object' ? doc.data : doc
  if (!source || typeof source !== 'object') return null
  const eb = source.effective_budget && typeof source.effective_budget === 'object' ? source.effective_budget : null
  const limit = eb && number(eb.limit_usd) > 0 ? number(eb.limit_usd) : (number(source.limit) > 0 ? number(source.limit) : null)
  let spend = eb ? number(eb.spend_usd) : null
  if (spend === null) {
    const interval = String((eb && eb.reset_interval) || source.limit_reset || 'monthly').toLowerCase()
    if (interval.indexOf('week') >= 0) spend = number(source.usage_weekly)
    else if (interval.indexOf('day') >= 0 || interval.indexOf('daily') >= 0) spend = number(source.usage_daily)
    else spend = number(source.usage_monthly) !== null ? number(source.usage_monthly) : number(source.usage)
  }
  return {
    scope: 'key',
    label: maskKeyLabel(source.label),
    limit: limit,
    spend: spend === null ? 0 : spend,
    resetInterval: String((eb && eb.reset_interval) || source.limit_reset || 'monthly'),
    resetsAt: dateMs(eb && eb.resets_at)
  }
}

function pickCredits(doc) {
  const source = doc && doc.data && typeof doc.data === 'object' ? doc.data : doc
  if (!source || typeof source !== 'object') return null
  if (number(source.total_credits) === null && number(source.total_usage) === null) return null
  const total = number(source.total_credits) || 0
  const used = number(source.total_usage) || 0
  return { total: total, used: used, remaining: Math.max(0, total - used) }
}

// ------------------------------------------------------- reset dates (UTC)

function nextDailyReset(now) {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
}

// The next Monday 00:00 UTC strictly after `now`.
function nextWeeklyReset(now) {
  const d = new Date(now)
  let ahead = (1 - d.getUTCDay() + 7) % 7
  if (ahead === 0) ahead = 7
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + ahead)
}

function nextMonthlyReset(now) {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
}

function nextReset(interval, now) {
  const value = String(interval || '').toLowerCase()
  if (value === 'daily') return nextDailyReset(now)
  if (value === 'weekly') return nextWeeklyReset(now)
  if (value === 'monthly') return nextMonthlyReset(now)
  return 0
}

// --------------------------------------------------------- account-wide mode

function managementFailure(result) {
  if (result.transport) return { transport: result.transport }
  if (result.status >= 200 && result.status < 300) return { invalid: true }
  return { status: result.status, message: apiMessage(result.doc, '') }
}

// Plain status and error for a failure. The error names the fix on its own,
// because a merged provider shows its last numbers and only the error line.
function describeFailure(failure, endpoint, key) {
  if (failure.status === 401) {
    return {
      status: 'Management key expired or invalid',
      error: 'OpenRouter rejected the management key (HTTP 401: expired or invalid). Create a new one at ' +
        MANAGEMENT_KEYS_PAGE + ' and store it with scripts/set-management-key.sh.'
    }
  }
  if (failure.status === 403) {
    return {
      status: 'Management key not allowed',
      error: "This management key isn't allowed to read " + (endpoint === 'keys' ? "the account's keys" : 'account credits') + ' (HTTP 403).'
    }
  }
  if (failure.status === 404) {
    return {
      status: "Management key can't list keys",
      error: endpoint === 'keys'
        ? "This management key can't list keys (personal accounts may need an organization)."
        : "This management key can't read account credits."
    }
  }
  if (failure.status) {
    const message = scrub(failure.message, key)
    return { status: '', error: message ? message + ' (HTTP ' + failure.status + ')' : 'HTTP ' + failure.status }
  }
  if (failure.transport) return { status: '', error: scrub(failure.transport, key) || 'could not reach OpenRouter' }
  return { status: '', error: 'invalid JSON from OpenRouter' }
}

function accountFailed(provider, failure, endpoint, key) {
  const described = describeFailure(failure, endpoint, key)
  if (described.status) provider.status = described.status
  provider.error = plain(withNoFallback(described.error), 300)
  provider.money = null
  provider.limits = []
  return provider
}

// The failure keeps its own sentence and then says the inference key is not a
// fallback, with a full stop between them (the refusal messages have none).
function withNoFallback(message) {
  const text = String(message || '').trim()
  if (!text) return NO_FALLBACK_NOTE
  return (/[.!?]$/.test(text) ? text : text + '.') + ' ' + NO_FALLBACK_NOTE
}

// Every page of `/api/v1/keys` (100 per page, at most MAX_KEY_PAGES). The API
// leaves out disabled and expired keys by default.
async function listKeys(key, deadline) {
  const all = []
  let offset = 0
  for (let page = 0; page < MAX_KEY_PAGES; page++) {
    const result = await requestJson('GET', OPENROUTER_API + '/keys?offset=' + offset, key, null, deadline)
    if (result.transport || !(result.status >= 200 && result.status < 300)) return { failure: managementFailure(result) }
    const list = result.doc && Array.isArray(result.doc.data) ? result.doc.data : null
    if (!list) return { failure: { invalid: true } }
    for (const item of list) {
      if (item && typeof item === 'object' && !Array.isArray(item)) all.push(item)
    }
    if (list.length < KEYS_PAGE_SIZE) break
    offset += list.length
  }
  return { keys: all }
}

// Enabled keys whose `expires_at` (when given) is still ahead.
function activeKeys(keys, now) {
  return keys.filter(function(k) {
    if (k.disabled === true) return false
    const expires = dateMs(k.expires_at)
    return expires <= 0 || expires > now
  })
}

function rowKey(hash, index) {
  const clean = String(typeof hash === 'string' ? hash : '').replace(/[^A-Za-z0-9]/g, '')
  return clean === '' ? 'key-' + (index + 1) : 'key-' + clean.slice(0, 8).toLowerCase()
}

// The key's own name; else "Key …" and the label's last four letters or
// digits. Never OpenRouter's full label.
function keyName(k) {
  const name = plain(k.name, 60).trim()
  if (name !== '') return name
  const match = String(typeof k.label === 'string' ? k.label : '').trim().match(/[A-Za-z0-9]{4,}$/)
  return match ? 'Key …' + match[0].slice(-4) : 'Key'
}

// The keys used most this month: ranked by `usage_monthly`, zero usage left
// out, at most MAX_KEY_ROWS (the panel shows the first `openrouterKeyRows`).
// A key with a limit is a meter against it; one without is a value row
// (`amount` = this month's spend).
function keyRows(keys, now) {
  const rows = []
  keys.forEach(function(k, index) {
    const monthly = Math.max(0, number(k.usage_monthly) || 0)
    if (!(monthly > 0)) return
    const name = keyName(k)
    const id = rowKey(k.hash, index)
    const limit = number(k.limit)
    if (limit === null || !(limit > 0)) {
      rows.push({ monthly: monthly, index: index, limit: {
        key: id, label: name, short: 'key', detail: name, percent: 0, resetsAt: 0, stale: false,
        amount: monthly, limited: false, windowMs: 0
      } })
      return
    }
    const reset = typeof k.limit_reset === 'string' ? k.limit_reset.toLowerCase() : ''
    const remaining = number(k.limit_remaining)
    let used
    if (remaining !== null) {
      used = limit - remaining
    } else {
      const field = reset === 'daily' ? 'usage_daily' : reset === 'weekly' ? 'usage_weekly' : reset === 'monthly' ? 'usage_monthly' : 'usage'
      used = number(k[field]) || 0
    }
    const resetsAt = nextReset(reset, now)
    rows.push({ monthly: monthly, index: index, limit: {
      key: id,
      label: name,
      short: 'key',
      detail: name,
      percent: clamp(used / limit * 100, 0, 100),
      resetsAt: resetsAt,
      stale: false,
      amount: null,
      limited: remaining !== null && remaining <= 0,
      windowMs: intervalMs(reset, resetsAt)
    } })
  })
  rows.sort(function(a, b) { return a.monthly !== b.monthly ? b.monthly - a.monthly : a.index - b.index })
  return rows.slice(0, MAX_KEY_ROWS).map(function(row) { return row.limit })
}

// ------------------------------------------------------ analytics baseline

function monthKey(ms) {
  const d = new Date(ms)
  const month = d.getUTCMonth() + 1
  return d.getUTCFullYear() + '-' + (month < 10 ? '0' : '') + month
}

// The 1st of `now`'s month and of the month `months` before it, 00:00 UTC.
function baselineRange(now, months) {
  if (!(months >= 1 && months <= MAX_AVERAGE_MONTHS)) return null
  const d = new Date(now)
  return {
    start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, 1),
    end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
  }
}

function isoSeconds(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

// Metric names are put into the JSON body verbatim, so only plain ones.
function isPlainMetricName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 64 && /^[A-Za-z0-9_.\-]+$/.test(name)
}

// The account's cost metric from /analytics/meta: currency, not a rate, not
// BYOK, about cost/usage/spend. null when none is clearly that.
function pickCostMetric(doc) {
  const source = doc && doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data) ? doc.data : doc
  const metrics = source && Array.isArray(source.metrics) ? source.metrics : null
  if (!metrics) return null
  let best = null
  for (const m of metrics.slice(0, 200)) {
    if (!m || typeof m !== 'object') continue
    if (!isPlainMetricName(m.name)) continue
    if (String(typeof m.display_format === 'string' ? m.display_format : '').toLowerCase() !== 'currency') continue
    if (m.is_rate === true) continue
    const name = m.name.toLowerCase()
    const label = String(typeof m.display_label === 'string' ? m.display_label : '').toLowerCase()
    const all = name + ' ' + label
    if (all.indexOf('byok') >= 0) continue
    let score
    if (['cost', 'total_cost', 'usage', 'total_usage', 'spend', 'total_spend'].indexOf(name) >= 0) score = 3
    else if (all.indexOf('cost') >= 0) score = 2
    else if (all.indexOf('usage') >= 0 || all.indexOf('spend') >= 0) score = 1
    else continue
    if (best === null || score > best.score) best = { score: score, name: m.name }
  }
  return best ? best.name : null
}

// The exact request body for the `months` full months before `now`'s month.
function queryBody(metric, now, months) {
  const range = baselineRange(now, months)
  if (!isPlainMetricName(metric) || !range) return null
  return '{"metrics":["' + metric + '"],"granularity":"month","time_range":{"start":"' +
    isoSeconds(range.start) + '","end":"' + isoSeconds(range.end) + '"}}'
}

// "2026-10", "2026-10-01" or an ISO date-time (UTC when no zone) → epoch ms,
// else null. Strict on purpose: Date.parse alone accepts almost anything.
function bucketDateMs(value) {
  if (typeof value !== 'string') return null
  const t = value.trim()
  const m = t.match(/^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?)?$/)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = m[3] ? Number(m[3]) : 1
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  if (!m[4]) return Date.UTC(year, month - 1, day)
  const parsed = Date.parse(m[7] ? t.replace(' ', 'T') : t.replace(' ', 'T') + 'Z')
  return Number.isFinite(parsed) ? parsed : null
}

// The `months` months' total spend, or null when the answer is not clearly that:
// - `data.data` rows, at most `months`; each carries the metric as a number ≥ 0;
// - a row's time bucket (any string field that reads as a date) must fall in
//   the range, one row per month;
// - fewer rows than months count the missing months as 0 only when the answer
//   says it is complete (`metadata.row_count` equals the rows, `truncated`
//   false) and every row has a bucket;
// - `truncated` true → null.
function parseTotal(doc, metric, start, end, months) {
  const data = doc && doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data) ? doc.data : null
  const rows = data && Array.isArray(data.data) ? data.data : null
  if (!rows || rows.length > months) return null
  const meta = data.metadata && typeof data.metadata === 'object' ? data.metadata : null
  if (meta && meta.truncated === true) return null
  let total = 0
  let allBucketed = true
  const seen = {}
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null
    const value = number(row[metric])
    if (value === null || value < 0) return null
    total += value
    let bucket = null
    for (const field of Object.keys(row)) {
      if (field === metric) continue
      const ms = bucketDateMs(row[field])
      if (ms !== null) { bucket = ms; break }
    }
    if (bucket !== null) {
      if (bucket < start || bucket >= end) return null
      const month = monthKey(bucket)
      if (seen[month]) return null
      seen[month] = true
    } else {
      allBucketed = false
    }
  }
  if (!Number.isFinite(total)) return null
  if (rows.length === months) return total
  const complete = meta !== null && meta.truncated === false && number(meta.row_count) === rows.length
  return complete && allBucketed ? total : null
}

// Average monthly spend of the `months` full months before `now`, or 0 when
// analytics cannot say. Never an error: the panel falls back to history.
async function queryBaseline(key, months, now, deadline) {
  const range = baselineRange(now, months)
  if (!range) return 0
  const meta = await requestJson('GET', OPENROUTER_API + '/analytics/meta', key, null, deadline)
  if (meta.transport || !(meta.status >= 200 && meta.status < 300)) return 0
  const metric = pickCostMetric(meta.doc)
  const body = metric ? queryBody(metric, now, months) : null
  if (!body) return 0
  const query = await requestJson('POST', OPENROUTER_API + '/analytics/query', key, body, deadline)
  if (query.transport || !(query.status >= 200 && query.status < 300)) return 0
  const total = parseTotal(query.doc, metric, range.start, range.end, months)
  if (total === null) return 0
  const average = total / months
  return Number.isFinite(average) && average > 0 ? Math.round(average * 10000) / 10000 : 0
}

// "2026-11:2:61.2:1794571200000" — month, N, average (0 = unavailable),
// checkedAt — as the widget passes back the baseline it cached. Strict.
function parseBaselineArg(value) {
  const m = String(value || '').match(/^(\d{4}-\d{2}):(\d{1,2}):(\d{1,9}(?:\.\d{1,6})?):(\d{1,15})$/)
  if (!m) return null
  const months = Number(m[2])
  const average = Number(m[3])
  const checkedAt = Number(m[4])
  if (!(months >= 1 && months <= MAX_AVERAGE_MONTHS) || !Number.isFinite(average) || !Number.isFinite(checkedAt)) return null
  return { month: m[1], months: months, average: average, checkedAt: checkedAt }
}

// This month's baseline for N: the widget's cached one when it is for this
// (month, N) — a failed attempt is retried after a day — else one meta + query
// round trip. null when N is 0 (no meter, no analytics request).
async function accountBaseline(key, options, deadline) {
  const months = options.averageMonths
  if (!(months >= 1 && months <= MAX_AVERAGE_MONTHS)) return null
  const now = nowMs()
  const month = monthKey(now)
  const cached = options.baseline
  if (cached && cached.month === month && cached.months === months) {
    if (cached.average > 0) return cached
    if (cached.checkedAt <= now && now - cached.checkedAt < BASELINE_RETRY_MS) return cached
  }
  const average = await queryBaseline(key, months, now, deadline)
  return { month: month, months: months, average: average, checkedAt: now }
}

async function collectAccount(key, source, provider, options) {
  const deadline = monoMs() + OPENROUTER_DEADLINE_MS
  const now = nowMs()
  provider.available = true
  provider.tier = 'Management key'
  provider.source = 'openrouter-management'
  provider.keySource = source

  const listed = await listKeys(key, deadline)
  if (listed.failure) return accountFailed(provider, listed.failure, 'keys', key)

  let credits = null
  const creditsResult = await requestJson('GET', OPENROUTER_API + '/credits', key, null, deadline)
  if (creditsResult.status >= 200 && creditsResult.status < 300 && !creditsResult.transport) {
    credits = pickCredits(creditsResult.doc)
  } else if (creditsResult.status !== 404) {
    // Some accounts can't read credits (404); everything else is a real failure.
    return accountFailed(provider, managementFailure(creditsResult), 'credits', key)
  }

  const enabled = activeKeys(listed.keys, now)
  const spend = enabled.reduce(function(sum, k) { return sum + Math.max(0, number(k.usage_monthly) || 0) }, 0)
  const limits = []
  if (credits) {
    // Credits left only: purchases and usage are lifetime totals, not shown.
    limits.push({ key: 'credits', label: 'Credits', short: 'cr', detail: 'Credits', percent: 0, resetsAt: 0, stale: false, amount: credits.remaining, limited: false, windowMs: 0 })
  }
  keyRows(enabled, now).forEach(function(row) { limits.push(row) })

  provider.money = {
    scope: 'account',
    label: 'All keys',
    limit: null,
    spend: Math.round(spend * 1e6) / 1e6,
    resetInterval: 'monthly',
    resetsAt: nextMonthlyReset(now),
    credits: credits ? { remaining: credits.remaining } : null,
    baseline: await accountBaseline(key, options, deadline)
  }
  provider.limits = limits
  provider.status = enabled.length === 1 ? '1 key' : enabled.length + ' keys'
  return provider
}

function openrouterOptions() {
  const raw = argValue('--openrouter-average-months')
  const n = raw === '' ? DEFAULT_AVERAGE_MONTHS : Number(raw)
  return {
    averageMonths: Number.isInteger(n) && n >= 0 && n <= MAX_AVERAGE_MONTHS ? n : DEFAULT_AVERAGE_MONTHS,
    baseline: parseBaselineArg(argValue('--openrouter-baseline'))
  }
}

async function collectOpenRouter() {
  const record = usageRecord('openrouter')
  const provider = {
    id: 'openrouter',
    name: 'OpenRouter',
    available: false,
    tier: '',
    status: '',
    hint: '',
    error: '',
    source: 'openrouter-api',
    keySource: '',
    limits: [],
    activity: activityOf(record),
    money: null,
    budgets: []
  }

  // A management key covers the whole account and wins over the inference key.
  const management = resolveManagementKey()
  if (management.key) return collectAccount(management.key, management.source, provider, openrouterOptions())
  if (management.error) {
    // A key that is configured but refused is shown with its reason; the
    // inference key is not used instead.
    provider.available = true
    provider.tier = 'Management key'
    provider.status = 'Management key not readable'
    provider.source = 'openrouter-management'
    provider.keySource = management.source
    provider.error = plain(withNoFallback(management.error), 300)
    return provider
  }

  const key = resolveOpenRouterKey()
  if (key === '') {
    // The panel lists OpenRouter even without a key so a management key can be
    // set there; this is the line that explains the empty section.
    provider.hint = 'No OpenRouter key found. Open Agent Meters settings (gear) to set a management key, or add an inference key.'
    return provider
  }

  provider.available = true
  let keyDoc
  try {
    keyDoc = await getJson(OPENROUTER_API + '/key', key)
  } catch (e) {
    provider.error = scrub(e && e.message ? e.message : '', key) || 'could not read the OpenRouter key'
    return provider
  }
  const money = pickMoney(keyDoc)
  if (!money) {
    provider.error = 'OpenRouter returned no key data'
    return provider
  }
  try {
    money.credits = pickCredits(await getJson(OPENROUTER_API + '/credits', key))
  } catch (e) {
    // Account credits are optional; the key's own budget is the primary read.
    money.credits = null
  }
  provider.money = money
  provider.tier = money.label
  provider.status = money.limit !== null ? 'Key limit' : 'No key limit'
  return provider
}

// --------------------------------------------------------------------- main

// --------------------------------------------------------------- Antigravity

// A classified bucket's length: "session", "weekly", "daily", "monthly", alone
// or after a group key ("gemini-pro-session"). A per-model or model-config
// quota names no window and keeps none.
function antigravityWindowMs(key, resetsAt) {
  const value = String(key || '').toLowerCase()
  if (value === 'session' || value.endsWith('-session')) return SESSION_MS
  if (value === 'weekly' || value.endsWith('-weekly')) return WEEK_MS
  if (value === 'daily' || value.endsWith('-daily')) return DAY_MS
  if (value === 'monthly' || value.endsWith('-monthly')) return monthMs(resetsAt)
  return 0
}

async function collectAntigravityProvider() {
  const provider = await antigravityHelper.collectAntigravity({
    antigravityHome: argValue('--antigravity-home'),
    now: nowMs(),
    httpsRequest: httpsRequest
  })
  const limits = provider && Array.isArray(provider.limits) ? provider.limits : []
  for (const limit of limits) {
    if (!limit || typeof limit !== 'object') continue
    // antigravity.js names the bucket in `key`, so the length follows from it.
    if (number(limit.windowMs) === null) {
      limit.windowMs = windowLength(antigravityWindowMs(limit.key, dateMs(limit.resetsAt)))
    }
  }
  return provider
}

async function main() {
  const providers = await Promise.all([
    Promise.resolve().then(collectClaude).catch(function(e) { return null }),
    Promise.resolve().then(collectCodex).catch(function(e) { return null }),
    Promise.resolve().then(collectGrok).catch(function(e) { return null }),
    Promise.resolve().then(collectOpencode).catch(function(e) { return null }),
    Promise.resolve().then(collectAntigravityProvider).catch(function(e) { return null }),
    collectOpenRouter().catch(function(e) {
      return {
        id: 'openrouter', name: 'OpenRouter', available: false, tier: '', status: '', hint: '',
        error: scrub(e && e.message ? e.message : '', '') || 'collector failed', source: 'openrouter-api', keySource: '',
        limits: [], activity: activityOf(usageRecord('openrouter')), money: null, budgets: []
      }
    })
  ])

  process.stdout.write(JSON.stringify({
    ok: true,
    fetchedAt: nowMs(),
    providers: providers.filter(Boolean)
  }) + '\n')
}

if (require.main === module) {
  main().catch(function(e) {
    process.stdout.write(JSON.stringify({ ok: false, error: scrub(e && e.message ? e.message : '', '') || 'collector failed' }) + '\n')
  })
} else {
  module.exports = {
    USAGE_HOSTS: USAGE_HOSTS,
    isAllowedUsageHost: isAllowedUsageHost,
    httpsRequest: httpsRequest,
    readJsonBounded: readJsonBounded,
    text: text,
    plain: plain,
    jwtExpiryMs: jwtExpiryMs,
    headerSafe: headerSafe,
    codexPlanName: codexPlanName,
    codexDirectBuckets: codexDirectBuckets,
    codexProviderFromUsage: codexProviderFromUsage,
    opencodeGoWindows: opencodeGoWindows,
    opencodeRouteBudgets: opencodeRouteBudgets,
    normalizeManagementKey: normalizeManagementKey,
    readManagementKeyFile: readManagementKeyFile,
    scrub: scrub,
    pickMoney: pickMoney,
    nextDailyReset: nextDailyReset,
    nextWeeklyReset: nextWeeklyReset,
    nextMonthlyReset: nextMonthlyReset,
    nextReset: nextReset,
    monthMs: monthMs,
    intervalMs: intervalMs,
    windowLength: windowLength,
    monthKey: monthKey,
    baselineRange: baselineRange,
    pickCostMetric: pickCostMetric,
    queryBody: queryBody,
    bucketDateMs: bucketDateMs,
    parseTotal: parseTotal,
    parseBaselineArg: parseBaselineArg,
    keyRows: keyRows,
    keyName: keyName,
    activeKeys: activeKeys,
    MONTH_NAMES: MONTH_NAMES
  }
}
