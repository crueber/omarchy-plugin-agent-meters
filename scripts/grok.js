#!/usr/bin/env node
'use strict'

// Read the plan snapshot Grok already fetched and printed to its unified log.
//
// Grok's TUI asks its background service for billing/credits when a session
// starts. The shell logs the response as `billing: fetched credits config`.
// That line contains the current period's included usage, the period, the
// plan tier, and on-demand/prepaid amounts. Reading it needs no token, no
// network request, and no Grok process of our own.
//
// Unified-billing accounts count usage against a monthly quota answered by
// the same endpoint without `?format=credits`; collect.js asks it directly
// when the weekly credits window is absent (or alongside it when both exist).
//
// Local session ledgers (sessions/<workspace>/<session>/usage.json) give
// per-turn tokens and Grok's own cost ticks. Only numbers are read; prompts,
// responses, and auth.json are never opened.
//
// Output is one JSON object. It always exits 0 for expected "no snapshot"
// conditions so the widget can show the reason; unexpected errors still exit
// 0 with { ok: false, error } to keep the caller's parsing simple.

const fs = require('fs')
const path = require('path')

const DAY_MS = 86400000
const MAX_LOG_SCAN = 32 * 1024 * 1024
const CHUNK = 256 * 1024

function argValue(name) {
  const i = process.argv.indexOf(name)
  if (i < 0) return ''
  return process.argv[i + 1] || ''
}

function homeDir() {
  const explicit = argValue('--home')
  if (explicit) return explicit
  const env = process.env.GROK_HOME || ''
  if (env) return env
  const home = process.env.HOME || ''
  return home ? path.join(home, '.grok') : ''
}

function botHomeDir() {
  const explicit = argValue('--bot-home')
  if (explicit) return explicit
  const env = process.env.GROK_BOT_HOME || ''
  if (env) return env
  const config = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || '', '.config')
  return config ? path.join(config, 'Grok Bot', 'sand-client-persistence') : ''
}

function text(value, max) {
  if (typeof value !== 'string') return ''
  return value.slice(0, max || 240)
}

function num(value) {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function fail(message) {
  process.stdout.write(JSON.stringify({ ok: false, error: text(message, 300) }) + '\n')
  process.exit(0)
}

// Scan backwards in chunks and return the last billing snapshot line. The log
// can be large, so avoid reading it whole: billing lines are frequent, and
// 32 MB of tail is far more than enough to find the latest one.
function lastBillingMessage(logPath) {
  let fd
  try {
    fd = fs.openSync(logPath, 'r')
  } catch (e) {
    return { message: null, error: 'no Grok log at ' + logPath }
  }

  try {
    const size = fs.fstatSync(fd).size
    let end = size
    let carry = ''
    let scanned = 0

    while (end > 0 && scanned < MAX_LOG_SCAN) {
      const start = Math.max(0, end - CHUNK)
      const len = end - start
      const buf = Buffer.allocUnsafe(len)
      fs.readSync(fd, buf, 0, len, start)

      const lines = (buf.toString('utf8') + carry).split('\n')
      if (start > 0) carry = lines.shift() || ''

      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]
        if (line.indexOf('billing: fetched credits config') < 0) continue
        try {
          const row = JSON.parse(line)
          if (row && row.msg === 'billing: fetched credits config') {
            return { message: row, error: '' }
          }
        } catch (e) {
          // A torn write can leave a partial line; keep looking backwards.
        }
      }

      scanned += len
      end = start
    }
  } finally {
    try { fs.closeSync(fd) } catch (e) {}
  }

  return { message: null, error: 'no billing snapshot in the Grok log yet' }
}

function parseTimeMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? (value <= 1e12 ? value * 1000 : value) : 0
  if (typeof value !== 'string' || value.trim() === '') return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function amount(value) {
  if (value && typeof value === 'object' && num(value.val) !== null) return num(value.val)
  const n = num(value)
  return n === null ? null : n
}

// The credits endpoint's one window: how much of the current period's
// included usage is gone. A unified-billing account leaves creditUsagePercent
// out and counts usage against the monthly quota instead (null); an ended
// period without a percentage says nothing. A unified-billing account with
// no monthly quota yet falls back to this window as 0% used.
function creditsWindow(config, nowMs, unified) {
  if (!config || typeof config !== 'object') return null
  const period = config.currentPeriod && typeof config.currentPeriod === 'object'
    ? config.currentPeriod : null
  if (!period) return null
  const endMs = parseTimeMs(period.end)
  if (!(endMs > 0)) return null
  let used = num(config.creditUsagePercent)
  if (used === null) {
    if (unified !== false && config.isUnifiedBillingUser === true) return null
    if (endMs <= nowMs) return null
    used = 0
  }
  const type = text(period.type, 60)
  const label = type.toUpperCase().indexOf('MONTH') >= 0 ? 'Monthly' : 'Weekly'
  const startMs = parseTimeMs(period.start)
  return {
    label: label,
    usedPercent: Math.max(0, Math.min(100, used)),
    periodType: type,
    periodStart: startMs || 0,
    resetsAt: endMs,
    expired: nowMs >= endMs
  }
}

// The monthly included quota of a unified-billing account (the same endpoint
// without the credits format). `/v1/billing` carries config.monthlyLimit and
// config.used; a zero or absent quota means no monthly window.
function monthlyQuota(data) {
  const config = data && data.config && typeof data.config === 'object' ? data.config : null
  if (!config) return null
  const quota = amount(config.monthlyLimit)
  if (quota === null) return 0
  return quota
}

function monthlyWindow(data, nowMs) {
  const config = data && data.config && typeof data.config === 'object' ? data.config : null
  if (!config) return null
  const quota = amount(config.monthlyLimit)
  if (quota === null || !(quota > 0)) return null
  const used = amount(config.used) || 0
  const endMs = parseTimeMs(config.billingPeriodEnd)
  if (!(endMs > 0)) return null
  const startMs = parseTimeMs(config.billingPeriodStart)
  return {
    label: 'Monthly',
    usedPercent: Math.max(0, Math.min(100, used / quota * 100)),
    periodType: 'USAGE_PERIOD_TYPE_MONTHLY',
    periodStart: startMs || 0,
    resetsAt: endMs,
    expired: nowMs >= endMs
  }
}

function parseConfig(message, nowMs) {
  const ctx = message && message.ctx && typeof message.ctx === 'object' ? message.ctx : null
  const config = ctx && ctx.config && typeof ctx.config === 'object' ? ctx.config : null
  if (!config) return null

  const period = config.currentPeriod && typeof config.currentPeriod === 'object'
    ? config.currentPeriod : null
  if (!period) return null
  const endMs = parseTimeMs(period.end)
  if (!(endMs > 0)) return null

  const now = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now()
  const weekly = creditsWindow(config, now, true)
  // A unified-billing account can have no weekly credits window at all;
  // that is a valid snapshot whose usage is on the monthly quota instead.
  if (weekly === null && config.isUnifiedBillingUser !== true) return null

  const used = num(config.creditUsagePercent)
  return {
    tier: text(ctx.subscriptionTier, 60),
    unified: config.isUnifiedBillingUser === true,
    snapshotAt: Math.max(0, Date.parse(message.ts || '') || 0),
    weekly: weekly,
    creditUsagePercent: used === null ? 0 : used,
    onDemand: {
      cap: Math.max(0, amount(config.onDemandCap) || 0),
      used: Math.max(0, amount(config.onDemandUsed) || 0),
      prepaid: Math.max(0, amount(config.prepaidBalance) || 0)
    }
  }
}

// Grok Bot keeps its own weekly allowance, separate from the Grok plan pool.
// The desktop app caches the `bot.usage` reading under its Electron
// persistence directory. Older builds store it as a small `<key>.blob` JSON
// document; current builds use `<digest>.kblob`, a JSON key line followed by
// the same JSON value. Read the newest small weekly-usage cache carrying
// percentUsed/nextResetMs; never touch transcripts, the browser session or
// any token.
function parseBotBlob(name, raw) {
  if (name.endsWith('.kblob')) {
    const nl = raw.indexOf('\n')
    if (nl < 0) return null
    let key
    try {
      key = JSON.parse(raw.slice(0, nl))
    } catch (e) {
      return null
    }
    if (typeof key !== 'string' || !key.startsWith('sand.')) return null
    if (!key.endsWith('.weekly-usage.cache')) return null
    raw = raw.slice(nl + 1)
  }
  try {
    return JSON.parse(raw)
  } catch (e) {
    return null
  }
}

function readBotUsage(root) {
  if (!root) return null
  let names
  try {
    names = fs.readdirSync(root)
  } catch (e) {
    return null
  }

  let best = null
  for (const name of names) {
    if (!name.endsWith('.blob') && !name.endsWith('.kblob')) continue
    const file = path.join(root, name)
    let stat
    try {
      stat = fs.statSync(file)
    } catch (e) {
      continue
    }
    if (!stat.isFile() || stat.size > 65536) continue

    let raw
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (e) {
      continue
    }
    const doc = parseBotBlob(name, raw)
    if (!doc) continue

    const reading = doc && doc.value && doc.value.reading
    const usage = reading && reading.usage
    if (!usage || typeof usage !== 'object') continue

    const pct = num(usage.percentUsed)
    const reset = num(usage.nextResetMs)
    const readAt = num(reading.readAtMs) || stat.mtimeMs
    if (pct === null || reset === null || !readAt) continue

    const candidate = {
      percent: Math.max(0, Math.min(100, pct)),
      resetsAt: reset,
      readAt: readAt,
      expiresAt: num(doc.value.expiresAtMs) || 0,
      plan: text(usage.grokPlanLabel, 60),
      trial: usage.isSandTrial === true,
      teamSeat: usage.isTeamSeat === true,
      hasIncluded: usage.hasNonZeroIncludedLimit !== false,
      source: 'grok-bot-cache'
    }
    if (!best || candidate.readAt > best.readAt) best = candidate
  }
  return best
}

function walkSessionUsage(root, sinceMs) {
  const totals = {
    sessions: 0,
    turns: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cached: 0,
    reasoning: 0,
    costUsd: 0,
    since: new Date(sinceMs).toISOString()
  }

  let workspaces
  try {
    workspaces = fs.readdirSync(root, { withFileTypes: true })
  } catch (e) {
    return null
  }

  const cutoff = sinceMs - DAY_MS
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const workspaceDir = path.join(root, workspace.name)
    let sessions
    try {
      sessions = fs.readdirSync(workspaceDir, { withFileTypes: true })
    } catch (e) {
      continue
    }

    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const usagePath = path.join(workspaceDir, session.name, 'usage.json')
      let stat
      try {
        stat = fs.statSync(usagePath)
      } catch (e) {
        continue
      }
      if (stat.mtimeMs < cutoff) continue

      let doc
      try {
        doc = JSON.parse(fs.readFileSync(usagePath, 'utf8'))
      } catch (e) {
        continue
      }

      const turns = Array.isArray(doc.turns) ? doc.turns : []
      let matched = false
      let countedTurn = false

      for (const turn of turns) {
        if (!turn || typeof turn !== 'object') continue
        const ended = Date.parse(turn.endedAt || '')
        if (Number.isFinite(ended) && ended < sinceMs) continue
        matched = true
        countedTurn = true
        totals.turns += Math.max(1, num(turn.turnCount) || 1)
        totals.tokens += Math.max(0, num(turn.totalTokens) || 0)
        totals.input += Math.max(0, num(turn.inputTokens) || 0)
        totals.output += Math.max(0, num(turn.outputTokens) || 0)
        totals.cached += Math.max(0, num(turn.cachedReadTokens) || 0)
        totals.reasoning += Math.max(0, num(turn.reasoningTokens) || 0)
        totals.costUsd += Math.max(0, num(turn.costUsdTicks) || 0) / 1e10
      }

      if (!countedTurn) {
        // Older ledgers have no turns array. Fall back to the session total
        // only when the session itself was updated inside the period.
        const updated = Date.parse(doc.updatedAt || '')
        if (!Number.isFinite(updated) || updated < sinceMs) continue
        const sessionUsage = doc.session && typeof doc.session === 'object' ? doc.session : null
        if (!sessionUsage) continue
        matched = true
        totals.turns += Math.max(0, num(sessionUsage.turnCount) || 0)
        totals.tokens += Math.max(0, num(sessionUsage.totalTokens) || 0)
        totals.input += Math.max(0, num(sessionUsage.inputTokens) || 0)
        totals.output += Math.max(0, num(sessionUsage.outputTokens) || 0)
        totals.cached += Math.max(0, num(sessionUsage.cachedReadTokens) || 0)
        totals.reasoning += Math.max(0, num(sessionUsage.reasoningTokens) || 0)
        totals.costUsd += Math.max(0, num(sessionUsage.costUsdTicks) || 0) / 1e10
      }

      if (matched) totals.sessions++
    }
  }

  totals.costUsd = Math.round(totals.costUsd * 10000) / 10000
  return totals
}

function main() {
  const grokHome = homeDir()
  if (!grokHome) fail('HOME is not set')

  const logPath = path.join(grokHome, 'logs', 'unified.jsonl')
  const found = lastBillingMessage(logPath)
  // Grok Bot is read first: someone who only uses Grok Bot has no CLI log.
  const botReading = readBotUsage(botHomeDir())
  const config = found.message ? parseConfig(found.message) : null
  if (!config || !config.weekly) {
    if (botReading) {
      process.stdout.write(JSON.stringify({ ok: true, source: 'grok-bot', tier: botReading.plan, bot: botReading }) + '\n')
      return
    }
    fail(found.message ? 'the latest billing line has no recognizable config' : found.error)
  }

  const since = config.weekly.periodStart > 0
    ? config.weekly.periodStart
    : Date.now() - 7 * DAY_MS
  const sessionsRoot = path.join(grokHome, 'sessions')
  const local = walkSessionUsage(sessionsRoot, since)

  // Grok's plan reports a weekly pool. A rolling 30-day local total is the
  // useful monthly companion and comes from the same ledgers.
  const localMonth = walkSessionUsage(sessionsRoot, Date.now() - 30 * DAY_MS)
  const bot = botReading

  const out = {
    ok: true,
    source: 'grok-log',
    logPath: logPath,
    snapshotAt: config.snapshotAt,
    tier: config.tier,
    unified: config.unified,
    weekly: config.weekly,
    onDemand: config.onDemand,
    local: local,
    localMonth: localMonth,
    bot: bot
  }

  process.stdout.write(JSON.stringify(out) + '\n')
}

if (require.main === module) {
  try {
    main()
  } catch (e) {
    fail(e && e.message ? e.message : 'could not read the Grok log')
  }
} else {
  module.exports = {
    homeDir: homeDir,
    botHomeDir: botHomeDir,
    lastBillingMessage: lastBillingMessage,
    parseConfig: parseConfig,
    creditsWindow: creditsWindow,
    monthlyQuota: monthlyQuota,
    monthlyWindow: monthlyWindow,
    readBotUsage: readBotUsage,
    walkSessionUsage: walkSessionUsage
  }
}
