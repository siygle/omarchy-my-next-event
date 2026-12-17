import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model

// Controller owning calendar sync, config/source/rule mutations, OAuth login,
// action execution, countdown ticks, and optional desktop reminders.
// Every subprocess call passes an explicit argv array (never shell-interpolated)
// and sends secrets/JSON over stdin.
Item {
  id: ctl
  visible: false

  property bool demoMode: false
  property bool syncing: false
  property bool authInProgress: false
  property string authSourceId: ""
  property string lastError: ""
  property string statusBanner: ""
  property string syncedAt: ""
  property int syncedEpoch: 0
  property real nowMs: Date.now()
  property var events: []
  property var sources: []
  property var errors: ({})
  property var config: ({
    refreshMinutes: 5,
    lookaheadHours: 48,
    urgentMinutes: 10,
    showAllDay: false,
    maxBarTitleChars: 24,
    notifyBeforeMinutes: 5,
    obsidianVault: "",
    preferredActionByType: {
      meeting: "auto",
      note: "auto",
      location: "auto",
      focus: "auto",
      general: "auto"
    },
    sources: [],
    rules: []
  })

  // Track notified event IDs so each event notifies at most once per session
  property var notifiedIds: ({})
  property string _pendingStdin: ""
  property var _pendingCallback: null
  property var _queue: []
  property bool _busyRunner: false

  readonly property string cliPath: String(Qt.resolvedUrl("bin/mne-cli")).replace(/^file:\/\//, "")
  readonly property int nowSec: Math.floor(nowMs / 1000)
  readonly property bool hasEnabledSources: {
    var list = ctl.sources || []
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].enabled) return true
    return false
  }
  readonly property var nextEvent: Model.selectNextEvent(ctl.events, ctl.nowSec, Boolean(ctl.config && ctl.config.showAllDay))
  readonly property bool nextUrgent: Model.isEventUrgent(ctl.nextEvent, ctl.nowSec, ctl.config ? ctl.config.urgentMinutes : 10)
  readonly property bool nextLive: Model.isEventLive(ctl.nextEvent, ctl.nowSec)

  signal actionExecuted(bool ok, string message)
  signal authFinished(bool ok, string message)

  function _applyPayload(data) {
    if (!data || typeof data !== "object") return
    if (data.config) ctl.config = data.config
    if (Array.isArray(data.sources)) ctl.sources = data.sources
    if (Array.isArray(data.events)) ctl.events = data.events
    if (data.errors && typeof data.errors === "object") ctl.errors = data.errors
    if (typeof data.syncedAt === "string") ctl.syncedAt = data.syncedAt
    if (typeof data.syncedEpoch === "number") ctl.syncedEpoch = data.syncedEpoch
    ctl.nowMs = Date.now()
    ctl._checkReminders()
  }

  function _enqueue(argv, stdinObj, onDone) {
    ctl._queue.push({ argv: argv, stdinText: stdinObj !== null && stdinObj !== undefined ? JSON.stringify(stdinObj) : "", onDone: onDone })
    ctl._pumpQueue()
  }

  function _pumpQueue() {
    if (ctl._busyRunner || ctl._queue.length === 0) return
    var job = ctl._queue.shift()
    ctl._busyRunner = true
    ctl._pendingStdin = job.stdinText
    ctl._pendingCallback = job.onDone
    cliProc.sawStart = false
    cliProc.ended = false
    cliProc.outDone = false
    cliProc.lastCode = -1
    cliProc.stdinEnabled = job.stdinText.length > 0
    cliProc.command = job.argv
    cliProc.running = true
    cliWatch.restart()
  }

  function _finishCli(code, outText, errText) {
    if (!ctl._busyRunner) return
    cliWatch.stop()
    var cb = ctl._pendingCallback
    ctl._pendingCallback = null
    ctl._pendingStdin = ""
    ctl._busyRunner = false
    if (cliProc.running) cliProc.running = false
    var text = String(outText || "").trim()
    var err = String(errText || "").trim()
    var parsed = null
    if (text) {
      try { parsed = JSON.parse(text) } catch (e) { err = err || String(e) }
    }
    if (cb) cb(code === 0 && parsed !== null, parsed, err)
    Qt.callLater(ctl._pumpQueue)
  }

  function loadStatus() {
    ctl._enqueue(["python3", ctl.cliPath, "status"], null, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        if (!ctl.demoMode && ctl.hasEnabledSources && ctl.events.length === 0) ctl.sync(false)
      } else if (err) {
        ctl.lastError = err
      }
    })
  }

  function sync(forceDemo) {
    var useDemo = forceDemo === true || ctl.demoMode
    ctl.syncing = true
    ctl.lastError = ""
    var argv = useDemo
      ? ["python3", ctl.cliPath, "sync", "--demo"]
      : ["python3", ctl.cliPath, "sync"]
    ctl._enqueue(argv, null, function(ok, data, err) {
      ctl.syncing = false
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        var errKeys = Object.keys(data.errors || {})
        ctl.lastError = errKeys.length > 0 ? String(data.errors[errKeys[0]]) : ""
      } else {
        ctl.lastError = err || (data && data.error ? String(data.error) : "Sync failed")
      }
    })
  }

  function setDemoMode(enabled) {
    ctl.demoMode = Boolean(enabled)
    if (ctl.demoMode) ctl.sync(true)
    else ctl.loadStatus()
  }

  function saveConfigPatch(patch, triggerSync) {
    ctl._enqueue(["python3", ctl.cliPath, "config-save"], patch, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        if (triggerSync) ctl.sync(false)
        else ctl.loadStatus()
      } else {
        ctl.lastError = err || (data && data.error ? String(data.error) : "Failed to save settings")
      }
    })
  }

  function upsertSource(sourceObj) {
    ctl._enqueue(["python3", ctl.cliPath, "source-upsert"], sourceObj, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        ctl.demoMode = false
        ctl.sync(false)
      } else {
        ctl.lastError = err || (data && data.error ? String(data.error) : "Failed to save calendar source")
      }
    })
  }

  function deleteSource(sourceId) {
    ctl._enqueue(["python3", ctl.cliPath, "source-delete", String(sourceId)], null, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        ctl.sync(false)
      } else {
        ctl.lastError = err || "Failed to delete source"
      }
    })
  }

  function upsertRule(ruleObj) {
    ctl._enqueue(["python3", ctl.cliPath, "rule-upsert"], ruleObj, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        if (ctl.demoMode) ctl.sync(true)
        else ctl.loadStatus()
      } else {
        ctl.lastError = err || (data && data.error ? String(data.error) : "Failed to save rule")
      }
    })
  }

  function deleteRule(ruleId) {
    ctl._enqueue(["python3", ctl.cliPath, "rule-delete", String(ruleId)], null, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl._applyPayload(data)
        if (ctl.demoMode) ctl.sync(true)
        else ctl.loadStatus()
      } else {
        ctl.lastError = err || "Failed to delete rule"
      }
    })
  }

  function startOAuth(sourceId) {
    if (ctl.authInProgress) return
    ctl.authInProgress = true
    ctl.authSourceId = String(sourceId)
    ctl.lastError = ""
    authProc.command = ["python3", ctl.cliPath, "auth", String(sourceId)]
    authProc.running = true
  }

  function runAction(eventObj, actionObj) {
    if (!eventObj || !actionObj) return
    ctl._enqueue(["python3", ctl.cliPath, "run-action"], { event: eventObj, action: actionObj }, function(ok, data, err) {
      if (ok && data && data.ok) {
        ctl.statusBanner = String(actionObj.label || "Done")
        bannerTimer.restart()
        ctl.actionExecuted(true, ctl.statusBanner)
      } else {
        var msg = err || (data && data.error ? String(data.error) : "Action failed")
        ctl.lastError = msg
        ctl.actionExecuted(false, msg)
      }
    })
  }

  function runPrimaryNext() {
    var ev = ctl.nextEvent
    if (ev && ev.primaryAction) {
      ctl.runAction(ev, ev.primaryAction)
      return true
    }
    ctl.sync(ctl.demoMode)
    return false
  }

  function _checkReminders() {
    var mins = ctl.config ? Number(ctl.config.notifyBeforeMinutes || 0) : 0
    if (mins <= 0 || ctl.demoMode) return
    var ev = ctl.nextEvent
    if (!ev || ev.allDay) return
    var diff = Number(ev.startEpoch) - ctl.nowSec
    if (diff > 0 && diff <= mins * 60 && !ctl.notifiedIds[ev.id]) {
      var copy = Object.assign({}, ctl.notifiedIds)
      copy[ev.id] = true
      ctl.notifiedIds = copy
      var title = Model.neutralizeText(ev.title, 80)
      var body = Model.neutralizeText(
        (ev.meetingServiceLabel ? ev.meetingServiceLabel + " · " : "") + (ev.calendarName || ""),
        140
      )
      notifyProc.command = ["omarchy-notification-send", title, body || "Starting soon"]
      notifyProc.running = true
    }
  }

  // Main serialized CLI runner
  Process {
    id: cliProc
    property bool sawStart: false
    property bool ended: false
    property bool outDone: false
    property int lastCode: -1
    function tryFinish() {
      if (cliProc.ended && cliProc.outDone) ctl._finishCli(cliProc.lastCode, cliOut.text, cliErr.text)
    }
    stdout: StdioCollector { id: cliOut; onStreamFinished: { cliProc.outDone = true; cliProc.tryFinish() } }
    stderr: StdioCollector { id: cliErr }
    onStarted: {
      cliProc.sawStart = true
      if (ctl._pendingStdin && ctl._pendingStdin.length > 0) {
        cliProc.write(ctl._pendingStdin)
        ctl._pendingStdin = ""
        cliProc.stdinEnabled = false
      }
    }
    onExited: function(exitCode) {
      cliProc.lastCode = exitCode
      cliProc.ended = true
      cliProc.tryFinish()
    }
    onRunningChanged: {
      if (cliProc.running) return
      Qt.callLater(function() {
        if (ctl._busyRunner && !cliProc.sawStart && !cliProc.ended) {
          ctl._finishCli(127, "", "Failed to start python3 backend")
        }
      })
    }
  }

  Timer {
    id: cliWatch
    interval: 25000
    onTriggered: ctl._finishCli(124, cliOut.text, "Calendar sync timed out")
  }

  // Dedicated long-lived OAuth browser flow process so it does not block regular commands
  Process {
    id: authProc
    property bool ended: false
    property bool outDone: false
    property int lastCode: -1
    function tryFinish() {
      if (!authProc.ended || !authProc.outDone) return
      ctl.authInProgress = false
      ctl.authSourceId = ""
      var parsed = null
      try { parsed = JSON.parse(String(authOut.text || "").trim()) } catch (e) {}
      if (authProc.lastCode === 0 && parsed && parsed.ok) {
        ctl.statusBanner = "Connected!"
        bannerTimer.restart()
        ctl.authFinished(true, "Connected")
        ctl.sync(false)
      } else {
        var msg = (parsed && parsed.error) ? String(parsed.error) : (String(authErr.text || "").trim() || "OAuth failed")
        ctl.lastError = msg
        ctl.authFinished(false, msg)
      }
    }
    stdout: StdioCollector { id: authOut; onStreamFinished: { authProc.outDone = true; authProc.tryFinish() } }
    stderr: StdioCollector { id: authErr }
    onStarted: { authProc.ended = false; authProc.outDone = false; authProc.lastCode = -1 }
    onExited: function(exitCode) { authProc.lastCode = exitCode; authProc.ended = true; authProc.tryFinish() }
  }

  Process {
    id: notifyProc
  }

  // Countdown ticker: runs only while events exist (idle widget starts no timer).
  Timer {
    interval: 15000
    repeat: true
    running: ctl.events.length > 0
    onTriggered: {
      ctl.nowMs = Date.now()
      ctl._checkReminders()
    }
  }

  // Periodic background sync: only runs when refreshMinutes > 0 and at least one source is enabled.
  Timer {
    interval: Math.max(1, Number(ctl.config && ctl.config.refreshMinutes ? ctl.config.refreshMinutes : 5)) * 60000
    repeat: true
    running: !ctl.demoMode && ctl.hasEnabledSources && Number(ctl.config && ctl.config.refreshMinutes ? ctl.config.refreshMinutes : 0) > 0
    onTriggered: ctl.sync(false)
  }

  Timer {
    id: bannerTimer
    interval: 2600
    onTriggered: ctl.statusBanner = ""
  }

  Component.onCompleted: {
    if (ctl.demoMode) ctl.sync(true)
    else ctl.loadStatus()
  }
}
