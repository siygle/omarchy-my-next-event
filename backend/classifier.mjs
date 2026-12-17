// Event classification (meeting services, notes, location, focus) and custom action rules.

const URL_RE = /(?:https?|obsidian|zoommtg|msteams|slack|notion):\/\/[^\s<>"'()[\]{}]+/gi

const MEETING_PATTERNS = [
  ["google_meet", "Google Meet", /https?:\/\/meet\.google\.com\/[a-z0-9-]+/i],
  ["zoom", "Zoom", /(?:https?:\/\/(?:[a-z0-9-]+\.)?zoom\.(?:us|com)\/(?:j|my|w|wc)\/[^\s<>"']+|zoommtg:\/\/[^\s<>"']+)/i],
  ["teams", "Microsoft Teams", /(?:https?:\/\/teams\.(?:microsoft|live)\.com\/[^\s<>"']+|msteams:\/\/[^\s<>"']+)/i],
  ["webex", "Webex", /https?:\/\/(?:[a-z0-9-]+\.)?webex\.com\/(?:meet|join|wbxmjs)[^\s<>"']*/i],
  ["jitsi", "Jitsi Meet", /https?:\/\/meet\.jit\.si\/[^\s<>"']+/i],
  ["slack_huddle", "Slack Huddle", /(?:https?:\/\/app\.slack\.com\/huddle\/[^\s<>"']+|slack:\/\/[^\s<>"']+)/i],
  ["discord", "Discord", /https?:\/\/(?:discord\.gg|discord\.com\/channels)\/[^\s<>"']+/i],
  ["custom_video", "Video Call", /https?:\/\/(?:whereby\.com|cal\.com\/video|gather\.town\/app)\/[^\s<>"']+/i],
]

const NOTE_PATTERNS = [
  ["obsidian", "Obsidian", /obsidian:\/\/[^\s<>"']+/i],
  ["notion", "Notion", /(?:https?:\/\/(?:www\.)?notion\.(?:so|site)\/[^\s<>"']+|notion:\/\/[^\s<>"']+)/i],
  ["google_docs", "Google Docs", /https?:\/\/docs\.google\.com\/(?:document|spreadsheets|presentation)\/[^\s<>"']+/i],
  ["confluence", "Confluence", /https?:\/\/[a-z0-9-]+\.atlassian\.net\/wiki\/[^\s<>"']+/i],
  ["hackmd", "HackMD", /https?:\/\/hackmd\.io\/[^\s<>"']+/i],
  ["craft", "Craft", /https?:\/\/(?:docs\.)?craft\.do\/[^\s<>"']+/i],
  ["coda", "Coda", /https?:\/\/coda\.io\/[^\s<>"']+/i],
  ["linear", "Linear", /https?:\/\/linear\.app\/[^\s<>"']+/i],
  ["github", "GitHub", /https?:\/\/github\.com\/[^\s<>"']+\/(?:issues|pull|discussions)\/[^\s<>"']+/i],
]

const FOCUS_KEYWORDS_RE = /\b(focus|deep\s*work|no\s*meetings?|heads?\s*down|coding\s*block|study|writing\s*block)\b|專注|深度工作/i
const VIRTUAL_LOCATION_RE = /^(online|remote|virtual|zoom|google\s*meet|teams|microsoft\s*teams|webex|slack|phone|call|tbd|n\/a|-)$/i

function stripTrailingPunct(url) {
  return url.replace(/[.,;:!?)"'`>]+$/, "")
}

function extractUrls(event) {
  const candidates = []
  for (const key of ["conferenceUrls", "attachmentUrls"]) {
    const list = event[key]
    if (Array.isArray(list)) {
      for (const u of list) {
        if (typeof u === "string" && u.trim()) candidates.push(stripTrailingPunct(u.trim()))
      }
    }
  }
  for (const key of ["location", "description", "eventUrl"]) {
    const text = String(event[key] || "")
    const matches = text.match(URL_RE) || []
    for (const u of matches) candidates.push(stripTrailingPunct(u))
  }
  return [...new Set(candidates)]
}

function detectMeeting(urls, conferenceUrls) {
  for (const u of urls) {
    for (const [key, label, pattern] of MEETING_PATTERNS) {
      if (pattern.test(u)) return { key, label, url: u }
    }
  }
  for (const u of conferenceUrls) {
    try {
      const parsed = new URL(u)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return { key: "custom_video", label: "Video Call", url: u }
      }
    } catch {}
  }
  return { key: "", label: "", url: "" }
}

function detectNote(urls) {
  for (const u of urls) {
    for (const [key, label, pattern] of NOTE_PATTERNS) {
      if (pattern.test(u)) return { key, label, url: u }
    }
  }
  return { key: "", label: "", url: "" }
}

function detectPhysicalLocation(event) {
  const loc = String(event.location || "").trim()
  if (!loc) return ""
  if (/^(?:https?|obsidian|zoommtg|msteams|slack|notion):\/\/[^\s]+$/i.test(loc)) return ""
  if (VIRTUAL_LOCATION_RE.test(loc)) return ""
  const cleaned = loc.replace(URL_RE, "").replace(/^[\s()[\]\-|,]+|[\s()[\]\-|,]+$/g, "")
  if (!cleaned || VIRTUAL_LOCATION_RE.test(cleaned)) return ""
  return cleaned
}

function slugify(text) {
  const s = String(text || "").replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/[-\s]+/g, "-")
  return s.slice(0, 64) || "meeting"
}

export function buildTemplateVars(event) {
  const startIso = String(event.startIso || "")
  let datePart = startIso.slice(0, 10)
  let timePart = startIso.slice(11, 16)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart) && event.startEpoch) {
    const d = new Date(Number(event.startEpoch) * 1000)
    const pad = (n) => String(n).padStart(2, "0")
    datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    timePart = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  const title = String(event.title || "")
  const location = String(event.physicalLocation || event.location || "")
  return {
    title,
    title_url: encodeURIComponent(title),
    title_slug: slugify(title),
    start_iso: startIso,
    date: datePart,
    time: timePart,
    calendar: String(event.calendarName || ""),
    location,
    location_url: encodeURIComponent(location),
    meeting_url: String(event.meetingUrl || ""),
    note_url: String(event.noteUrl || ""),
    event_url: String(event.eventUrl || ""),
    event_type: String(event.eventType || "general"),
    meeting_service: String(event.meetingService || ""),
    description: String(event.description || "").slice(0, 500),
  }
}

function matchText(haystack, needle, useRegex) {
  if (!needle) return true
  if (useRegex) {
    try {
      return new RegExp(needle, "i").test(haystack)
    } catch {
      return false
    }
  }
  return haystack.toLowerCase().includes(needle.toLowerCase())
}

export function ruleMatches(rule, event) {
  if (rule.enabled === false) return false
  const m = rule.match || {}
  const evTypes = Array.isArray(m.eventTypes) ? m.eventTypes : []
  if (evTypes.length && !evTypes.includes(event.eventType)) return false
  const services = Array.isArray(m.meetingServices) ? m.meetingServices : []
  if (services.length && !services.includes(event.meetingService)) return false
  const useRegex = Boolean(m.useRegex)
  if (!matchText(String(event.title || ""), String(m.titleContains || ""), useRegex)) return false
  if (!matchText(String(event.calendarName || ""), String(m.calendarContains || ""), useRegex)) return false
  if (!matchText(String(event.description || ""), String(m.descriptionContains || ""), useRegex)) return false
  if (!matchText(String(event.location || ""), String(m.locationContains || ""), useRegex)) return false
  return true
}

export function classifyEvent(event, config) {
  const enriched = { ...event }
  const urls = extractUrls(enriched)
  const conferenceUrls = Array.isArray(enriched.conferenceUrls) ? enriched.conferenceUrls : []

  const meeting = detectMeeting(urls, conferenceUrls)
  const note = detectNote(urls)
  const physicalLocation = detectPhysicalLocation(enriched)

  let eventType = "general"
  if (enriched.allDay) eventType = "all_day"
  else if (meeting.url) eventType = "meeting"
  else if (note.url) eventType = "note"
  else if (FOCUS_KEYWORDS_RE.test(String(enriched.title || ""))) eventType = "focus"
  else if (physicalLocation) eventType = "location"

  enriched.eventType = eventType
  enriched.meetingService = meeting.key
  enriched.meetingServiceLabel = meeting.label
  enriched.meetingUrl = meeting.url
  enriched.noteService = note.key
  enriched.noteServiceLabel = note.label
  enriched.noteUrl = note.url
  enriched.physicalLocation = physicalLocation

  const actions = []

  if (meeting.url) {
    actions.push({
      id: "builtin:join_meeting",
      kind: "open_url",
      label: `Join ${meeting.label}`,
      icon: "video",
      template: meeting.url,
      source: "builtin",
      isPrimary: false,
    })
  }

  if (note.url) {
    actions.push({
      id: "builtin:open_note",
      kind: "open_url",
      label: `Open ${note.label}`,
      icon: "note",
      template: note.url,
      source: "builtin",
      isPrimary: false,
    })
  }

  if (physicalLocation) {
    actions.push({
      id: "builtin:open_maps",
      kind: "open_url",
      label: "Open Maps",
      icon: "map",
      template: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(physicalLocation)}`,
      source: "builtin",
      isPrimary: false,
    })
  }

  const vault = String(config?.obsidianVault || "").trim()
  if (vault && ["meeting", "note", "focus"].includes(eventType)) {
    actions.push({
      id: "builtin:obsidian_note",
      kind: "obsidian_note",
      label: "Obsidian Note",
      icon: "notebook",
      template: "Meetings/{date} {title}",
      vault,
      source: "builtin",
      isPrimary: false,
    })
  }

  const rules = [...(config?.rules || [])].sort((a, b) => Number(b.priority ?? 50) - Number(a.priority ?? 50))
  let primaryRuleId = null
  for (const rule of rules) {
    if (!ruleMatches(rule, enriched)) continue
    const act = rule.action || {}
    const actionId = `rule:${rule.id}`
    actions.push({
      id: actionId,
      kind: act.kind || "open_url",
      label: act.label || rule.name || "Run",
      icon: act.icon || "bolt",
      template: act.template || "",
      vault: act.vault || vault,
      source: "rule",
      ruleId: rule.id,
      isPrimary: false,
    })
    if (rule.primary && primaryRuleId === null) primaryRuleId = actionId
  }

  if (meeting.url) {
    actions.push({
      id: "builtin:copy_meeting_link",
      kind: "copy_text",
      label: "Copy Link",
      icon: "link",
      template: meeting.url,
      source: "builtin",
      isPrimary: false,
    })
  } else if (enriched.eventUrl) {
    actions.push({
      id: "builtin:open_event",
      kind: "open_url",
      label: "Open Event",
      icon: "open",
      template: String(enriched.eventUrl),
      source: "builtin",
      isPrimary: false,
    })
  }

  const prefs = config?.preferredActionByType || {}
  const preferredId = String(prefs[eventType] || "auto")

  let chosenIdx = -1
  if (preferredId !== "auto") {
    chosenIdx = actions.findIndex((a) => a.id === preferredId)
  }
  if (chosenIdx < 0 && primaryRuleId !== null) {
    chosenIdx = actions.findIndex((a) => a.id === primaryRuleId)
  }
  if (chosenIdx < 0 && actions.length > 0) chosenIdx = 0

  if (chosenIdx >= 0) {
    const [primaryAction] = actions.splice(chosenIdx, 1)
    primaryAction.isPrimary = true
    actions.unshift(primaryAction)
    enriched.primaryAction = primaryAction
  } else {
    enriched.primaryAction = null
  }

  enriched.actions = actions
  return enriched
}
