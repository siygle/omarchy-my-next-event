// Configuration, private secret storage (0600), and cache management.
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const MAX_SOURCES = 32
export const MAX_RULES = 64
export const MAX_TEXT_LEN = 512
export const MAX_URL_LEN = 2048
export const MAX_TEMPLATE_LEN = 1024

export const VALID_PROVIDERS = new Set([
  "google_oauth",
  "microsoft_oauth",
  "icloud_caldav",
  "caldav",
  "ics_url",
  "ics_file",
])

export const VALID_EVENT_TYPES = new Set([
  "meeting",
  "note",
  "location",
  "focus",
  "all_day",
  "general",
])

export const VALID_ACTION_KINDS = new Set([
  "open_url",
  "obsidian_note",
  "command",
  "copy_text",
  "notify",
])

export const VALID_MEETING_SERVICES = new Set([
  "google_meet",
  "zoom",
  "teams",
  "webex",
  "jitsi",
  "slack_huddle",
  "discord",
  "custom_video",
])

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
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
    general: "auto",
  },
  sources: [],
  rules: [],
})

export function configDir() {
  if (process.env.MNE_CONFIG_DIR) return process.env.MNE_CONFIG_DIR
  const root = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.join(root, "omarchy", "my-next-event")
}

export function stateDir() {
  if (process.env.MNE_STATE_DIR) return process.env.MNE_STATE_DIR
  const root = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state")
  return path.join(root, "omarchy", "my-next-event")
}

export function configPath() { return path.join(configDir(), "config.json") }
export function secretsPath() { return path.join(stateDir(), "secrets.json") }
export function cachePath() { return path.join(stateDir(), "cache.json") }

function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(dirPath, 0o700) } catch {}
}

export function atomicWriteJson(filePath, payload) {
  ensurePrivateDir(path.dirname(filePath))
  const tmpPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  )
  const content = JSON.stringify(payload, null, 2) + "\n"
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
    try { fs.chmodSync(tmpPath, 0o600) } catch {}
    fs.renameSync(tmpPath, filePath)
    try { fs.chmodSync(filePath, 0o600) } catch {}
  } catch (err) {
    try { fs.unlinkSync(tmpPath) } catch {}
    throw err
  }
}

export function readJson(filePath, fallback) {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) return fallback
    return JSON.parse(fs.readFileSync(filePath, "utf8"))
  } catch {
    return fallback
  }
}

function clampInt(val, def, lo, hi) {
  const n = Number.parseInt(String(val ?? ""), 10)
  if (!Number.isFinite(n)) return def
  return Math.max(lo, Math.min(hi, n))
}

function cleanStr(val, maxLen = MAX_TEXT_LEN) {
  if (val === undefined || val === null) return ""
  return String(val).replace(/\x00/g, "").trim().slice(0, maxLen)
}

function slugId(prefix, candidate) {
  const s = cleanStr(candidate, 64)
  if (s && /^[a-zA-Z0-9._-]{1,64}$/.test(s)) return s
  return `${prefix}-${crypto.randomBytes(4).toString("hex")}`
}

export function sanitizeSource(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const provider = cleanStr(raw.provider, 32).toLowerCase()
  if (!VALID_PROVIDERS.has(provider)) return null

  const src = {
    id: slugId("src", raw.id),
    name: cleanStr(raw.name, 80) || provider,
    provider,
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    color: cleanStr(raw.color, 16),
  }

  if (provider === "ics_url") {
    src.url = cleanStr(raw.url, MAX_URL_LEN)
  } else if (provider === "ics_file") {
    src.filePath = cleanStr(raw.filePath, MAX_URL_LEN)
  } else if (provider === "icloud_caldav" || provider === "caldav") {
    const defaultUrl = provider === "icloud_caldav" ? "https://caldav.icloud.com/" : ""
    src.url = cleanStr(raw.url || defaultUrl, MAX_URL_LEN)
    src.username = cleanStr(raw.username, 160)
    src.calendars = Array.isArray(raw.calendars)
      ? raw.calendars.slice(0, 20).map((c) => cleanStr(c, 120)).filter(Boolean)
      : []
  } else if (provider === "google_oauth") {
    src.clientId = cleanStr(raw.clientId, 256)
    src.calendarId = cleanStr(raw.calendarId || "primary", 160)
  } else if (provider === "microsoft_oauth") {
    src.clientId = cleanStr(raw.clientId, 256)
    src.tenantId = cleanStr(raw.tenantId || "common", 128)
  }
  return src
}

export function sanitizeRule(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const actionRaw = raw.action && typeof raw.action === "object" ? raw.action : {}
  const kind = cleanStr(actionRaw.kind, 32).toLowerCase()
  if (!VALID_ACTION_KINDS.has(kind)) return null
  const matchRaw = raw.match && typeof raw.match === "object" ? raw.match : {}

  const evTypes = (Array.isArray(matchRaw.eventTypes) ? matchRaw.eventTypes : [])
    .map((t) => cleanStr(t, 24).toLowerCase())
    .filter((t) => VALID_EVENT_TYPES.has(t))
  const services = (Array.isArray(matchRaw.meetingServices) ? matchRaw.meetingServices : [])
    .map((s) => cleanStr(s, 32).toLowerCase())
    .filter((s) => VALID_MEETING_SERVICES.has(s))

  return {
    id: slugId("rule", raw.id),
    name: cleanStr(raw.name, 80) || "Custom Rule",
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    primary: Boolean(raw.primary),
    priority: clampInt(raw.priority ?? 50, 50, 0, 1000),
    match: {
      eventTypes: evTypes,
      meetingServices: services,
      titleContains: cleanStr(matchRaw.titleContains, 160),
      calendarContains: cleanStr(matchRaw.calendarContains, 160),
      descriptionContains: cleanStr(matchRaw.descriptionContains, 160),
      locationContains: cleanStr(matchRaw.locationContains, 160),
      useRegex: Boolean(matchRaw.useRegex),
    },
    action: {
      kind,
      label: cleanStr(actionRaw.label, 48) || cleanStr(raw.name, 48) || "Run",
      icon: cleanStr(actionRaw.icon, 24) || "bolt",
      template: cleanStr(actionRaw.template, MAX_TEMPLATE_LEN),
      vault: cleanStr(actionRaw.vault, 120),
    },
  }
}

export function sanitizeConfig(raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  const cfg = structuredClone(DEFAULT_CONFIG)
  cfg.refreshMinutes = clampInt(input.refreshMinutes, 5, 0, 120)
  cfg.lookaheadHours = clampInt(input.lookaheadHours, 48, 1, 336)
  cfg.urgentMinutes = clampInt(input.urgentMinutes, 10, 1, 60)
  cfg.showAllDay = Boolean(input.showAllDay)
  cfg.maxBarTitleChars = clampInt(input.maxBarTitleChars, 24, 8, 60)
  cfg.notifyBeforeMinutes = clampInt(input.notifyBeforeMinutes, 5, 0, 60)
  cfg.obsidianVault = cleanStr(input.obsidianVault, 120)

  if (input.preferredActionByType && typeof input.preferredActionByType === "object") {
    for (const k of Object.keys(cfg.preferredActionByType)) {
      const val = cleanStr(input.preferredActionByType[k], 96)
      if (val) cfg.preferredActionByType[k] = val
    }
  }

  const seenSrc = new Set()
  for (const item of (Array.isArray(input.sources) ? input.sources : []).slice(0, MAX_SOURCES)) {
    const cleaned = sanitizeSource(item)
    if (cleaned && !seenSrc.has(cleaned.id)) {
      seenSrc.add(cleaned.id)
      cfg.sources.push(cleaned)
    }
  }

  const seenRules = new Set()
  for (const item of (Array.isArray(input.rules) ? input.rules : []).slice(0, MAX_RULES)) {
    const cleaned = sanitizeRule(item)
    if (cleaned && !seenRules.has(cleaned.id)) {
      seenRules.add(cleaned.id)
      cfg.rules.push(cleaned)
    }
  }
  return cfg
}

export function loadConfig() {
  return sanitizeConfig(readJson(configPath(), {}))
}

export function saveConfig(raw) {
  const cfg = sanitizeConfig(raw)
  atomicWriteJson(configPath(), cfg)
  return cfg
}

export function loadSecrets() {
  const raw = readJson(secretsPath(), {})
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (v && typeof v === "object" && !Array.isArray(v)) out[k] = v
  }
  return out
}

export function saveSecrets(data) {
  atomicWriteJson(secretsPath(), data)
}

export function getSourceSecret(sourceId) {
  return { ...(loadSecrets()[sourceId] || {}) }
}

export function setSourceSecret(sourceId, patch) {
  const all = loadSecrets()
  const cur = { ...(all[sourceId] || {}) }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete cur[k]
    else cur[String(k)] = v
  }
  all[sourceId] = cur
  saveSecrets(all)
}

export function deleteSourceSecret(sourceId) {
  const all = loadSecrets()
  if (sourceId in all) {
    delete all[sourceId]
    saveSecrets(all)
  }
}

export function loadCache() {
  const raw = readJson(cachePath(), {})
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
}

export function saveCache(data) {
  atomicWriteJson(cachePath(), data)
}
