#!/usr/bin/env node
'use strict'

// Google Antigravity collector (IDE, Desktop App 2.0 and CLI):
//
// 1. Running local Antigravity language server discovered via `ps` and Linux
//    `/proc` socket inspection (sockets only; never touches user folders),
//    probed over loopback (`127.0.0.1`) Connect-RPC (`GetUserStatus`,
//    `RetrieveUserQuotaSummary`, `GetCommandModelConfigs`).
// 2. Read-only OAuth credentials when no local language server answers and
//    Antigravity is installed: Linux Secret Service (`secret-tool lookup
//    service gemini username antigravity`, matching go-keyring, then `account
//    antigravity`) and local `antigravity-oauth-token` / `oauth_creds.json`
//    under `antigravityHome` / `$ANTIGRAVITY_HOME` / `~/.gemini/antigravity*`
//    (the later expiry wins). Queries `https://daily-cloudcode-pa.googleapis.com`
//    with `User-Agent: antigravity/acp/2.0.0`. Tokens are read-only and never
//    refreshed, cached, logged or printed.
// 3. Last resort when the saved sign-in is lapsed but renewable ("Limits
//    paused"): runs `agy -p /usage --output-format json --print-timeout 20s`
//    in an empty temp directory at most once every 10 minutes (tracked by a
//    non-secret memo file in the cache directory), then re-reads the sign-in
//    in case `agy` renewed it. Never starts `agy` for a missing or refused
//    sign-in, and never runs `antigravity` (which can open the IDE).

const { execFileSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const https = require('https')
const os = require('os')
const path = require('path')

const CLOUD_CODE_BASE = 'https://daily-cloudcode-pa.googleapis.com'
const LOAD_CODE_ASSIST_ENDPOINT = CLOUD_CODE_BASE + '/v1internal:loadCodeAssist'
const QUOTA_SUMMARY_ENDPOINT = CLOUD_CODE_BASE + '/v1internal:retrieveUserQuotaSummary'
const FETCH_MODELS_ENDPOINT = CLOUD_CODE_BASE + '/v1internal:fetchAvailableModels'
const RETRIEVE_QUOTA_ENDPOINT = CLOUD_CODE_BASE + '/v1internal:retrieveUserQuota'

const LOCAL_USER_STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus'
const LOCAL_QUOTA_SUMMARY_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary'
const LOCAL_COMMAND_MODELS_PATH = '/exa.language_server_pb.LanguageServerService/GetCommandModelConfigs'

const LOCAL_METADATA_BODY = JSON.stringify({
  metadata: { ideName: 'antigravity', extensionName: 'antigravity', ideVersion: 'unknown', locale: 'en' }
})
const LOAD_CODE_ASSIST_BODY = JSON.stringify({
  metadata: { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' }
})

const ACP_USER_AGENT = 'antigravity/acp/2.0.0'
const PAUSED_STATUS = 'Limits paused'
const AUTH_HELP = 'Open Antigravity, or run `antigravity` to sign in.'
const PAUSED_HELP = "Antigravity's access token has lapsed. Open Antigravity or run `antigravity` to refresh it."
const EXPIRED_HELP = "Antigravity's saved sign-in expired. Open Antigravity or run `antigravity` to sign in again."
const REFUSED_HELP = "Google refused Antigravity's sign-in. Open Antigravity or run `antigravity` to sign in again."
const NOT_RUNNING_ERROR = 'Antigravity language server is not running'
const NOT_RUNNING_HELP = 'Open Antigravity (or start `antigravity`) to read live usage.'

const CREDENTIAL_FILES = ['antigravity-oauth-token', 'oauth_creds.json']
const MAX_CRED_FILE = 256 * 1024
const SECRET_TOOL_TIMEOUT_MS = 3000
const LOOPBACK_TIMEOUT_MS = 3000
const MAX_BODY = 1024 * 1024
const CLI_TIMEOUT_MS = 30000
const CLI_INTERVAL_MS = 10 * 60 * 1000

const KNOWN_PLANS = {
  'free-tier': 'Free',
  'standard-tier': 'Standard',
  'legacy-tier': 'Legacy',
  'g1-plus-tier': 'Google AI Plus',
  'g1-pro-tier': 'Google AI Pro',
  'g1-ultra-tier': 'Google AI Ultra',
  'teams_tier_free': 'Free',
  'teams_tier_pro': 'Pro',
  'teams_tier_teams': 'Teams',
  'teams_tier_enterprise': 'Enterprise'
}

function number(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

function text(value, max) {
  if (typeof value !== 'string') return ''
  return value.slice(0, max || 200)
}

function plain(value, max) {
  return text(value, max).replace(/</g, '\u2039').replace(/>/g, '\u203a')
}

function dateMs(value) {
  if (value === null || value === undefined || value === '') return 0
  const n = Number(value)
  if (Number.isFinite(n) && n > 0) return n <= 1e12 ? Math.round(n * 1000) : Math.round(n)
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function nonEmptyString(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed
}

function expandPath(value) {
  const raw = String(value || '').trim()
  const home = process.env.HOME || ''
  if (raw === '~') return home
  if (raw.indexOf('~/') === 0 && home) return path.join(home, raw.slice(2))
  return raw
}

function whichBinary(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const candidate = path.join(dir, name)
    try {
      const stat = fs.statSync(candidate)
      if (!stat.isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch (e) {}
  }
  return ''
}

// --------------------------------------------------------------- credentials

function unwrapKeychainEncoding(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''), 'utf8')
  const trimmed = buf.toString('utf8').trim()
  const prefix = 'go-keyring-base64:'
  if (trimmed.indexOf(prefix) === 0) {
    const b64 = trimmed.slice(prefix.length).replace(/[^A-Za-z0-9+/=]/g, '')
    const decoded = Buffer.from(b64, 'base64')
    if (decoded.length > 0) return decoded
  }
  if (trimmed.length >= 4 && trimmed.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(trimmed)) {
    const bytes = Buffer.from(trimmed, 'hex')
    if (bytes.length > 0) return unwrapKeychainEncoding(bytes)
  }
  return buf
}

function parseCredentials(raw, source) {
  if (!raw || (Buffer.isBuffer(raw) ? raw.length === 0 : String(raw).trim() === '')) return null
  const decoded = unwrapKeychainEncoding(raw)
  const str = decoded.toString('utf8').trim()
  if (!str) return null
  try {
    const root = JSON.parse(str)
    if (root && typeof root === 'object' && !Array.isArray(root)) {
      const box = (root.oauth_creds && typeof root.oauth_creds === 'object' ? root.oauth_creds : null)
        || (root.credentials && typeof root.credentials === 'object' ? root.credentials : null)
        || (root.token && typeof root.token === 'object' ? root.token : null)
        || root
      const token = nonEmptyString(box.access_token) || nonEmptyString(box.accessToken) || nonEmptyString(box.token)
      const refresh = nonEmptyString(box.refresh_token) || nonEmptyString(box.refreshToken)
      if (!token && !refresh) return null
      const expiresAt = dateMs(box.expiry_date) || dateMs(box.expiresAt) || dateMs(box.expires_at) || dateMs(box.expiry) || 0
      return {
        accessToken: token,
        expiresAt: expiresAt,
        hasRefreshToken: refresh !== '',
        source: source || ''
      }
    }
  } catch (e) {}

  if (str.indexOf('ya29.') === 0 && !/\s/.test(str) && str.length <= 4096) {
    return { accessToken: str, expiresAt: 0, hasRefreshToken: false, source: source || '' }
  }
  return null
}

function newestCredentials(a, b) {
  if (!a) return b
  if (!b) return a
  if ((a.accessToken === '') !== (b.accessToken === '')) return a.accessToken === '' ? b : a
  return b.expiresAt > a.expiresAt ? b : a
}

function homeDirectories(explicitHome) {
  const explicit = nonEmptyString(explicitHome)
  if (explicit) return [expandPath(explicit)]
  const env = nonEmptyString(process.env.ANTIGRAVITY_HOME)
  if (env) return [expandPath(env)]
  const home = process.env.HOME || ''
  if (!home) return []
  return [
    path.join(home, '.gemini/antigravity-cli'),
    path.join(home, '.gemini/antigravity')
  ]
}

function isInstalled(explicitHome) {
  const explicit = nonEmptyString(explicitHome) || nonEmptyString(process.env.ANTIGRAVITY_HOME)
  const dirs = homeDirectories(explicitHome)
  for (const dir of dirs) {
    if (dir && fs.existsSync(dir)) return true
  }
  // When an explicit Antigravity home was configured, honour it directly so
  // offline tests and custom setups stay isolated from system installs.
  if (explicit) return false
  if (fs.existsSync('/opt/Antigravity/antigravity')) return true
  if (whichBinary('agy') || whichBinary('antigravity')) return true
  return false
}

function readSecretServiceCredentials() {
  // go-keyring on Linux stores `service` + `username`; check `account` as a fallback.
  const queries = [
    ['lookup', 'service', 'gemini', 'username', 'antigravity'],
    ['lookup', 'service', 'gemini', 'account', 'antigravity']
  ]
  for (const args of queries) {
    let out = ''
    try {
      out = execFileSync('secret-tool', args, {
        encoding: 'utf8',
        timeout: SECRET_TOOL_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    } catch (e) {
      if (e && e.code === 'ENOENT') return null
      continue
    }
    const parsed = parseCredentials(out, 'secret-service')
    out = ''
    if (parsed) return parsed
  }
  return null
}

function readBoundedFile(file, maxBytes) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null
    return fs.readFileSync(file)
  } catch (e) {
    return null
  }
}

function readCredentials(explicitHome) {
  if (!isInstalled(explicitHome)) return null
  let best = readSecretServiceCredentials()
  for (const dir of homeDirectories(explicitHome)) {
    for (const name of CREDENTIAL_FILES) {
      const data = readBoundedFile(path.join(dir, name), MAX_CRED_FILE)
      const fromFile = parseCredentials(data, 'credentials-file')
      best = newestCredentials(best, fromFile)
    }
  }
  return best
}

// --------------------------------------------------- local server discovery

function tokenize(str) {
  const out = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (quote) {
      if (ch === quote) quote = ''
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur !== '') { out.push(cur); cur = '' }
    } else {
      cur += ch
    }
  }
  if (cur !== '') out.push(cur)
  return out
}

function extractFlag(cmd, names) {
  const tokens = tokenize(cmd)
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    for (const name of names) {
      if (tok === name && i + 1 < tokens.length) {
        const next = tokens[i + 1]
        if (next.indexOf('--') !== 0) return next
      } else if (tok.indexOf(name + '=') === 0) {
        return tok.slice(name.length + 1)
      }
    }
  }
  return ''
}

function parseProcessList(output) {
  const found = []
  for (const rawLine of String(output || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^(\d+)\s+(.*)$/)
    if (!match) continue
    const pid = Number(match[1])
    if (!(pid > 0)) continue
    const cmd = match[2].trim()
    const lower = cmd.toLowerCase()
    const isLanguageServer = lower.indexOf('language_server') >= 0
    const isAntigravity = lower.indexOf('antigravity') >= 0
    if (!isAntigravity || (!isLanguageServer && lower.indexOf('--csrf_token') < 0 && lower.indexOf('--csrf-token') < 0)) continue

    const csrfToken = extractFlag(cmd, ['--csrf_token', '--csrf-token'])
    const appDataDir = extractFlag(cmd, ['--app_data_dir', '--app-data-dir'])
    const hintPorts = []
    for (const flag of ['--https_server_port', '--server_port', '--extension_server_port', '--extension-server-port']) {
      const rawPort = extractFlag(cmd, [flag])
      const port = Number(rawPort)
      if (Number.isInteger(port) && port > 0 && port <= 65535 && hintPorts.indexOf(port) < 0) {
        hintPorts.push(port)
      }
    }
    found.push({ pid: pid, csrfToken: csrfToken, hintPorts: hintPorts, appDataDir: appDataDir })
  }
  return found.sort(function(a, b) {
    const aScore = (a.csrfToken ? 2 : 0) + (a.appDataDir.toLowerCase().indexOf('antigravity') >= 0 ? 1 : 0)
    const bScore = (b.csrfToken ? 2 : 0) + (b.appDataDir.toLowerCase().indexOf('antigravity') >= 0 ? 1 : 0)
    if (aScore !== bScore) return bScore - aScore
    return a.pid - b.pid
  })
}

function isLoopbackOrAnyIPv4Hex(hex) {
  // /proc/net/tcp stores IPv4 in host byte order (little-endian on x86_64/arm64):
  // 0.0.0.0 -> 00000000, 127.0.0.1 -> 0100007F (or big-endian 7F000001).
  const upper = String(hex || '').toUpperCase()
  return upper === '00000000' || upper === '0100007F' || upper === '7F000001'
}

function isLoopbackOrAnyIPv6Hex(hex) {
  const upper = String(hex || '').toUpperCase()
  if (upper.length !== 32) return false
  // :: (all zeros)
  if (upper === '00000000000000000000000000000000') return true
  // ::1 (little-endian 32-bit words on Linux /proc/net/tcp6: 00000000000000000000000001000000)
  if (upper === '00000000000000000000000001000000' || upper === '00000000000000000000000000000001') return true
  // ::ffff:127.0.0.1
  if (upper === '0000000000000000FFFF00000100007F' || upper === '00000000000000000000FFFF7F000001') return true
  return false
}

function parseProcNetTable(content, isV6) {
  const inodeToPort = new Map()
  const lines = String(content || '').split(/\r?\n/)
  for (let i = 1; i < lines.length; i++) {
    const fields = lines[i].trim().split(/\s+/)
    if (fields.length < 10) continue
    // TCP_LISTEN is 0A
    if (fields[3].toUpperCase() !== '0A') continue
    const local = fields[1].split(':')
    if (local.length !== 2) continue
    const addrHex = local[0]
    const port = parseInt(local[1], 16)
    const inode = fields[9]
    if (!(port > 0 && port <= 65535) || !inode || inode === '0') continue
    const ok = isV6 ? isLoopbackOrAnyIPv6Hex(addrHex) : isLoopbackOrAnyIPv4Hex(addrHex)
    if (ok) inodeToPort.set(inode, port)
  }
  return inodeToPort
}

function listeningPortsForPid(pid) {
  const fdDir = '/proc/' + pid + '/fd'
  let names
  try {
    names = fs.readdirSync(fdDir)
  } catch (e) {
    return []
  }
  const inodes = new Set()
  for (const name of names) {
    let target
    try {
      target = fs.readlinkSync(path.join(fdDir, name))
    } catch (e) {
      continue
    }
    const m = target.match(/^socket:\[(\d+)\]$/)
    if (m) inodes.add(m[1])
  }
  if (inodes.size === 0) return []

  const ports = new Set()
  for (const table of [{ file: '/proc/net/tcp', v6: false }, { file: '/proc/net/tcp6', v6: true }]) {
    let raw = ''
    try { raw = fs.readFileSync(table.file, 'utf8') } catch (e) { continue }
    const map = parseProcNetTable(raw, table.v6)
    for (const inode of inodes) {
      if (map.has(inode)) ports.add(map.get(inode))
    }
  }
  return Array.from(ports).sort(function(a, b) { return a - b })
}

function discoverLocalServers() {
  let output = ''
  try {
    output = execFileSync('ps', ['-ww', '-eo', 'pid=,args='], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (e) {
    return []
  }
  const candidates = parseProcessList(output)
  const servers = []
  for (const entry of candidates) {
    const seen = new Set()
    const ports = []
    for (const p of listeningPortsForPid(entry.pid).concat(entry.hintPorts)) {
      if (!seen.has(p)) { seen.add(p); ports.push(p) }
    }
    if (ports.length > 0) {
      servers.push({ pid: entry.pid, csrfToken: entry.csrfToken, ports: ports, appDataDir: entry.appDataDir })
    }
  }
  return servers
}

// Loopback-only HTTP/HTTPS POST strictly to 127.0.0.1. Accepts self-signed TLS
// certificates strictly for 127.0.0.1; no redirects, 3s timeout, 1 MB cap.
function loopbackPost(scheme, port, urlPath, headers, body) {
  return new Promise(function(resolve) {
    if ((scheme !== 'https' && scheme !== 'http') || !(port > 0 && port <= 65535) || String(urlPath || '')[0] !== '/') {
      resolve({ transport: 'invalid loopback target' })
      return
    }
    let settled = false
    let timer = null
    function done(value) {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    const payload = Buffer.from(String(body || ''), 'utf8')
    const mod = scheme === 'https' ? https : http
    const opts = {
      hostname: '127.0.0.1',
      port: port,
      path: urlPath,
      method: 'POST',
      headers: Object.assign({ 'Content-Length': payload.length }, headers || {})
    }
    if (scheme === 'https') opts.rejectUnauthorized = false
    let req
    try {
      req = mod.request(opts, function(res) {
        let size = 0
        const chunks = []
        res.on('data', function(chunk) {
          size += chunk.length
          if (size > MAX_BODY) { req.destroy(); done({ transport: 'response too large' }); return }
          chunks.push(chunk)
        })
        res.on('error', function() { done({ transport: 'read failed' }) })
        res.on('end', function() {
          let doc = null
          try { doc = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (e) {}
          done({ status: Number(res.statusCode) || 0, doc: doc })
        })
      })
    } catch (e) {
      done({ transport: 'request failed' })
      return
    }
    timer = setTimeout(function() {
      try { req.destroy() } catch (e) {}
      done({ transport: 'timed out' })
    }, LOOPBACK_TIMEOUT_MS)
    req.on('error', function() { done({ transport: 'connect failed' }) })
    req.write(payload)
    req.end()
  })
}

async function probeLocalServers(servers, postFn) {
  const post = postFn || loopbackPost
  for (const server of servers) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Connect-Protocol-Version': '1'
    }
    if (server.csrfToken) headers['X-Codeium-Csrf-Token'] = server.csrfToken
    for (const port of server.ports) {
      for (const scheme of ['https', 'http']) {
        const statusResp = await post(scheme, port, LOCAL_USER_STATUS_PATH, headers, LOCAL_METADATA_BODY)
        if (!statusResp || statusResp.transport || !(statusResp.status >= 200 && statusResp.status < 300) || !statusResp.doc) {
          continue
        }
        const tier = tierFromUserStatus(statusResp.doc)
        let limits = []
        const summaryResp = await post(scheme, port, LOCAL_QUOTA_SUMMARY_PATH, headers, LOCAL_METADATA_BODY)
        if (summaryResp && !summaryResp.transport && summaryResp.status >= 200 && summaryResp.status < 300 && summaryResp.doc) {
          limits = limitsFromQuotaSummary(summaryResp.doc)
        }
        if (limits.length === 0) limits = limitsFromUserStatus(statusResp.doc)
        if (limits.length === 0) {
          const cmdResp = await post(scheme, port, LOCAL_COMMAND_MODELS_PATH, headers, LOCAL_METADATA_BODY)
          if (cmdResp && !cmdResp.transport && cmdResp.status >= 200 && cmdResp.status < 300 && cmdResp.doc) {
            limits = limitsFromModelConfigs(cmdResp.doc)
          }
        }
        if (limits.length > 0 || tier !== '') {
          return {
            id: 'antigravity',
            name: 'Antigravity',
            available: true,
            tier: tier,
            status: '',
            hint: '',
            error: '',
            source: 'antigravity-local',
            limits: limits,
            activity: { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 },
            money: null,
            budgets: []
          }
        }
      }
    }
  }
  return null
}

// --------------------------------------------------------------- plan labels

function planLabel(raw) {
  const trimmed = nonEmptyString(raw)
  if (!trimmed) return ''
  const mapped = KNOWN_PLANS[trimmed.toLowerCase()]
  if (mapped) return mapped
  if (trimmed.indexOf('TEAMS_TIER_') === 0) {
    const suffix = trimmed.slice('TEAMS_TIER_'.length).toLowerCase().replace(/_/g, ' ')
    return plain(suffix.charAt(0).toUpperCase() + suffix.slice(1), 60)
  }
  return plain(trimmed, 60)
}

function tierFromUserStatus(payload) {
  if (!payload || typeof payload !== 'object') return ''
  const userStatus = payload.userStatus && typeof payload.userStatus === 'object' ? payload.userStatus : payload
  if (userStatus.userTier && typeof userStatus.userTier === 'object') {
    for (const key of ['name', 'displayName', 'id']) {
      const raw = text(userStatus.userTier[key], 80)
      if (raw) return planLabel(raw)
    }
  }
  if (userStatus.planStatus && userStatus.planStatus.planInfo && typeof userStatus.planStatus.planInfo === 'object') {
    const info = userStatus.planStatus.planInfo
    for (const key of ['planDisplayName', 'planName', 'teamsTier']) {
      const raw = text(info[key], 80)
      if (raw) return planLabel(raw)
    }
  }
  return ''
}

function tierFromLoadCodeAssist(payload) {
  if (!payload || typeof payload !== 'object') return ''
  for (const tierKey of ['paidTier', 'currentTier']) {
    const tier = payload[tierKey]
    if (tier && typeof tier === 'object') {
      for (const field of ['name', 'displayName', 'id']) {
        const raw = text(tier[field], 80)
        if (raw) return planLabel(raw)
      }
    }
  }
  return ''
}

function projectFromLoadCodeAssist(payload) {
  if (!payload || typeof payload !== 'object') return ''
  if (typeof payload.cloudaicompanionProject === 'string') return text(payload.cloudaicompanionProject, 120)
  if (payload.cloudaicompanionProject && typeof payload.cloudaicompanionProject === 'object') {
    return text(payload.cloudaicompanionProject.id || payload.cloudaicompanionProject.name, 120)
  }
  return ''
}

// ------------------------------------------------------------- quota parsing

function slug(name) {
  let out = ''
  let dash = false
  const lower = String(name || '').toLowerCase()
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i]
    if (/^[a-z0-9]$/.test(ch)) { out += ch; dash = false }
    else if (!dash && out !== '') { out += '-'; dash = true }
  }
  while (out.endsWith('-')) out = out.slice(0, -1)
  return (out || 'quota').slice(0, 40)
}

function usedPercent(quota) {
  if (!quota || typeof quota !== 'object') return null
  // A disabled bucket cannot be used at all: nothing remains, whatever its fraction says.
  if (quota.disabled === true) return { percent: 100, limited: true }
  const exhausted = quota.isExhausted === true
  const remaining = number(quota.remainingFraction)
  if (remaining !== null && remaining >= 0) {
    const clamped = clamp(remaining, 0, 1)
    const used = clamp((1 - clamped) * 100, 0, 100)
    return { percent: used, limited: exhausted || clamped <= 0 }
  }
  const usedFrac = number(quota.usedFraction)
  if (usedFrac !== null && usedFrac >= 0) {
    const clamped = clamp(usedFrac, 0, 1)
    return { percent: clamped * 100, limited: exhausted || clamped >= 1 }
  }
  const pct = number(quota.usedPercent !== undefined ? quota.usedPercent : quota.percent)
  if (pct !== null && pct >= 0) {
    const clamped = clamp(pct, 0, 100)
    return { percent: clamped, limited: exhausted || clamped >= 100 }
  }
  if (exhausted) return { percent: 100, limited: true }
  if (dateMs(quota.resetTime) > 0 && quota.remainingFraction === undefined) {
    return { percent: 100, limited: true }
  }
  return null
}

function classifyGroup(id, displayName) {
  const probe = (String(id || '') + ' ' + String(displayName || '')).toLowerCase()
  if (probe.indexOf('gemini') >= 0) {
    if (probe.indexOf('flash') >= 0 || probe.indexOf('hydrogen') >= 0) {
      return { key: 'gemini-flash', label: 'Gemini Flash', shortPrefix: 'flash', rank: 1 }
    }
    if (probe.indexOf('pro') >= 0 || probe.indexOf('neon') >= 0 || probe.indexOf('carbon') >= 0) {
      return { key: 'gemini-pro', label: 'Gemini Pro', shortPrefix: 'pro', rank: 0 }
    }
    return { key: 'gemini', label: 'Gemini', shortPrefix: 'gem', rank: 0 }
  }
  if (probe.indexOf('3p') >= 0 || probe.indexOf('claude') >= 0 || probe.indexOf('gpt') >= 0 || probe.indexOf('third') >= 0) {
    return { key: 'claude-gpt', label: 'Claude & GPT', shortPrefix: '3p', rank: 2 }
  }
  const clean = plain(displayName || id, 50)
  const k = slug(clean)
  return { key: k, label: clean || 'Quota', shortPrefix: k.slice(0, 8), rank: 3 }
}

function classifyWindow(window, displayName, id) {
  const probe = (String(window || '') + ' ' + String(displayName || '') + ' ' + String(id || '')).toLowerCase()
  if (probe.indexOf('5h') >= 0 || probe.indexOf('5-hour') >= 0 || probe.indexOf('five_hour') >= 0 || probe.indexOf('session') >= 0) {
    return { key: 'session', label: '(5-hour)', short: '5h', rank: 0 }
  }
  if (probe.indexOf('7d') >= 0 || probe.indexOf('week') >= 0 || probe.indexOf('7-day') >= 0) {
    return { key: 'weekly', label: 'Weekly', short: '7d', rank: 1 }
  }
  if (probe.indexOf('day') >= 0 || probe.indexOf('daily') >= 0 || probe.indexOf('24h') >= 0 || probe.indexOf('1d') >= 0) {
    return { key: 'daily', label: 'Daily', short: '1d', rank: 2 }
  }
  if (probe.indexOf('month') >= 0 || probe.indexOf('1m') >= 0) {
    return { key: 'monthly', label: 'Monthly', short: '1m', rank: 3 }
  }
  const clean = plain(displayName || window, 32)
  const s = slug(clean)
  return { key: s, label: clean, short: s.slice(0, 6), rank: 4 }
}

function makeLimit(key, label, short, percent, resetsAt, limited) {
  const cleanLabel = plain(label, 80)
  return {
    key: plain(key, 24),
    label: cleanLabel,
    short: plain(short, 14),
    detail: cleanLabel,
    percent: clamp(percent, 0, 100),
    resetsAt: resetsAt || 0,
    stale: false,
    limited: limited === true
  }
}

function parseGroups(groups) {
  const dictGroups = groups.filter(function(g) { return g && typeof g === 'object' && !Array.isArray(g) })
  const hasGeminiGroup = dictGroups.some(function(group) {
    const groupID = text(group.modelGroup !== undefined ? group.modelGroup : group.id, 60)
    const groupName = text(group.displayName !== undefined ? group.displayName : group.label, 80)
    return classifyGroup(groupID, groupName).key.indexOf('gemini') === 0
  })

  const ranked = []
  const keys = new Set()

  for (const group of dictGroups) {
    const groupID = text(group.modelGroup !== undefined ? group.modelGroup : group.id, 60)
    const groupName = text(group.displayName !== undefined ? group.displayName : group.label, 80)
    const meta = classifyGroup(groupID, groupName)
    const isPrimary = meta.key === 'gemini'
    if (!Array.isArray(group.buckets)) continue
    for (const bucket of group.buckets) {
      if (!bucket || typeof bucket !== 'object') continue
      const parsed = usedPercent(bucket)
      if (!parsed) continue
      const resetsAt = dateMs(bucket.resetTime)
      if (hasGeminiGroup && meta.key === 'claude-gpt' && parsed.percent === 0 && !parsed.limited && resetsAt === 0) {
        continue
      }
      const bWin = text(bucket.window !== undefined ? bucket.window : bucket.windowType, 40)
      const bName = text(bucket.displayName !== undefined ? bucket.displayName : bucket.label, 60)
      const bID = text(bucket.bucketId !== undefined ? bucket.bucketId : bucket.id, 60)
      const win = classifyWindow(bWin, bName, bID)

      let key, label, short
      if (isPrimary) {
        key = win.key
        if (win.key === 'session') label = 'Session (5-hour)'
        else if (win.key === 'weekly') label = 'Weekly (7-day)'
        else label = win.label ? meta.label + ' ' + win.label : meta.label
        short = win.short
      } else {
        key = meta.key + '-' + win.key
        label = win.label ? meta.label + ' ' + win.label : meta.label
        short = dictGroups.length === 1 ? win.short : meta.shortPrefix + ' ' + win.short
      }
      if (keys.has(key)) continue
      keys.add(key)
      ranked.push({
        rank: meta.rank,
        subRank: win.rank,
        index: ranked.length,
        limit: makeLimit(key, label, short, parsed.percent, resetsAt, parsed.limited)
      })
    }
  }

  return ranked
    .sort(function(a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank
      if (a.subRank !== b.subRank) return a.subRank - b.subRank
      return a.index - b.index
    })
    .map(function(entry) { return entry.limit })
}

function groupModels(models) {
  const pools = new Map()
  let nextIndex = 0
  for (const m of models) {
    const probe = (String(m.name || '') + ' ' + String(m.modelID || '')).toLowerCase()
    if (probe.indexOf('imagen') >= 0 || probe.indexOf('autocomplete') >= 0 || probe.indexOf('tab_') >= 0) continue
    let key, label, short, rank
    if (probe.indexOf('flash') >= 0 || probe.indexOf('hydrogen') >= 0) {
      key = 'gemini-flash'; label = 'Gemini Flash'; short = 'flash'; rank = 1
    } else if (probe.indexOf('gemini') >= 0 || probe.indexOf('neon') >= 0 || probe.indexOf('carbon') >= 0) {
      key = 'gemini-pro'; label = 'Gemini Pro'; short = 'pro'; rank = 0
    } else if (probe.indexOf('claude') >= 0 || probe.indexOf('sonnet') >= 0 || probe.indexOf('opus') >= 0
      || probe.indexOf('haiku') >= 0 || probe.indexOf('gpt') >= 0 || probe.indexOf('oss') >= 0) {
      key = 'claude-gpt'; label = 'Claude & GPT'; short = '3p'; rank = 2
    } else {
      const clean = plain(m.name, 60)
      key = slug(clean)
      label = clean
      short = key.slice(0, 10)
      rank = 3
    }
    const existing = pools.get(key)
    if (existing) {
      const moreUsed = m.percent > existing.percent
      const sameEarlier = m.percent === existing.percent && m.resetsAt > 0
        && (existing.resetsAt === 0 || m.resetsAt < existing.resetsAt)
      if (moreUsed || sameEarlier || (m.limited && !existing.limited)) {
        existing.percent = Math.max(existing.percent, m.percent)
        if (m.resetsAt > 0) existing.resetsAt = m.resetsAt
        existing.limited = existing.limited || m.limited
      }
    } else {
      pools.set(key, {
        rank: rank, key: key, label: label, short: short,
        percent: m.percent, resetsAt: m.resetsAt, limited: m.limited, index: nextIndex++
      })
    }
  }
  return Array.from(pools.values())
    .sort(function(a, b) { return a.rank !== b.rank ? a.rank - b.rank : a.index - b.index })
    .map(function(p) { return makeLimit(p.key, p.label, p.short, p.percent, p.resetsAt, p.limited) })
}

function parseFlatBuckets(buckets) {
  const entries = []
  for (const bucket of buckets) {
    if (!bucket || typeof bucket !== 'object') continue
    const parsed = usedPercent(bucket)
    if (!parsed) continue
    const modelID = text(bucket.modelId !== undefined ? bucket.modelId : bucket.id, 80)
    const name = text(bucket.displayName !== undefined ? bucket.displayName : bucket.label, 80)
    const resolved = name || modelID
    if (!resolved) continue
    entries.push({ name: resolved, modelID: modelID, percent: parsed.percent, resetsAt: dateMs(bucket.resetTime), limited: parsed.limited })
  }
  return groupModels(entries)
}

function limitsFromQuotaSummary(payload) {
  if (!payload || typeof payload !== 'object') return []
  const root = (payload.response && typeof payload.response === 'object' ? payload.response : null)
    || (payload.quotaSummary && typeof payload.quotaSummary === 'object' ? payload.quotaSummary : null)
    || payload
  if (Array.isArray(root.groups) && root.groups.length > 0) return parseGroups(root.groups)
  if (Array.isArray(root.buckets) && root.buckets.length > 0) return parseFlatBuckets(root.buckets)
  return []
}

function limitsFromModelConfigs(payload) {
  if (!payload || typeof payload !== 'object') return []
  const configs = (payload.cascadeModelConfigData && Array.isArray(payload.cascadeModelConfigData.clientModelConfigs))
    ? payload.cascadeModelConfigData.clientModelConfigs
    : (Array.isArray(payload.clientModelConfigs) ? payload.clientModelConfigs : [])
  const entries = []
  for (const obj of configs) {
    if (!obj || typeof obj !== 'object' || !obj.quotaInfo || typeof obj.quotaInfo !== 'object') continue
    const parsed = usedPercent(obj.quotaInfo)
    if (!parsed) continue
    const modelAlias = obj.modelOrAlias && typeof obj.modelOrAlias.model === 'string' ? obj.modelOrAlias.model : ''
    const label = nonEmptyString(obj.label) || nonEmptyString(obj.displayName) || modelAlias
    if (!label) continue
    entries.push({ name: label, modelID: modelAlias, percent: parsed.percent, resetsAt: dateMs(obj.quotaInfo.resetTime), limited: parsed.limited })
  }
  return groupModels(entries)
}

function limitsFromUserStatus(payload) {
  if (!payload || typeof payload !== 'object') return []
  const userStatus = payload.userStatus && typeof payload.userStatus === 'object' ? payload.userStatus : payload
  const summary = limitsFromQuotaSummary(userStatus)
  if (summary.length > 0) return summary
  return limitsFromModelConfigs(userStatus)
}

function limitsFromFetchAvailableModels(payload) {
  if (!payload || typeof payload !== 'object') return []
  const entries = []
  if (Array.isArray(payload.models)) {
    for (const obj of payload.models) {
      if (!obj || typeof obj !== 'object' || !obj.quotaInfo || typeof obj.quotaInfo !== 'object') continue
      const parsed = usedPercent(obj.quotaInfo)
      if (!parsed) continue
      const id = text(obj.id || obj.modelId, 80)
      const name = nonEmptyString(obj.displayName) || nonEmptyString(obj.label) || id
      if (!name) continue
      entries.push({ name: name, modelID: id, percent: parsed.percent, resetsAt: dateMs(obj.quotaInfo.resetTime), limited: parsed.limited })
    }
  } else if (payload.models && typeof payload.models === 'object') {
    for (const key of Object.keys(payload.models).sort()) {
      const obj = payload.models[key]
      if (!obj || typeof obj !== 'object' || !obj.quotaInfo || typeof obj.quotaInfo !== 'object') continue
      const parsed = usedPercent(obj.quotaInfo)
      if (!parsed) continue
      const name = nonEmptyString(obj.displayName) || nonEmptyString(obj.label) || key
      entries.push({ name: name, modelID: key, percent: parsed.percent, resetsAt: dateMs(obj.quotaInfo.resetTime), limited: parsed.limited })
    }
  }
  return groupModels(entries)
}

// ------------------------------------------------------ agy CLI fallback

function limitsFromCLIUsage(raw) {
  let root
  try {
    root = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch (e) {
    return null
  }
  if (!root || typeof root !== 'object') return null
  const command = root.command
  if (!command || typeof command !== 'object' || command.name !== 'usage') return null
  const groups = command.data && Array.isArray(command.data.groups) ? command.data.groups : null
  if (!groups) return null
  const renamed = groups
    .filter(function(g) { return g && typeof g === 'object' })
    .map(function(group) {
      const buckets = (Array.isArray(group.buckets) ? group.buckets : [])
        .filter(function(b) { return b && typeof b === 'object' })
        .map(function(b) {
          const out = {}
          if (b.id !== undefined) out.bucketId = b.id
          if (b.name !== undefined) out.displayName = b.name
          if (b.window !== undefined) out.window = b.window
          if (b.remaining_fraction !== undefined) out.remainingFraction = b.remaining_fraction
          else if (b.remainingFraction !== undefined) out.remainingFraction = b.remainingFraction
          if (b.reset_time !== undefined) out.resetTime = b.reset_time
          else if (b.resetTime !== undefined) out.resetTime = b.resetTime
          if (b.disabled !== undefined) out.disabled = b.disabled
          return out
        })
      return { displayName: group.name !== undefined ? group.name : (group.displayName || ''), buckets: buckets }
    })
  const limits = limitsFromQuotaSummary({ groups: renamed })
  return limits.length > 0 ? limits : null
}

function cliMemoPath() {
  const xdg = nonEmptyString(process.env.XDG_CACHE_HOME)
  const base = xdg || (process.env.HOME ? path.join(process.env.HOME, '.cache') : '')
  return base ? path.join(base, 'agent-meters', 'antigravity-cli.json') : ''
}

function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : -1
}

// The memo is only a timer, but it must not be redirectable: accept a regular
// file this user owns that group/world cannot write, never a symlink.
function isOwnRegularFile(stat) {
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return false
  if ((stat.mode & 0o022) !== 0) return false
  const uid = currentUid()
  return uid < 0 || stat.uid === uid
}

function readCliMemo() {
  const file = cliMemoPath()
  if (!file) return null
  let fd = -1
  try {
    if (!isOwnRegularFile(fs.lstatSync(file))) return null
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
    fd = fs.openSync(file, flags)
    const stat = fs.fstatSync(fd)
    if (!isOwnRegularFile(stat) || stat.size <= 0 || stat.size > 65536) return null
    const doc = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (!doc || typeof doc !== 'object') return null
    const ranAt = number(doc.ranAt)
    if (ranAt === null) return null
    return { ranAt: ranAt, limits: Array.isArray(doc.limits) ? doc.limits : [] }
  } catch (e) {
    return null
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd) } catch (e) {}
    }
  }
}

function writeCliMemo(ranAt, limits) {
  const file = cliMemoPath()
  if (!file) return false
  const dir = path.dirname(file)
  let temp = ''
  let fd = -1
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Only the leaf cache directory is checked: XDG_CACHE_HOME itself is often a
    // symlink to another disk, which is a supported layout.
    if (!fs.lstatSync(dir).isDirectory()) return false
    let existing = null
    try {
      existing = fs.lstatSync(file)
    } catch (e) {
      if (!e || e.code !== 'ENOENT') return false
    }
    if (existing && !isOwnRegularFile(existing)) return false
    const payload = JSON.stringify({ ranAt: ranAt, limits: limits || [] }) + '\n'
    for (let attempt = 0; attempt < 3 && !temp; attempt++) {
      const candidate = path.join(dir, '.antigravity-cli-' + process.pid + '-'
        + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + '.tmp')
      try {
        fd = fs.openSync(candidate, 'wx', 0o600)
        temp = candidate
      } catch (e) {
        if (!e || e.code !== 'EEXIST') return false
      }
    }
    if (!temp || fd < 0) return false
    fs.writeFileSync(fd, payload)
    fs.closeSync(fd)
    fd = -1
    fs.renameSync(temp, file)
    temp = ''
    return true
  } catch (e) {
    return false
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd) } catch (e) {}
    }
    if (temp) {
      try { fs.rmSync(temp, { force: true }) } catch (e) {}
    }
  }
}

// `agy` runs in a brand-new private directory: a predictable path in the temp
// directory could be pre-created as a symlink or an attacker-owned directory and
// would then choose (or observe) the working directory of the CLI run.
function createPrivateTempDir() {
  let dir = ''
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-meters-agy-'))
    fs.chmodSync(dir, 0o700)
    const stat = fs.lstatSync(dir)
    const uid = currentUid()
    if (!stat.isDirectory() || stat.isSymbolicLink()
      || (stat.mode & 0o777) !== 0o700 || (uid >= 0 && stat.uid !== uid)) {
      throw new Error('unusable private directory')
    }
    return dir
  } catch (e) {
    if (dir) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e2) {}
    }
    return ''
  }
}

function defaultUsageRunner() {
  const agy = whichBinary('agy')
  if (!agy) return null
  const dir = createPrivateTempDir()
  if (!dir) return null
  try {
    return execFileSync(agy, ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch (e) {
    return null
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) {}
  }
}

function usageFromCLI(tier, now, runner) {
  const memo = readCliMemo()
  if (memo && memo.ranAt <= now && now - memo.ranAt < CLI_INTERVAL_MS) {
    if (memo.limits.length === 0) return { ran: false, provider: null }
    return {
      ran: false,
      provider: {
        id: 'antigravity',
        name: 'Antigravity',
        available: true,
        tier: tier || '',
        status: '',
        hint: '',
        error: '',
        source: 'antigravity-cli',
        limits: memo.limits,
        activity: { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 },
        money: null,
        budgets: []
      }
    }
  }
  const output = (runner || defaultUsageRunner)()
  const limits = output ? limitsFromCLIUsage(output) : null
  writeCliMemo(now, limits || [])
  if (!limits || limits.length === 0) return { ran: true, provider: null }
  return {
    ran: true,
    provider: {
      id: 'antigravity',
      name: 'Antigravity',
      available: true,
      tier: tier || '',
      status: '',
      hint: '',
      error: '',
      source: 'antigravity-cli',
      limits: limits,
      activity: { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 },
      money: null,
      budgets: []
    }
  }
}

// ------------------------------------------------------ Cloud Code fallback

function rateLimited(provider, response) {
  provider.error = 'rate limited'
  const retryAfter = response && response.headers ? number(response.headers['retry-after']) : null
  const retry = retryAfter !== null ? ' (retry after ' + Math.round(retryAfter) + 's)' : ''
  provider.hint = "Antigravity's usage endpoint is rate limiting checks right now" + retry + '.'
  return provider
}

async function probeCloud(provider, creds, httpsRequest, now) {
  if (!creds.accessToken) {
    provider.status = 'Waiting for auth'
    provider.hint = AUTH_HELP
    return provider
  }
  if (creds.expiresAt > 0 && creds.expiresAt <= now) {
    // Never refresh: only Antigravity mints a new token.
    if (creds.hasRefreshToken) {
      provider.status = PAUSED_STATUS
      provider.hint = PAUSED_HELP
    } else {
      provider.status = 'Sign-in expired'
      provider.hint = EXPIRED_HELP
    }
    return provider
  }

  const headers = {
    Authorization: 'Bearer ' + creds.accessToken,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': ACP_USER_AGENT
  }

  let projectID = ''
  const loadResp = await httpsRequest('POST', LOAD_CODE_ASSIST_ENDPOINT, headers, LOAD_CODE_ASSIST_BODY, null, creds.accessToken)
  if (loadResp.transport) {
    provider.error = "Couldn't reach Google's Antigravity endpoint"
    provider.hint = 'Retrying shortly.'
    return provider
  }
  if (loadResp.status === 401 || loadResp.status === 403) {
    provider.status = 'Sign-in expired'
    provider.hint = REFUSED_HELP
    return provider
  }
  if (loadResp.status === 429) return rateLimited(provider, loadResp)
  if (loadResp.status >= 200 && loadResp.status < 300 && loadResp.doc) {
    provider.tier = tierFromLoadCodeAssist(loadResp.doc)
    projectID = projectFromLoadCodeAssist(loadResp.doc)
  }

  const projectBody = projectID ? JSON.stringify({ project: projectID }) : '{}'
  const endpoints = [
    { url: QUOTA_SUMMARY_ENDPOINT, parse: limitsFromQuotaSummary },
    { url: FETCH_MODELS_ENDPOINT, parse: limitsFromFetchAvailableModels },
    { url: RETRIEVE_QUOTA_ENDPOINT, parse: limitsFromQuotaSummary }
  ]
  let lastError = ''
  for (const ep of endpoints) {
    const resp = await httpsRequest('POST', ep.url, headers, projectBody, null, creds.accessToken)
    if (resp.transport) {
      lastError = "Couldn't reach Google's Antigravity endpoint"
      continue
    }
    if (resp.status >= 200 && resp.status < 300) {
      if (resp.doc) {
        const limits = ep.parse(resp.doc)
        if (limits.length > 0) {
          provider.limits = limits
          return provider
        }
      }
    } else if (resp.status === 401 || resp.status === 403) {
      provider.status = 'Sign-in expired'
      provider.hint = REFUSED_HELP
      return provider
    } else if (resp.status === 429) {
      return rateLimited(provider, resp)
    } else {
      lastError = "Antigravity's usage endpoint returned status " + resp.status
    }
  }

  provider.error = lastError || 'Antigravity returned no usage limits'
  provider.status = 'Antigravity limits unavailable'
  return provider
}

async function collectAntigravity(options) {
  const opts = options || {}
  const explicitHome = opts.antigravityHome || ''
  const now = typeof opts.now === 'number' ? opts.now : Date.now()
  const httpsRequest = opts.httpsRequest
  const provider = {
    id: 'antigravity',
    name: 'Antigravity',
    available: false,
    tier: '',
    status: '',
    hint: '',
    error: '',
    source: 'antigravity-local',
    limits: [],
    activity: { period: 'today', prompts: 0, tokens: 0, totalPrompts: 0, accounts: 0 },
    money: null,
    budgets: []
  }

  // 1. Prefer the running local language server.
  const servers = opts.discoverServers ? opts.discoverServers() : discoverLocalServers()
  if (servers.length > 0) {
    const local = await probeLocalServers(servers, opts.loopbackPost)
    if (local) return local
  }

  // 2. Fallback: read-only OAuth credentials (only probes Secret Service when installed).
  const installed = opts.isInstalled ? opts.isInstalled() : isInstalled(explicitHome)
  const creds = opts.readCredentials ? opts.readCredentials() : readCredentials(explicitHome)

  if (creds) {
    provider.source = 'antigravity-oauth (' + creds.source + ')'
    await probeCloud(provider, creds, httpsRequest, now)
    provider.available = provider.limits.length > 0 || provider.tier !== ''
    if (provider.limits.length > 0) return provider

    // 3. Only a lapsed sign-in Antigravity can renew itself (never a missing or
    //    refused one, which could start a login): ask `agy`, at most every 10 min.
    if (installed && provider.status === PAUSED_STATUS) {
      const cli = usageFromCLI(provider.tier, now, opts.usageRunner)
      if (cli.provider) {
        // Running `agy` may have renewed the sign-in: re-read it so the plan and
        // direct numbers come back immediately.
        if (cli.ran) {
          const renewed = opts.readCredentials ? opts.readCredentials() : readCredentials(explicitHome)
          if (renewed && renewed.accessToken && renewed.accessToken !== creds.accessToken) {
            const again = {
              id: 'antigravity', name: 'Antigravity', available: false, tier: '', status: '', hint: '', error: '',
              source: 'antigravity-oauth (' + renewed.source + ')', limits: [],
              activity: provider.activity, money: null, budgets: []
            }
            await probeCloud(again, renewed, httpsRequest, now)
            if (again.limits.length > 0) {
              again.available = true
              return again
            }
          }
        }
        return cli.provider
      }
    }
    return provider
  }

  if (installed || servers.length > 0) {
    provider.status = 'Not running'
    provider.hint = NOT_RUNNING_HELP
    provider.error = NOT_RUNNING_ERROR
  }
  return provider
}

module.exports = {
  CLOUD_CODE_BASE: CLOUD_CODE_BASE,
  LOAD_CODE_ASSIST_ENDPOINT: LOAD_CODE_ASSIST_ENDPOINT,
  QUOTA_SUMMARY_ENDPOINT: QUOTA_SUMMARY_ENDPOINT,
  FETCH_MODELS_ENDPOINT: FETCH_MODELS_ENDPOINT,
  RETRIEVE_QUOTA_ENDPOINT: RETRIEVE_QUOTA_ENDPOINT,
  ACP_USER_AGENT: ACP_USER_AGENT,
  PAUSED_STATUS: PAUSED_STATUS,
  CLI_INTERVAL_MS: CLI_INTERVAL_MS,
  unwrapKeychainEncoding: unwrapKeychainEncoding,
  parseCredentials: parseCredentials,
  newestCredentials: newestCredentials,
  parseProcessList: parseProcessList,
  parseProcNetTable: parseProcNetTable,
  planLabel: planLabel,
  tierFromUserStatus: tierFromUserStatus,
  tierFromLoadCodeAssist: tierFromLoadCodeAssist,
  usedPercent: usedPercent,
  limitsFromQuotaSummary: limitsFromQuotaSummary,
  limitsFromUserStatus: limitsFromUserStatus,
  limitsFromModelConfigs: limitsFromModelConfigs,
  limitsFromFetchAvailableModels: limitsFromFetchAvailableModels,
  limitsFromCLIUsage: limitsFromCLIUsage,
  cliMemoPath: cliMemoPath,
  readCliMemo: readCliMemo,
  writeCliMemo: writeCliMemo,
  createPrivateTempDir: createPrivateTempDir,
  defaultUsageRunner: defaultUsageRunner,
  collectAntigravity: collectAntigravity
}
