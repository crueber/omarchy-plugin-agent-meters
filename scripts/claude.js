#!/usr/bin/env node
'use strict'

// Claude Code parity helper, ported from The Agentic Apple's Claude.swift:
//
// - credentials from `<CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json`
//   (read-only: the access token is only ever sent in the Authorization header
//   of the usage probe and is never refreshed or written back);
// - `GET https://api.anthropic.com/api/oauth/usage` payload → typed limits
//   (session, weekly, model-scoped allowances from `limits[]` and legacy
//   `seven_day_<model>` buckets);
// - today's prompts and tokens from `<config>/projects/**/*.jsonl`, scanned
//   incrementally and cached without prompt text or message content under
//   `<cache>/agent-meters/claude-activity.json`.

const fs = require('fs')
const path = require('path')

const SESSION_MS = 5 * 3600000
const DAY_MS = 86400000
const WEEK_MS = 7 * DAY_MS
const MONTH_FALLBACK_MS = 30 * DAY_MS
const MAX_WINDOW_MS = 400 * DAY_MS

const USAGE_ENDPOINT = 'https://api.anthropic.com/api/oauth/usage'
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

const AUTH_HELP = 'Run `claude auth login` to restore authoritative usage.'
const EXPIRED_HELP = "Claude Code's saved sign-in expired. Start Claude Code, or run `claude auth login`, to refresh it."
const PAUSED_HELP = "Claude Code's access token has lapsed. Start Claude Code to refresh it; signing in again is not needed."
const UNREADABLE = 'Claude credentials could not be read'
const REFUSED_HELP = "Anthropic refused Claude Code's sign-in. Start Claude Code, or run `claude auth login`, to sign in again."

const SIDE_BUCKETS = new Set(['oauth_apps', 'cowork', 'omelette'])

// Claude Code's built-in commands that ask the model nothing (Omarchy's
// CLAUDE_CODE_LOCAL_COMMANDS); typing one is not a prompt.
const LOCAL_COMMANDS = new Set([
  'add-dir', 'advisor', 'agents', 'allowed-tools', 'android', 'app', 'artifacts', 'autocompact', 'autofix-pr',
  'auto-mode-setup', 'background', 'bashes', 'bg', 'branch', 'break-reminder', 'breaks', 'brief', 'btw', 'bug', 'cd',
  'checkpoint', 'clear', 'cloud-plugins', 'color', 'compact', 'config', 'context', 'copy', 'cost', 'daemon',
  'design-consent', 'design-login', 'design-revoke', 'desktop', 'diff', 'downtime', 'effort', 'exit', 'export',
  'extra-usage', 'fast', 'feedback', 'focus', 'fork', 'goal', 'heapdump', 'help', 'hooks', 'ide', 'import', 'install',
  'install-github-app', 'install-slack-app', 'ios', 'list-agents', 'login', 'logout', 'loops', 'marketplace', 'mcp',
  'memory', 'memory-pause', 'mobile', 'model', 'name', 'new', 'output-style', 'passes', 'pause-memory', 'peers',
  'permissions', 'plan', 'plugin', 'plugins', 'powerup', 'privacy-settings', 'pro-trial-expired', 'quit', 'radio',
  'rate-limit-options', 'rc', 'recap', 'reload-plugins', 'reload-skills', 'remote', 'remote-control', 'remote-env',
  'rename', 'reset', 'restart', 'resume', 'rewind', 'scroll-speed', 'session', 'settings', 'setup-bedrock',
  'setup-vertex', 'skill-doctor', 'skills', 'stats', 'status', 'stickers', 'stop', 'subtask', 'tasks', 'teleport',
  'terminal-setup', 'theme', 'toggle-memory', 'tp', 'tui', 'ultraplan', 'ultrareview', 'undo', 'update', 'upgrade',
  'usage', 'usage-credits', 'version', 'voice', 'web-setup', 'wellbeing', 'workflow-launch-exec', 'workflows'
])

// ----------------------------------------------------------------- sanitize

function plain(value, max) {
  const s = typeof value === 'string' ? value : ''
  return s.replace(CONTROL_CHARS, ' ').replace(/</g, '\u2039').replace(/>/g, '\u203a').slice(0, max || 200)
}

function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const s = value.trim()
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function dateMs(value) {
  const n = Number(value)
  if (typeof value !== 'boolean' && value !== null && value !== undefined && value !== '' &&
      Number.isFinite(n) && n > 0) {
    return n <= 1e12 ? Math.round(n * 1000) : Math.round(n)
  }
  if (typeof value !== 'string') return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function monthMs(endingAt) {
  const end = parseNumber(endingAt)
  if (end === null || end <= 0) return MONTH_FALLBACK_MS
  const d = new Date(end)
  const month = d.getUTCMonth()
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), month, 0)).getUTCDate()
  const start = Date.UTC(d.getUTCFullYear(), month - 1, Math.min(d.getUTCDate(), lastDay),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds())
  const span = end - start
  return span > 0 && span <= MAX_WINDOW_MS ? Math.round(span) : MONTH_FALLBACK_MS
}

// ------------------------------------------------------------------- paths

function defaultHome(env) {
  return env.HOME || ''
}

function expandTilde(value, home) {
  const raw = String(value || '').trim()
  if (raw === '~') return home
  if (raw.indexOf('~/') === 0 && home) return path.join(home, raw.slice(2))
  return raw
}

function configDir(env, home) {
  env = env || process.env
  home = home === undefined ? defaultHome(env) : home
  const configured = String(env.CLAUDE_CONFIG_DIR || '').trim()
  if (configured !== '') return expandTilde(configured, home)
  return home ? path.join(home, '.claude') : ''
}

function profilePath(env, home) {
  env = env || process.env
  home = home === undefined ? defaultHome(env) : home
  const dir = configDir(env, home)
  if (!dir) return ''
  const legacy = path.join(dir, '.config.json')
  try {
    if (fs.statSync(legacy).isFile()) return legacy
  } catch (e) {}
  const configured = String(env.CLAUDE_CONFIG_DIR || '').trim()
  if (configured === '') return home ? path.join(home, '.claude.json') : ''
  return path.join(dir, '.claude.json')
}

function cacheDir(env, home) {
  env = env || process.env
  home = home === undefined ? defaultHome(env) : home
  const xdg = String(env.XDG_CACHE_HOME || '').trim()
  if (xdg !== '') return path.join(expandTilde(xdg, home), 'agent-meters')
  return home ? path.join(home, '.cache', 'agent-meters') : ''
}

function activityCachePath(env, home) {
  const dir = cacheDir(env, home)
  return dir ? path.join(dir, 'claude-activity.json') : ''
}

function readBoundedJson(file, maxBytes) {
  if (!file) return null
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size <= 0 || stat.size > (maxBytes || 1024 * 1024)) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return null
  }
}

// ------------------------------------------------------------- credentials

// Parse `{"claudeAiOauth": {...}}`. null when the shape is wrong.
function parseCredentials(doc, source) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  const login = doc.claudeAiOauth
  if (!login || typeof login !== 'object' || Array.isArray(login)) return null
  const token = typeof login.accessToken === 'string' ? login.accessToken : ''
  if (token.length > 16384) return null
  return {
    accessToken: token,
    expiresAt: dateMs(login.expiresAt),
    refreshTokenExpiresAt: dateMs(login.refreshTokenExpiresAt),
    subscriptionType: plain(login.subscriptionType, 60),
    rateLimitTier: plain(login.rateLimitTier, 80),
    source: source || ''
  }
}

function readCredentials(options) {
  const opts = options || {}
  const env = opts.env || process.env
  const dir = configDir(env, opts.home)
  if (!dir) return null
  return parseCredentials(readBoundedJson(path.join(dir, '.credentials.json'), 256 * 1024), 'credentials-file')
}

// ------------------------------------------------------------------- plan

function profileTier(options) {
  const opts = options || {}
  const env = opts.env || process.env
  const home = opts.home === undefined ? defaultHome(env) : opts.home
  const profile = readBoundedJson(profilePath(env, home), 1024 * 1024)
  const account = profile && profile.oauthAccount && typeof profile.oauthAccount === 'object' ? profile.oauthAccount : null
  if (!account) return ''
  for (const key of ['userRateLimitTier', 'organizationRateLimitTier']) {
    const tier = plain(account[key], 80).trim()
    if (tier !== '') return tier
  }
  return ''
}

function multiplier(tier) {
  const match = String(tier || '').match(/max_(\d+x)/i)
  return match ? match[1].toLowerCase() : null
}

// "Max 5x", "Pro", "Team 5x".
function planLabel(tier, subscription) {
  const raw = String(subscription || '')
  const plan = raw === '' ? '' : raw.charAt(0).toUpperCase() + raw.slice(1)
  const m = multiplier(tier)
  if (!m) return plan
  return (plan === '' ? 'Max' : plan) + ' ' + m
}

function tierLabel(creds, options) {
  let tier = profileTier(options)
  if (!multiplier(tier)) tier = creds && creds.rateLimitTier ? creds.rateLimitTier : ''
  return plain(planLabel(tier, creds && creds.subscriptionType ? creds.subscriptionType : ''), 60)
}

function credentialStatus(creds, now) {
  if (!creds || !creds.accessToken) {
    return { status: 'Waiting for auth', hint: AUTH_HELP }
  }
  if (creds.expiresAt > 0 && creds.expiresAt <= now) {
    if (creds.refreshTokenExpiresAt > now) return { status: 'Limits paused', hint: PAUSED_HELP }
    return { status: 'Sign-in expired', hint: EXPIRED_HELP }
  }
  return { status: '', hint: '' }
}

// -------------------------------------------------------------- limits

// A utilization as a percentage (0.6 is 0.6%): nil/null when missing,
// negative or non-numeric; capped at 100.
function utilization(value) {
  let n
  if (typeof value === 'string') n = parseNumber(value.replace(/%/g, ''))
  else if (typeof value === 'number') n = Number.isFinite(value) ? value : null
  else return null
  if (n === null || n < 0) return null
  return Math.min(100, n)
}

function scopedWindow(kind) {
  const text = String(kind || '').toLowerCase()
  if (text.indexOf('month') >= 0) return 'Monthly'
  if (text.indexOf('week') >= 0 || text.indexOf('day') >= 0) return 'Weekly'
  if (text.indexOf('hour') >= 0 || text.indexOf('session') >= 0) return 'Session'
  return ''
}

function slug(name) {
  const out = String(name || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (out === '' ? 'model' : out).slice(0, 40)
}

function scopedWindowMs(window, resetsAt) {
  if (window === 'Session') return SESSION_MS
  if (window === 'Weekly') return WEEK_MS
  if (window === 'Monthly') return monthMs(resetsAt)
  return 0
}

function accountLimit(key, label, short, percent, resetsAt, windowMs) {
  return {
    key: key,
    label: label,
    short: short,
    detail: label,
    percent: percent,
    resetsAt: resetsAt,
    stale: false,
    windowMs: windowMs
  }
}

function scopedLimit(model, window, percent, resetsAt) {
  const name = plain(model, 60)
  const label = window === '' ? name : name + ' ' + window
  let key = slug(name)
  if (window !== '' && window !== 'Weekly') key += '-' + window.toLowerCase()
  const short = plain(name.toLowerCase().slice(0, 12), 12)
  return {
    key: key,
    label: label,
    short: short,
    detail: label,
    percent: percent,
    resetsAt: resetsAt,
    stale: false,
    windowMs: scopedWindowMs(window, resetsAt)
  }
}

function limitRank(limit) {
  if (limit.key === 'session') return 0
  if (limit.key === 'weekly') return 1
  if (limit.key === 'monthly' || /-monthly$/.test(limit.key)) return 3
  if (limit.key === 'other') return 4
  return 2
}

function limitsFromPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
  const ranked = []
  const keys = new Set()
  const scopedWeekly = []
  function add(limit) {
    if (keys.has(limit.key)) return
    keys.add(limit.key)
    if (/ Weekly$/.test(limit.label)) scopedWeekly.push(limit.key.split('-'))
    ranked.push({ rank: limitRank(limit), index: ranked.length, limit: limit })
  }

  const session = payload.five_hour && typeof payload.five_hour === 'object' ? payload.five_hour : null
  if (session) {
    const p = utilization(session.utilization)
    if (p !== null) {
      add(accountLimit('session', 'Session (5-hour)', '5h', p,
        dateMs(session.resets_at), SESSION_MS))
    }
  }
  const weekly = payload.seven_day && typeof payload.seven_day === 'object' ? payload.seven_day : null
  if (weekly) {
    const p = utilization(weekly.utilization)
    if (p !== null) {
      add(accountLimit('weekly', 'Weekly (7-day)', '7d', p,
        dateMs(weekly.resets_at), WEEK_MS))
    }
  }

  // The `limits` array is where model-scoped allowances live.
  const seen = new Set()
  if (Array.isArray(payload.limits)) {
    for (const entry of payload.limits) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const scope = entry.scope && typeof entry.scope === 'object' ? entry.scope : null
      const model = scope && scope.model && typeof scope.model === 'object' ? scope.model : null
      if (!model) continue
      const display = (typeof model.display_name === 'string' && model.display_name !== ''
        ? model.display_name : (typeof model.id === 'string' ? model.id : ''))
      const name = display.trim()
      const kind = plain(entry.kind, 80).trim()
      const window = scopedWindow(kind)
      const dedupe = name.toLowerCase() + '|' + kind
      if (name === '' || seen.has(dedupe)) continue
      const p = utilization(entry.percent)
      if (p === null) continue
      seen.add(dedupe)
      seen.add(name.toLowerCase() + '|window:' + window)
      add(scopedLimit(name, window, p, dateMs(entry.resets_at)))
    }
  }

  // Legacy flat `seven_day_<model>` buckets, only when non-null and not
  // already covered by the `limits` array.
  const legacyKeys = Object.keys(payload).filter(function(key) { return key.indexOf('seven_day_') === 0 }).sort()
  for (const key of legacyKeys) {
    const model = key.slice('seven_day_'.length)
    if (!model || SIDE_BUCKETS.has(model)) continue
    const bucket = payload[key]
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue
    const p = utilization(bucket.utilization)
    if (p === null) continue
    const name = model.split('_')
      .map(function(part) { return part === '' ? '' : part.charAt(0).toUpperCase() + part.slice(1) })
      .join(' ')
    if (name === '') continue
    if (seen.has(name.toLowerCase() + '|window:Weekly')) continue
    const tokens = slug(name).split('-')
    if (scopedWeekly.some(function(parts) {
      return tokens.every(function(token) { return parts.indexOf(token) >= 0 })
    })) continue
    seen.add(name.toLowerCase() + '|window:Weekly')
    add(scopedLimit(name, 'Weekly', p, dateMs(bucket.resets_at)))
  }

  ranked.sort(function(a, b) { return a.rank !== b.rank ? a.rank - b.rank : a.index - b.index })
  return ranked.map(function(entry) { return entry.limit })
}

// ------------------------------------------------------------- activity

function isTypedPrompt(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) return false
  if (Object.prototype.hasOwnProperty.call(entry, 'toolUseResult')) return false
  const message = entry.message && typeof entry.message === 'object' ? entry.message : null
  if (!message || (typeof message.role === 'string' ? message.role : 'user') !== 'user') return false
  let text = ''
  if (typeof message.content === 'string') {
    text = message.content
  } else if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!block || typeof block !== 'object') continue
      const type = typeof block.type === 'string' ? block.type : ''
      if (type === 'tool_result') return false
      if (type === 'text' && text === '') text = typeof block.text === 'string' ? block.text : ''
      if (type === 'image' && text === '') text = ' '
    }
  } else {
    return false
  }
  if (text === '') return false
  const trimmed = text.trim()
  for (const marker of ['<local-command-stdout>', '<local-command-stderr>', '<local-command-caveat>',
    '[Request interrupted by user']) {
    if (trimmed.indexOf(marker) === 0) return false
  }
  const open = trimmed.indexOf('<command-name>')
  const close = trimmed.indexOf('</command-name>')
  if (open >= 0 && close >= open + '<command-name>'.length) {
    let name = trimmed.slice(open + '<command-name>'.length, close).trim()
    if (name.charAt(0) === '/') name = name.slice(1)
    return !LOCAL_COMMANDS.has(name.toLowerCase())
  }
  if (trimmed.charAt(0) === '/') {
    const match = trimmed.slice(1).split(/[ \n]/)[0] || ''
    return !LOCAL_COMMANDS.has(match.toLowerCase())
  }
  return true
}

function fnv1a64(value) {
  // FNV-1a 64-bit over UTF-8 bytes, returned as hex.
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  const bytes = Buffer.from(String(value), 'utf8')
  for (const byte of bytes) {
    hash ^= BigInt(byte)
    hash = (hash * prime) & mask
  }
  return hash.toString(16)
}

function timeMs(value) {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
    return dateMs(value)
  }
  return dateMs(value)
}

function localDayKey(now) {
  const d = new Date(now)
  const month = d.getMonth() + 1
  const day = d.getDate()
  return d.getFullYear() + '-' + (month < 10 ? '0' : '') + month + '-' + (day < 10 ? '0' : '') + day
}

function localDayBounds(now) {
  const d = new Date(now)
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0)
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0)
  return { startMs: start.getTime(), endMs: end.getTime() }
}

function todaysFiles(projects, sinceMs) {
  const out = []
  if (!projects) return out
  let visited = 0
  function walk(dir) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      return
    }
    for (const entry of entries) {
      visited += 1
      if (visited > 200000) return
      if (entry.name.charAt(0) === '.') continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(file)
        continue
      }
      if (entry.name.slice(-6) !== '.jsonl') continue
      let stat
      try {
        stat = fs.statSync(file)
      } catch (e) {
        continue
      }
      if (!stat.isFile() || stat.mtimeMs < sinceMs) continue
      out.push({ path: file, size: stat.size, mtime: stat.mtimeMs, inode: stat.ino })
    }
  }
  walk(projects)
  out.sort(function(a, b) { return b.mtime - a.mtime })
  return out
}

// Stream complete lines from `offset`, reading at most `budget` bytes.
// Returns the offset just past the last complete line handed to `body`, so an
// unfinished line (still being written) is read again next time. A final line
// without a newline counts only when it is whole JSON.
function readLines(file, offset, budget, body) {
  if (!(budget > 0)) return offset
  let fd
  try {
    fd = fs.openSync(file, 'r')
  } catch (e) {
    return offset
  }
  let consumed = offset
  let position = offset
  let remaining = budget
  let pending = Buffer.alloc(0)
  let skipping = false
  let atEOF = false
  try {
    while (remaining > 0) {
      const want = Math.min(1 << 20, remaining)
      const chunk = Buffer.alloc(want)
      let n
      try {
        n = fs.readSync(fd, chunk, 0, want, position)
      } catch (e) {
        break
      }
      if (n <= 0) {
        atEOF = true
        break
      }
      position += n
      remaining -= n
      const data = pending.length > 0 ? Buffer.concat([pending, chunk.subarray(0, n)]) : chunk.subarray(0, n)
      let start = 0
      let index
      while ((index = data.indexOf(0x0a, start)) >= 0) {
        if (skipping) {
          skipping = false
        } else if (index > start) {
          body(data.subarray(start, index))
        }
        start = index + 1
      }
      consumed += start
      pending = data.subarray(start)
      if (pending.length > 16 * 1024 * 1024) {
        consumed += pending.length
        pending = Buffer.alloc(0)
        skipping = true
      }
    }
    if (atEOF && pending.length > 0 && !skipping) {
      let parsed = null
      try {
        parsed = JSON.parse(pending.toString('utf8'))
      } catch (e) {}
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body(pending)
        consumed += pending.length
      }
    }
  } finally {
    try { fs.closeSync(fd) } catch (e) {}
  }
  return consumed
}

const ACTIVITY_VERSION = 1
const MAX_ACTIVITY_KEYS = 400000
const MAX_ACTIVITY_BYTES = 256 * 1024 * 1024

function emptyActivity() {
  return { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 }
}

function emptyCache(day) {
  return { version: ACTIVITY_VERSION, day: day, files: {}, prompts: {}, replies: {} }
}

function normalizeCacheState(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== ACTIVITY_VERSION) return null
  if (typeof raw.day !== 'string' || raw.day === '') return null
  const out = emptyCache(raw.day)
  if (raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
    for (const key of Object.keys(raw.files).slice(0, 50000)) {
      const s = raw.files[key]
      if (!s || typeof s !== 'object') continue
      const size = parseNumber(s.size)
      const mtime = parseNumber(s.mtime)
      const inode = parseNumber(s.inode)
      const offset = parseNumber(s.offset)
      const anonPrompts = parseNumber(s.anonymousPrompts)
      const anonTokens = parseNumber(s.anonymousTokens)
      if (size === null || mtime === null || inode === null || offset === null) continue
      out.files[key] = {
        size: Math.max(0, Math.round(size)),
        mtime: mtime,
        inode: Math.max(0, Math.round(inode)),
        offset: Math.max(0, Math.round(offset)),
        anonymousPrompts: Math.max(0, Math.round(anonPrompts || 0)),
        anonymousTokens: Math.max(0, Math.round(anonTokens || 0))
      }
    }
  }
  if (raw.prompts && typeof raw.prompts === 'object' && !Array.isArray(raw.prompts)) {
    for (const key of Object.keys(raw.prompts).slice(0, MAX_ACTIVITY_KEYS)) out.prompts[key] = true
  }
  if (raw.replies && typeof raw.replies === 'object' && !Array.isArray(raw.replies)) {
    let count = 0
    for (const key of Object.keys(raw.replies)) {
      if (count >= MAX_ACTIVITY_KEYS) break
      const n = parseNumber(raw.replies[key])
      if (n === null || n < 0) continue
      out.replies[key] = Math.round(n)
      count += 1
    }
  }
  return out
}

function loadCache(url) {
  if (!url) return null
  let stat
  try {
    stat = fs.statSync(url)
  } catch (e) {
    return null
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > 64 * 1024 * 1024) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(url, 'utf8'))
    return normalizeCacheState(parsed)
  } catch (e) {
    return null
  }
}

function saveCache(url, cache) {
  if (!url) return
  try {
    const dir = path.dirname(url)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
    const tmp = path.join(dir, '.claude-activity.' + process.pid + '.' + Date.now() + '.tmp')
    fs.writeFileSync(tmp, JSON.stringify(cache) + '\n', { mode: 0o600 })
    fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, url)
    fs.chmodSync(url, 0o600)
  } catch (e) {}
}

class ClaudeActivityStore {
  constructor(url) {
    this.url = url || ''
    this.cache = null
    this.loaded = false
  }

  scan(projects, now, options) {
    const opts = options || {}
    const budget = Math.max(0, opts.budget === undefined ? MAX_ACTIVITY_BYTES : Number(opts.budget) || 0)
    if (!this.loaded) {
      this.loaded = true
      this.cache = loadCache(this.url)
    }
    const day = localDayKey(now)
    const before = this.cache
    const beforeJson = before ? JSON.stringify(before) : ''
    const cache = before && before.day === day ? {
      version: ACTIVITY_VERSION,
      day: before.day,
      files: Object.assign({}, before.files),
      prompts: Object.assign({}, before.prompts),
      replies: Object.assign({}, before.replies)
    } : emptyCache(day)

    const bounds = localDayBounds(now)
    const files = todaysFiles(projects, bounds.startMs)
    const present = new Set(files.map(function(file) { return file.path }))
    for (const key of Object.keys(cache.files)) {
      if (!present.has(key)) delete cache.files[key]
    }

    let remaining = budget
    const promptCount = function() { return Object.keys(cache.prompts).length }
    const replyCount = function() { return Object.keys(cache.replies).length }

    for (const info of files) {
      const key = info.path
      let state = cache.files[key] || {
        size: 0, mtime: 0, inode: info.inode, offset: 0, anonymousPrompts: 0, anonymousTokens: 0
      }
      const replaced = state.inode !== info.inode || info.size < state.offset ||
        (info.size === state.size && state.mtime !== info.mtime && state.offset > 0)
      if (replaced) {
        state = { size: 0, mtime: 0, inode: info.inode, offset: 0, anonymousPrompts: 0, anonymousTokens: 0 }
      }
      state.size = info.size
      state.mtime = info.mtime
      if (info.size > state.offset && remaining > 0) {
        const start = state.offset
        state.offset = readLines(info.path, start, remaining, function(line) {
          let entry
          try {
            entry = JSON.parse(line.toString('utf8'))
          } catch (e) {
            return
          }
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return
          const type = entry.type
          if (type !== 'user' && type !== 'assistant') return
          const ts = timeMs(entry.timestamp)
          if (ts < bounds.startMs || ts >= bounds.endMs) return
          if (type === 'user') {
            if (!isTypedPrompt(entry)) return
            if (typeof entry.uuid === 'string' && entry.uuid !== '') {
              if (promptCount() < MAX_ACTIVITY_KEYS) cache.prompts[fnv1a64(entry.uuid)] = true
            } else {
              state.anonymousPrompts += 1
            }
          } else {
            const message = entry.message && typeof entry.message === 'object' ? entry.message : null
            if (!message || message.model === '<synthetic>') return
            const usage = message.usage && typeof message.usage === 'object' ? message.usage : null
            if (!usage) return
            let tokens = 0
            for (const field of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) {
              const n = parseNumber(usage[field])
              if (n === null || n < 0 || n >= 1e10) continue
              tokens += Math.round(n)
            }
            const messageID = typeof message.id === 'string' ? message.id : ''
            const requestID = typeof entry.requestId === 'string' ? entry.requestId : ''
            let replyKey = ''
            if (messageID !== '' || requestID !== '') replyKey = messageID + ':' + requestID
            else if (typeof entry.uuid === 'string' && entry.uuid !== '') replyKey = 'uuid:' + entry.uuid
            if (replyKey === '') {
              state.anonymousTokens += tokens
              return
            }
            const hash = fnv1a64(replyKey)
            if (Object.prototype.hasOwnProperty.call(cache.replies, hash)) {
              cache.replies[hash] = Math.max(cache.replies[hash], tokens)
            } else if (replyCount() < MAX_ACTIVITY_KEYS) {
              cache.replies[hash] = tokens
            }
          }
        })
        remaining -= Math.max(0, state.offset - start)
      }
      cache.files[key] = state
    }

    this.cache = cache
    if (JSON.stringify(cache) !== beforeJson) saveCache(this.url, cache)
    let prompts = Object.keys(cache.prompts).length
    let tokens = 0
    for (const key of Object.keys(cache.replies)) tokens += cache.replies[key] || 0
    for (const key of Object.keys(cache.files)) {
      prompts += cache.files[key].anonymousPrompts || 0
      tokens += cache.files[key].anonymousTokens || 0
    }
    return {
      period: 'today',
      prompts: Math.max(0, Math.round(prompts)),
      tokens: Math.max(0, Math.round(tokens)),
      totalPrompts: 0,
      accounts: 0
    }
  }
}

function activityToday(now, options) {
  const opts = options || {}
  const env = opts.env || process.env
  const dir = opts.projects || path.join(configDir(env, opts.home), 'projects')
  const url = opts.cachePath === undefined ? activityCachePath(env, opts.home) : opts.cachePath
  if (!dir) return emptyActivity()
  try {
    return new ClaudeActivityStore(url).scan(dir, now, { budget: opts.budget })
  } catch (e) {
    return emptyActivity()
  }
}

module.exports = {
  USAGE_ENDPOINT: USAGE_ENDPOINT,
  SESSION_MS: SESSION_MS,
  DAY_MS: DAY_MS,
  WEEK_MS: WEEK_MS,
  AUTH_HELP: AUTH_HELP,
  EXPIRED_HELP: EXPIRED_HELP,
  PAUSED_HELP: PAUSED_HELP,
  UNREADABLE: UNREADABLE,
  REFUSED_HELP: REFUSED_HELP,
  configDir: configDir,
  profilePath: profilePath,
  activityCachePath: activityCachePath,
  parseCredentials: parseCredentials,
  readCredentials: readCredentials,
  profileTier: profileTier,
  planLabel: planLabel,
  tierLabel: tierLabel,
  credentialStatus: credentialStatus,
  utilization: utilization,
  slug: slug,
  limitsFromPayload: limitsFromPayload,
  isTypedPrompt: isTypedPrompt,
  ClaudeActivityStore: ClaudeActivityStore,
  activityToday: activityToday,
  emptyActivity: emptyActivity
}
