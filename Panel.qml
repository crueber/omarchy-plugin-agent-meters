import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// One bar widget for the AI agents this machine actually uses. scripts/collect.js
// reads each provider's own source and keeps only the agents with a plan, a key
// or usage; the bar then draws their marks and limit meters side by side, and
// the panel explains every window.
Panel {
  id: root
  moduleName: "crueber.agent-meters"
  ipcTarget: "agent-meters"
  manageIpc: false

  // ------------------------------------------------------------------ theme

  readonly property color foreground: bar ? bar.foreground : Color.foreground
  readonly property color urgent: bar ? bar.urgent : Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color track: Style.selectedFillFor(foreground, Color.accent)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property bool vertical: bar ? bar.vertical : false

  // --------------------------------------------------------------- settings

  readonly property string barStyle: {
    var value = String(setting("barStyle", "bars"))
    return value === "text" || value === "icon" ? value : "bars"
  }
  readonly property int refreshIntervalSec: Model.clampInt(setting("refreshIntervalSec", 300), 60, 3600, 300)
  readonly property int warnPercent: Model.clampInt(setting("warnPercent", 70), 0, 100, 70)
  readonly property int criticalPercent: Model.clampInt(setting("criticalPercent", 90), 0, 100, 90)
  // Dynamic thresholds (1.4, on by default): every window is colored by its
  // pace, or none is.
  // The ranges are the setting ranges from the manifest; Model clamps again.
  readonly property bool dynamicThresholds: setting("dynamicThresholds", true) === true
  readonly property int paceWarnPercent: Model.clampInt(setting("paceWarnPercent", 100), 50, 400, 100)
  readonly property int paceCriticalPercent: Model.clampInt(setting("paceCriticalPercent", 150), 50, 400, 150)
  readonly property int paceIgnoreUsagePercent: Model.clampInt(setting("paceIgnoreUsagePercent", 15), 0, 60, 15)
  readonly property int paceLockTimePercent: Model.clampInt(setting("paceLockTimePercent", 15), 0, 50, 15)
  readonly property string warningColor: String(setting("warningColor", "#f67400"))
  readonly property string criticalColor: String(setting("criticalColor", ""))
  readonly property string compareColor: "#d9b45b"
  readonly property string nodeCommand: String(setting("nodeCommand", ""))
  readonly property string authFile: String(setting("authFile", ""))
  readonly property string grokHome: String(setting("grokHome", ""))
  readonly property string botHome: String(setting("botHome", ""))
  readonly property string antigravityHome: String(setting("antigravityHome", ""))
  readonly property string opencodeCommand: String(setting("opencodeCommand", ""))
  readonly property string codexCommand: String(setting("codexCommand", ""))
  readonly property string claudeCommand: String(setting("claudeCommand", ""))
  readonly property bool showActivity: setting("showActivity", true) !== false
  readonly property string rightClickCommand: String(setting("onRightClick", ""))
  // OpenRouter account-wide (management key) display: key rows in the panel
  // and the months the usage meter averages (0 = no meter, no analytics).
  readonly property int openrouterKeyRows: Model.clampInt(setting("openrouterKeyRows", 3), 0, 12, 3)
  readonly property int openrouterAverageMonths: Model.clampInt(setting("openrouterAverageMonths", 2), 0, 12, 2)
  // The pace rule is always built (locks are recorded in both modes); only the
  // display options carry it, and only in dynamic mode.
  readonly property var paceRuleValues: ({
    warn: paceWarnPercent,
    critical: paceCriticalPercent,
    ignoreUsage: paceIgnoreUsagePercent,
    lockTime: paceLockTimePercent
  })
  // The pace display options, normalized by Model (clamped rule, sanitized
  // locks); null in static mode, where warn/critical apply exactly as before.
  readonly property var paceOptions: dynamicThresholds
    ? Model.paceNormalize({ rule: paceRuleValues, now: nowMs, locks: paceLocks }, nowMs)
    : null
  readonly property var orOptions: ({
    keyRows: openrouterKeyRows,
    averageMonths: openrouterAverageMonths,
    pace: paceOptions
  })
  property var visibility: ({
    claude: setting("showClaude", true) !== false,
    grok: setting("showGrok", true) !== false,
    opencode: setting("showOpencode", true) !== false,
    openrouter: setting("showOpenrouter", true) !== false,
    codex: setting("showCodex", true) !== false,
    antigravity: setting("showAntigravity", true) !== false
  })
  // Written by the panel's reorder controls; comma-separated agent ids. Kept
  // writable so a move repaints immediately, before shell.json reloads.
  property string providerOrder: String(setting("providerOrder", ""))

  // OpenRouter management key entry. The key itself only lives in keyDraft
  // (and the password field) between typing and the helper's stdin; it is
  // never a setting, so it cannot reach shell.json or the cache. Everything
  // key-related lives on the panel's own settings view, not in the agent list.
  property bool settingsOpen: false
  // Which settings page is showing: 0 General, 1 Agents, 2 Thresholds,
  // 3 Advanced, 4 About. Reset to General whenever the view opens or closes.
  property int settingsTab: 0
  readonly property var settingsTabNames: ["General", "Agents", "Thresholds", "Advanced", "About"]
  // The agent list's scroll position, restored when Settings closes.
  property real agentsScrollY: 0
  // Settings -> Agents drag-to-reorder state.
  property string settingsDragId: ""
  property real settingsDragPointerY: 0
  property int settingsDropIndex: -1

  // Select a settings page and bring its first row into view. Tab/Backtab
  // cycle the pages while the panel has the keyboard.
  function selectTab(index) {
    root.settingsTab = Math.max(0, Math.min(root.settingsTabNames.length - 1, Number(index) || 0))
    if (panelFlick) panelFlick.contentY = 0
  }
  property bool keyEditing: false
  property string keyDraft: ""
  property string keyMessage: ""
  property bool keyRevealed: false
  property string keyPhase: ""   // "", "storing", "removing", "reading"
  readonly property bool keyBusy: keyPhase !== ""
  // The settings text field with keyboard focus, if any. While one is focused
  // the panel's key catcher stays out of the way (Space, Return and j/k/h/l
  // are ordinary typing there); the field releases focus on Enter or Esc.
  property Item settingsFocusItem: null
  onSettingsOpenChanged: {
    if (settingsOpen) {
      root.agentsScrollY = panelFlick ? panelFlick.contentY : 0
      root.selectTab(0)
    } else {
      root.cancelKeyEdit()
      // Return to where the agent list was, not to the hero.
      Qt.callLater(function() { if (panelFlick) panelFlick.contentY = root.agentsScrollY })
    }
  }
  // The management key is transient: leaving the Advanced tab clears the
  // draft and the reveal state, so it cannot reappear on returning.
  onSettingsTabChanged: {
    if (root.settingsTab !== 3) root.cancelKeyEdit()
    if (root.settingsTab !== 1) root.cancelSettingsDrag()
  }
  // The field takes keyboard focus while the editor is open; give it back to
  // the panel when the editor closes, or Esc and the close key stop working.
  onKeyEditingChanged: if (!keyEditing && opened) Qt.callLater(function() { keyCatcher.forceActiveFocus() })

  readonly property string executable: nodeCommand !== "" ? nodeCommand : "node"
  readonly property string helperPath: {
    var value = String(Qt.resolvedUrl("scripts/collect.js"))
    if (value.indexOf("file://") === 0) value = value.slice(7)
    try { value = decodeURIComponent(value) } catch (e) {}
    return value
  }
  readonly property string keyHelperPath: {
    var value = String(Qt.resolvedUrl("scripts/set-management-key.sh"))
    if (value.indexOf("file://") === 0) value = value.slice(7)
    try { value = decodeURIComponent(value) } catch (e) {}
    return value
  }

  // ------------------------------------------------------------------- data

  property var providers: []
  property var history: Model.emptyHistory()
  // Pre-lock readings per window, so the last stretch of a window keeps the
  // color it had just before. Persisted in the usage cache as `paceLocks`.
  property var paceLocks: []
  // Shell writes waiting for the current one to exit (see runOrderCommand).
  property var pendingOrderCommands: []
  property string errorText: ""
  property string lastErrorMessage: ""
  property string stderrText: ""
  // "Cleared" after the Advanced page's cache action.
  property string cacheMessage: ""
  property bool gotOutput: false
  property double lastFetchMs: 0
  property double lastAttemptMs: 0
  property double lastManualAttemptMs: 0
  property bool refreshCoolingDown: false
  property int fetchFailures: 0
  property double nowMs: Date.now()

  property bool cacheLoadAttempted: false
  property bool pollLeader: false
  property int consumedSeq: 0

  // Every detected agent in providerOrder order.
  readonly property var availableProviders: Model.orderedProviders(providers, {}, providerOrder)
  // Shown agents only (used by the bar).
  readonly property var visibleProviders: Model.shownProviders(availableProviders, visibility)
  // Main panel lists shown agents only (hidden agents leave the panel too);
  // settings view lists all detected agents so hidden ones can be re-enabled.
  readonly property var panelProviders: Model.panelProviders(visibleProviders, providers, visibility)
  readonly property var settingsProviders: Model.settingsProviders(availableProviders, providers)
  readonly property int hiddenCount: Math.max(0, availableProviders.length - visibleProviders.length)
  readonly property var openrouterProvider: Model.providerById(settingsProviders, "openrouter")
  readonly property bool keyStored: openrouterProvider !== null
    && (openrouterProvider.keySource === "secret-service" || openrouterProvider.keySource === "file")
  readonly property bool keyFromEnv: openrouterProvider !== null && openrouterProvider.keySource === "env"
  readonly property string keyStatusText: {
    if (keyPhase === "storing") return "Storing the management key…"
    if (keyPhase === "removing") return "Removing the management key…"
    if (keyPhase === "reading") return "Reading the account…"
    var text = Model.managementKeyText(openrouterProvider)
    return text !== "" ? text : "Management key: not set"
  }

  // Drag-to-reorder state. The ghost and insertion line live in the panel's
  // Flickable content, in the same coordinates as the sections.
  property string dragProviderId: ""
  property real dragPointerY: 0
  property int dropIndex: -1
  readonly property bool dragging: dragProviderId !== ""
  readonly property bool busy: fetchProc.running
  readonly property bool hasData: visibleProviders.length > 0

  readonly property string cacheHome: {
    var xdg = Quickshell.env("XDG_CACHE_HOME")
    if (xdg) return xdg
    var home = Quickshell.env("HOME")
    return home ? home + "/.cache" : "/tmp"
  }
  readonly property string cacheDir: root.cacheHome + "/agent-meters"
  readonly property string cachePath: root.cacheDir + "/usage.json"

  readonly property string heroMeta: {
    var parts = []
    if (availableProviders.length > 0) parts.push(availableProviders.length + (availableProviders.length === 1 ? " agent" : " agents"))
    if (hiddenCount > 0) parts.push(hiddenCount + " hidden")
    var updated = Model.updatedText(root.lastFetchMs, root.nowMs)
    if (updated !== "") parts.push(updated.replace(/^Updated /, ""))
    if (lastErrorMessage !== "") parts.push("read failed")
    return parts.join(" · ")
  }
  readonly property string footerText: {
    var parts = []
    var updated = Model.updatedText(root.lastFetchMs, root.nowMs)
    if (updated !== "") parts.push(updated)
    if (lastErrorMessage !== "") parts.push(lastErrorMessage)
    if (dynamicThresholds) parts.push("pace " + paceWarnPercent + "/" + paceCriticalPercent)
    parts.push("local agent records")
    return parts.join(" · ")
  }
  readonly property string tooltipText: visibleProviders.length > 0
    ? Model.tooltip(visibleProviders, history, nowMs, warnPercent, criticalPercent, orOptions)
    : (availableProviders.length > 0
      ? "All agents are hidden from the bar\nOpen Agent Meters to show one"
      : "No AI agents found")

  // The Thresholds page's three sample meters. Dynamic mode samples windows
  // halfway through their time, so each sample's pace is twice its used share.
  readonly property var previewSamples: {
    var out = []
    if (!dynamicThresholds) {
      var levels = [50, warnPercent, criticalPercent]
      for (var i = 0; i < levels.length; i++) {
        var level = levels[i]
        out.push({
          percent: level,
          state: Model.stateOf(level, warnPercent, criticalPercent),
          value: Model.percentText(level),
          paceText: ""
        })
      }
      return out
    }
    var rule = paceRuleValues
    var week = 7 * 24 * 3600000
    var now = nowMs
    var paceOpts = Model.paceNormalize({ rule: rule, now: now, locks: [] }, now)
    // Place each sample in time so its pace lands on the configured level:
    // ordinary use, then the warning pace, then the critical pace. Using half
    // the target (capped at 50%) keeps a 200–400 threshold reachable.
    function add(used, targetPace) {
      var elapsed = Math.min(0.95, Math.max(0.05, used / targetPace))
      var resetsAt = now + Math.round(week * (1 - elapsed))
      var result = Model.paceEvaluate({
        providerId: "claude",
        key: "preview",
        percent: used,
        resetsAt: resetsAt,
        windowMs: week,
        limited: false,
        capped: true,
        readAt: now,
        pace: paceOpts
      })
      var paceValue = result && result.pace !== null && result.pace !== undefined ? result.pace : null
      out.push({
        percent: used,
        state: result ? result.state : "normal",
        value: Model.percentText(used),
        paceText: paceValue === null ? "" : "pace " + Model.percentText(Math.round(paceValue), 9999)
      })
    }
    add(10, 20)
    add(Math.min(50, Math.round(rule.warn / 2)), rule.warn)
    add(Math.min(50, Math.round(rule.critical / 2)), rule.critical)
    return out
  }

  function stateColor(name) {
    if (name === "critical") return criticalColor !== "" ? criticalColor : urgent
    if (name === "warning") return warningColor !== "" ? warningColor : foreground
    if (name === "yellow") return compareColor
    return foreground
  }

  function isShown(id) {
    return !visibility || visibility[id] !== false
  }

  function showKey(id) {
    return "show" + id.charAt(0).toUpperCase() + id.slice(1)
  }

  // Serialize shell writes. `omarchy bar set` runs one Process at a time; a
  // second click while one is running would otherwise replace the command and
  // silently lose the first write.
  function runOrderCommand(command) {
    if (orderProc.running) {
      var pending = root.pendingOrderCommands.slice()
      pending.push(command)
      root.pendingOrderCommands = pending
      return
    }
    orderProc.command = command
    orderProc.running = true
  }

  function runNextOrderCommand() {
    if (root.pendingOrderCommands.length === 0) return
    var pending = root.pendingOrderCommands.slice()
    var command = pending.shift()
    root.pendingOrderCommands = pending
    orderProc.command = command
    orderProc.running = true
  }

  // Flip one agent in the bar and persist the same setting the widget's
  // schema exposes, so the switch and the settings page stay in step.
  function setShown(id, shown) {
    if (id === "") return
    var next = {}
    for (var key in visibility) next[key] = visibility[key]
    next[id] = shown
    root.visibility = next
    root.runOrderCommand(["/bin/sh", "-lc",
      "omarchy bar set " + Model.shellQuote(root.moduleName) + " " + Model.shellQuote(showKey(id))
      + (shown ? " true" : " false") + " --json"])
  }

  // Change one setting in the panel immediately, without writing shell.json.
  // A slider drag uses this on every tick and persists once it settles.
  function saveSettingLocal(name, value) {
    var next = {}
    for (var key in settings) if (key !== "id") next[key] = settings[key]
    next[name] = value
    root.settings = next
  }

  // Write the current value of one setting to shell.json. Numbers and booleans
  // are written as JSON so shell.json keeps their type; strings (paths, colors,
  // bar style) are plain values.
  function persistSetting(name) {
    var value = settings ? settings[name] : undefined
    if (value === undefined || value === null) return
    var structured = typeof value === "number" || typeof value === "boolean"
    root.runOrderCommand(["/bin/sh", "-lc",
      "omarchy bar set " + Model.shellQuote(root.moduleName) + " " + Model.shellQuote(name)
      + " " + Model.shellQuote(String(value)) + (structured ? " --json" : "")])
  }

  function saveSetting(name, value) {
    root.saveSettingLocal(name, value)
    root.persistSetting(name)
  }

  // Hex color fields: empty means the theme; anything that is not a CSS hex
  // color is refused instead of becoming an invalid QML color.
  function saveColor(name, value) {
    var next = String(value || "").trim()
    if (next !== "" && !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(next)) return false
    if (next !== String(setting(name, ""))) root.saveSetting(name, next)
    return true
  }

  function saveProviderOrder(order) {
    root.providerOrder = order.join(",")
    root.runOrderCommand(["/bin/sh", "-lc",
      "omarchy bar set " + Model.shellQuote(root.moduleName) + " providerOrder " + Model.shellQuote(root.providerOrder)])
  }

  function resetProviderOrder() {
    root.providerOrder = ""
    root.runOrderCommand(["/bin/sh", "-lc",
      "omarchy bar set " + Model.shellQuote(root.moduleName) + " providerOrder " + Model.shellQuote("")])
  }

  // Settings -> Agents drag ordering uses the same order model as the panel
  // list, over every detected agent (including hidden ones).
  function settingsIndex(id) {
    for (var i = 0; i < root.settingsProviders.length; i++) {
      if (root.settingsProviders[i].id === id) return i
    }
    return -1
  }

  function settingsDropAt(y) {
    var count = settingsAgentRepeater ? settingsAgentRepeater.count : 0
    for (var i = 0; i < count; i++) {
      var item = settingsAgentRepeater.itemAt(i)
      if (item && y < item.y + item.height / 2) return i
    }
    return count
  }

  function startSettingsDrag(id, source, mouse) {
    if (id === "" || !settingsAgentList) return
    var point = source.mapToItem(settingsAgentList, mouse.x, mouse.y)
    root.settingsDragId = id
    root.settingsDragPointerY = point.y
    root.settingsDropIndex = settingsIndex(id)
  }

  function updateSettingsDrag(source, mouse) {
    if (root.settingsDragId === "" || !settingsAgentList) return
    var point = source.mapToItem(settingsAgentList, mouse.x, mouse.y)
    root.settingsDragPointerY = point.y
    root.settingsDropIndex = settingsDropAt(point.y)
  }

  function endSettingsDrag() {
    if (root.settingsDragId === "") return
    var id = root.settingsDragId
    var ids = []
    for (var i = 0; i < root.settingsProviders.length; i++) ids.push(root.settingsProviders[i].id)
    var from = ids.indexOf(id)
    if (from >= 0 && root.settingsDropIndex >= 0) {
      var to = root.settingsDropIndex
      if (to > from) to -= 1
      root.saveProviderOrder(Model.reorderInsert(root.providerOrder, ids, id, to))
    }
    root.cancelSettingsDrag()
  }

  function cancelSettingsDrag() {
    root.settingsDragId = ""
    root.settingsDragPointerY = 0
    root.settingsDropIndex = -1
  }

  function settingsDropLineY() {
    if (!settingsAgentList || !panelColumn) return 0
    var count = settingsAgentRepeater ? settingsAgentRepeater.count : 0
    if (count === 0) return 0
    var index = root.settingsDropIndex
    var y
    if (index < 0 || index >= count) {
      var last = settingsAgentRepeater.itemAt(count - 1)
      y = last ? last.y + last.height + Style.space(3) : 0
    } else {
      var item = settingsAgentRepeater.itemAt(index)
      y = item ? item.y - Style.space(3) : 0
    }
    return settingsAgentList.mapToItem(panelColumn, 0, y).y
  }

  function openCacheFolder() {
    if (revealCacheProc.running) return
    revealCacheProc.command = ["xdg-open", root.cacheDir]
    revealCacheProc.running = true
  }

  // The saved order padded with every known agent, so agents that are hidden
  // right now keep their place when they come back.
  function fullOrder() {
    var order = Model.parseOrder(providerOrder)
    if (order.length === 0) order = Model.PROVIDER_ORDER.slice()
    for (var i = 0; i < Model.PROVIDER_ORDER.length; i++) {
      if (order.indexOf(Model.PROVIDER_ORDER[i]) < 0) order.push(Model.PROVIDER_ORDER[i])
    }
    return order
  }

  function moveProvider(id, delta) {
    var ids = []
    for (var i = 0; i < panelProviders.length; i++) ids.push(panelProviders[i].id)
    var from = ids.indexOf(id)
    if (from < 0) return
    var targetId = ids[from + delta]
    if (targetId === undefined) return
    var order = fullOrder()
    var a = order.indexOf(id)
    var b = order.indexOf(targetId)
    if (a < 0 || b < 0) return
    order[a] = targetId
    order[b] = id
    saveProviderOrder(order)
  }

  // Insert `id` at `insertIndex` in the list without the dragged agent.
  function reorderProvider(id, insertIndex) {
    var ids = []
    for (var i = 0; i < panelProviders.length; i++) ids.push(panelProviders[i].id)
    saveProviderOrder(Model.reorderInsert(providerOrder, ids, id, insertIndex))
  }

  // The sections' y is relative to their own Column, while the drag pointer
  // and the drop line live in panelColumn/panelFlick coordinates.
  function sectionTop() {
    return providerListColumn ? providerListColumn.y : 0
  }

  function dropIndexAt(y) {
    var count = sectionsRepeater ? sectionsRepeater.count : 0
    var top = root.sectionTop()
    for (var i = 0; i < count; i++) {
      var item = sectionsRepeater.itemAt(i)
      if (item && y < top + item.y + item.height / 2) return i
    }
    return count
  }

  function dropLineY() {
    var count = sectionsRepeater ? sectionsRepeater.count : 0
    if (count === 0) return 0
    var top = root.sectionTop()
    if (dropIndex >= count) {
      var last = sectionsRepeater.itemAt(count - 1)
      return last ? top + last.y + last.height + Style.space(3) : 0
    }
    var item = sectionsRepeater.itemAt(Math.max(0, dropIndex))
    return item ? top + item.y - Style.space(3) : 0
  }

  function providerName(id) {
    for (var i = 0; i < panelProviders.length; i++) {
      if (panelProviders[i].id === id) return panelProviders[i].name
    }
    return id
  }

  function startSectionDrag(id, source, mouse) {
    if (id === "") return
    var point = source.mapToItem(panelColumn, mouse.x, mouse.y)
    root.dragProviderId = id
    root.dragPointerY = point.y
    root.dropIndex = 0
    for (var i = 0; i < panelProviders.length; i++) {
      if (panelProviders[i].id === id) { root.dropIndex = i; break }
    }
  }

  function updateSectionDrag(source, mouse) {
    if (!root.dragging) return
    var point = source.mapToItem(panelColumn, mouse.x, mouse.y)
    root.dragPointerY = point.y
    root.dropIndex = dropIndexAt(point.y)
  }

  function endSectionDrag() {
    if (!root.dragging) return
    var id = root.dragProviderId
    var from = -1
    for (var i = 0; i < panelProviders.length; i++) {
      if (panelProviders[i].id === id) from = i
    }
    if (from >= 0) {
      var to = root.dropIndex
      if (to > from) to -= 1
      reorderProvider(id, to)
    }
    cancelSectionDrag()
  }

  function cancelSectionDrag() {
    root.dragProviderId = ""
    root.dragPointerY = 0
    root.dropIndex = -1
  }

  // ------------------------------------------------------------ cache & fetch

  function findProvider(list, id) {
    for (var i = 0; i < (list || []).length; i++) {
      if (list[i] && list[i].id === id) return list[i]
    }
    return null
  }

  // A failed provider read keeps its last good numbers and gains the error;
  // a paused/expired read keeps the previous limits marked stale.
  function mergeProviders(oldList, newList) {
    return Model.mergeProviders(oldList, newList)
  }

  // Remember the reading just before each window's lock point. This runs after
  // every merge even in static mode, so switching modes mid-window still has
  // the readings it needs; expired windows drop out here too.
  function syncPaceLocks() {
    var now = Date.now()
    root.paceLocks = Model.updatePaceLocks(root.paceLocks, root.providers, root.history, {
      averageMonths: root.openrouterAverageMonths,
      pace: Model.paceNormalize({ rule: root.paceRuleValues, now: now }, now)
    })
  }

  function loadCache(raw) {
    var cached = Model.parseCache(raw, Date.now())
    if (!cached) return
    // A cache written before 1.4 carries no window lengths (and no locks), so
    // pace has nothing to work with until the next read. Read once now rather
    // than leave the bar uncolored for up to five minutes.
    var needsPaceRead = root.dynamicThresholds && raw.indexOf('"windowMs"') < 0
    root.lastFetchMs = Math.max(root.lastFetchMs, cached.fetchedAt)
    root.lastAttemptMs = Math.max(root.lastAttemptMs, cached.attemptedAt)
    root.fetchFailures = Math.max(root.fetchFailures, cached.failures)
    root.paceLocks = cached.paceLocks || []
    Model.pollSeed(cached.fetchedAt, cached.attemptedAt, cached.failures)
    if (cached.providers.length > 0) {
      root.providers = cached.providers
      root.history = cached.history
      root.lastErrorMessage = cached.error
      root.errorText = cached.error
      root.nowMs = Date.now()
      root.syncPaceLocks()
      if (needsPaceRead && root.pollLeader && !fetchProc.running) root.requestFetch("auto")
    } else if (cached.error !== "") {
      root.lastErrorMessage = cached.error
      root.errorText = cached.error
    }
  }

  function writeCache() {
    if (!root.cacheLoadAttempted) return
    cacheFile.setText(Model.serializeCache(
      root.providers,
      root.history,
      root.lastFetchMs,
      root.lastAttemptMs,
      root.fetchFailures,
      root.lastErrorMessage,
      root.paceLocks
    ))
  }

  // Delete the usage cache and forget the numbers it held, then read again so
  // the panel is not left showing figures that no longer exist on disk.
  function clearCache() {
    if (clearCacheProc.running) return
    root.cacheMessage = ""
    clearCacheProc.running = true
  }

  function nextAutoDelayMs() {
    var fetchedAt = Math.max(root.lastFetchMs, Model.pollState.fetchedAt)
    var attemptedAt = Math.max(root.lastAttemptMs, Model.pollState.attemptedAt)
    var failures = Math.max(root.fetchFailures, Model.pollState.failures)
    return Model.autoDelayMs(fetchedAt, attemptedAt, failures, root.refreshIntervalSec * 1000, Date.now())
  }

  function scheduleNextPoll(delayMs) {
    if (!root.pollLeader) return
    poll.interval = Math.max(250, Math.round(Number(delayMs) || 0))
    poll.restart()
  }

  function fetchCommand() {
    var command = Model.shellQuote(root.executable) + " " + Model.shellQuote(root.helperPath)
    if (root.authFile !== "") command += " --auth-file " + Model.shellQuote(root.authFile)
    if (root.grokHome !== "") command += " --grok-home " + Model.shellQuote(root.grokHome)
    if (root.botHome !== "") command += " --bot-home " + Model.shellQuote(root.botHome)
    if (root.antigravityHome !== "") command += " --antigravity-home " + Model.shellQuote(root.antigravityHome)
    if (root.opencodeCommand !== "") command += " --opencode " + Model.shellQuote(root.opencodeCommand)
    if (root.codexCommand !== "") command += " --codex " + Model.shellQuote(root.codexCommand)
    if (root.claudeCommand !== "") command += " --claude " + Model.shellQuote(root.claudeCommand)
    // Only non-secret display state goes on the command line: the averaging
    // window, and the analytics baseline this cache already holds, so the
    // collector asks OpenRouter's analytics at most once per (month, N).
    command += " --openrouter-average-months " + Model.shellQuote(String(root.openrouterAverageMonths))
    var baseline = Model.baselineArg(findProvider(root.providers, "openrouter"))
    if (baseline !== "") command += " --openrouter-baseline " + Model.shellQuote(baseline)
    return command
  }

  function clearManualCooldown() {
    manualCooldownTimer.stop()
    root.lastManualAttemptMs = 0
    root.refreshCoolingDown = false
  }

  function requestFetch(kind) {
    if (!root.pollLeader || fetchProc.running) return
    var manual = kind === "manual"
    // Manual refreshes are throttled only against recent manual refreshes so
    // an automatic background poll never silently swallows a Refresh click.
    var since = manual ? root.lastManualAttemptMs : Math.max(root.lastAttemptMs, Model.pollState.attemptedAt)
    if (!Model.canFetch(since, Date.now(), manual)) return
    spawnFetch(manual)
  }

  function refreshNow() {
    if (root.busy || root.refreshCoolingDown) return
    requestFetch("manual")
  }

  // ------------------------------------------------------ management key

  // The helper's key shape (scripts/set-management-key.sh): 16–512 characters
  // from the URL-safe set. Pre-checked here only to avoid a pointless process;
  // the helper is the authority.
  function keyLooksValid(value) {
    var key = String(value || "")
    return key.length >= 16 && key.length <= 512 && /^[A-Za-z0-9._~+\/=:-]+$/.test(key)
  }

  // The field's own text is not bound back to keyDraft (typing breaks the
  // binding), so every close path must clear the field explicitly: the key
  // must not survive in a hidden TextField.
  function clearKeyField() {
    root.keyDraft = ""
    root.keyRevealed = false
    keyField.text = ""
  }

  function beginKeyEdit() {
    if (root.keyBusy || root.keyFromEnv) return
    root.settingsOpen = true
    root.clearKeyField()
    root.keyMessage = ""
    root.keyEditing = true
  }

  function cancelKeyEdit() {
    root.keyEditing = false
    root.clearKeyField()
    root.keyMessage = ""
  }

  // The key goes to the helper on stdin, never on its command line. The draft
  // is cleared as soon as it is handed over, so the panel does not keep it.
  function submitKey() {
    if (root.keyBusy) return
    var key = String(root.keyDraft || "").trim()
    if (!keyLooksValid(key)) {
      root.keyMessage = "That does not look like an OpenRouter key; nothing was stored."
      return
    }
    root.keyEditing = false
    root.clearKeyField()
    root.keyMessage = ""
    keyProc.pending = key
    root.keyPhase = "storing"
    keyProc.running = true
  }

  function removeKey() {
    if (root.keyBusy || !root.keyStored) return
    root.keyEditing = false
    root.clearKeyField()
    root.keyMessage = ""
    root.keyPhase = "removing"
    removeKeyProc.running = true
  }

  // A changed credential is read now instead of on the poll floor, so the
  // panel's status and numbers catch up while the user is looking at them.
  function refreshAfterKeyChange() {
    root.nowMs = Date.now()
    root.clearManualCooldown()
    if (!root.pollLeader) {
      keyRetryTimer.stop()
      return
    }
    if (fetchProc.running) {
      // A fetch that started before the key changed must not be allowed to
      // decide the result; try again as soon as it exits.
      keyRetryTimer.restart()
      return
    }
    keyRetryTimer.stop()
    spawnFetch(false)
  }

  function finishKeyAction() {
    keyReadTimer.stop()
    if (root.keyPhase === "reading") root.keyPhase = ""
  }

  function spawnFetch(manual) {
    var started = Date.now()
    root.lastAttemptMs = started
    if (manual === true) {
      root.lastManualAttemptMs = started
      root.refreshCoolingDown = true
      manualCooldownTimer.restart()
    }
    root.gotOutput = false
    root.stderrText = ""
    writeCache()
    fetchProc.command = ["/bin/sh", "-lc", root.fetchCommand()]
    fetchProc.running = true
  }

  function applyOutput(raw) {
    root.gotOutput = true
    var result = Model.parseResult(raw)
    if (!result) {
      handleFailure("Unreadable collector output")
      return
    }
    if (!result.ok) {
      handleFailure(result.error)
      return
    }
    var fetchedAt = result.fetchedAt > 0 ? result.fetchedAt : Date.now()
    root.providers = root.mergeProviders(root.providers, result.providers)
    root.history = Model.advanceHistory(root.history, Model.historyMoney(result.providers), Date.now())
    root.lastFetchMs = fetchedAt
    root.fetchFailures = 0
    root.lastErrorMessage = ""
    root.errorText = ""
    root.nowMs = Date.now()
    root.syncPaceLocks()
    Model.pollPublish(root, { fetchedAt: fetchedAt, providers: root.providers, history: root.history })
    writeCache()
    scheduleNextPoll(nextAutoDelayMs())
    root.finishKeyAction()
  }

  function handleFailure(message) {
    root.fetchFailures = Math.min(20, root.fetchFailures + 1)
    // A collector (or a custom nodeCommand) can write anything to stderr:
    // mask key-shaped values before the text is shown or cached.
    root.lastErrorMessage = Model.scrubText(String(message || "Collector failed"), 240)
    root.stderrText = ""
    root.errorText = root.lastErrorMessage
    root.nowMs = Date.now()
    root.syncPaceLocks()
    Model.pollPublish(root, { fetchedAt: root.lastFetchMs, providers: root.providers, history: root.history })
    writeCache()
    scheduleNextPoll(nextAutoDelayMs())
    root.finishKeyAction()
  }

  // A new averaging window needs a new analytics baseline. Ask through the
  // normal path, so leadership and the fetch floors still apply; the panel
  // already redraws from the observed history meanwhile.
  onOpenrouterAverageMonthsChanged: {
    if (root.pollLeader && root.cacheLoadAttempted) root.requestFetch("auto")
  }

  // A new interval applies to the current wait, not only after the next fetch.
  onRefreshIntervalSecChanged: {
    if (root.pollLeader && root.cacheLoadAttempted) root.scheduleNextPoll(root.nextAutoDelayMs())
  }

  // --------------------------------------------------------------- lifecycle

  Component.onCompleted: {
    Model.pollClaim(root, Date.now())
    root.pollLeader = Model.pollLeaderInstance() === root
    // A missing cache leaves the first fetch to the FileView, which may run
    // before leadership is settled. Ask once afterwards so a fresh install
    // paints in seconds instead of waiting for the next five-minute poll.
    if (root.pollLeader) {
      Qt.callLater(function() {
        if (root.providers.length === 0 && !fetchProc.running) root.requestFetch("auto")
      })
    }
  }

  FileView {
    id: cacheFile
    path: root.cachePath
    blockLoading: true
    watchChanges: false
    atomicWrites: true
    printErrors: false
    onLoaded: {
      root.cacheLoadAttempted = true
      root.loadCache(text())
      cacheModeProc.running = true
      if (root.pollLeader) {
        if (root.providers.length === 0) {
          root.requestFetch("auto")
        } else {
          root.scheduleNextPoll(root.nextAutoDelayMs())
        }
      }
    }
    onSaved: cacheModeProc.running = true
    onLoadFailed: {
      root.cacheLoadAttempted = true
      if (root.pollLeader) root.requestFetch("auto")
    }
  }

  Process {
    id: orderProc
    onExited: function(exitCode) {
      if (exitCode !== 0) root.errorText = "Could not save the setting"
      Qt.callLater(function() { root.runNextOrderCommand() })
    }
  }

  Process {
    id: cacheDirProc
    command: ["install", "-d", "-m", "700", root.cacheDir]
    running: true
  }

  // FileView writes the cache atomically with the process umask (0644 under
  // 022); the directory is 0700, but keep the file itself 0600 as well. This
  // runs on the existing file after load and after every save.
  Process {
    id: cacheModeProc
    command: ["chmod", "600", root.cachePath]
  }

  // The settings view's Clear Cache action: delete the file, forget what it
  // held, and read every agent again.
  Process {
    id: clearCacheProc
    command: ["rm", "-f", root.cachePath, root.cacheDir + "/claude-activity.json"]
    onExited: function(exitCode) {
      if (exitCode !== 0) {
        root.cacheMessage = "The cache could not be cleared"
        return
      }
      root.providers = []
      root.history = Model.emptyHistory()
      root.paceLocks = []
      root.lastFetchMs = 0
      root.lastAttemptMs = 0
      root.fetchFailures = 0
      root.lastErrorMessage = ""
      root.errorText = ""
      root.cacheMessage = "Cleared"
      root.clearManualCooldown()
      if (root.pollLeader && !fetchProc.running) root.spawnFetch(false)
    }
  }

  Process {
    id: revealCacheProc
    onExited: function(exitCode) {
      if (exitCode !== 0) root.cacheMessage = "The cache folder could not be opened"
    }
  }

  Process {
    id: fetchProc
    onExited: function(exitCode) {
      if (!root.gotOutput) {
        var line = root.stderrText.trim().split("\n").filter(function(value) { return value !== "" }).pop()
        if (line) root.handleFailure(line)
        else root.handleFailure(exitCode === 127
          ? "node not found; set the Node executable in the widget settings"
          : "Collector failed (exit " + exitCode + ")")
      }
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.applyOutput(text)
    }
    stderr: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.stderrText = text
    }
  }

  // scripts/set-management-key.sh. The key is written to its stdin and never
  // appears on the command line or in the environment; output is drained into
  // collectors so the shell does not echo it.
  Process {
    id: keyProc
    property string pending: ""
    command: [root.keyHelperPath]
    stdinEnabled: true
    stdout: StdioCollector {}
    stderr: StdioCollector {}
    onStarted: {
      write(keyProc.pending + "\n")
      keyProc.pending = ""
    }
    onExited: function(exitCode) {
      keyProc.pending = ""
      if (exitCode === 0) {
        root.keyPhase = "reading"
        root.keyMessage = ""
        keyReadTimer.restart()
        root.refreshAfterKeyChange()
      } else {
        root.keyPhase = ""
        root.keyMessage = exitCode === 127
          ? "The key helper is missing; reinstall the plugin."
          : "The key was not stored. Check it at openrouter.ai/settings/management-keys and try again."
      }
    }
  }

  Process {
    id: removeKeyProc
    command: [root.keyHelperPath, "--remove"]
    stdout: StdioCollector {}
    stderr: StdioCollector {}
    onExited: function(exitCode) {
      if (exitCode === 0) {
        root.keyPhase = "reading"
        keyReadTimer.restart()
        root.refreshAfterKeyChange()
      } else {
        root.keyPhase = ""
        root.keyMessage = "The stored key could not be removed."
      }
    }
  }

  // A fetch that never reports back (not the poll leader, or a collector that
  // hangs) must not leave the key row saying "Reading the account…".
  Timer {
    id: keyReadTimer
    interval: 15000
    onTriggered: root.finishKeyAction()
  }

  // Retries the post-key-change read while a fetch that started before the
  // change is still running.
  Timer {
    id: keyRetryTimer
    interval: 2000
    onTriggered: root.refreshAfterKeyChange()
  }

  // Visible 30-second cooldown after a manual Refresh click (separate from
  // automatic background polls).
  Timer {
    id: manualCooldownTimer
    interval: Model.FORCE_MIN_MS
    onTriggered: root.refreshCoolingDown = false
  }

  Timer {
    id: poll
    repeat: true
    running: root.pollLeader
    interval: 300000
    onTriggered: {
      root.pollLeader = Model.pollClaim(root, Date.now())
      if (!root.pollLeader) return
      var result = Model.pollConsume(root)
      if (result) {
        root.nowMs = Date.now()
        return
      }
      root.requestFetch("auto")
    }
  }

  Timer {
    interval: 5000
    running: true
    repeat: true
    onTriggered: {
      var wasLeader = root.pollLeader
      root.pollLeader = Model.pollClaim(root, Date.now())
      if (!wasLeader && root.pollLeader && root.providers.length === 0 && !fetchProc.running) {
        root.requestFetch("auto")
      }
    }
  }

  Timer {
    interval: 30000
    running: root.opened
    repeat: true
    onTriggered: root.nowMs = Date.now()
  }

  onOpenedChanged: if (!opened) {
    root.cancelSectionDrag()
    root.cancelSettingsDrag()
    root.settingsOpen = false
    root.cancelKeyEdit()
  } else {
    nowMs = Date.now()
    if (root.pollLeader && root.lastFetchMs > 0 && Date.now() - root.lastFetchMs > root.refreshIntervalSec * 1000) {
      root.requestFetch("auto")
    }
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  function openDocs() {
    Qt.openUrlExternally("https://github.com/crueber/omarchy-plugin-agent-meters")
  }

  function handleClick(buttonCode) {
    if (buttonCode === Qt.MiddleButton) root.refreshNow()
    else if (buttonCode === Qt.RightButton) {
      if (rightClickCommand !== "" && root.bar) root.bar.run(rightClickCommand)
      else root.openDocs()
    } else {
      root.toggle()
    }
  }

  ShellIpc {
    target: root.ipcTarget

    function open(): void { root.open() }
    function close(): void { root.close() }
    function show(): void { root.open() }
    function hide(): void { root.close() }
    function toggle(): void { root.toggle() }
    function refresh(): string { root.refreshNow(); return "ok" }
    // Opens the settings view and the OpenRouter management key editor. The
    // key itself never crosses IPC: this only opens the masked field.
    function setupKey(): string { root.open(); root.settingsOpen = true; root.selectTab(3); root.beginKeyEdit(); return "ok" }
    function text(): string {
      var parts = []
      for (var i = 0; i < root.visibleProviders.length; i++) {
        var provider = root.visibleProviders[i]
        parts.push(provider.name + ": " + Model.compactText(provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions))
      }
      return parts.length > 0 ? parts.join(" | ") : "no agents"
    }
    function providers(): string { return JSON.stringify(root.visibleProviders) }
    function move(id: string, delta: int): string { root.moveProvider(id, delta); return root.providerOrder }
  }

  // -------------------------------------------------------------------- bar

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  component BarMeter: Item {
    id: meter
    property var window: null
    width: Style.space(17)
    height: Style.space(3)

    Rectangle {
      anchors.fill: parent
      radius: height / 2
      color: root.track
    }

    Rectangle {
      width: Math.max(height, parent.width * Math.min(100, Math.max(0, Number(meter.window ? meter.window.percent : 0))) / 100)
      height: parent.height
      radius: height / 2
      color: root.stateColor(meter.window ? meter.window.color : "normal")

      Behavior on width {
        NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
      }
    }
  }

  component ProviderChip: Row {
    id: chip
    property var provider: null
    spacing: Style.space(4)

    ProviderMark {
      anchors.verticalCenter: parent.verticalCenter
      providerId: chip.provider ? chip.provider.id : ""
      markSize: Style.bar.iconFont + 3
      color: root.foreground
    }

    Column {
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(2)
      visible: root.barStyle === "bars"

      Repeater {
        model: root.barStyle === "bars" && chip.provider
          ? Model.barWindows(chip.provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions)
          : []

        delegate: Item {
          width: Style.space(17)
          height: Style.space(3)
          visible: modelData.mode === "meter"
            ? (chip.provider.id !== "openrouter" || modelData.meterVisible !== false)
            : false

          Rectangle {
            anchors.fill: parent
            radius: height / 2
            color: root.track
          }

          Rectangle {
            width: Math.max(height, parent.width * Math.min(100, Math.max(0, modelData.fillPercent)) / 100)
            height: parent.height
            radius: height / 2
            color: root.stateColor(modelData.color)

            Behavior on width {
              NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
            }
          }
        }
      }
    }

    Text {
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      visible: root.barStyle === "bars" && chip.provider && chip.provider.id === "openrouter"
      text: chip.provider
        ? Model.barDollarsText(chip.provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions)
        : ""
      color: chip.provider
        ? root.stateColor(Model.barDollarsColor(chip.provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions))
        : root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
      renderType: Text.NativeRendering
    }

    Text {
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      visible: root.barStyle === "text"
      text: chip.provider ? Model.barText(chip.provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions) : ""
      color: {
        var color = chip.provider ? Model.providerColor(chip.provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions) : "normal"
        return root.stateColor(color)
      }
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
      renderType: Text.NativeRendering
    }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    labelVisible: false
    hasVisualContent: true
    dimmed: !root.hasData
    active: {
      for (var i = 0; i < root.visibleProviders.length; i++) {
        if (Model.isAlarming(root.visibleProviders[i], root.history, root.warnPercent, root.criticalPercent, root.orOptions)) return true
      }
      return false
    }
    tooltipText: root.tooltipText
    fixedWidth: root.vertical ? -1 : Math.ceil(content.implicitWidth + button.scaledHorizontalMargin * 2)
    fixedHeight: root.vertical ? Math.ceil(content.implicitHeight + button.scaledVerticalPadding * 2) : -1

    onPressed: function(buttonCode) { root.handleClick(buttonCode) }

    Row {
      id: content
      anchors.centerIn: parent
      spacing: Style.space(7)

      Repeater {
        model: root.visibleProviders
        delegate: ProviderChip { provider: modelData }
      }

      Text {
        textFormat: Text.PlainText
        visible: root.visibleProviders.length === 0
        anchors.verticalCenter: parent.verticalCenter
        text: "󰚩"
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.bar.iconFont
        renderType: Text.NativeRendering
      }
    }
  }

  // ------------------------------------------------------------------ popup

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(380))
    contentHeight: panel.fittedContentHeight(panelColumn.implicitHeight, Style.space(1200))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      blocked: root.keyEditing || root.keyBusy || root.settingsFocusItem !== null
      onCloseRequested: {
        if (root.keyEditing) root.cancelKeyEdit()
        else if (root.settingsOpen) root.settingsOpen = false
        else root.close()
      }
      onTabRequested: function(direction) {
        if (!root.settingsOpen) return
        root.selectTab((root.settingsTab + direction + root.settingsTabNames.length) % root.settingsTabNames.length)
      }
      onTextKey: function(text) {
        if (text === "r") root.refreshNow()
      }

      Flickable {
        id: panelFlick
        anchors.fill: parent
        contentWidth: width
        contentHeight: panelColumn.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: contentHeight > height

        Column {
          id: panelColumn
          width: panelFlick.width
          spacing: Style.space(12)

          PanelHero {
            width: parent.width
            title: "Agent Meters"
            meta: root.settingsOpen ? "Settings" : root.heroMeta
            foreground: root.foreground
            fontFamily: root.fontFamily

            iconComponent: Component {
              Row {
                spacing: Style.space(5)

                Text {
                  text: "󰚩"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.display
                  renderType: Text.NativeRendering
                }

                // The hero's percentage has no colour of its own in the shared
                // PanelHero, so show the worst window's state beside the mark.
                Rectangle {
                  readonly property string heroState: Model.heroState(
                    root.visibleProviders, root.history, root.warnPercent,
                    root.criticalPercent, root.orOptions)
                  visible: !root.settingsOpen && heroState !== "normal"
                  width: Style.space(7)
                  height: width
                  radius: width / 2
                  anchors.verticalCenter: parent.verticalCenter
                  color: root.stateColor(heroState)
                }
              }
            }

            trailingControl: Component {
              Row {
                spacing: Style.space(2)

                PanelActionButton {
                  visible: !root.settingsOpen
                  iconText: "󰑐"
                  tooltipText: root.busy ? "Refreshing…"
                    : (root.refreshCoolingDown ? "Refreshed just now — available again shortly" : "Refresh (r)")
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  enabled: !root.busy && !root.refreshCoolingDown
                  onClicked: root.refreshNow()
                }

                PanelActionButton {
                  iconText: root.settingsOpen ? "󰁍" : "󰒓"
                  tooltipText: root.settingsOpen ? "Back to agents" : "Settings"
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  onClicked: root.settingsOpen = !root.settingsOpen
                }
              }
            }
          }

          PanelSeparator { foreground: root.foreground }

          Column {
            visible: root.panelProviders.length === 0 && !root.settingsOpen
            width: parent.width
            spacing: Style.space(6)

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: root.availableProviders.length > 0
                ? "All agents hidden"
                : (root.errorText !== "" ? "No agent found" : "Looking for agents")
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: root.availableProviders.length > 0
                ? (root.hiddenCount + (root.hiddenCount === 1
                    ? " detected agent is switched off. Re-enable agents in Settings."
                    : " detected agents are switched off. Re-enable agents in Settings."))
                : (root.errorText !== ""
                    ? root.errorText
                    : "Sign in to OpenCode, Grok, Codex, Claude or Antigravity, or add an OpenRouter key, and that agent appears here.")
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              wrapMode: Text.WordWrap
            }

            Rectangle {
              visible: root.availableProviders.length > 0
              implicitWidth: openSettingsLabel.implicitWidth + Style.space(16)
              implicitHeight: openSettingsLabel.implicitHeight + Style.space(8)
              radius: Style.cornerRadius
              color: openSettingsArea.containsMouse
                ? Style.hoverFillFor(root.foreground, Commons.Color.accent)
                : root.track
              border.width: 1
              border.color: openSettingsArea.containsMouse ? Commons.Color.accent : "transparent"

              Text {
                id: openSettingsLabel
                textFormat: Text.PlainText
                anchors.centerIn: parent
                text: "Open Settings…"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.bold: true
              }

              MouseArea {
                id: openSettingsArea
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.settingsOpen = true
              }
            }
          }

          Column {
            id: providerListColumn
            width: parent.width
            spacing: Style.space(12)
            visible: !root.settingsOpen

            Repeater {
              id: sectionsRepeater
              model: root.panelProviders
              delegate: ProviderSection { provider: modelData }
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: root.footerText
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              elide: Text.ElideRight
            }
          }

          // Settings live on their own view, in five pages that mirror the Mac
          // app: General, Agents, Thresholds, Advanced and About. The tab strip
          // sits under the hero separator; the selected page is QML state only.
          Column {
            id: settingsColumn
            width: parent.width
            spacing: Style.space(10)
            visible: root.settingsOpen

            Flickable {
              id: settingsTabs
              width: parent.width
              height: Math.max(Style.space(30), settingsTabRow.implicitHeight)
              contentWidth: settingsTabRow.implicitWidth
              contentHeight: height
              clip: true
              boundsBehavior: Flickable.StopAtBounds
              flickableDirection: Flickable.HorizontalFlick
              interactive: contentWidth > width

              Row {
                id: settingsTabRow
                spacing: Style.space(4)

                Repeater {
                  model: root.settingsTabNames

                  delegate: Rectangle {
                    id: settingsTabButton
                    readonly property bool currentTab: index === root.settingsTab
                    width: settingsTabLabel.implicitWidth + Style.space(14)
                    height: settingsTabLabel.implicitHeight + Style.space(10)
                    radius: Style.cornerRadius
                    color: settingsTabArea.containsMouse && !settingsTabButton.currentTab
                      ? Style.hoverFillFor(root.foreground, Commons.Color.accent)
                      : "transparent"

                    Text {
                      id: settingsTabLabel
                      textFormat: Text.PlainText
                      anchors.centerIn: parent
                      text: modelData
                      color: settingsTabButton.currentTab ? Commons.Color.accent : root.dim
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.body
                      font.bold: settingsTabButton.currentTab
                    }

                    Rectangle {
                      visible: settingsTabButton.currentTab
                      anchors.left: parent.left
                      anchors.right: parent.right
                      anchors.bottom: parent.bottom
                      anchors.leftMargin: Style.space(6)
                      anchors.rightMargin: Style.space(6)
                      height: Math.max(1, Math.round(Style.space(2)))
                      radius: height / 2
                      color: Commons.Color.accent
                    }

                    MouseArea {
                      id: settingsTabArea
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: {
                        root.selectTab(index)
                        keyCatcher.forceActiveFocus()
                      }
                    }
                  }
                }
              }
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              visible: root.errorText !== ""
              text: root.errorText
              color: root.stateColor("warning")
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              wrapMode: Text.WordWrap
            }

            // ------------------------------------------------------- General
            Column {
              width: parent.width
              spacing: Style.space(8)
              visible: root.settingsTab === 0

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Bar"
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "Bar shows"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.body
              }

              Row {
                id: styleRow
                width: parent.width
                spacing: Style.space(4)

                Repeater {
                  model: [
                    { label: "Bars", value: "bars" },
                    { label: "Text", value: "text" },
                    { label: "Marks", value: "icon" }
                  ]

                  delegate: Rectangle {
                    id: styleButton
                    readonly property bool selected: root.barStyle === modelData.value
                    width: (styleRow.width - styleRow.spacing * 2) / 3
                    height: styleLabel.implicitHeight + Style.space(10)
                    radius: Style.cornerRadius
                    color: styleButton.selected
                      ? Style.selectedFillFor(root.foreground, Commons.Color.accent)
                      : (styleArea.containsMouse
                        ? Style.hoverFillFor(root.foreground, Commons.Color.accent)
                        : "transparent")
                    border.width: 1
                    border.color: styleButton.selected ? Commons.Color.accent : "transparent"

                    Text {
                      id: styleLabel
                      textFormat: Text.PlainText
                      anchors.centerIn: parent
                      width: parent.width - Style.space(6)
                      horizontalAlignment: Text.AlignHCenter
                      text: modelData.label
                      color: styleButton.selected ? Commons.Color.accent : root.foreground
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.body
                      font.bold: styleButton.selected
                      elide: Text.ElideRight
                    }

                    MouseArea {
                      id: styleArea
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.saveSetting("barStyle", modelData.value)
                    }
                  }
                }
              }

              SettingsCaption {
                text: root.barStyle === "text"
                  ? "Each agent's mark with its short percentages."
                  : (root.barStyle === "icon"
                    ? "Marks only; the panel has the numbers."
                    : "Each agent's mark with up to three tiny limit meters.")
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  width: Math.max(0, parent.width - refreshStepper.width - parent.spacing)
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Refresh interval (seconds)"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  elide: Text.ElideRight
                }

                Stepper {
                  id: refreshStepper
                  anchors.verticalCenter: parent.verticalCenter
                  value: root.refreshIntervalSec
                  low: 60
                  high: 3600
                  increment: 60
                  onChanged: function(next) { root.saveSetting("refreshIntervalSec", next) }
                }
              }

              SettingsCaption {
                text: "How often every agent is read. A manual refresh is allowed every 30 seconds; failed reads back off up to 10 minutes."
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  width: Math.max(0, parent.width - activityToggle.width - parent.spacing)
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Show each agent's local activity"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  elide: Text.ElideRight
                }

                ToggleSwitch {
                  id: activityToggle
                  anchors.verticalCenter: parent.verticalCenter
                  checked: root.showActivity
                  trackHeight: Style.space(16)
                  foreground: root.foreground
                  accent: Commons.Color.accent
                  onToggled: root.saveSetting("showActivity", !root.showActivity)
                }
              }

              SettingsCaption {
                text: "Today's prompts and tokens per agent, read from the records the agents already keep. No prompts leave this machine."
              }
            }

            // -------------------------------------------------------- Agents
            Column {
              width: parent.width
              spacing: Style.space(8)
              visible: root.settingsTab === 1

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Agents"
              }

              Column {
                id: settingsAgentList
                width: parent.width
                spacing: Style.space(6)

                Repeater {
                  id: settingsAgentRepeater
                  model: root.settingsProviders

                  delegate: Row {
                    width: parent.width
                    spacing: Style.space(6)

                    Item {
                      id: settingsGripWrap
                      width: Style.space(18)
                      height: Style.space(22)
                      anchors.verticalCenter: parent.verticalCenter

                      Text {
                        textFormat: Text.PlainText
                        anchors.centerIn: parent
                        text: "⠿"
                        color: root.dim
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                      }

                      MouseArea {
                        id: settingsAgentGrip
                        anchors.fill: parent
                        hoverEnabled: true
                        preventStealing: true
                        cursorShape: pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor
                        onPressed: function(mouse) { root.startSettingsDrag(modelData.id, settingsAgentGrip, mouse) }
                        onPositionChanged: function(mouse) { if (pressed) root.updateSettingsDrag(settingsAgentGrip, mouse) }
                        onReleased: function(mouse) { root.endSettingsDrag() }
                        onCanceled: root.cancelSettingsDrag()
                      }
                    }

                    ProviderMark {
                      id: toggleMark
                      anchors.verticalCenter: parent.verticalCenter
                      providerId: modelData.id
                      markSize: Style.font.title
                      color: root.foreground
                    }

                    Text {
                      textFormat: Text.PlainText
                      width: Math.max(0, parent.width - settingsGripWrap.width - toggleMark.width
                        - showToggle.width - parent.spacing * 3)
                      anchors.verticalCenter: parent.verticalCenter
                      text: modelData.name + (modelData.available === false ? "  ·  not set up" : "")
                      color: root.foreground
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.body
                      elide: Text.ElideRight
                    }

                    ToggleSwitch {
                      id: showToggle
                      anchors.verticalCenter: parent.verticalCenter
                      checked: root.isShown(modelData.id)
                      trackHeight: Style.space(16)
                      foreground: root.foreground
                      accent: Commons.Color.accent
                      onToggled: root.setShown(modelData.id, !root.isShown(modelData.id))
                    }
                  }
                }
              }

              Row {
                width: parent.width
                spacing: Style.space(8)

                SettingsCaption {
                  width: Math.max(0, parent.width - resetOrderButton.width - parent.spacing)
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Drag the ⠿ handle to reorder agents, or drag a row in the panel's agent list. Turning an agent off hides it from both the bar and the panel; switch it back on here. Agents with no plan, key or usage stay out automatically."
                }

                Button {
                  id: resetOrderButton
                  text: "Reset Order"
                  bordered: true
                  foreground: root.foreground
                  accent: Commons.Color.accent
                  fontFamily: root.fontFamily
                  enabled: root.providerOrder !== ""
                  opacity: enabled ? 1 : 0.5
                  anchors.verticalCenter: parent.verticalCenter
                  onClicked: root.resetProviderOrder()
                }
              }
            }

            // ---------------------------------------------------- Thresholds
            Column {
              width: parent.width
              spacing: Style.space(8)
              visible: root.settingsTab === 2

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Thresholds"
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "Color windows by"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.body
              }

              Row {
                id: modeRow
                width: parent.width
                spacing: Style.space(4)

                Repeater {
                  model: [
                    { label: "Their pace", value: true },
                    { label: "How full they are", value: false }
                  ]

                  delegate: Rectangle {
                    id: modeButton
                    readonly property bool selected: root.dynamicThresholds === modelData.value
                    width: (modeRow.width - modeRow.spacing) / 2
                    height: modeLabel.implicitHeight + Style.space(10)
                    radius: Style.cornerRadius
                    color: modeButton.selected
                      ? Style.selectedFillFor(root.foreground, Commons.Color.accent)
                      : (modeArea.containsMouse
                        ? Style.hoverFillFor(root.foreground, Commons.Color.accent)
                        : "transparent")
                    border.width: 1
                    border.color: modeButton.selected ? Commons.Color.accent : "transparent"

                    Text {
                      id: modeLabel
                      textFormat: Text.PlainText
                      anchors.centerIn: parent
                      width: parent.width - Style.space(6)
                      horizontalAlignment: Text.AlignHCenter
                      text: modelData.label
                      color: modeButton.selected ? Commons.Color.accent : root.foreground
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.body
                      font.bold: modeButton.selected
                      elide: Text.ElideRight
                    }

                    MouseArea {
                      id: modeArea
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.saveSetting("dynamicThresholds", modelData.value)
                    }
                  }
                }
              }

              Column {
                width: parent.width
                spacing: Style.space(6)
                visible: !root.dynamicThresholds

                ThresholdSlider {
                  label: "Warning at"
                  value: root.warnPercent
                  low: 0
                  high: 100
                  stepBy: 5
                  settingKey: "warnPercent"
                }

                ThresholdSlider {
                  label: "Critical at"
                  value: root.criticalPercent
                  low: 0
                  high: 100
                  stepBy: 5
                  settingKey: "criticalPercent"
                }

                SettingsCaption {
                  text: "Meters turn the warning color at this share of a window and the critical color at the second. A window the source marks as limited is always critical."
                }
              }

              Column {
                width: parent.width
                spacing: Style.space(6)
                visible: root.dynamicThresholds

                ThresholdSlider {
                  label: "Warning at pace"
                  value: root.paceWarnPercent
                  low: 50
                  high: 400
                  stepBy: 5
                  settingKey: "paceWarnPercent"
                }

                ThresholdSlider {
                  label: "Critical at pace"
                  value: root.paceCriticalPercent
                  low: 50
                  high: 400
                  stepBy: 5
                  settingKey: "paceCriticalPercent"
                }

                ThresholdSlider {
                  label: "Ignore the first"
                  suffix: "used"
                  value: root.paceIgnoreUsagePercent
                  low: 0
                  high: 60
                  stepBy: 1
                  settingKey: "paceIgnoreUsagePercent"
                }

                ThresholdSlider {
                  label: "Hold for the last"
                  suffix: "of time"
                  value: root.paceLockTimePercent
                  low: 0
                  high: 50
                  stepBy: 1
                  settingKey: "paceLockTimePercent"
                }

                SettingsCaption {
                  text: "Pace is the share of a window used divided by the share of its time gone: at 100% the window runs out exactly when it resets. Nothing is colored until the first share is used, and over the last stretch of a window the color from just before it holds. A full or limited window is always critical; a window whose length or reset is unknown stays uncolored."
                }
              }

              SettingsCaption {
                text: "OpenRouter stays yellow when this cycle is over the previous one, in both modes."
              }

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Colors"
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  id: warningColorLabel
                  textFormat: Text.PlainText
                  width: implicitWidth
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Warning color"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }

                TextField {
                  id: warningColorField
                  width: Math.max(0, parent.width - warningColorLabel.width - warningSwatch.width
                    - warningColorReset.width - parent.spacing * 3)
                  anchors.verticalCenter: parent.verticalCenter
                  text: root.warningColor
                  placeholderText: "theme"
                  foreground: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  horizontalPadding: Style.spacing.controlGap
                  verticalPadding: Style.spacing.controlPaddingY
                  onEditingFinished: if (!root.saveColor("warningColor", text)) text = root.warningColor
                  onAccepted: {
                    if (!root.saveColor("warningColor", text)) text = root.warningColor
                    keyCatcher.forceActiveFocus()
                  }
                  onActiveFocusChanged: {
                    if (activeFocus) root.settingsFocusItem = warningColorField
                    else if (root.settingsFocusItem === warningColorField) root.settingsFocusItem = null
                  }
                  Keys.onEscapePressed: {
                    text = root.warningColor
                    keyCatcher.forceActiveFocus()
                  }
                }

                Rectangle {
                  id: warningSwatch
                  width: Style.space(16)
                  height: width
                  radius: height / 2
                  anchors.verticalCenter: parent.verticalCenter
                  color: root.stateColor("warning")
                  border.width: 1
                  border.color: root.track
                }

                PanelActionButton {
                  id: warningColorReset
                  iconText: "󰆴"
                  tooltipText: "Use the theme default"
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  enabled: root.warningColor !== ""
                  anchors.verticalCenter: parent.verticalCenter
                  onClicked: {
                    warningColorField.text = ""
                    root.saveColor("warningColor", "")
                  }
                }
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  id: criticalColorLabel
                  textFormat: Text.PlainText
                  width: implicitWidth
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Critical color"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }

                TextField {
                  id: criticalColorField
                  width: Math.max(0, parent.width - criticalColorLabel.width - criticalSwatch.width
                    - criticalColorReset.width - parent.spacing * 3)
                  anchors.verticalCenter: parent.verticalCenter
                  text: root.criticalColor
                  placeholderText: "theme"
                  foreground: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  horizontalPadding: Style.spacing.controlGap
                  verticalPadding: Style.spacing.controlPaddingY
                  onEditingFinished: if (!root.saveColor("criticalColor", text)) text = root.criticalColor
                  onAccepted: {
                    if (!root.saveColor("criticalColor", text)) text = root.criticalColor
                    keyCatcher.forceActiveFocus()
                  }
                  onActiveFocusChanged: {
                    if (activeFocus) root.settingsFocusItem = criticalColorField
                    else if (root.settingsFocusItem === criticalColorField) root.settingsFocusItem = null
                  }
                  Keys.onEscapePressed: {
                    text = root.criticalColor
                    keyCatcher.forceActiveFocus()
                  }
                }

                Rectangle {
                  id: criticalSwatch
                  width: Style.space(16)
                  height: width
                  radius: height / 2
                  anchors.verticalCenter: parent.verticalCenter
                  color: root.stateColor("critical")
                  border.width: 1
                  border.color: root.track
                }

                PanelActionButton {
                  id: criticalColorReset
                  iconText: "󰆴"
                  tooltipText: "Use the theme default"
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  enabled: root.criticalColor !== ""
                  anchors.verticalCenter: parent.verticalCenter
                  onClicked: {
                    criticalColorField.text = ""
                    root.saveColor("criticalColor", "")
                  }
                }
              }

              SettingsCaption {
                text: "Hex color (#rrggbb); empty keeps the theme. Agent marks always use the panel's own foreground color."
              }

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Preview"
              }

              Row {
                id: previewRow
                width: parent.width
                spacing: Style.space(10)

                Repeater {
                  model: root.previewSamples

                  delegate: Column {
                    width: (previewRow.width - previewRow.spacing * 2) / 3
                    spacing: Style.space(4)

                    Text {
                      textFormat: Text.PlainText
                      width: parent.width
                      text: modelData.value
                      color: root.stateColor(modelData.state)
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                      font.bold: true
                      elide: Text.ElideRight
                    }

                    MeterBar {
                      percent: modelData.percent
                      fill: root.stateColor(modelData.state)
                    }

                    Text {
                      textFormat: Text.PlainText
                      width: parent.width
                      visible: modelData.paceText !== ""
                      text: modelData.paceText
                      color: root.stateColor(modelData.state)
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                      elide: Text.ElideRight
                    }
                  }
                }
              }

              SettingsCaption {
                text: root.dynamicThresholds
                  ? "Sample windows placed in time to reach the warning and critical paces; the first is ordinary use."
                  : "The warning and critical levels, in their configured colors."
              }
            }

            // ------------------------------------------------------ Advanced
            Column {
              width: parent.width
              spacing: Style.space(8)
              visible: root.settingsTab === 3

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "OpenRouter"
              }

              SettingsCaption {
                text: "A management key shows the whole account: this month's spend against its average, the credits left, and the keys that spent the most. It can create and delete API keys, so it is stored outside shell.json and is never shown again."
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  id: keyStatus
                  textFormat: Text.PlainText
                  width: Math.max(0, parent.width - keyActions.width - parent.spacing)
                  anchors.verticalCenter: parent.verticalCenter
                  text: root.keyStatusText
                  color: root.keyMessage !== "" ? root.stateColor("warning") : root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  wrapMode: Text.WordWrap
                }

                Row {
                  id: keyActions
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  PanelActionButton {
                    visible: !root.keyFromEnv
                    iconText: "󰌋"
                    tooltipText: root.keyStored ? "Change the management key" : "Set a management key"
                    foreground: root.foreground
                    fontFamily: root.fontFamily
                    enabled: !root.keyBusy && !root.keyEditing
                    onClicked: root.beginKeyEdit()
                  }

                  PanelActionButton {
                    visible: root.keyStored
                    iconText: "󰆴"
                    tooltipText: "Remove the management key"
                    foreground: root.foreground
                    hoverColor: root.urgent
                    fontFamily: root.fontFamily
                    enabled: !root.keyBusy
                    onClicked: root.removeKey()
                  }
                }
              }

              SettingsCaption {
                visible: root.keyFromEnv
                text: "Set in the environment. Unset OPENROUTER_MANAGEMENT_KEY to manage it here."
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                visible: !root.keyStored && !root.keyFromEnv && !root.keyEditing && !root.keyBusy
                text: "Create one at openrouter.ai/settings/management-keys, then paste it here."
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.underline: keySetupArea.containsMouse
                wrapMode: Text.WordWrap

                MouseArea {
                  id: keySetupArea
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: Qt.openUrlExternally("https://openrouter.ai/settings/management-keys")
                }
              }

              Column {
                width: parent.width
                spacing: Style.space(4)
                visible: root.keyEditing

                onVisibleChanged: if (visible) Qt.callLater(function() { keyField.forceActiveFocus() })

                Row {
                  width: parent.width
                  spacing: Style.space(4)

                  TextField {
                    id: keyField
                    width: Math.max(0, parent.width - keyStoreBtn.width - keyRevealBtn.width - parent.spacing * 2)
                    password: true
                    revealed: root.keyRevealed
                    placeholderText: "sk-or-v1-…"
                    foreground: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body
                    horizontalPadding: Style.spacing.controlGap
                    verticalPadding: Style.spacing.controlPaddingY
                    text: root.keyDraft
                    enabled: !root.keyBusy
                    onTextChanged: if (root.keyEditing && text !== root.keyDraft) root.keyDraft = text
                    onAccepted: root.submitKey()
                    Keys.onEscapePressed: root.cancelKeyEdit()
                  }

                  PanelActionButton {
                    id: keyStoreBtn
                    iconText: "󰄬"
                    tooltipText: "Store the key"
                    foreground: root.foreground
                    fontFamily: root.fontFamily
                    enabled: !root.keyBusy && root.keyDraft.trim().length >= 16
                    onClicked: root.submitKey()
                  }

                  PanelActionButton {
                    id: keyRevealBtn
                    iconText: root.keyRevealed ? "󰈉" : "󰈈"
                    tooltipText: root.keyRevealed ? "Hide the key" : "Show the key"
                    foreground: root.foreground
                    fontFamily: root.fontFamily
                    onClicked: root.keyRevealed = !root.keyRevealed
                  }
                }

                SettingsCaption {
                  text: "Esc cancels. The key is stored in the Secret Service (or a 0600 file if none answers)."
                }
              }

              SettingsCaption {
                visible: root.keyMessage !== ""
                tint: root.stateColor("warning")
                text: root.keyMessage
              }

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Account view"
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  width: Math.max(0, parent.width - keyRowsStepper.width - parent.spacing)
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Top keys shown"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  elide: Text.ElideRight
                }

                Stepper {
                  id: keyRowsStepper
                  anchors.verticalCenter: parent.verticalCenter
                  value: root.openrouterKeyRows
                  low: 0
                  high: 12
                  onChanged: function(next) { root.saveSetting("openrouterKeyRows", next) }
                }
              }

              Row {
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  width: Math.max(0, parent.width - monthsStepper.width - parent.spacing)
                  anchors.verticalCenter: parent.verticalCenter
                  text: "Average of the last N months"
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  elide: Text.ElideRight
                }

                Stepper {
                  id: monthsStepper
                  anchors.verticalCenter: parent.verticalCenter
                  value: root.openrouterAverageMonths
                  low: 0
                  high: 12
                  onChanged: function(next) { root.saveSetting("openrouterAverageMonths", next) }
                }
              }

              SettingsCaption {
                text: "0 top keys hides the key rows; 0 months shows dollars only and makes no analytics request."
              }

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Paths and commands"
              }

              PathFieldRow {
                label: "Grok home"
                value: root.grokHome
                settingKey: "grokHome"
                placeholder: "~/.grok"
                directory: true
              }

              PathFieldRow {
                label: "Grok Bot cache dir"
                value: root.botHome
                settingKey: "botHome"
                placeholder: "~/.config/Grok Bot/…"
                directory: true
              }

              PathFieldRow {
                label: "Antigravity home"
                value: root.antigravityHome
                settingKey: "antigravityHome"
                placeholder: "~/.gemini/antigravity-cli"
                directory: true
              }

              PathFieldRow {
                label: "OpenCode auth file"
                value: root.authFile
                settingKey: "authFile"
                placeholder: "~/.local/share/opencode/auth.json"
              }

              PathFieldRow {
                label: "Node"
                value: root.nodeCommand
                settingKey: "nodeCommand"
                placeholder: "node on the login PATH"
              }

              PathFieldRow {
                label: "OpenCode"
                value: root.opencodeCommand
                settingKey: "opencodeCommand"
                placeholder: "opencode on the login PATH"
              }

              PathFieldRow {
                label: "Codex"
                value: root.codexCommand
                settingKey: "codexCommand"
                placeholder: "omarchy-agent-usage-codex"
              }

              PathFieldRow {
                label: "Claude"
                value: root.claudeCommand
                settingKey: "claudeCommand"
                placeholder: "omarchy-agent-usage-claude"
              }

              SettingsCaption {
                text: "Leave empty to find each tool on your login shell's PATH, then fall back to the records the agent already keeps."
              }

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "Cache"
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: root.cachePath
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                elide: Text.ElideMiddle
              }

              Row {
                width: parent.width
                spacing: Style.space(4)

                PanelActionButton {
                  id: revealCacheButton
                  iconText: "󰉋"
                  tooltipText: "Open the cache folder"
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  onClicked: root.openCacheFolder()
                }

                PanelActionButton {
                  id: clearCacheButton
                  iconText: "󰆴"
                  tooltipText: "Clear the cache"
                  foreground: root.foreground
                  hoverColor: root.urgent
                  fontFamily: root.fontFamily
                  enabled: !clearCacheProc.running && !root.busy
                  onClicked: root.clearCache()
                }

                PanelActionButton {
                  id: refreshCacheButton
                  iconText: "󰑐"
                  tooltipText: "Refresh every agent now"
                  foreground: root.foreground
                  fontFamily: root.fontFamily
                  enabled: !root.busy && !root.refreshCoolingDown
                  onClicked: root.refreshNow()
                }

                Text {
                  textFormat: Text.PlainText
                  anchors.verticalCenter: parent.verticalCenter
                  width: Math.max(0, parent.width - revealCacheButton.width - clearCacheButton.width
                    - refreshCacheButton.width - parent.spacing * 3)
                  text: root.cacheMessage
                  visible: text !== ""
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  elide: Text.ElideRight
                }
              }

              SettingsCaption {
                text: "Clears the displayed numbers, reset times, pace readings and Claude's transcript scan, then reads every agent again. The cache holds no keys, prompts or tokens."
              }
            }

            // --------------------------------------------------------- About
            Column {
              width: parent.width
              spacing: Style.space(6)
              visible: root.settingsTab === 4

              PanelSectionHeader {
                foreground: root.foreground
                fontFamily: root.fontFamily
                text: "About"
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "Agent Meters"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.subtitle
                font.bold: true
                elide: Text.ElideRight
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "Version 1.5.0"
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                elide: Text.ElideRight
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "OpenRouter, OpenCode, Grok, Codex, Claude and Antigravity limits in the bar. A port of The Agentic Apple."
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                wrapMode: Text.WordWrap
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "github.com/crueber/omarchy-plugin-agent-meters"
                color: Commons.Color.accent
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.underline: aboutLinkArea.containsMouse
                elide: Text.ElideRight

                MouseArea {
                  id: aboutLinkArea
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: root.openDocs()
                }
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "License: MIT. Product names and marks belong to their owners."
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                wrapMode: Text.WordWrap
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: "Cache: " + root.cachePath
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                wrapMode: Text.WrapAnywhere
              }

              Text {
                textFormat: Text.PlainText
                width: parent.width
                text: root.footerText
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                wrapMode: Text.WordWrap
              }
            }
          }
        }

        Rectangle {
          id: dropLine
          visible: root.dragging
          x: Style.space(4)
          width: panelFlick.width - Style.space(8)
          height: 2
          radius: 1
          color: Commons.Color.accent
          y: root.dropLineY()
          z: 20
        }

        Rectangle {
          id: settingsDropLine
          visible: root.settingsOpen && root.settingsDragId !== ""
          x: Style.space(4)
          width: panelFlick.width - Style.space(8)
          height: 2
          radius: 1
          color: Commons.Color.accent
          y: root.settingsDropLineY()
          z: 20
        }

        Rectangle {
          id: dragGhost
          visible: root.dragging
          x: Style.space(4)
          width: panelFlick.width - Style.space(8)
          height: Style.space(34)
          radius: Style.cornerRadius
          color: Style.hoverFillFor(root.foreground, Commons.Color.accent)
          border.width: 1
          border.color: Commons.Color.accent
          y: Math.max(0, Math.min(panelColumn.height - height, root.dragPointerY - height / 2))
          z: 21

          Row {
            anchors.centerIn: parent
            spacing: Style.space(8)

            ProviderMark {
              anchors.verticalCenter: parent.verticalCenter
              providerId: root.dragProviderId
              markSize: Style.font.title
              color: root.foreground
            }

            Text {
              textFormat: Text.PlainText
              anchors.verticalCenter: parent.verticalCenter
              text: root.providerName(root.dragProviderId)
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              font.bold: true
            }
          }
        }
      }
    }
  }

  component MeterBar: Item {
    id: meter
    property real percent: 0
    property color fill: root.foreground
    width: parent ? parent.width : 0
    height: Math.max(Style.space(4), Math.round(Style.spacing.controlHeight * 0.14))

    Rectangle {
      anchors.fill: parent
      radius: height / 2
      color: root.track
    }

    Rectangle {
      width: Math.max(height, parent.width * Math.min(100, Math.max(0, meter.percent)) / 100)
      height: parent.height
      radius: height / 2
      color: meter.fill

      Behavior on width {
        NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
      }
    }
  }

  // A number with minus/plus buttons, used by the settings view. The caller
  // persists the new value and this component only reports it.
  component Stepper: Row {
    id: stepper
    property int value: 0
    property int low: 0
    property int high: 99
    property int increment: 1
    signal changed(int value)
    spacing: Style.space(2)

    function step(delta) {
      var next = Math.max(stepper.low, Math.min(stepper.high, stepper.value + delta * stepper.increment))
      if (next !== stepper.value) stepper.changed(next)
    }

    PanelActionButton {
      iconText: "󰍴"
      tooltipText: "Less"
      foreground: root.foreground
      fontFamily: root.fontFamily
      enabled: stepper.value > stepper.low
      onClicked: stepper.step(-1)
    }

    Text {
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      width: Math.max(Style.space(28), Math.round(Style.font.body * 2.6))
      horizontalAlignment: Text.AlignHCenter
      text: String(stepper.value)
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
      font.bold: true
    }

    PanelActionButton {
      iconText: "󰐕"
      tooltipText: "More"
      foreground: root.foreground
      fontFamily: root.fontFamily
      enabled: stepper.value < stepper.high
      onClicked: stepper.step(1)
    }
  }

  // Dim caption under a settings control.
  component SettingsCaption: Text {
    property color tint: root.dim
    width: parent ? parent.width : 0
    textFormat: Text.PlainText
    color: tint
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }

  // A labeled percent slider for the Thresholds page. PanelSlider snaps whole
  // numbers itself; the setting's own step is applied before it is written.
  component ThresholdSlider: Column {
    id: threshold

    property string label: ""
    property string suffix: ""
    property int value: 0
    property int low: 0
    property int high: 100
    property int stepBy: 1
    property string settingKey: ""
    // The value shown while a drag is in flight; persisted once it settles.
    property int pendingValue: -1

    width: parent ? parent.width : 0
    spacing: Style.space(2)

    function apply(next) {
      if (threshold.settingKey === "") return
      var stepped = Math.round(next / threshold.stepBy) * threshold.stepBy
      stepped = Math.max(threshold.low, Math.min(threshold.high, stepped))
      if (stepped === threshold.value) return
      root.saveSettingLocal(threshold.settingKey, stepped)
      threshold.pendingValue = stepped
      persistTimer.restart()
    }

    function flush() {
      if (threshold.pendingValue < 0) return
      persistTimer.stop()
      root.persistSetting(threshold.settingKey)
      threshold.pendingValue = -1
    }

    Timer {
      id: persistTimer
      interval: 300
      repeat: false
      onTriggered: threshold.flush()
    }

    Row {
      width: parent.width
      spacing: Style.space(4)

      Text {
        textFormat: Text.PlainText
        width: Math.max(0, parent.width - thresholdValue.width - parent.spacing)
        text: threshold.label
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        elide: Text.ElideRight
      }

      Text {
        id: thresholdValue
        textFormat: Text.PlainText
        text: threshold.value + "%" + (threshold.suffix !== "" ? " " + threshold.suffix : "")
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
    }

    PanelSlider {
      width: parent.width
      value: threshold.value
      minimum: threshold.low
      maximum: threshold.high
      step: threshold.stepBy
      integer: true
      bar: root.bar

      onMoved: function(next) { threshold.apply(next) }
      onReleased: function(next) {
        threshold.apply(next)
        threshold.flush()
      }
    }
  }

  // An optional path or command on the Advanced page; writes on Enter or when
  // the field loses focus. The choose button opens a file/folder picker when
  // zenity or kdialog is available.
  component PathFieldRow: Row {
    id: pathRow

    property string label: ""
    property string value: ""
    property string placeholder: ""
    property string settingKey: ""
    property bool directory: false

    width: parent ? parent.width : 0
    spacing: Style.space(6)

    function persist() {
      var next = pathField.text.trim()
      if (next !== pathRow.value) root.saveSetting(pathRow.settingKey, next)
    }

    function choose() {
      if (chooseProc.running) return
      chooseProc.picked = ""
      var script = pathRow.directory
        ? "if command -v zenity >/dev/null 2>&1; then exec zenity --file-selection --directory --title='Choose a folder' 2>/dev/null; " +
          "elif command -v kdialog >/dev/null 2>&1; then exec kdialog --getexistingdirectory \"$HOME\" 2>/dev/null; else exit 127; fi"
        : "if command -v zenity >/dev/null 2>&1; then exec zenity --file-selection --title='Choose a file' 2>/dev/null; " +
          "elif command -v kdialog >/dev/null 2>&1; then exec kdialog --getopenfilename \"$HOME\" 2>/dev/null; else exit 127; fi"
      chooseProc.command = ["/bin/sh", "-lc", script]
      chooseProc.running = true
    }

    Process {
      id: chooseProc
      property string picked: ""
      stdout: StdioCollector {
        waitForEnd: true
        onStreamFinished: chooseProc.picked = text.trim()
      }
      stderr: StdioCollector {}
      onExited: function(exitCode) {
        var picked = String(chooseProc.picked || "").trim()
        chooseProc.picked = ""
        if (exitCode !== 0 || picked === "") return
        pathField.text = picked
        pathRow.persist()
      }
    }

    Text {
      id: pathLabel
      textFormat: Text.PlainText
      width: Math.max(0, Math.round(parent.width * 0.34))
      anchors.verticalCenter: parent.verticalCenter
      text: pathRow.label
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      elide: Text.ElideRight
    }

    TextField {
      id: pathField
      width: Math.max(0, parent.width - pathLabel.width - chooseButton.width - parent.spacing * 2)
      text: pathRow.value
      placeholderText: pathRow.placeholder
      foreground: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
      horizontalPadding: Style.spacing.controlGap
      verticalPadding: Style.spacing.controlPaddingY
      onActiveFocusChanged: {
        if (activeFocus) root.settingsFocusItem = pathField
        else if (root.settingsFocusItem === pathField) root.settingsFocusItem = null
      }
      onEditingFinished: pathRow.persist()
      onAccepted: {
        pathRow.persist()
        keyCatcher.forceActiveFocus()
      }
      Keys.onEscapePressed: {
        pathField.text = pathRow.value
        keyCatcher.forceActiveFocus()
      }
    }

    PanelActionButton {
      id: chooseButton
      iconText: "󰉋"
      tooltipText: pathRow.directory ? "Choose a folder" : "Choose a file"
      foreground: root.foreground
      fontFamily: root.fontFamily
      anchors.verticalCenter: parent.verticalCenter
      onClicked: pathRow.choose()
    }
  }

  component ProviderSection: Column {
    id: section
    property var provider: null
    width: parent ? parent.width : 0
    spacing: Style.space(8)

    function sectionWindows() {
      return section.provider
        ? Model.windowsFor(section.provider, root.history, root.warnPercent, root.criticalPercent, root.orOptions)
        : []
    }

    PanelSeparator { foreground: root.foreground; visible: section.provider !== null }

    Item {
      id: sectionHeaderWrap
      width: parent.width
      implicitHeight: sectionHeader.implicitHeight

    MouseArea {
      id: sectionDrag
      anchors.fill: parent
      hoverEnabled: true
      preventStealing: true
      cursorShape: pressed ? Qt.ClosedHandCursor : Qt.OpenHandCursor
      onPressed: function(mouse) {
        root.startSectionDrag(section.provider ? section.provider.id : "", sectionDrag, mouse)
      }
      onPositionChanged: function(mouse) {
        if (pressed) root.updateSectionDrag(sectionDrag, mouse)
      }
      onReleased: function(mouse) { root.endSectionDrag() }
      onCanceled: root.cancelSectionDrag()
    }

    Row {
      id: sectionHeader
      width: parent.width
      spacing: Style.space(10)

      ProviderMark {
        id: sectionMark
        anchors.verticalCenter: parent.verticalCenter
        providerId: section.provider ? section.provider.id : ""
        markSize: Style.font.display
        color: root.foreground
      }

      Column {
        width: Math.max(0, sectionHeader.width - sectionMark.width
          - sectionGrip.width - sectionHeader.spacing * 2)
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(2)

        Text {
          textFormat: Text.PlainText
          width: parent.width
          text: section.provider ? section.provider.name : ""
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.subtitle
          font.bold: true
          elide: Text.ElideRight
        }

        Text {
          textFormat: Text.PlainText
          width: parent.width
          visible: text !== ""
          text: {
            if (!section.provider) return ""
            var parts = []
            if (section.provider.tier !== "") parts.push(section.provider.tier)
            if (section.provider.status !== "") parts.push(section.provider.status)
            return parts.join(" · ")
          }
          color: section.provider && section.provider.status !== "" && sectionWindows().length === 0
            ? root.stateColor("warning")
            : root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          elide: Text.ElideRight
        }
      }

      Text {
        id: sectionGrip
        textFormat: Text.PlainText
        anchors.verticalCenter: parent.verticalCenter
        text: "⠿"
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
    }
    }

    Text {
      textFormat: Text.PlainText
      width: parent.width
      visible: section.provider && section.provider.hint !== "" && sectionWindows().length === 0
      text: section.provider ? section.provider.hint : ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      wrapMode: Text.WordWrap
    }

    Text {
      textFormat: Text.PlainText
      width: parent.width
      visible: root.showActivity && text !== ""
      text: Model.activityText(section.provider)
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      elide: Text.ElideRight
    }

    Column {
      width: parent.width
      spacing: Style.space(8)

      Repeater {
        model: sectionWindows()

        delegate: Column {
          width: parent.width
          spacing: Style.space(3)

          Item {
            width: parent.width
            implicitHeight: Math.max(windowLabel.implicitHeight, windowValue.implicitHeight)

            Text {
              id: windowLabel
              textFormat: Text.PlainText
              anchors.left: parent.left
              anchors.verticalCenter: parent.verticalCenter
              width: parent.width - windowValue.width - Style.space(12)
              text: modelData.detail
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              elide: Text.ElideRight
            }

            Text {
              id: windowValue
              textFormat: Text.PlainText
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              text: Model.windowValueText(modelData)
              color: root.stateColor(modelData.color)
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              font.bold: true
            }
          }

          MeterBar {
            visible: modelData.mode === "meter"
            percent: modelData.fillPercent
            fill: root.stateColor(modelData.color)
          }

          Text {
            textFormat: Text.PlainText
            width: parent.width
            visible: text !== ""
            text: Model.windowCaption(modelData, root.nowMs, root.orOptions)
            color: modelData.over ? root.stateColor("yellow") : root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            wrapMode: Text.WordWrap
          }
        }
      }
    }

    Row {
      width: parent.width
      visible: section.provider !== null && section.provider.money !== null && moneyText.text !== ""
      spacing: Style.space(8)

      Text {
        id: moneyText
        textFormat: Text.PlainText
        width: parent.width
        text: section.provider ? Model.moneySummary(section.provider.money) : ""
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        wrapMode: Text.WordWrap
      }
    }

    Column {
      width: parent.width
      spacing: Style.space(6)
      visible: section.provider !== null && section.provider.budgets.length > 0

      PanelSectionHeader {
        foreground: root.foreground
        fontFamily: root.fontFamily
        text: "Console budgets"
      }

      Repeater {
        model: section.provider ? section.provider.budgets : []

        delegate: Column {
          width: parent.width
          spacing: Style.space(3)

          Item {
            width: parent.width
            implicitHeight: Math.max(budgetLabel.implicitHeight, budgetValue.implicitHeight)

            Text {
              id: budgetLabel
              textFormat: Text.PlainText
              anchors.left: parent.left
              anchors.verticalCenter: parent.verticalCenter
              width: parent.width - budgetValue.width - Style.space(12)
              text: modelData.id
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              elide: Text.ElideRight
            }

            Text {
              id: budgetValue
              textFormat: Text.PlainText
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              text: Model.formatCurrency(modelData.spent) + " / " + Model.formatCurrency(modelData.limit)
              color: root.stateColor(Model.budgetState(modelData, section.provider,
                root.warnPercent, root.criticalPercent, root.orOptions))
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              font.bold: true
            }
          }

          MeterBar {
            percent: modelData.percent
            fill: root.stateColor(Model.budgetState(modelData, section.provider,
              root.warnPercent, root.criticalPercent, root.orOptions))
          }
        }
      }
    }

    Text {
      textFormat: Text.PlainText
      width: parent.width
      visible: section.provider !== null && section.provider.error !== ""
      text: section.provider ? section.provider.error : ""
      color: root.stateColor("warning")
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      wrapMode: Text.WordWrap
    }

  }
}
