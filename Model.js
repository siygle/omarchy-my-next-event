.pragma library

// Pure JS helpers for My Next Event (no QML object dependencies, unit-testable).

var ICONS = {
  calendar: "\u{F00ED}",       // nf-md-calendar
  calendarClock: "\u{F00F0}",  // nf-md-calendar_clock
  calendarBlank: "\u{F00EE}",  // nf-md-calendar_blank
  calendarAlert: "\u{F0A31}",  // nf-md-calendar_alert
  video: "\u{F0567}",          // nf-md-video
  note: "\u{F039E}",           // nf-md-note_text
  notebook: "\u{F082E}",       // nf-md-notebook
  map: "\u{F034E}",            // nf-md-map_marker
  focus: "\u{F0150}",          // nf-md-clock_outline
  bolt: "\u{F140B}",           // nf-md-lightning_bolt
  link: "\u{F0339}",           // nf-md-link_variant
  open: "\u{F03CC}",           // nf-md-open_in_new
  terminal: "\u{F018D}",       // nf-md-console
  bell: "\u{F009C}",           // nf-md-bell_outline
  refresh: "\u{F0450}",        // nf-md-refresh
  plus: "\u{F0415}",           // nf-md-plus
  trash: "\u{F0A7A}",          // nf-md-trash_can_outline
  check: "\u{F012C}",          // nf-md-check
  close: "\u{F0156}",          // nf-md-close
  cog: "\u{F0493}",            // nf-md-cog
  play: "\u{F040A}",           // nf-md-play
  google: "\u{F02AD}",         // nf-md-google
  microsoft: "\u{F0372}",      // nf-md-microsoft
  apple: "\u{F0035}",          // nf-md-apple
  cloudSync: "\u{F063F}",      // nf-md-cloud_sync
  arrowLeft: "\u{F004D}",      // nf-md-arrow_left
  arrowRight: "\u{F0054}",     // nf-md-arrow_right
  chevronDown: "\u{F0140}",    // nf-md-chevron_down
  star: "\u{F04CE}",           // nf-md-star
  starOutline: "\u{F04D2}",    // nf-md-star_outline
  tune: "\u{F062E}"            // nf-md-tune
}

function colorOr(c, fallback) {
  if (c === undefined || c === null || c === "") return fallback
  return c
}

function numOr(v, fallback) {
  var n = Number(v)
  return (isFinite(n) && v !== undefined && v !== null && v !== "") ? n : fallback
}

// Neutralize untrusted text before passing into any external sink (tooltips,
// desktop notifications, or Omarchy-owned components whose Text.textFormat
// cannot be controlled). Replaces markup delimiters and control characters.
function neutralizeText(value, maxLen) {
  var limit = maxLen > 0 ? maxLen : 240
  var s = String(value === undefined || value === null ? "" : value)
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
  s = s.replace(/&/g, "＆").replace(/</g, "‹").replace(/>/g, "›")
  s = s.replace(/\s+/g, " ").trim()
  if (s.length > limit) s = s.slice(0, Math.max(1, limit - 1)).trim() + "…"
  return s
}

function truncateText(value, maxLen) {
  var s = String(value || "").replace(/\s+/g, " ").trim()
  var limit = maxLen > 0 ? maxLen : 24
  if (s.length <= limit) return s
  return s.slice(0, Math.max(1, limit - 1)).trim() + "…"
}

function iconForEvent(ev) {
  if (!ev) return ICONS.calendarBlank
  var t = String(ev.eventType || "general")
  if (t === "meeting") return ICONS.video
  if (t === "note") return ICONS.note
  if (t === "location") return ICONS.map
  if (t === "focus") return ICONS.focus
  return ICONS.calendarClock
}

function iconForAction(iconKey) {
  var k = String(iconKey || "")
  if (ICONS[k]) return ICONS[k]
  if (k.length > 0 && k.codePointAt(0) > 0x2000) return k
  return ICONS.bolt
}

function iconForProvider(provider) {
  var p = String(provider || "")
  if (p === "google_oauth") return ICONS.google
  if (p === "microsoft_oauth") return ICONS.microsoft
  if (p === "icloud_caldav") return ICONS.apple
  if (p === "caldav") return ICONS.cloudSync
  return ICONS.calendar
}

function providerLabel(provider) {
  switch (String(provider || "")) {
    case "google_oauth": return "Google Calendar (OAuth)"
    case "microsoft_oauth": return "Microsoft Outlook (OAuth)"
    case "icloud_caldav": return "Apple iCloud (CalDAV)"
    case "caldav": return "CalDAV"
    case "ics_url": return "ICS / Webcal URL"
    case "ics_file": return "Local .ics File"
    default: return String(provider || "Calendar")
  }
}

function isEventLive(ev, nowSec) {
  if (!ev) return false
  return Number(ev.startEpoch) <= nowSec && Number(ev.endEpoch) > nowSec
}

function isEventUrgent(ev, nowSec, urgentMinutes) {
  if (!ev || ev.allDay) return false
  if (isEventLive(ev, nowSec)) return true
  var diff = Number(ev.startEpoch) - nowSec
  var thresh = Math.max(1, Number(urgentMinutes || 10)) * 60
  return diff >= 0 && diff <= thresh
}

function eventProgress(ev, nowSec) {
  if (!ev || ev.allDay) return 0
  var start = Number(ev.startEpoch)
  var end = Number(ev.endEpoch)
  if (end <= start || nowSec <= start) return 0
  if (nowSec >= end) return 1
  return (nowSec - start) / (end - start)
}

function selectNextEvent(events, nowSec, showAllDay) {
  if (!events || !events.length) return null
  var live = []
  var upcoming = []
  for (var i = 0; i < events.length; i++) {
    var ev = events[i]
    if (!ev) continue
    if (Number(ev.endEpoch) <= nowSec) continue
    if (!showAllDay && ev.allDay) continue
    if (Number(ev.startEpoch) <= nowSec) live.push(ev)
    else upcoming.push(ev)
  }
  if (live.length > 0) return live[0]
  if (upcoming.length > 0) return upcoming[0]
  return null
}

function formatShortDelta(seconds, fmtNum, tFn) {
  var s = Math.max(0, Math.floor(seconds))
  var totalMin = Math.ceil(s / 60)
  if (totalMin <= 1) return tFn ? tFn("time.now") : "Now"
  if (totalMin < 60) {
    var mStr = fmtNum ? fmtNum(totalMin) : String(totalMin)
    return tFn ? tFn("time.shortMinutes").replace("%1", mStr) : (mStr + "m")
  }
  var hrs = Math.floor(totalMin / 60)
  var remMin = totalMin % 60
  if (hrs < 24) {
    var hStr = fmtNum ? fmtNum(hrs) : String(hrs)
    if (remMin === 0) return tFn ? tFn("time.shortHours").replace("%1", hStr) : (hStr + "h")
    var rmStr = fmtNum ? fmtNum(remMin) : String(remMin)
    return tFn
      ? tFn("time.shortHoursMinutes").replace("%1", hStr).replace("%2", rmStr)
      : (hStr + "h" + rmStr + "m")
  }
  var days = Math.floor(hrs / 24)
  var dStr = fmtNum ? fmtNum(days) : String(days)
  return tFn ? tFn("time.shortDays").replace("%1", dStr) : (dStr + "d")
}

// Compact bar readout: quiet icon-only when free, informative when an event is ahead.
function formatBarLabel(ev, nowSec, maxChars, vertical, fmtNum, tFn) {
  if (!ev) return ICONS.calendarBlank
  var icon = iconForEvent(ev)
  if (ev.allDay) {
    var ad = tFn ? tFn("time.allDay") : "All day"
    if (vertical) return icon + "\n" + ad
    return icon + " " + truncateText(ev.title, maxChars)
  }
  var live = isEventLive(ev, nowSec)
  var delta = live
    ? (tFn ? tFn("time.live") : "Now")
    : formatShortDelta(Number(ev.startEpoch) - nowSec, fmtNum, tFn)
  if (vertical) return icon + "\n" + delta
  var title = truncateText(ev.title, maxChars)
  return icon + " " + delta + " · " + title
}

function formatTooltip(ev, nowSec, timeRangeText, tFn) {
  if (!ev) {
    return neutralizeText(tFn ? tFn("tooltip.empty") : "My Next Event — No upcoming events (Click to configure)", 200)
  }
  var title = neutralizeText(ev.title, 100)
  var cal = neutralizeText(ev.calendarName || "", 48)
  var primary = ev.primaryAction && ev.primaryAction.label ? neutralizeText(ev.primaryAction.label, 48) : ""
  var line1 = title + (timeRangeText ? " (" + neutralizeText(timeRangeText, 48) + ")" : "")
  var parts = [line1]
  if (cal) parts.push(cal)
  if (primary) {
    var hint = tFn ? tFn("tooltip.rightClickAction").replace("%1", primary) : ("Right-click: " + primary)
    parts.push(neutralizeText(hint, 80))
  }
  return parts.join(" · ")
}

function groupEventsByDay(events, nowMs, locale, tFn) {
  var nowDate = new Date(nowMs)
  var todayKey = nowDate.getFullYear() + "-" + nowDate.getMonth() + "-" + nowDate.getDate()
  var tmrw = new Date(nowMs + 86400000)
  var tmrwKey = tmrw.getFullYear() + "-" + tmrw.getMonth() + "-" + tmrw.getDate()

  var groups = []
  var byKey = {}
  for (var i = 0; i < (events ? events.length : 0); i++) {
    var ev = events[i]
    if (!ev) continue
    if (Number(ev.endEpoch) * 1000 <= nowMs) continue
    var d = new Date(Number(ev.startEpoch) * 1000)
    var k = d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate()
    if (!byKey[k]) {
      var label = ""
      if (k === todayKey) label = tFn ? tFn("day.today") : "Today"
      else if (k === tmrwKey) label = tFn ? tFn("day.tomorrow") : "Tomorrow"
      else label = locale ? d.toLocaleDateString(locale, "ddd d MMM") : d.toDateString()
      byKey[k] = { key: k, label: label, items: [] }
      groups.push(byKey[k])
    }
    byKey[k].items.push(ev)
  }
  return groups
}

function formatStartTime(ev, locale, tFn) {
  if (!ev) return ""
  if (ev.allDay) return tFn ? tFn("time.allDayShort") : "ALL"
  var sd = new Date(Number(ev.startEpoch) * 1000)
  if (locale) return sd.toLocaleTimeString(locale, "HH:mm")
  function pad(n) { return n < 10 ? "0" + n : String(n) }
  return pad(sd.getHours()) + ":" + pad(sd.getMinutes())
}

function formatTimeRange(ev, locale, tFn) {
  if (!ev) return ""
  if (ev.allDay) return tFn ? tFn("time.allDay") : "All day"
  var sd = new Date(Number(ev.startEpoch) * 1000)
  var ed = new Date(Number(ev.endEpoch) * 1000)
  if (locale) {
    return sd.toLocaleTimeString(locale, "HH:mm") + " – " + ed.toLocaleTimeString(locale, "HH:mm")
  }
  function pad(n) { return n < 10 ? "0" + n : String(n) }
  return pad(sd.getHours()) + ":" + pad(sd.getMinutes()) + " – " + pad(ed.getHours()) + ":" + pad(ed.getMinutes())
}

function eventTypeBadge(ev, tFn) {
  if (!ev) return ""
  if (ev.eventType === "meeting") return ev.meetingServiceLabel || (tFn ? tFn("type.meeting") : "Meeting")
  if (ev.eventType === "note") return ev.noteServiceLabel || (tFn ? tFn("type.note") : "Note")
  if (ev.eventType === "location") return tFn ? tFn("type.location") : "In Person"
  if (ev.eventType === "focus") return tFn ? tFn("type.focus") : "Focus"
  if (ev.eventType === "all_day") return tFn ? tFn("type.allDay") : "All Day"
  return tFn ? tFn("type.general") : "Event"
}

function eventMetaLine(ev, tFn) {
  if (!ev) return ""
  var parts = []
  if (ev.eventType === "meeting" && ev.meetingServiceLabel) parts.push(ev.meetingServiceLabel)
  else if (ev.eventType === "note" && ev.noteServiceLabel) parts.push(ev.noteServiceLabel)
  else if (ev.physicalLocation) parts.push(ev.physicalLocation)
  else if (ev.eventType === "focus") parts.push(tFn ? tFn("type.focus") : "Focus")
  if (ev.calendarName) parts.push(ev.calendarName)
  return parts.join(" · ")
}
