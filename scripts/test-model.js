#!/usr/bin/env node
'use strict'

// Round-trip the Agent Meters model helpers without network or QML.

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const repo = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(repo, 'Model.js'), 'utf8')
  .replace(/^\.pragma library\s*$/m, '')
const context = {
  console, Date, JSON, Math, String, Number, Array, Object, isFinite, RegExp
}
vm.createContext(context)
vm.runInContext(source, context)

const M = context
const now = Date.UTC(2026, 10, 15, 12, 0, 0)
const cycleEnd = Date.UTC(2026, 11, 1, 0, 0, 0)

function provider(overrides) {
  return Object.assign({
    id: 'claude',
    name: 'Claude',
    available: true,
    tier: 'Max 5x',
    status: '',
    error: '',
    source: 'test',
    limits: [],
    activity: { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 },
    money: null,
    budgets: []
  }, overrides || {})
}

function limit(key, percent, resetsAt, extra) {
  return Object.assign({
    key: key,
    label: key,
    short: key === 'session' ? '5h' : key === 'weekly' ? '7d' : key,
    detail: key,
    percent: percent,
    resetsAt: resetsAt || 0,
    stale: false
  }, extra || {})
}

function result(providers) {
  return JSON.stringify({ ok: true, fetchedAt: now, providers: providers })
}

function test(name, fn) {
  fn()
  process.stdout.write('ok — ' + name + '\n')
}

test('parses and sanitises a collector result', function() {
  const parsed = M.parseResult(result([
    provider({
      id: 'claude',
      limits: [limit('session', 12, cycleEnd), limit('weekly', 45, cycleEnd), limit('fable', 8, cycleEnd)],
      tier: '<b>Max</b>'
    }),
    { id: 'nope' },
    provider({ id: 'opencode', limits: [limit('session', 1, cycleEnd)] })
  ]))
  assert.strictEqual(parsed.ok, true)
  assert.strictEqual(parsed.providers.length, 2)
  assert.strictEqual(parsed.providers[0].tier, '\u2039b\u203aMax\u2039/b\u203a')
  assert.strictEqual(parsed.providers[0].limits.length, 3)
  assert.strictEqual(parsed.providers[0].limits[2].key, 'fable')
})

test('rejects an unreadable or failed result', function() {
  assert.strictEqual(M.parseResult('not json'), null)
  assert.strictEqual(M.parseResult(JSON.stringify({ ok: false, error: 'boom' })).ok, false)
})

test('strips control characters from displayed text', function() {
  assert.strictEqual(M.text('a\u001b[31mred\u001b[0m'), 'a [31mred [0m')
  assert.strictEqual(M.text('line\nnext\tok'), 'line\nnext\tok', 'newline and tab survive')
  assert.strictEqual(M.text('bell\u0007del\u007f\u0085\u009f'), 'bell del   ')
  assert.strictEqual(M.text(7), '')
  assert.strictEqual(M.plain('<b>\u001b[1m'), '\u2039b\u203a [1m')
  const parsed = M.parseResult(result([provider({
    status: 'Sign-in expired\u001b[2K',
    error: 'HTTP 401\u0007',
    limits: [limit('session', 1, cycleEnd, { label: 'Session\u001b]0;x' })]
  })]))
  assert.strictEqual(parsed.providers[0].status, 'Sign-in expired [2K')
  assert.strictEqual(parsed.providers[0].error, 'HTTP 401 ')
  assert.strictEqual(parsed.providers[0].limits[0].label, 'Session ]0;x')
})

test('scrubText masks key-shaped values and keeps the prose', function() {
  const line = 'GET https://openrouter.ai/api/v1/key failed: sk-or-v1-0123456789abcdef0123456789abcdef; ' +
    'Authorization: Bearer abc123.def456; google ya29.a0AfH6SMBxyz789; ' +
    'access_token=opaque-token-1 refresh_token: "r3fr3sh" api_key=AIzaSyDummy'
  const scrubbed = M.scrubText(line, 400)
  for (const secret of ['0123456789abcdef', 'abc123.def456', 'a0AfH6SMBxyz789', 'opaque-token-1', 'r3fr3sh', 'AIzaSyDummy']) {
    assert.strictEqual(scrubbed.indexOf(secret), -1, 'masked: ' + secret)
  }
  assert.ok(scrubbed.indexOf('GET https://openrouter.ai/api/v1/key failed:') === 0, 'prose stays')
  assert.ok(scrubbed.indexOf('sk-or-\u2026') >= 0, 'an OpenRouter key')
  assert.ok(scrubbed.indexOf('Authorization: \u2026') >= 0, 'the authorization value whole')
  assert.strictEqual(scrubbed.indexOf('Bearer \u2026'), -1, 'no bearer value behind the header')
  assert.ok(scrubbed.indexOf('ya29.\u2026') >= 0, 'a Google token')
  assert.ok(scrubbed.indexOf('access_token=\u2026') >= 0)
  assert.ok(scrubbed.indexOf('refresh_token: "\u2026') >= 0)
  assert.ok(scrubbed.indexOf('api_key=\u2026') >= 0)
  assert.strictEqual(M.scrubText('HTTP 429 from OpenRouter; retry in 30s'), 'HTTP 429 from OpenRouter; retry in 30s',
    'ordinary error prose is untouched')
  assert.strictEqual(M.scrubText(null), '')
  assert.strictEqual(M.scrubText('<b>Bearer abc123</b>'), '\u2039b\u203aBearer \u2026\u2039/b\u203a')
})

test('orders and filters the visible providers', function() {
  const list = [
    provider({ id: 'antigravity', name: 'Antigravity' }),
    provider({ id: 'claude' }),
    provider({ id: 'codex' }),
    provider({ id: 'grok' }),
    provider({ id: 'opencode' }),
    provider({ id: 'openrouter' }),
    provider({ id: 'grok', available: false })
  ]
  const order = M.visibleProviders(list, {}).map(function(p) { return p.id }).join(',')
  assert.strictEqual(order, 'openrouter,opencode,grok,codex,claude,antigravity')
  const hidden = M.visibleProviders(list, { claude: false, openrouter: false }).map(function(p) { return p.id }).join(',')
  assert.strictEqual(hidden, 'opencode,grok,codex,antigravity')
})

test('honours a saved agent order and moves within it', function() {
  const list = [
    provider({ id: 'antigravity', name: 'Antigravity' }),
    provider({ id: 'claude' }),
    provider({ id: 'codex' }),
    provider({ id: 'grok' }),
    provider({ id: 'opencode' }),
    provider({ id: 'openrouter' })
  ]
  const ordered = M.orderedProviders(list, {}, 'grok,claude').map(function(p) { return p.id }).join(',')
  assert.strictEqual(ordered, 'grok,claude,openrouter,opencode,codex,antigravity')
  assert.strictEqual(M.parseOrder('grok, bogus, grok, claude').join(','), 'grok,claude')
  assert.strictEqual(M.moveOrder('grok,claude,opencode,openrouter', 'claude', -1).join(','), 'claude,grok,opencode,openrouter')
  assert.strictEqual(M.moveOrder('claude,grok', 'claude', -1).join(','), 'claude,grok')
  assert.strictEqual(M.moveOrder('claude,grok', 'claude', 1).join(','), 'grok,claude')
})

test('computes a drag-and-drop insertion order', function() {
  const all = ['openrouter', 'opencode', 'grok', 'codex', 'claude', 'antigravity']
  assert.strictEqual(M.reorderInsert('', all, 'claude', 0).join(','), 'claude,openrouter,opencode,grok,codex,antigravity')
  assert.strictEqual(M.reorderInsert('', all, 'openrouter', 5).join(','), 'opencode,grok,codex,claude,antigravity,openrouter')
  assert.strictEqual(M.reorderInsert('', all, 'grok', 2).join(','), 'openrouter,opencode,grok,codex,claude,antigravity')
  // A hidden agent keeps its slot when a visible agent moves around it.
  assert.strictEqual(M.reorderInsert('openrouter,opencode,grok,codex,claude,antigravity', ['opencode', 'claude'], 'claude', 0).join(','), 'openrouter,claude,opencode,grok,codex,antigravity')
  assert.strictEqual(M.reorderInsert('', all, 'claude', 99).join(','), 'openrouter,opencode,grok,codex,antigravity,claude')
  assert.strictEqual(M.reorderInsert('', all, 'claude', -5).join(','), 'claude,openrouter,opencode,grok,codex,antigravity')
})

test('filters shown agents without changing their order', function() {
  const list = [
    provider({ id: 'opencode' }),
    provider({ id: 'claude' }),
    provider({ id: 'openrouter' })
  ]
  assert.strictEqual(M.shownProviders(list, {}).map(function(p) { return p.id }).join(','), 'opencode,claude,openrouter')
  assert.strictEqual(M.shownProviders(list, { claude: false }).map(function(p) { return p.id }).join(','), 'opencode,openrouter')
  assert.strictEqual(M.shownProviders(list, { claude: false, opencode: false, openrouter: false }).length, 0)
})

test('maps percentages to states at the configured thresholds', function() {
  assert.strictEqual(M.stateOf(12, 70, 90), 'normal')
  assert.strictEqual(M.stateOf(70, 70, 90), 'warning')
  assert.strictEqual(M.stateOf(90, 70, 90), 'critical')
  assert.strictEqual(M.percentText(45.5), '45.5%')
  assert.strictEqual(M.percentText(0), '0%')
})

test('formats money, counts and resets', function() {
  assert.strictEqual(M.formatCurrency(1234.5), '$1,234.50')
  assert.strictEqual(M.formatCurrency(null), '\u2014')
  assert.strictEqual(M.formatCount(1074715), '1.1M')
  assert.strictEqual(M.formatCount(135), '135')
  assert.strictEqual(M.resetText(now + 3 * 3600000, now), 'Resets in 3h 0m')
  assert.strictEqual(M.resetText(now - 1, now), 'Reset is due')
})

test('builds a meter window for a limited OpenRouter key', function() {
  const report = provider({
    id: 'openrouter',
    money: {
      label: 'sk-or-v1-123...abc',
      limit: 20,
      spend: 10,
      resetInterval: 'monthly',
      resetsAt: cycleEnd,
      credits: { total: 50, used: 20, remaining: 30 }
    }
  })
  const window = M.openrouterWindow(report, M.emptyHistory(), 70, 90)
  assert.strictEqual(window.mode, 'meter')
  assert.strictEqual(window.percent, 50)
  assert.strictEqual(window.effectiveLimit, 20)
  assert.strictEqual(window.color, 'normal')
})

test('uses the previous cycle as the limit for an unlimited key', function() {
  const report = provider({
    id: 'openrouter',
    money: { label: 'key', limit: null, spend: 8, resetInterval: 'monthly', resetsAt: cycleEnd, credits: null }
  })
  const history = M.normalizeHistory({
    current: { key: 'c', end: cycleEnd, spend: 8, lastObservedAt: now },
    previous: { key: 'p', end: cycleEnd - 30 * 86400000, spend: 12, lastObservedAt: cycleEnd - 30 * 86400000 }
  })
  const window = M.openrouterWindow(report, history, 70, 90)
  assert.strictEqual(window.mode, 'meter')
  assert.strictEqual(window.effectiveLimit, 12)
  assert.strictEqual(window.percent, 66.66666666666666)

  const over = M.openrouterWindow(Object.assign({}, report, {
    money: Object.assign({}, report.money, { spend: 13 })
  }), history, 70, 90)
  assert.strictEqual(over.mode, 'dollars')
  assert.strictEqual(over.color, 'yellow')
})

test('advances one previous cycle only when it was observed near its end', function() {
  const first = M.advanceHistory(M.emptyHistory(), {
    label: 'key', limit: 20, spend: 3, resetInterval: 'monthly', resetsAt: cycleEnd, credits: null
  }, now)
  assert.strictEqual(first.current.end, cycleEnd)

  const same = M.advanceHistory(first, {
    label: 'key', limit: 20, spend: 5, resetInterval: 'monthly', resetsAt: cycleEnd, credits: null
  }, now + 1000)
  assert.strictEqual(same.current.spend, 5)

  const observedLate = M.advanceHistory({ current: Object.assign({}, same.current, { lastObservedAt: cycleEnd }), previous: null }, {
    label: 'key', limit: 20, spend: 0, resetInterval: 'monthly', resetsAt: cycleEnd + 30 * 86400000, credits: null
  }, cycleEnd + 1000)
  assert.ok(observedLate.previous)
  assert.strictEqual(observedLate.previous.spend, 5)
})

test('round-trips the cache with no key material', function() {
  const providerList = [
    provider({ id: 'claude', limits: [limit('session', 12, cycleEnd)] }),
    provider({
      id: 'openrouter',
      money: {
        label: 'sk-or-v1-123...abc',
        limit: 20,
        spend: 4,
        resetInterval: 'monthly',
        resetsAt: cycleEnd,
        credits: null
      }
    })
  ]
  const raw = M.serializeCache(providerList, M.emptyHistory(), now, now, 0, '')
  assert.ok(raw.length < 8000)
  assert.strictEqual(raw.indexOf('Bearer'), -1)
  const parsed = M.parseCache(raw, now)
  assert.strictEqual(parsed.providers.length, 2)
  assert.strictEqual(parsed.providers[1].money.limit, 20)
  assert.strictEqual(M.parseCache('{"version":99}', now), null)
})

test('writes compact bar text and a multi-line tooltip', function() {
  const grok = provider({
    id: 'grok',
    name: 'Grok',
    tier: 'SuperGrok',
    limits: [limit('weekly', 2, cycleEnd), limit('bot', 42, cycleEnd, { short: 'bot', stale: true })]
  })
  assert.strictEqual(M.compactText(grok, M.emptyHistory(), 70, 90), '7d 2% · bot —')
  const tip = M.providerTooltip(grok, M.emptyHistory(), now, 70, 90)
  assert.ok(tip.indexOf('Grok · SuperGrok') === 0)
  assert.ok(tip.indexOf('stale') > 0)
})

test('intervalName knows daily', function() {
  assert.strictEqual(M.intervalName('daily'), 'Daily')
  assert.strictEqual(M.intervalName('day'), 'Daily')
  assert.strictEqual(M.intervalName('weekly'), 'Weekly')
  assert.strictEqual(M.intervalName('monthly'), 'Monthly')
  assert.strictEqual(M.intervalName(''), 'Monthly')
})

// ------------------------------------------------- OpenRouter account-wide

const nov19 = Date.UTC(2026, 10, 19, 12)
const dec1 = Date.UTC(2026, 11, 1)
const nov1 = Date.UTC(2026, 10, 1)
const oct1 = Date.UTC(2026, 9, 1)
const sep1 = Date.UTC(2026, 8, 1)

function accountProvider(overrides, moneyOverrides) {
  const limits = [
    { key: 'credits', label: 'Credits', short: 'cr', detail: 'Credits', percent: 0, resetsAt: 0, stale: false, amount: 20.81, limited: false },
    { key: 'key-aaaa', label: 'hermes', short: 'key', detail: 'hermes', percent: 40, resetsAt: dec1, stale: false, amount: null, limited: false },
    { key: 'key-bbbb', label: 'Unlimited', short: 'key', detail: 'Unlimited', percent: 0, resetsAt: 0, stale: false, amount: 3.1, limited: false },
    { key: 'key-cccc', label: 'Weekly bot', short: 'key', detail: 'Weekly bot', percent: 95, resetsAt: dec1, stale: false, amount: null, limited: false },
    { key: 'key-dddd', label: 'Fourth', short: 'key', detail: 'Fourth', percent: 10, resetsAt: dec1, stale: false, amount: null, limited: false }
  ]
  const raw = provider(Object.assign({
    id: 'openrouter',
    name: 'OpenRouter',
    tier: 'Management key',
    status: '6 keys',
    source: 'openrouter-management',
    keySource: 'secret-service',
    limits: limits,
    money: Object.assign({
      scope: 'account', label: 'All keys', limit: null, spend: 49.93, resetInterval: 'monthly', resetsAt: dec1,
      credits: { remaining: 20.81 },
      baseline: { month: '2026-11', months: 2, average: 61.2, checkedAt: nov19 }
    }, moneyOverrides || {})
  }, overrides || {}))
  return M.parseResult(result([raw])).providers[0]
}

function accountHistory(cycles) {
  // cycles: [{ end, spend }] most recent first
  return M.normalizeHistory({
    scope: 'account',
    current: { key: 'c', end: dec1, spend: 49.93, lastObservedAt: nov19 },
    completed: cycles.map(function(c) { return { key: 'k' + c.end, end: c.end, spend: c.spend, lastObservedAt: c.end } })
  })
}

test('account-wide: parsed rows keep amounts, flags and up to thirteen limits', function() {
  const p = accountProvider()
  assert.strictEqual(p.keySource, 'secret-service')
  assert.strictEqual(p.money.scope, 'account')
  assert.strictEqual(p.money.baseline.average, 61.2)
  assert.strictEqual(p.limits[0].amount, 20.81)
  assert.strictEqual(p.limits[1].amount, null)
  const many = []
  for (let i = 0; i < 20; i++) many.push({ key: 'key-' + i, label: 'k' + i, short: 'key', percent: 1, amount: null })
  assert.strictEqual(accountProvider({ limits: many }).limits.length, 13, 'credits + twelve keys')
  assert.strictEqual(M.parseResult(result([provider({ id: 'claude', limits: many })])).providers[0].limits.length, 6)
  assert.strictEqual(M.parseResult(result([provider({ id: 'openrouter', keySource: 'sk-or-v1-secret' })])).providers[0].keySource, '',
    'only a known source name survives')
})

test('account-wide: the month meter against the analytics average', function() {
  const p = accountProvider()
  const windows = M.windowsFor(p, M.emptyHistory(), 70, 90, { averageMonths: 2, keyRows: 3 })
  const w = windows[0]
  assert.strictEqual(w.detail, 'All keys · this month')
  assert.strictEqual(w.mode, 'meter')
  assert.ok(Math.abs(w.percent - 49.93 / 61.2 * 100) < 1e-9)
  assert.strictEqual(M.windowValueText(w), '81.6%')
  assert.strictEqual(M.windowCaption(w, Date.UTC(2026, 10, 19, 16, 30)), '$49.93 of $61.20 avg (Sep–Oct) · Resets in 11d 7h')
  assert.strictEqual(M.barDollarsText(p, M.emptyHistory(), 70, 90, {}), '$20.81')
  assert.strictEqual(M.barDollarsColor(p, M.emptyHistory(), 70, 90, {}), 'normal')
  assert.strictEqual(M.barWindows(p, M.emptyHistory(), 70, 90, {}).map(function(x) { return x.key }).join(','), 'cycle', 'only the month meter in the bar')
  assert.strictEqual(M.barText(p, M.emptyHistory(), 70, 90, {}), '$20.81 · 81.6%')
  assert.strictEqual(M.compactText(p, M.emptyHistory(), 70, 90, {}), '$20.81 credits left · $49.93 this month')
  const tip = M.providerTooltip(p, M.emptyHistory(), nov19, 70, 90, {})
  assert.strictEqual(tip, 'OpenRouter · Management key\n6 keys\n  $20.81 credits left · $49.93 this month')
  assert.strictEqual(M.moneySummary(p.money), '', 'no per-key money line account-wide')
  assert.strictEqual(M.baselineArg(p), '2026-11:2:61.2000:' + nov19)
})

test('account-wide: credits row, top N keys, value rows', function() {
  const p = accountProvider()
  const windows = M.windowsFor(p, M.emptyHistory(), 70, 90, { averageMonths: 2, keyRows: 3 })
  assert.strictEqual(windows.map(function(w) { return w.key }).join(','), 'cycle,credits,key-aaaa,key-bbbb,key-cccc')
  assert.strictEqual(windows[1].mode, 'dollars')
  assert.strictEqual(M.windowValueText(windows[1]), '$20.81 left')
  assert.strictEqual(windows[1].meterVisible, false, 'credits: no meter')
  assert.strictEqual(M.windowValueText(windows[3]), '$3.10 this month')
  assert.strictEqual(windows[2].mode, 'meter')
  assert.strictEqual(M.windowValueText(windows[2]), '40%')
  assert.strictEqual(windows[4].color, 'critical')
  assert.strictEqual(M.windowsFor(p, M.emptyHistory(), 70, 90, { keyRows: 0 }).length, 2, 'no key rows')
  assert.strictEqual(M.windowsFor(p, M.emptyHistory(), 70, 90, { keyRows: 12 }).length, 6)
  assert.strictEqual(M.windowsFor(p, M.emptyHistory(), 70, 90, {}).length, 5, 'default three key rows')
  assert.strictEqual(M.providerColor(p, M.emptyHistory(), 70, 90, {}), 'critical', 'a key at 95% wins')
  const limited = accountProvider({ limits: [{ key: 'key-x', label: 'x', short: 'key', percent: 20, limited: true }] })
  assert.strictEqual(M.isAlarming(limited, M.emptyHistory(), 70, 90, {}), true, 'an exhausted key alarms')
})

test('account-wide: over the average is yellow with an honest percent', function() {
  const p = accountProvider({}, { spend: 73.44 })
  const w = M.windowsFor(p, M.emptyHistory(), 70, 90, { keyRows: 0 })[0]
  assert.strictEqual(w.over, true)
  assert.strictEqual(w.color, 'yellow')
  assert.strictEqual(M.windowValueText(w), '120%')
  assert.strictEqual(w.fillPercent, 100, 'the bar fill is capped')
  assert.ok(M.windowCaption(w, nov19).indexOf('over the 2-month average') > 0)
  assert.strictEqual(M.providerColor(p, M.emptyHistory(), 70, 90, { keyRows: 0 }), 'yellow')
  const one = accountProvider({}, { spend: 50, baseline: { month: '2026-11', months: 1, average: 40, checkedAt: nov19 } })
  const w1 = M.windowsFor(one, M.emptyHistory(), 70, 90, { averageMonths: 1, keyRows: 0 })[0]
  assert.strictEqual(M.windowCaption(w1, dec1 - 3600000), '$50.00 of $40.00 (Oct) · Resets in 1h 0m · over last month')
})

test('account-wide: history fallback, fewer months, N=0 and stale baselines', function() {
  const noAnalytics = accountProvider({}, { baseline: { month: '2026-11', months: 2, average: 0, checkedAt: nov19 } })
  const h3 = accountHistory([{ end: nov1, spend: 60 }, { end: oct1, spend: 50 }, { end: sep1, spend: 10 }])
  let w = M.windowsFor(noAnalytics, h3, 70, 90, { averageMonths: 2, keyRows: 0 })[0]
  assert.strictEqual(w.effectiveLimit, 55)
  assert.strictEqual(w.baselineText, 'avg (Sep–Oct)')
  w = M.windowsFor(noAnalytics, h3, 70, 90, { averageMonths: 3, keyRows: 0 })[0]
  assert.strictEqual(w.baselineText, 'avg (Aug–Oct)')
  assert.strictEqual(w.effectiveLimit, 40)
  w = M.windowsFor(noAnalytics, h3, 70, 90, { averageMonths: 1, keyRows: 0 })[0]
  assert.strictEqual(w.baselineText, '(Oct)')
  assert.strictEqual(w.effectiveLimit, 60)
  w = M.windowsFor(noAnalytics, h3, 70, 90, { averageMonths: 5, keyRows: 0 })[0]
  assert.strictEqual(w.baselineText, 'avg (3 of 5 months)', 'fewer months known than asked for')
  assert.strictEqual(w.effectiveLimit, 40)
  w = M.windowsFor(accountProvider({}, { spend: 70, baseline: null }), h3, 70, 90, { averageMonths: 5, keyRows: 0 })[0]
  assert.strictEqual(w.overNote, 'over the 3-month average', 'the note names the months actually averaged')

  const off = M.windowsFor(accountProvider(), h3, 70, 90, { averageMonths: 0, keyRows: 0 })[0]
  assert.strictEqual(off.mode, 'dollars', 'N=0: no meter')
  assert.strictEqual(M.windowValueText(off), '$49.93')
  assert.strictEqual(M.barWindows(accountProvider(), h3, 70, 90, { averageMonths: 0 }).length, 0)

  const none = M.windowsFor(noAnalytics, M.emptyHistory(), 70, 90, { keyRows: 0 })[0]
  assert.strictEqual(none.mode, 'dollars', 'no baseline at all: dollars')

  const otherN = M.windowsFor(accountProvider(), M.emptyHistory(), 70, 90, { averageMonths: 3, keyRows: 0 })[0]
  assert.strictEqual(otherN.mode, 'dollars', 'analytics for N=2 is not used for N=3')

  const lastMonth = accountProvider({}, { resetsAt: Date.UTC(2027, 0, 1) })
  assert.strictEqual(M.windowsFor(lastMonth, M.emptyHistory(), 70, 90, { keyRows: 0 })[0].mode, 'dollars',
    'a baseline for November is not December\'s')

  const keyScoped = M.normalizeHistory({ current: { key: 'c', end: dec1, spend: 1, lastObservedAt: nov19 },
    previous: { key: 'p', end: nov1, spend: 30, lastObservedAt: nov1 } })
  assert.strictEqual(M.windowsFor(noAnalytics, keyScoped, 70, 90, { keyRows: 0 })[0].mode, 'dollars',
    'a per-key history is never an account baseline')
})

test('account-wide: no credits falls back to the month\'s spend in the bar', function() {
  const p = accountProvider({ limits: [] }, { credits: null })
  assert.strictEqual(M.barDollarsText(p, M.emptyHistory(), 70, 90, {}), '$49.93')
  assert.strictEqual(M.compactText(p, M.emptyHistory(), 70, 90, {}), '$49.93 this month')
})

test('history keeps twelve completed cycles and migrates the 1.1 shape', function() {
  const legacy = M.normalizeHistory({
    current: { key: 'c', end: dec1, spend: 3, lastObservedAt: 1 },
    previous: { key: 'p', end: nov1, spend: 4, lastObservedAt: nov1 }
  })
  assert.strictEqual(legacy.scope, 'key')
  assert.strictEqual(legacy.completed.length, 1)
  assert.strictEqual(legacy.previous.spend, 4)

  let h = M.emptyHistory()
  for (let i = 0; i < 15; i++) {
    const end = Date.UTC(2025, i, 1)
    h = M.advanceHistory(h, { scope: 'account', spend: i + 1, resetsAt: end }, end - 3600000)
  }
  assert.strictEqual(h.scope, 'account')
  assert.strictEqual(h.completed.length, 12, 'at most twelve')
  assert.strictEqual(h.previous.spend, 14)
  assert.strictEqual(h.completed[11].spend, 3)

  const unobserved = Object.assign({}, h, { current: Object.assign({}, h.current, { lastObservedAt: h.current.end - 10 * 86400000 }) })
  const gap = M.advanceHistory(unobserved, { scope: 'account', spend: 1, resetsAt: Date.UTC(2026, 6, 1) }, Date.UTC(2026, 5, 10))
  assert.strictEqual(gap.completed.length, 0, 'a missed end breaks the chain')

  const switched = M.advanceHistory(h, { scope: 'key', spend: 2, resetsAt: Date.UTC(2026, 3, 1) }, Date.UTC(2026, 2, 20))
  assert.strictEqual(switched.scope, 'key')
  assert.strictEqual(switched.completed.length, 0, 'switching modes starts a new series')

  const bad = M.normalizeHistory({ scope: 'account', current: { end: dec1, spend: 1 },
    completed: [{ end: nov1, spend: 1 }, { end: dec1, spend: 2 }, { end: oct1, spend: 3 }] })
  assert.strictEqual(bad.completed.length, 1, 'the chain is cut at the first out-of-order cycle')

  const raw = M.serializeCache([], h, now, now, 0, '')
  const back = M.parseCache(raw, now)
  assert.strictEqual(back.history.completed.length, 12)
  assert.strictEqual(back.history.scope, 'account')
})

test('the cache keeps the account rows and baseline but never a key', function() {
  const p = accountProvider()
  const raw = M.serializeCache([p], M.emptyHistory(), now, now, 0, '')
  for (const secret of ['sk-or', 'Bearer']) assert.strictEqual(raw.indexOf(secret), -1)
  const back = M.parseCache(raw, now).providers[0]
  assert.strictEqual(back.limits.length, 5)
  assert.strictEqual(back.limits[0].amount, 20.81)
  assert.strictEqual(JSON.stringify(back.money.baseline), JSON.stringify({ month: '2026-11', months: 2, average: 61.2, checkedAt: nov19 }))
  assert.strictEqual(back.keySource, 'secret-service')
  const injected = accountProvider({}, { baseline: { month: '2026-11; rm -rf ~', months: 2, average: 1, checkedAt: 1 } })
  assert.strictEqual(injected.money.baseline, null)
  assert.strictEqual(M.baselineArg(injected), '')
})

test('baseline months must be a real year and month', function() {
  for (const month of ['2026-00', '2026-13', '2026-99', '1969-12', '2026-1', 'x2026-11']) {
    assert.strictEqual(M.normalizeBaseline({ month: month, months: 2, average: 5, checkedAt: 1 }), null, month)
  }
  const ok = M.normalizeBaseline({ month: '2026-11', months: 2, average: 5, checkedAt: 1 })
  assert.strictEqual(JSON.stringify(ok), JSON.stringify({ month: '2026-11', months: 2, average: 5, checkedAt: 1 }))
  assert.strictEqual(M.normalizeBaseline({ month: '2026-12', months: 1, average: 0, checkedAt: 0 }).month, '2026-12')
})

test('caps provider lists and keeps one entry per agent', function() {
  assert.strictEqual(M.MAX_PROVIDERS, 32)
  const same = []
  for (let i = 0; i < 40; i++) same.push(provider({ id: 'claude', tier: 'tier-' + i }))
  const one = M.parseResult(result(same))
  assert.strictEqual(one.providers.length, 1, 'duplicate ids collapse to the first')
  assert.strictEqual(one.providers[0].tier, 'tier-0', 'the collector order decides')

  const ids = ['openrouter', 'opencode', 'grok', 'codex', 'claude', 'antigravity']
  const many = []
  for (let i = 0; i < 40; i++) many.push(provider({ id: ids[i % ids.length], name: 'p' + i }))
  const parsed = M.parseResult(result(many))
  assert.ok(parsed.providers.length <= M.MAX_PROVIDERS, 'at most 32 providers')
  assert.strictEqual(parsed.providers.map(function(p) { return p.name }).join(','), 'p0,p1,p2,p3,p4,p5',
    'the first of each id, in collector order')

  const doc = { version: 1, fetchedAt: now, attemptedAt: now, failures: 0, error: '', history: {},
    data: { providers: same } }
  assert.strictEqual(M.parseCache(JSON.stringify(doc), now).providers.length, 1, 'the cache de-duplicates too')
})

test('management key status text names the source, never the key', function() {
  assert.strictEqual(M.managementKeyText(accountProvider()), 'Management key: set (Secret Service) · Verified · 6 keys')
  assert.strictEqual(M.managementKeyText(accountProvider({ keySource: 'file' })), 'Management key: set (file) · Verified · 6 keys')
  assert.strictEqual(M.managementKeyText(accountProvider({ keySource: 'env' })), 'Management key: set (env) · Verified · 6 keys')
  assert.strictEqual(M.managementKeyText(accountProvider({ money: null, error: 'OpenRouter rejected the management key (HTTP 401)' })),
    'Management key: set (Secret Service) · OpenRouter rejected the management key (HTTP 401)')
  assert.ok(M.managementKeyText(provider({ id: 'openrouter' })).indexOf('Management key: not set') === 0)
  assert.strictEqual(M.managementKeyText(provider({ id: 'claude' })), '')
})

test('per-key mode keeps its caption and money line', function() {
  const report = provider({
    id: 'openrouter',
    money: { label: 'key', limit: null, spend: 13, resetInterval: 'monthly', resetsAt: cycleEnd, credits: { total: 50, used: 20, remaining: 30 } }
  })
  const history = M.normalizeHistory({
    current: { key: 'c', end: cycleEnd, spend: 13, lastObservedAt: now },
    previous: { key: 'p', end: cycleEnd - 30 * 86400000, spend: 12, lastObservedAt: cycleEnd - 30 * 86400000 }
  })
  const w = M.windowsFor(report, history, 70, 90, {})[0]
  assert.strictEqual(w.over, true)
  assert.strictEqual(M.windowCaption(w, now), 'Resets in 15d 12h · over the previous cycle')
  assert.strictEqual(M.moneySummary(M.normalizeMoney(report.money)), '$30.00 credits left · No key limit')
  assert.strictEqual(M.moneySummary(M.normalizeMoney({ label: 'k', limit: 20, spend: 1, resetInterval: 'daily' })), '$20.00 daily limit')
  assert.strictEqual(M.barDollarsText(report, history, 70, 90, {}), '$13.00')
  assert.strictEqual(M.barDollarsColor(report, history, 70, 90, {}), 'yellow')
})

test('only a fresh, error-free OpenRouter read advances the history', function() {
  const good = provider({ id: 'openrouter', money: { scope: 'account', label: 'All keys', spend: 5, resetsAt: dec1 } })
  const failed = provider({ id: 'openrouter', error: 'HTTP 401', money: { scope: 'account', label: 'All keys', spend: 60, resetsAt: nov1 } })
  assert.strictEqual(M.historyMoney([good]).spend, 5)
  assert.strictEqual(M.historyMoney([failed]), null)
  assert.strictEqual(M.historyMoney([provider({ id: 'claude' })]), null)
  const h = accountHistory([{ end: nov1, spend: 60 }])
  assert.strictEqual(JSON.stringify(M.advanceHistory(h, M.historyMoney([failed]), dec1 + 86400000)), JSON.stringify(h),
    'a failed read past the 1st leaves the history alone')
})

test('the panel hides deselected agents; settings still lists every detected agent', function() {
  const ids = function(list) { return list.map(function(p) { return p.id }).join(',') }
  const claude = provider()
  const ag = provider({ id: 'antigravity', name: 'Antigravity' })
  const missing = provider({ id: 'openrouter', available: false, hint: 'No OpenRouter key found.' })
  const all = [claude, ag, missing]
  const ordered = M.orderedProviders(all, {}, '')
  assert.strictEqual(ids(ordered), 'claude,antigravity', 'an agent with no key or plan is not available')

  const shown = M.shownProviders(ordered, { antigravity: false })
  assert.strictEqual(ids(shown), 'claude')
  assert.strictEqual(ids(M.panelProviders(shown, all, { antigravity: false })), 'claude,openrouter',
    'hidden antigravity leaves the panel; unkeyed OpenRouter stays when not hidden')
  assert.strictEqual(ids(M.panelProviders(shown, all, { antigravity: false, openrouter: false })), 'claude',
    'switching OpenRouter off hides its setup section too')
  assert.strictEqual(ids(M.panelProviders([], all, { claude: false, antigravity: false })), '',
    'when every detected agent is hidden, the panel shows the all-hidden state')
  assert.strictEqual(ids(M.settingsProviders(ordered, all)), 'claude,antigravity,openrouter',
    'settings keeps hidden agents and unkeyed OpenRouter so they can be re-enabled')

  const keyed = provider({ id: 'openrouter' })
  const ordered2 = M.orderedProviders([claude, keyed], {}, '')
  assert.strictEqual(ids(M.panelProviders(ordered2, [claude, keyed], {})), 'openrouter,claude',
    'an available OpenRouter is listed once, in providerOrder order')
  assert.strictEqual(ids(M.panelProviders([], [], {})), '', 'no providers, no setup section')
})

test('mergeProviders preserves numbers on error and marks limits stale when paused', function() {
  const prev = [
    provider({ id: 'antigravity', name: 'Antigravity', tier: 'Google AI Pro', limits: [limit('session', 20, cycleEnd), limit('weekly', 45, cycleEnd)] }),
    provider({ id: 'claude', tier: 'Max 5x', limits: [limit('session', 10, cycleEnd)] })
  ]
  const paused = M.mergeProviders(prev, [
    provider({ id: 'antigravity', name: 'Antigravity', available: false, tier: '', status: 'Limits paused', hint: 'Open Antigravity', limits: [] }),
    provider({ id: 'claude', available: false, tier: '', status: 'Not running', error: 'timeout', hint: 'retrying', limits: [] })
  ])
  assert.strictEqual(paused[0].available, true)
  assert.strictEqual(paused[0].tier, 'Google AI Pro')
  assert.strictEqual(paused[0].status, 'Limits paused')
  assert.strictEqual(paused[0].limits.length, 2)
  assert.strictEqual(paused[0].limits[0].stale, true)
  assert.strictEqual(paused[0].limits[1].stale, true)
  assert.strictEqual(paused[1].available, true)
  assert.strictEqual(paused[1].error, 'timeout')
  assert.strictEqual(paused[1].limits[0].percent, 10)
  assert.strictEqual(paused[1].limits[0].stale, false)
})

test('canFetch separates manual 30s cooldown from automatic 60s floor', function() {
  assert.strictEqual(M.canFetch(0, now, true), true)
  assert.strictEqual(M.canFetch(now - 29000, now, true), false)
  assert.strictEqual(M.canFetch(now - 30000, now, true), true)
  assert.strictEqual(M.canFetch(now - 59000, now, false), false)
  assert.strictEqual(M.canFetch(now - 60000, now, false), true)
})

// ------------------------------------------------------------------- Pace

const paceWeek = M.PACE_WEEK_MS
// A week window ending on 1 Dec 2026, 00:00 UTC.
const paceResets = Date.UTC(2026, 11, 1)

function paceAt(fraction) {
  return paceResets - paceWeek + fraction * paceWeek
}

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9,
    (message || 'near') + ': got ' + actual + ', want ' + expected)
}

// `PaceTests.eval`: a claude weekly window unless the options say otherwise.
function paceEval(percent, elapsed, extra) {
  const options = extra || {}
  const at = options.now === undefined ? paceAt(elapsed) : options.now
  const pace = options.pace || {
    rule: options.rule || M.paceRule(),
    now: at,
    locks: options.locks || []
  }
  return M.paceEvaluate({
    providerId: options.providerId || 'claude',
    key: options.key || 'weekly',
    percent: percent,
    resetsAt: options.resetsAt === undefined ? paceResets : options.resetsAt,
    windowMs: options.windowMs === undefined ? paceWeek : options.windowMs,
    limited: options.limited === true,
    capped: options.capped !== false,
    readAt: options.readAt === undefined ? at : options.readAt,
    pace: pace
  })
}

// A provider with one weekly window; `at` is both the provider's read time and
// (unless `limitReadAt`) the window's own.
function paceProvider(percent, at, extra) {
  const options = extra || {}
  return M.normalizeProvider({
    id: options.id || 'claude',
    available: options.available !== false,
    tier: 'Max',
    source: 'test',
    readAt: options.providerReadAt === undefined ? at : options.providerReadAt,
    limits: [{
      key: options.key || 'weekly',
      label: 'Weekly (7-day)',
      short: '7d',
      percent: percent,
      resetsAt: options.resetsAt === undefined ? paceResets : options.resetsAt,
      stale: options.stale === true,
      windowMs: options.windowMs === undefined ? paceWeek : options.windowMs,
      readAt: options.limitReadAt === undefined ? 0 : options.limitReadAt
    }]
  })
}

test('pace: rule defaults, clamps and window lengths', function() {
  const rule = M.paceRule()
  assert.strictEqual([rule.warn, rule.critical, rule.ignoreUsage, rule.lockTime].join(','), '100,150,15,15')
  near(1 - rule.lockTime / 100, 0.85, 'lock from 85% of the time')
  const odd = M.paceRule({ warn: NaN, critical: -5, ignoreUsage: 500, lockTime: 200 })
  assert.strictEqual([odd.warn, odd.critical, odd.ignoreUsage, odd.lockTime].join(','), '100,1,99,90', 'rule clamped')
  assert.strictEqual(M.paceRule({ warn: undefined }).warn, 100, 'a missing field takes the default')
  assert.strictEqual(M.PACE_SESSION_MS, 5 * 3600000)
  assert.strictEqual(M.PACE_DAY_MS, 86400000)
  assert.strictEqual(M.PACE_WEEK_MS, 7 * 86400000)
  assert.strictEqual(M.PACE_MAX_WINDOW_MS, 400 * 86400000)
  assert.strictEqual(M.PACE_MAX_LOCKS, 96)

  assert.strictEqual(M.paceMonthMs(Date.UTC(2026, 11, 1)), 30 * M.PACE_DAY_MS, 'November')
  assert.strictEqual(M.paceMonthMs(Date.UTC(2027, 2, 1)), 28 * M.PACE_DAY_MS, 'February 2027')
  assert.strictEqual(M.paceMonthMs(Date.UTC(2027, 0, 15, 6)), 31 * M.PACE_DAY_MS, 'mid-month reset')
  assert.strictEqual(M.paceMonthMs(0), 30 * M.PACE_DAY_MS, 'unknown reset: 30 days')
  assert.strictEqual(M.paceIntervalMs('monthly', Date.UTC(2026, 11, 1)), 30 * M.PACE_DAY_MS)
  assert.strictEqual(M.paceIntervalMs('Weekly', 0), M.PACE_WEEK_MS)
  assert.strictEqual(M.paceIntervalMs('daily', 0), M.PACE_DAY_MS)
  assert.strictEqual(M.paceIntervalMs('', 0), null, 'no interval')
  assert.strictEqual(M.paceIntervalMs('lifetime', 0), null)

  near(M.paceElapsed(paceResets, paceWeek, paceAt(0.25)), 0.25)
  assert.strictEqual(M.paceElapsed(paceResets, paceWeek, paceResets - 2 * paceWeek), 0, 'clamped at 0')
  assert.strictEqual(M.paceElapsed(paceResets, paceWeek, paceResets + 1), 1, 'clamped at 1')
  assert.strictEqual(M.paceElapsed(0, paceWeek, paceAt(0.5)), null, 'no reset')
  assert.strictEqual(M.paceElapsed(paceResets, 0, paceAt(0.5)), null, 'no length')

  assert.strictEqual(M.normalizeLimit({ key: 'k', windowMs: -1 }).windowMs, 0, 'negative length dropped')
  assert.strictEqual(M.normalizeLimit({ key: 'k', windowMs: Infinity }).windowMs, 0)
  assert.strictEqual(M.normalizeLimit({ key: 'k', windowMs: 1000 * M.PACE_DAY_MS }).windowMs, 0, 'too long')
  assert.strictEqual(M.normalizeLimit({ key: 'k', windowMs: paceWeek }).windowMs, paceWeek)
  assert.strictEqual(M.normalizeLimit({ key: 'k', readAt: 0 }).readAt, 0)
  assert.strictEqual(M.normalizeLimit({ key: 'k', readAt: -4 }).readAt, 0, 'a broken reading time is unknown')
})

test('pace: the worked examples, thresholds and hard states', function() {
  // 40% two days into a week, 60% four hours into a five-hour session.
  const weekly = paceEval(40, 2 / 7)
  assert.strictEqual(weekly.state, 'warning', '40% at 2 of 7 days')
  near(weekly.pace, 140, 'pace 140%')
  const session = M.paceEvaluate({
    providerId: 'claude', key: 'session', percent: 60, resetsAt: paceResets,
    windowMs: M.PACE_SESSION_MS, limited: false, readAt: paceResets - 3600000,
    pace: { rule: M.paceRule(), now: paceResets - 3600000, locks: [] }
  })
  assert.strictEqual(session.state, 'normal', '60% at 4 of 5 hours')
  near(session.pace, 75)

  assert.strictEqual(paceEval(50, 0.5).state, 'warning', 'exactly 100%: warning')
  assert.strictEqual(paceEval(49, 0.5).state, 'normal')
  assert.strictEqual(paceEval(75, 0.5).state, 'critical', 'exactly 150%: critical')
  assert.strictEqual(paceEval(60, 2 / 7).state, 'critical', '210%')
  assert.strictEqual(paceEval(40, 0.5, { rule: M.paceRule({ warn: 70, critical: 90 }) }).state, 'warning',
    'custom thresholds')

  // Hard states first.
  assert.strictEqual(paceEval(5, 0.5, { limited: true }).state, 'critical', 'limited is always critical')
  assert.strictEqual(paceEval(100, 0.99).state, 'critical', 'a full window is critical')
  assert.strictEqual(paceEval(100, 0.99).pace, null)
  assert.strictEqual(paceEval(120, 0.99, { capped: false }).state, 'warning', 'uncapped 120% at 99%: paced')

  // No timing → normal.
  assert.strictEqual(paceEval(90, 0.1, { windowMs: 0 }).state, 'normal', 'unknown length')
  assert.strictEqual(paceEval(90, 0.1, { resetsAt: 0 }).state, 'normal', 'unknown reset')
  assert.strictEqual(paceEval(90, 0.5, { now: paceResets + 1 }).state, 'normal', 'the window has reset since')
  assert.strictEqual(paceEval(90, 0.5, { now: paceResets + 1 }).pace, null)

  // The usage gate at the start.
  const early = paceEval(10, 0.01)
  assert.strictEqual(early.state, 'normal', '10% in the first hour: under the 15% gate')
  assert.strictEqual(early.pace, null, 'no pace shown under the gate')
  assert.strictEqual(paceEval(16, 0.01).state, 'critical', 'past the gate early: a real burst')
  assert.strictEqual(paceEval(35, 0.05, { rule: M.paceRule({ ignoreUsage: 40 }) }).state, 'normal', 'a 40% gate')
  assert.strictEqual(paceEval(1, 0.0001, { rule: M.paceRule({ ignoreUsage: 0 }) }).state, 'critical',
    'gate off: anything early is fast')
  assert.strictEqual(paceEval(0, 0, { rule: M.paceRule({ ignoreUsage: 0 }) }).state, 'normal',
    'nothing used is never fast')
})

test('pace: the reading\'s own time', function() {
  // An hour-old 40% at 2/7 is judged at 2/7, not now.
  const old = paceEval(40, 2 / 7, { readAt: paceAt(2 / 7), now: paceAt(4 / 7) })
  near(old.pace, 140, 'elapsed at readAt')
  near(paceEval(40, 0.5, { readAt: paceAt(0.9), now: paceAt(0.5) }).pace, 80,
    'a readAt in the future counts as now')
  // A readAt from before the window began (Grok's CLI snapshot next to its Bot
  // window) is not this window's reading, so it is judged now.
  near(paceEval(40, 0.5, { readAt: paceResets - 2 * paceWeek, now: paceAt(0.5) }).pace, 80,
    'readAt before the window: now')
  assert.strictEqual(M.paceReadingTime(paceAt(0.2), paceAt(0.5), paceResets, paceWeek), paceAt(0.2))
  assert.strictEqual(M.paceReadingTime(0, paceAt(0.5), paceResets, paceWeek), paceAt(0.5))

  // A window's own reading time wins over the provider's.
  const grok = M.normalizeProvider({
    id: 'grok', available: true, source: 'test', readAt: paceAt(2 / 7),
    limits: [{ key: 'bot', label: 'Grok Bot weekly', short: 'bot', percent: 40,
      resetsAt: paceResets, windowMs: paceWeek, readAt: paceAt(4 / 7) }]
  })
  const pace = { rule: M.paceRule(), now: paceAt(5 / 7), locks: [] }
  const bot = M.windowsFor(grok, M.emptyHistory(), 70, 90, { pace: pace })[0]
  assert.strictEqual(bot.readAt, paceAt(4 / 7))
  near(bot.pace, 70, '40% judged at the Bot reading\'s 4/7, not the snapshot\'s 2/7')
  const botLocks = M.updatePaceLocks([], [grok], M.emptyHistory(), { pace: pace })
  near(botLocks[0].elapsed, 4 / 7, 'locks record the window\'s own time')
})

test('pace: the lock holds the pre-lock reading', function() {
  const pre = [{ provider: 'claude', key: 'weekly', resetsAt: paceResets, percent: 40, elapsed: 0.8 }]
  const held = paceEval(99, 0.9, { locks: pre })
  assert.strictEqual(held.state, 'normal', 'a final burst doesn\'t color: 40% at 80% held')
  near(held.pace, 50)
  assert.strictEqual(held.locked, true)
  const hot = [{ provider: 'claude', key: 'weekly', resetsAt: paceResets, percent: 96, elapsed: 0.8 }]
  assert.strictEqual(paceEval(97, 0.95, { locks: hot }).state, 'warning', 'nor clears it: 96% at 80% held')
  assert.strictEqual(paceEval(100, 0.95, { locks: pre }).state, 'critical', 'but a full window is still critical')
  assert.strictEqual(paceEval(60, 0.95, { locks: pre, limited: true }).state, 'critical', 'and so is a limited one')
  assert.strictEqual(paceEval(99, 0.84, { locks: pre }).locked, false, 'before the lock point: live')
  assert.strictEqual(paceEval(99, 0.9).locked, false, 'no record: the live reading')
  assert.strictEqual(paceEval(99, 0.9, { rule: M.paceRule({ lockTime: 0 }), locks: pre }).locked, false, 'lock off')

  const jitter = [{ provider: 'claude', key: 'weekly', resetsAt: paceResets - 90000, percent: 40, elapsed: 0.8 }]
  assert.strictEqual(paceEval(99, 0.9, { locks: jitter }).locked, true, 'a reset moved by 90 s is the same window')
  const lastWeek = [{ provider: 'claude', key: 'weekly', resetsAt: paceResets - paceWeek, percent: 40, elapsed: 0.8 }]
  assert.strictEqual(paceEval(99, 0.9, { locks: lastWeek }).locked, false, 'last week\'s lock doesn\'t apply')
  const otherKey = [{ provider: 'codex', key: 'weekly', resetsAt: paceResets, percent: 40, elapsed: 0.8 }]
  assert.strictEqual(paceEval(99, 0.9, { locks: otherKey }).locked, false, 'another agent\'s lock doesn\'t apply')
  const low = [{ provider: 'claude', key: 'weekly', resetsAt: paceResets, percent: 10, elapsed: 0.8 }]
  assert.strictEqual(paceEval(90, 0.9, { locks: low }).state, 'normal', 'the gate applies to the held reading')
})

test('pace: lock recording replaces, holds and drops', function() {
  const rule = M.paceRule()
  function record(locks, percent, at, now, extra) {
    return M.updatePaceLocks(locks, [paceProvider(percent, at, extra)], M.emptyHistory(), {
      pace: { rule: rule, now: now === undefined ? at : now }
    })
  }
  let locks = record([], 20, paceAt(0.3))
  assert.strictEqual(locks.length, 1, 'recorded')
  locks = record(locks, 50, paceAt(0.8))
  assert.strictEqual(locks[0].percent, 50, 'each pre-lock reading replaces the last')
  near(locks[0].elapsed, 0.8)
  locks = record(locks, 95, paceAt(0.9))
  assert.strictEqual(locks[0].percent, 50, 'inside the lock period the record stays')
  assert.strictEqual(locks.length, 1)

  let late = record([], 70, paceAt(0.9))
  assert.strictEqual(late[0].percent, 70, 'first seen inside the lock period: locks at that reading')
  late = record(late, 99, paceAt(0.95))
  assert.strictEqual(late[0].percent, 70, 'and keeps it')

  assert.strictEqual(record([], 70, paceAt(0.5), paceAt(0.5), { stale: true }).length, 0,
    'stale readings are not recorded')
  assert.strictEqual(M.updatePaceLocks([], [paceProvider(70, paceAt(0.5), { available: false })],
    M.emptyHistory(), { pace: { rule: rule, now: paceAt(0.5) } }).length, 0, 'hidden agents are not recorded')

  const next = M.updatePaceLocks(locks, [paceProvider(5, paceResets + 60000, { resetsAt: paceResets + paceWeek })],
    M.emptyHistory(), { pace: { rule: rule, now: paceResets + 60000 } })
  assert.strictEqual(next.length, 1, 'a window that reset is dropped; the new one recorded')
  assert.strictEqual(next[0].resetsAt, paceResets + paceWeek)

  const moved = record(locks, 96, paceAt(0.92), paceAt(0.92), { resetsAt: paceResets + 30000 })
  assert.strictEqual(moved.length, 1, 'a jittered reset updates nothing and adds nothing')
  assert.strictEqual(moved[0].percent, 50)
})

test('pace: locks are bounded and sanitized', function() {
  const many = []
  for (let i = 0; i < 200; i++) {
    many.push({ provider: 'claude', key: 'k' + i, resetsAt: paceResets + i, percent: 10, elapsed: 0.5 })
  }
  assert.strictEqual(M.normalizePaceLocks(many, paceAt(0.5)).length, 96, 'at most 96')
  const junk = M.normalizePaceLocks([
    { provider: 'nobody', key: 'weekly', resetsAt: paceResets, percent: 10, elapsed: 0.5 },
    { provider: 'claude', key: '', resetsAt: paceResets, percent: 10, elapsed: 0.5 },
    { provider: 'claude', key: 'weekly', resetsAt: NaN, percent: 10, elapsed: 0.5 },
    { provider: 'claude', key: 'weekly', resetsAt: paceResets, percent: -4, elapsed: 7 }
  ], paceAt(0.5))
  assert.strictEqual(junk.length, 1, 'unknown agents, empty keys, broken numbers dropped')
  assert.strictEqual(junk[0].percent, 0)
  assert.strictEqual(junk[0].elapsed, 1)
  const reset = [{ provider: 'claude', key: 'weekly', resetsAt: paceAt(0.1), percent: 10, elapsed: 0.1 }]
  assert.strictEqual(M.normalizePaceLocks(reset, paceAt(0.5)).length, 0, 'a window that has reset is dropped')
  assert.strictEqual(M.normalizePaceLocks({ entries: reset }, paceAt(0)).length, 1, 'an older { entries } shape loads')
  const far = [{ provider: 'claude', key: 'weekly', resetsAt: paceAt(0.5) + M.PACE_MAX_WINDOW_MS + 1, percent: 10, elapsed: 0.5 }]
  assert.strictEqual(M.normalizePaceLocks(far, paceAt(0.5)).length, 0, 'a lock beyond the longest window is dropped')
  const edge = [{ provider: 'claude', key: 'weekly', resetsAt: paceAt(0.5) + M.PACE_MAX_WINDOW_MS, percent: 10, elapsed: 0.5 }]
  assert.strictEqual(M.normalizePaceLocks(edge, paceAt(0.5)).length, 1, 'a lock at the 400-day bound is kept')
})

test('pace: dynamic versus static windows, hero and captions', function() {
  const at = paceAt(2 / 7)
  const p = M.parseResult(result([{
    id: 'claude', name: 'Claude', available: true, tier: 'Max', status: '', source: 'test', readAt: at,
    limits: [
      { key: 'session', label: 'Session (5-hour)', short: '5h', detail: 'Session (5-hour)', percent: 60,
        resetsAt: at + 3600000, windowMs: M.PACE_SESSION_MS },
      { key: 'weekly', label: 'Weekly (7-day)', short: '7d', detail: 'Weekly (7-day)', percent: 40,
        resetsAt: paceResets, windowMs: paceWeek },
      { key: 'other', label: 'Other', short: 'o', detail: 'Other', percent: 95, resetsAt: paceResets }
    ]
  }])).providers[0]
  const pace = { rule: M.paceRule(), now: at, locks: [] }

  // Static: unchanged, the length still carried.
  const fixed = M.windowsFor(p, M.emptyHistory(), 70, 90, {})
  assert.strictEqual(fixed.map(function(w) { return w.state }).join(','), 'normal,normal,critical',
    'static thresholds as before')
  assert.strictEqual(fixed.map(function(w) { return w.pace }).join(','), ',,', 'no pace in static mode')
  assert.strictEqual(fixed.map(function(w) { return w.windowMs }).join(','),
    [M.PACE_SESSION_MS, paceWeek, 0].join(','))
  assert.strictEqual(fixed.map(function(w) { return w.paceLocked }).join(','), 'false,false,false')

  // Dynamic: every window by pace; the session (60% with 1 h left) is under pace.
  const dyn = M.windowsFor(p, M.emptyHistory(), 70, 90, { pace: pace })
  assert.strictEqual(dyn.map(function(w) { return w.state }).join(','), 'normal,warning,normal',
    '60% at 4 of 5 h, 40% at 2 of 7 d, no length')
  near(dyn[1].pace, 140)
  assert.strictEqual(dyn[2].pace, null, 'no length: no pace')
  // Every window is ranked: the paced weekly is not masked by the 95% window.
  assert.strictEqual(M.providerColor(p, M.emptyHistory(), 70, 90, { pace: pace }), 'warning')
  assert.strictEqual(M.isAlarming(p, M.emptyHistory(), 70, 90, { pace: pace }), false)
  assert.strictEqual(M.isAlarming(p, M.emptyHistory(), 70, 90, {}), true, 'the static view would alarm')
  assert.strictEqual(M.heroState([p], M.emptyHistory(), 70, 90, {}), 'critical', 'static hero: the top percent')
  assert.strictEqual(M.heroState([p], M.emptyHistory(), 70, 90, { pace: pace }), 'normal',
    'dynamic hero: the top window\'s own color')

  // Captions and tooltips say why.
  assert.ok(M.windowCaption(dyn[1], at).indexOf('pace 140%') >= 0, 'caption shows the pace')
  assert.ok(M.windowCaption(fixed[1], at).indexOf('pace') < 0, 'not in static mode')
  const held = Object.assign({}, dyn[1], { paceLocked: true })
  assert.ok(M.windowCaption(held, at).indexOf('pace 140% (held)') >= 0, 'held pace')
  assert.ok(M.windowCaption(dyn[2], at, { pace: pace }).indexOf('window length unknown') >= 0,
    'a meter with no length says so in dynamic mode')
  // A source-limited window explains its red 0%.
  const limitedProvider = M.normalizeProvider({
    id: 'claude', available: true,
    limits: [{ key: 'weekly', label: 'Weekly', short: '7d', detail: 'Weekly', percent: 0,
      resetsAt: paceResets, limited: true, windowMs: paceWeek }]
  })
  const limitedWindow = M.windowsFor(limitedProvider, M.emptyHistory(), 70, 90, { pace: pace })[0]
  assert.ok(M.windowCaption(limitedWindow, at, { pace: pace }).indexOf('limited by the provider') >= 0,
    'a limited window says why it is critical')
  assert.ok(M.providerTooltip(p, M.emptyHistory(), at, 70, 90, { pace: pace }).indexOf('pace 140%') >= 0,
    'tooltip too')
})

test('pace: providerColor ranks every window, not the largest percent', function() {
  // 20% with 5% of a week gone is a 400% pace; 90% with no length is unpaced.
  const p = M.normalizeProvider({
    id: 'claude', available: true, readAt: paceAt(0.05),
    limits: [
      { key: 'weekly', label: 'Weekly (7-day)', short: '7d', detail: 'Weekly (7-day)',
        percent: 20, resetsAt: paceResets, windowMs: paceWeek },
      { key: 'other', label: 'Other', short: 'o', detail: 'Other', percent: 90, resetsAt: paceResets }
    ]
  })
  const pace = { rule: M.paceRule(), now: paceAt(0.05), locks: [] }
  const windows = M.windowsFor(p, M.emptyHistory(), 70, 90, { pace: pace })
  assert.strictEqual(windows[0].state, 'critical', '20% at 5% of a week is a 400% pace')
  assert.strictEqual(windows[1].state, 'normal', '90% with no length is not paced')
  assert.strictEqual(M.providerColor(p, M.emptyHistory(), 70, 90, { pace: pace }), 'critical',
    'the paced window is not masked by the larger percent')
  assert.strictEqual(M.isAlarming(p, M.emptyHistory(), 70, 90, { pace: pace }), true)
  assert.strictEqual(M.providerColor(p, M.emptyHistory(), 70, 90, {}), 'critical',
    'static is unchanged: 90% is critical')

  // Static: the worst colour, as before (highest percent here is the warning).
  const staticMixed = M.normalizeProvider({
    id: 'claude', available: true,
    limits: [
      { key: 'weekly', label: 'Weekly (7-day)', short: '7d', percent: 20, resetsAt: paceResets },
      { key: 'other', label: 'Other', short: 'o', percent: 85, resetsAt: paceResets }
    ]
  })
  assert.strictEqual(M.providerColor(staticMixed, M.emptyHistory(), 70, 90, {}), 'warning')

  // A limited window is critical whatever its percent or staleness.
  const limited = M.normalizeProvider({
    id: 'claude', available: true,
    limits: [
      { key: 'weekly', label: 'Weekly', short: '7d', percent: 5, limited: true, stale: true,
        resetsAt: paceResets, windowMs: paceWeek },
      { key: 'other', label: 'Other', short: 'o', percent: 90, resetsAt: paceResets }
    ]
  })
  assert.strictEqual(M.providerColor(limited, M.emptyHistory(), 70, 90, {}), 'critical')

  // A stale reading can't outrank a live one; with none live, all are ranked.
  const stale = M.normalizeProvider({
    id: 'claude', available: true,
    limits: [
      { key: 'weekly', label: 'Weekly', short: '7d', percent: 95, stale: true, resetsAt: paceResets },
      { key: 'other', label: 'Other', short: 'o', percent: 10, resetsAt: paceResets }
    ]
  })
  assert.strictEqual(M.providerColor(stale, M.emptyHistory(), 70, 90, {}), 'normal', 'live windows first')
  const allStale = M.normalizeProvider({
    id: 'claude', available: true,
    limits: [{ key: 'weekly', label: 'Weekly', short: '7d', percent: 95, stale: true, resetsAt: paceResets }]
  })
  assert.strictEqual(M.providerColor(allStale, M.emptyHistory(), 70, 90, {}), 'critical',
    'every window stale: rank them all')
})

test('pace: OpenRouter money windows and account rows', function() {
  const mid = Date.UTC(2026, 10, 16)
  const pace = { rule: M.paceRule(), now: mid, locks: [] }
  const report = M.normalizeProvider({
    id: 'openrouter', available: true, source: 'test', readAt: mid,
    money: { label: 'key', limit: 10, spend: 6, resetInterval: 'monthly', resetsAt: paceResets, credits: null }
  })
  const paced = M.openrouterWindow(report, M.emptyHistory(), 70, 90, { pace: pace })
  near(paced.pace, 120, '60% at half the month')
  assert.strictEqual(paced.color, 'warning')
  assert.strictEqual(paced.windowMs, 30 * M.PACE_DAY_MS, 'the month to its reset')
  assert.strictEqual(paced.paceLocked, false)
  assert.strictEqual(M.openrouterWindow(report, M.emptyHistory(), 70, 90, {}).color, 'normal',
    'static: 60% is under 70')
  assert.strictEqual(M.barDollarsText(report, M.emptyHistory(), 70, 90, { pace: pace }), '')

  // The account-wide month against its average is uncapped and paced; over it
  // stays yellow in both modes.
  function account(spend, average) {
    return M.normalizeProvider({
      id: 'openrouter', available: true, source: 'test', readAt: mid,
      limits: [{ key: 'key-a', label: 'a', short: 'key', percent: 40, resetsAt: paceResets,
        windowMs: 30 * M.PACE_DAY_MS }],
      money: {
        scope: 'account', label: 'All keys', limit: null, spend: spend, resetInterval: 'monthly',
        resetsAt: paceResets, credits: null,
        baseline: { month: '2026-11', months: 2, average: average, checkedAt: mid }
      }
    })
  }
  const under = M.windowsFor(account(80, 120), M.emptyHistory(), 70, 90,
    { averageMonths: 2, keyRows: 1, pace: pace })
  near(under[0].pace, 80 / 120 * 100 / 0.5, 'the month against its average at half the month')
  assert.strictEqual(under[0].color, 'warning')
  assert.strictEqual(under[0].windowMs, 30 * M.PACE_DAY_MS)
  assert.strictEqual(under[1].windowMs, 30 * M.PACE_DAY_MS, 'a key row uses its own length')

  const over = M.windowsFor(account(130, 120), M.emptyHistory(), 70, 90,
    { averageMonths: 2, keyRows: 0, pace: pace })[0]
  assert.strictEqual(over.over, true)
  assert.strictEqual(over.color, 'yellow', 'over the average stays yellow')
  assert.strictEqual(over.state, 'normal')
  assert.ok(over.pace > 200, 'the percent over 100 is still paced')
  assert.strictEqual(M.windowsFor(account(130, 120), M.emptyHistory(), 70, 90,
    { averageMonths: 2, keyRows: 0, pace: pace })[0].color, 'yellow')
})

test('pace: console budgets', function() {
  const budget = M.normalizeBudget({
    id: 'console', limit: 10, spent: 5, resetsAt: paceResets, windowMs: 30 * M.PACE_DAY_MS
  })
  assert.strictEqual(budget.windowMs, 30 * M.PACE_DAY_MS)
  const oc = M.normalizeProvider({ id: 'opencode', available: true, readAt: Date.UTC(2026, 10, 7) })
  const pace = { rule: M.paceRule(), now: Date.UTC(2026, 10, 7), locks: [] }
  assert.strictEqual(M.budgetState(budget, oc, 70, 90, { pace: pace }), 'critical', '50% in 6 of 30 days')
  assert.strictEqual(M.budgetState(budget, oc, 70, 90, {}), 'normal', 'static: 50%')
  const bare = M.normalizeBudget({ id: 'x', limit: 10, spent: 9 })
  assert.strictEqual(M.budgetState(bare, oc, 70, 90, { pace: pace }), 'normal', 'no period')
  const full = M.normalizeBudget({ id: 'x', limit: 10, spent: 10 })
  assert.strictEqual(M.budgetState(full, oc, 70, 90, { pace: pace }), 'critical', 'a full budget')
  assert.strictEqual(M.budgetState(full, oc, 70, 90, { pace: null }), 'critical')

  const withBudget = M.normalizeProvider({
    id: 'opencode', available: true, readAt: Date.UTC(2026, 10, 7), budgets: [budget]
  })
  const locks = M.updatePaceLocks([], [withBudget], M.emptyHistory(), { pace: pace })
  assert.strictEqual(locks.length, 1)
  assert.strictEqual(locks[0].key, 'budget-console', 'budget rows are keyed by name')
  near(locks[0].elapsed, 6 / 30)
})

test('pace: the cache round-trips locks and window lengths', function() {
  const at = paceAt(0.5)
  const locks = [{ provider: 'claude', key: 'weekly', resetsAt: paceResets, percent: 40, elapsed: 0.4 }]
  const p = paceProvider(40, at)
  p.budgets = [M.normalizeBudget({
    id: 'console', limit: 10, spent: 1, resetsAt: paceResets, windowMs: paceWeek
  })]
  const doc = M.serializeCache([p], M.emptyHistory(), at, at, 0, '', locks)
  const back = M.parseCache(doc, at)
  assert.strictEqual(JSON.stringify(back.paceLocks), JSON.stringify(locks), 'locks round-trip')
  assert.strictEqual(back.providers[0].limits[0].windowMs, paceWeek, 'window length round-trips')
  assert.strictEqual(back.providers[0].limits[0].readAt, 0, 'an unknown window readAt stays unknown')
  assert.strictEqual(back.providers[0].readAt, at, 'the provider read time round-trips')
  assert.strictEqual(back.providers[0].budgets[0].windowMs, paceWeek)
  assert.strictEqual(back.providers[0].budgets[0].resetsAt, paceResets)
  assert.strictEqual(M.parseCache(doc, paceResets + 1).paceLocks.length, 0, 'expired locks drop on read')

  const own = M.normalizeProvider({
    id: 'grok', available: true,
    limits: [{ key: 'bot', label: 'b', short: 'b', percent: 1, readAt: at }]
  })
  const botRaw = M.serializeCache([own], M.emptyHistory(), at, at, 0, '')
  assert.strictEqual(M.parseCache(botRaw, at).providers[0].limits[0].readAt, at,
    'a window\'s own reading time round-trips')

  // Derived fields are repaired on read, never written.
  const decorated = paceProvider(40, at)
  decorated.limits[0].pace = 140
  decorated.limits[0].paceLocked = true
  const slim = M.serializeCache([decorated], M.emptyHistory(), at, at, 0, '')
  assert.strictEqual(slim.indexOf('"pace"'), -1, 'derived pace is never persisted')
  assert.strictEqual(slim.indexOf('"paceLocked"'), -1)
})

test('pace: an older cache loads with no windows or locks', function() {
  const old = JSON.stringify({
    version: 1, fetchedAt: 1, attemptedAt: 1, failures: 0, error: '', history: {},
    data: { providers: [{
      id: 'claude', name: 'Claude', available: true, tier: '', status: '', hint: '', error: '',
      source: 'x', limits: [{ key: 'weekly', label: 'W', short: '7d', percent: 5, resetsAt: 0,
        limited: false, stale: false }],
      activity: { period: 'today', prompts: 0, tokens: 0 }, budgets: [], readAt: 0
    }] }
  })
  const parsed = M.parseCache(old, paceAt(0.5))
  assert.strictEqual(parsed.providers.length, 1, 'an older cache still loads')
  assert.strictEqual(parsed.providers[0].limits[0].windowMs, 0)
  assert.strictEqual(parsed.providers[0].limits[0].readAt, 0)
  assert.strictEqual(parsed.providers[0].readAt, 0)
  assert.strictEqual(parsed.paceLocks.length, 0)

  const broken = JSON.parse(old)
  broken.paceLocks = [
    { provider: 'claude' },
    { provider: 'claude', key: 'weekly', resetsAt: paceResets, percent: 40, elapsed: 0.4 }
  ]
  assert.strictEqual(M.parseCache(JSON.stringify(broken), paceAt(0.5)).paceLocks.length, 1,
    'a broken lock is dropped, not the list')
})

process.stdout.write('all model tests passed\n')
