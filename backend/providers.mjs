// Calendar providers: Google OAuth, Microsoft Graph OAuth, iCloud/CalDAV,
// share/subscribe links, ICS URLs, and local .ics files (pure Node.js stdlib).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { formatLocalIso, localTimeZone, MAX_ICS_BYTES, parseIcsEvents, zonedWallToUtcMs } from "./ics_parser.mjs"
import { getSourceSecret, setSourceSecret } from "./storage.mjs"

const HTTP_TIMEOUT_MS = 15_000
const USER_AGENT = "Omarchy-MyNextEvent/1.0"

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/calendar.readonly"

const MS_AUTH_URL = (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`
const MS_TOKEN_URL = (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`
const MS_SCOPE = "offline_access Calendars.Read"

function decodeGoogleCid(rawCid) {
  let cid = rawCid.trim()
  try { cid = decodeURIComponent(cid) } catch {}
  if (!cid) return ""
  if (cid.includes("@")) return cid
  const padded = cid + "=".repeat((4 - (cid.length % 4)) % 4)
  for (const enc of ["base64url", "base64"]) {
    try {
      const decoded = Buffer.from(padded, enc).toString("utf8").trim()
      if (decoded.includes("@") && !/[\x00-\x1f]/.test(decoded)) return decoded
    } catch {}
  }
  return cid
}

export function normalizeShareUrl(rawUrl) {
  let u = String(rawUrl || "").trim()
  if (u.toLowerCase().startsWith("webcals://")) u = "https://" + u.slice(10)
  else if (u.toLowerCase().startsWith("webcal://")) u = "https://" + u.slice(9)

  let parsed
  try {
    parsed = new URL(u)
  } catch {
    throw new Error("Remote calendar URL must use https://, webcal://, or webcals://")
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error("Remote calendar URL must use https://, webcal://, or webcals://")
  }

  const host = parsed.hostname.toLowerCase()
  if ((host === "calendar.google.com" || host === "www.google.com") && parsed.pathname.includes("/calendar/")) {
    if (parsed.pathname.includes("/ical/")) return { url: u, fromShare: false }
    let calId = ""
    if (parsed.searchParams.has("cid")) calId = decodeGoogleCid(parsed.searchParams.get("cid") || "")
    else if (parsed.searchParams.has("src")) calId = (parsed.searchParams.get("src") || "").trim()
    if (calId) {
      return {
        url: `https://calendar.google.com/calendar/ical/${encodeURIComponent(calId)}/public/basic.ics`,
        fromShare: true,
      }
    }
  }

  if (host.includes("outlook.live.com") || host.includes("outlook.office365.com") || host.includes("outlook.office.com")) {
    if (parsed.pathname.toLowerCase().includes("/calendar/") && parsed.pathname.toLowerCase().endsWith(".html")) {
      parsed.pathname = parsed.pathname.slice(0, -5) + ".ics"
      return { url: parsed.toString(), fromShare: true }
    }
  }

  return { url: u, fromShare: false }
}

export function ensureHttpsUrl(rawUrl) {
  return normalizeShareUrl(rawUrl).url
}

async function httpRequest(url, { method = "GET", headers = {}, body = undefined, maxBytes = MAX_ICS_BYTES } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS)
  try {
    const resp = await fetch(url, {
      method,
      headers: { "User-Agent": USER_AGENT, ...headers },
      body,
      signal: controller.signal,
    })

    const reader = resp.body?.getReader()
    const chunks = []
    let total = 0
    if (reader) {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          throw new Error("Calendar response exceeded size limit (5 MiB)")
        }
        chunks.push(value)
      }
    }
    const buf = Buffer.concat(chunks)
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${buf.toString("utf8").slice(0, 240)}`)
    }
    return { status: resp.status, body: buf }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// OAuth 2.0 PKCE Loopback Flow (Google Calendar & Microsoft 365)
// ---------------------------------------------------------------------------

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url")
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

async function tokenPost(url, params) {
  const body = new URLSearchParams(params).toString()
  const { body: buf } = await httpRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    maxBytes: 256 * 1024,
  })
  return JSON.parse(buf.toString("utf8"))
}

export async function runOAuthLogin(source, timeoutSec = 180) {
  const provider = source.provider
  const clientId = String(source.clientId || "").trim()
  if (!clientId) throw new Error("Missing OAuth Client ID on calendar source")
  const sec = getSourceSecret(source.id)
  const clientSecret = String(sec.clientSecret || "").trim()

  const { verifier, challenge } = pkcePair()
  const state = crypto.randomBytes(24).toString("base64url")

  let resolveCode
  let rejectCode
  const codePromise = new Promise((res, rej) => { resolveCode = res; rejectCode = rej })

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1")
    if (parsed.pathname !== "/callback") {
      res.writeHead(404)
      res.end()
      return
    }
    const qs = parsed.searchParams
    let err = ""
    const code = qs.get("code") || ""
    if (qs.get("state") !== state) err = "OAuth state mismatch"
    else if (qs.has("error")) err = qs.get("error") || "OAuth error"
    else if (!code) err = "Missing authorization code"

    const msg = err
      ? `Auth failed: ${err}`
      : "Connected! You can close this tab and return to Omarchy."
    const html = `<!doctype html><meta charset=utf-8><title>My Next Event</title><body style="font-family:sans-serif;padding:2rem;background:#111;color:#eee"><h2>${escapeHtml(msg)}</h2></body>`
    res.writeHead(err ? 400 : 200, { "Content-Type": "text/html; charset=utf-8" })
    res.end(html)

    if (err) rejectCode(new Error(`OAuth error: ${err}`))
    else resolveCode(code)
  })

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = server.address().port
  const redirectUri = `http://127.0.0.1:${port}/callback`

  let authBase
  let tokenUrl
  let params
  if (provider === "google_oauth") {
    authBase = GOOGLE_AUTH_URL
    tokenUrl = GOOGLE_TOKEN_URL
    params = {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPE,
      access_type: "offline",
      prompt: "consent",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    }
  } else if (provider === "microsoft_oauth") {
    const tenant = String(source.tenantId || "common")
    authBase = MS_AUTH_URL(tenant)
    tokenUrl = MS_TOKEN_URL(tenant)
    params = {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: MS_SCOPE,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    }
  } else {
    server.close()
    throw new Error(`OAuth not supported for provider: ${provider}`)
  }

  const authUrl = `${authBase}?${new URLSearchParams(params).toString()}`
  const timer = setTimeout(() => rejectCode(new Error("Timed out waiting for browser OAuth login")), timeoutSec * 1000)

  let code
  try {
    const child = spawn("xdg-open", [authUrl], { detached: true, stdio: "ignore" })
    child.unref()
    code = await codePromise
  } finally {
    clearTimeout(timer)
    server.close()
  }

  const tokenPayload = {
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  }
  if (clientSecret) tokenPayload.client_secret = clientSecret

  const tok = await tokenPost(tokenUrl, tokenPayload)
  const expiresIn = Number(tok.expires_in || 3600)
  const patch = {
    accessToken: tok.access_token || "",
    expiresAt: Math.floor(Date.now() / 1000) + Math.max(60, expiresIn - 60),
  }
  if (tok.refresh_token) patch.refreshToken = tok.refresh_token
  setSourceSecret(source.id, patch)
  return { ok: true, sourceId: source.id, provider }
}

async function ensureOAuthAccessToken(source) {
  const sec = getSourceSecret(source.id)
  const nowSec = Math.floor(Date.now() / 1000)
  if (sec.accessToken && Number(sec.expiresAt || 0) > nowSec) return String(sec.accessToken)

  const refresh = String(sec.refreshToken || "")
  if (!refresh) throw new Error("Not authenticated. Click Auth in Calendars.")

  const provider = source.provider
  const clientId = String(source.clientId || "").trim()
  const clientSecret = String(sec.clientSecret || "").trim()
  const tokenUrl = provider === "google_oauth"
    ? GOOGLE_TOKEN_URL
    : MS_TOKEN_URL(String(source.tenantId || "common"))

  const payload = {
    client_id: clientId,
    grant_type: "refresh_token",
    refresh_token: refresh,
  }
  if (clientSecret) payload.client_secret = clientSecret
  if (provider === "microsoft_oauth") payload.scope = MS_SCOPE

  const tok = await tokenPost(tokenUrl, payload)
  const newAccess = String(tok.access_token || "")
  if (!newAccess) throw new Error("Token refresh did not return an access_token")
  const expiresIn = Number(tok.expires_in || 3600)
  const patch = {
    accessToken: newAccess,
    expiresAt: Math.floor(Date.now() / 1000) + Math.max(60, expiresIn - 60),
  }
  if (tok.refresh_token) patch.refreshToken = tok.refresh_token
  setSourceSecret(source.id, patch)
  return newAccess
}

// ---------------------------------------------------------------------------
// Google Calendar API v3
// ---------------------------------------------------------------------------

async function fetchGoogleOAuth(source, winStartMs, winEndMs) {
  const token = await ensureOAuthAccessToken(source)
  const calId = encodeURIComponent(String(source.calendarId || "primary"))
  const qs = new URLSearchParams({
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "250",
    timeMin: new Date(winStartMs).toISOString(),
    timeMax: new Date(winEndMs).toISOString(),
  })
  const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/events?${qs.toString()}`
  const { body } = await httpRequest(url, { headers: { Authorization: `Bearer ${token}` } })
  const data = JSON.parse(body.toString("utf8"))

  const calName = String(source.name || data.summary || "Google Calendar")
  const tz = localTimeZone()
  const events = []

  for (const item of data.items || []) {
    if (item.status === "cancelled") continue
    const startObj = item.start || {}
    const endObj = item.end || {}
    const allDay = Boolean(startObj.date && !startObj.dateTime)
    let startMs
    let endMs
    if (allDay) {
      const [sy, sm, sd] = String(startObj.date).split("-").map(Number)
      const [ey, em, ed] = String(endObj.date || startObj.date).split("-").map(Number)
      startMs = zonedWallToUtcMs(sy, sm, sd, 0, 0, 0, tz)
      endMs = zonedWallToUtcMs(ey, em, ed, 0, 0, 0, tz)
      if (endMs <= startMs) endMs = startMs + 86400_000
    } else {
      startMs = Date.parse(startObj.dateTime)
      endMs = Date.parse(endObj.dateTime || startObj.dateTime)
      if (!Number.isFinite(startMs)) continue
      if (!Number.isFinite(endMs) || endMs <= startMs) endMs = startMs + 3600_000
    }

    const confUrls = []
    if (item.hangoutLink) confUrls.push(String(item.hangoutLink))
    for (const ep of item.conferenceData?.entryPoints || []) {
      if (ep.uri && (!ep.entryPointType || ep.entryPointType === "video" || ep.entryPointType === "more")) {
        confUrls.push(String(ep.uri))
      }
    }
    const attUrls = (item.attachments || []).filter((a) => a.fileUrl).map((a) => String(a.fileUrl))
    const uid = String(item.id || "")
    const startEpoch = Math.floor(startMs / 1000)

    events.push({
      id: `${source.id}:${uid}:${startEpoch}`,
      uid,
      title: String(item.summary || "(Untitled event)").slice(0, 240),
      description: String(item.description || "").slice(0, 4000),
      location: String(item.location || "").slice(0, 300),
      eventUrl: String(item.htmlLink || "").slice(0, 1024),
      conferenceUrls: confUrls,
      attachmentUrls: attUrls,
      organizer: String(item.organizer?.displayName || item.organizer?.email || ""),
      startIso: formatLocalIso(startMs),
      endIso: formatLocalIso(endMs),
      startEpoch,
      endEpoch: Math.floor(endMs / 1000),
      allDay,
      sourceId: source.id,
      calendarName: calName,
      provider: "google_oauth",
      color: source.color || "",
    })
  }
  return events
}

// ---------------------------------------------------------------------------
// Microsoft Graph CalendarView API
// ---------------------------------------------------------------------------

async function fetchMicrosoftOAuth(source, winStartMs, winEndMs) {
  const token = await ensureOAuthAccessToken(source)
  const qs = new URLSearchParams({
    startDateTime: new Date(winStartMs).toISOString(),
    endDateTime: new Date(winEndMs).toISOString(),
    $top: "200",
    $orderby: "start/dateTime",
    $select: "id,subject,bodyPreview,start,end,isAllDay,isCancelled,location,onlineMeeting,onlineMeetingUrl,webLink,organizer",
  })
  const url = `https://graph.microsoft.com/v1.0/me/calendarView?${qs.toString()}`
  const { body } = await httpRequest(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Prefer: 'outlook.timezone="UTC"',
    },
  })
  const data = JSON.parse(body.toString("utf8"))
  const calName = String(source.name || "Outlook")
  const events = []

  for (const item of data.value || []) {
    if (item.isCancelled) continue
    const allDay = Boolean(item.isAllDay)
    const parseUtc = (s) => Date.parse(String(s || "").replace(/\.\d+$/, "") + "Z")
    const startMs = parseUtc(item.start?.dateTime)
    let endMs = parseUtc(item.end?.dateTime)
    if (!Number.isFinite(startMs)) continue
    if (!Number.isFinite(endMs) || endMs <= startMs) endMs = startMs + (allDay ? 86400_000 : 3600_000)

    const confUrls = []
    if (item.onlineMeeting?.joinUrl) confUrls.push(String(item.onlineMeeting.joinUrl))
    if (item.onlineMeetingUrl) confUrls.push(String(item.onlineMeetingUrl))

    const uid = String(item.id || "")
    const startEpoch = Math.floor(startMs / 1000)
    events.push({
      id: `${source.id}:${uid}:${startEpoch}`,
      uid,
      title: String(item.subject || "(Untitled event)").slice(0, 240),
      description: String(item.bodyPreview || "").slice(0, 4000),
      location: String(item.location?.displayName || "").slice(0, 300),
      eventUrl: String(item.webLink || "").slice(0, 1024),
      conferenceUrls: confUrls,
      attachmentUrls: [],
      organizer: String(item.organizer?.emailAddress?.name || ""),
      startIso: formatLocalIso(startMs),
      endIso: formatLocalIso(endMs),
      startEpoch,
      endEpoch: Math.floor(endMs / 1000),
      allDay,
      sourceId: source.id,
      calendarName: calName,
      provider: "microsoft_oauth",
      color: source.color || "",
    })
  }
  return events
}

// ---------------------------------------------------------------------------
// Apple iCloud & Generic CalDAV (pure stdlib WebDAV + lightweight XML reader)
// ---------------------------------------------------------------------------

function unescapeXml(str) {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&amp;/g, "&")
}

function findTagText(xml, localName) {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`, "i")
  const m = re.exec(xml)
  return m ? unescapeXml(m[1]).trim() : ""
}

function findAllTagBlocks(xml, localName) {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`, "gi")
  const out = []
  let m
  while ((m = re.exec(xml)) !== null) out.push(m[1])
  return out
}

function findHrefInside(xml, containerLocalName) {
  const blocks = findAllTagBlocks(xml, containerLocalName)
  for (const b of blocks) {
    const href = findTagText(b, "href")
    if (href) return href
  }
  return ""
}

async function davRequest(url, method, auth, depth, xmlBody) {
  const { body } = await httpRequest(url, {
    method,
    headers: {
      Authorization: auth,
      Depth: depth,
      "Content-Type": "application/xml; charset=utf-8",
    },
    body: xmlBody,
  })
  return body.toString("utf8")
}

function formatUtcIcsStamp(ms) {
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, "0")
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
}

async function fetchCaldav(source, winStartMs, winEndMs) {
  const baseUrl = ensureHttpsUrl(source.url || "https://caldav.icloud.com/")
  const username = String(source.username || "").trim()
  const sec = getSourceSecret(source.id)
  const password = String(sec.password || "").trim()
  if (!username || !password) throw new Error("Missing CalDAV username or app-specific password")

  const auth = "Basic " + Buffer.from(`${username}:${password}`, "utf8").toString("base64")

  const propPrincipal =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>'
  const xml1 = await davRequest(baseUrl, "PROPFIND", auth, "0", propPrincipal)
  const principalHref = findHrefInside(xml1, "current-user-principal")
  const principalUrl = principalHref ? new URL(principalHref, baseUrl).toString() : baseUrl

  const propHome =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    "<d:prop><c:calendar-home-set/></d:prop></d:propfind>"
  const xml2 = await davRequest(principalUrl, "PROPFIND", auth, "0", propHome)
  const homeHref = findHrefInside(xml2, "calendar-home-set")
  const homeUrl = homeHref ? new URL(homeHref, principalUrl).toString() : principalUrl

  const propCals =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    "<d:prop><d:resourcetype/><d:displayname/></d:prop></d:propfind>"
  const xml3 = await davRequest(homeUrl, "PROPFIND", auth, "1", propCals)

  const calFilter = new Set((source.calendars || []).map((c) => String(c).toLowerCase()).filter(Boolean))
  const calendars = []
  for (const respBlock of findAllTagBlocks(xml3, "response")) {
    if (!/<(?:[a-zA-Z0-9_-]+:)?calendar\b/i.test(respBlock)) continue
    const href = findTagText(respBlock, "href")
    if (!href) continue
    const dname = findTagText(respBlock, "displayname") || source.name || "CalDAV"
    if (calFilter.size > 0 && !calFilter.has(dname.toLowerCase())) continue
    calendars.push({ url: new URL(href, homeUrl).toString(), name: dname })
  }
  if (!calendars.length) calendars.push({ url: homeUrl, name: source.name || "CalDAV" })

  const reportXml =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    "<d:prop><d:getetag/><c:calendar-data/></d:prop>" +
    '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' +
    `<c:time-range start="${formatUtcIcsStamp(winStartMs)}" end="${formatUtcIcsStamp(winEndMs)}"/>` +
    "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"

  const allEvents = []
  for (const cal of calendars.slice(0, 12)) {
    let repXml
    try {
      repXml = await davRequest(cal.url, "REPORT", auth, "1", reportXml)
    } catch {
      continue
    }
    const meta = { ...source, name: cal.name }
    for (const calData of findAllTagBlocks(repXml, "calendar-data")) {
      allEvents.push(...parseIcsEvents(unescapeXml(calData), winStartMs, winEndMs, meta))
    }
  }
  return allEvents
}

// ---------------------------------------------------------------------------
// Generic ICS / Share Link URL & Local .ics File
// ---------------------------------------------------------------------------

export async function fetchIcsUrl(source, winStartMs, winEndMs) {
  const { url, fromShare } = normalizeShareUrl(source.url || "")
  let body
  try {
    ({ body } = await httpRequest(url))
  } catch (err) {
    const msg = String(err?.message || err)
    if (fromShare && (msg.includes("HTTP 404") || msg.includes("HTTP 403"))) {
      throw new Error(
        "Calendar share link is private (not publicly readable). Enable public access, paste Google's Secret iCal URL, or connect via OAuth.",
      )
    }
    throw err
  }
  const text = body.toString("utf8")
  if (!text.includes("BEGIN:VCALENDAR")) {
    throw new Error(
      "Link did not return an iCalendar (.ics) feed. Check that the shared calendar is public or use its iCal / webcal URL.",
    )
  }
  return parseIcsEvents(text, winStartMs, winEndMs, source)
}

export async function fetchIcsFile(source, winStartMs, winEndMs) {
  let rawPath = String(source.filePath || "").trim()
  if (!rawPath) throw new Error("Missing local ICS file path")
  if (rawPath.startsWith("~/")) rawPath = path.join(os.homedir(), rawPath.slice(2))
  const stat = fs.statSync(rawPath)
  if (!stat.isFile()) throw new Error(`ICS file not found: ${rawPath}`)
  if (stat.size > MAX_ICS_BYTES) throw new Error("ICS file exceeds 5 MiB limit")
  const text = fs.readFileSync(rawPath, "utf8")
  return parseIcsEvents(text, winStartMs, winEndMs, source)
}

export async function fetchSourceEvents(source, winStartMs, winEndMs) {
  switch (source.provider) {
    case "google_oauth": return fetchGoogleOAuth(source, winStartMs, winEndMs)
    case "microsoft_oauth": return fetchMicrosoftOAuth(source, winStartMs, winEndMs)
    case "icloud_caldav":
    case "caldav": return fetchCaldav(source, winStartMs, winEndMs)
    case "ics_url": return fetchIcsUrl(source, winStartMs, winEndMs)
    case "ics_file": return fetchIcsFile(source, winStartMs, winEndMs)
    default: throw new Error(`Unknown provider: ${source.provider}`)
  }
}
