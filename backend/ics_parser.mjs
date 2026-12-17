// Pure Node.js RFC 5545 iCalendar (ICS) parser with bounded RRULE expansion
// and IANA / Windows timezone handling via Intl.DateTimeFormat.

export const MAX_ICS_BYTES = 5 * 1024 * 1024
export const MAX_RAW_EVENTS = 2000
export const MAX_OCCURRENCES_PER_EVENT = 200

const WEEKDAY_MAP = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 0 } // JS getUTCDay(): 0=Sun..6=Sat

const WINDOWS_TZ_MAP = {
  UTC: "UTC",
  "GMT Standard Time": "Europe/London",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Romance Standard Time": "Europe/Paris",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "Taipei Standard Time": "Asia/Taipei",
  "China Standard Time": "Asia/Shanghai",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul",
  "Singapore Standard Time": "Asia/Singapore",
  "India Standard Time": "Asia/Kolkata",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "New Zealand Standard Time": "Pacific/Auckland",
  "Arabian Standard Time": "Asia/Dubai",
}

const dtfCache = new Map()

export function localTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

export function resolveTimeZone(tzid) {
  if (!tzid) return localTimeZone()
  let cleaned = String(tzid).trim().replace(/^"|"$/g, "")
  if (WINDOWS_TZ_MAP[cleaned]) cleaned = WINDOWS_TZ_MAP[cleaned]
  try {
    getDtf(cleaned)
    return cleaned
  } catch {
    return localTimeZone()
  }
}

function getDtf(timeZone) {
  let fmt = dtfCache.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
    dtfCache.set(timeZone, fmt)
  }
  return fmt
}

function partsInZone(utcMs, timeZone) {
  const parts = getDtf(timeZone).formatToParts(new Date(utcMs))
  const out = {}
  for (const p of parts) {
    if (p.type !== "literal") out[p.type] = Number.parseInt(p.value, 10)
  }
  return out
}

// Convert wall-clock (y, m 1..12, d, H, M, S) in an IANA timeZone to exact UTC ms.
export function zonedWallToUtcMs(y, m, d, H, M, S, timeZone) {
  if (timeZone === "UTC") return Date.UTC(y, m - 1, d, H, M, S)
  const targetUtc = Date.UTC(y, m - 1, d, H, M, S)
  let guess = targetUtc
  for (let i = 0; i < 2; i++) {
    const p = partsInZone(guess, timeZone)
    const renderedUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second)
    const diff = targetUtc - renderedUtc
    if (diff === 0) break
    guess += diff
  }
  return guess
}

export function formatLocalIso(utcMs) {
  const d = new Date(utcMs)
  const pad = (n) => String(n).padStart(2, "0")
  const offsetMin = -d.getTimezoneOffset()
  const sign = offsetMin >= 0 ? "+" : "-"
  const absMin = Math.abs(offsetMin)
  const oh = pad(Math.floor(absMin / 60))
  const om = pad(absMin % 60)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${oh}:${om}`
}

function unfoldLines(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")
  const out = []
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) {
      out[out.length - 1] += line.slice(1)
    } else {
      out.push(line)
    }
  }
  return out
}

function unescapeIcsText(val) {
  return val
    .replace(/\\n/g, "\n")
    .replace(/\\N/g, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
}

function parsePropLine(line) {
  let inQuotes = false
  let colonIdx = -1
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuotes = !inQuotes
    else if (ch === ":" && !inQuotes) {
      colonIdx = i
      break
    }
  }
  if (colonIdx <= 0) return null
  const head = line.slice(0, colonIdx)
  const value = line.slice(colonIdx + 1)

  const parts = []
  let cur = ""
  inQuotes = false
  for (const ch of head) {
    if (ch === '"') {
      inQuotes = !inQuotes
      cur += ch
    } else if (ch === ";" && !inQuotes) {
      parts.push(cur)
      cur = ""
    } else {
      cur += ch
    }
  }
  parts.push(cur)

  const name = parts[0].trim().toUpperCase()
  const params = {}
  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf("=")
    if (eq > 0) {
      const k = parts[i].slice(0, eq).trim().toUpperCase()
      const v = parts[i].slice(eq + 1).trim().replace(/^"|"$/g, "")
      params[k] = v
    }
  }
  return { name, params, value }
}

function parseIcsDateTime(value, params) {
  const v = value.trim()
  const isDate = (params.VALUE || "").toUpperCase() === "DATE" || /^\d{8}$/.test(v)
  if (isDate) {
    const y = Number.parseInt(v.slice(0, 4), 10)
    const m = Number.parseInt(v.slice(4, 6), 10)
    const d = Number.parseInt(v.slice(6, 8), 10)
    const tz = localTimeZone()
    return {
      utcMs: zonedWallToUtcMs(y, m, d, 0, 0, 0, tz),
      wall: { y, m, d, H: 0, M: 0, S: 0 },
      tz,
      allDay: true,
    }
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(v)
  if (!m) throw new Error(`Invalid ICS datetime: ${v}`)
  const y = Number.parseInt(m[1], 10)
  const mo = Number.parseInt(m[2], 10)
  const d = Number.parseInt(m[3], 10)
  const H = Number.parseInt(m[4], 10)
  const M = Number.parseInt(m[5], 10)
  const S = Number.parseInt(m[6], 10)
  const tz = m[7] ? "UTC" : resolveTimeZone(params.TZID)
  return {
    utcMs: zonedWallToUtcMs(y, mo, d, H, M, S, tz),
    wall: { y, m: mo, d, H, M, S },
    tz,
    allDay: false,
  }
}

function parseDurationMs(val) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(val.trim())
  if (!m) return 3600_000
  const sign = m[1] === "-" ? -1 : 1
  const sec =
    Number(m[2] || 0) * 7 * 86400 +
    Number(m[3] || 0) * 86400 +
    Number(m[4] || 0) * 3600 +
    Number(m[5] || 0) * 60 +
    Number(m[6] || 0)
  return sign * sec * 1000
}

function daysInMonth(year, month1) {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate()
}

function addDaysYmd(y, m, d, delta) {
  const dt = new Date(Date.UTC(y, m - 1, d + delta))
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() }
}

function weekdayOfYmd(y, m, d) {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

function nthWeekdayInMonth(year, month1, jsWeekday, nth) {
  const last = daysInMonth(year, month1)
  const matches = []
  for (let day = 1; day <= last; day++) {
    if (weekdayOfYmd(year, month1, day) === jsWeekday) matches.push({ y: year, m: month1, d: day })
  }
  if (!matches.length) return null
  if (nth > 0) return matches[nth - 1] || null
  if (nth < 0) return matches[matches.length + nth] || null
  return null
}

function parseByDay(byday) {
  const out = []
  for (const rawTok of byday.split(",")) {
    const m = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(rawTok.trim().toUpperCase())
    if (m) out.push({ nth: m[1] ? Number.parseInt(m[1], 10) : null, wd: WEEKDAY_MAP[m[2]] })
  }
  return out
}

function expandRrule(dtstart, rruleStr, winStartMs, winEndMs, exdatesSec) {
  const rule = {}
  for (const part of rruleStr.split(";")) {
    const eq = part.indexOf("=")
    if (eq > 0) rule[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim().toUpperCase()
  }
  const freq = rule.FREQ
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return [dtstart.utcMs]

  const interval = Math.max(1, Math.min(366, Number.parseInt(rule.INTERVAL || "1", 10) || 1))
  const countLimit = rule.COUNT ? Math.max(1, Math.min(2000, Number.parseInt(rule.COUNT, 10) || 1)) : null

  let untilMs = null
  if (rule.UNTIL) {
    try {
      const u = rule.UNTIL
      if (/^\d{8}$/.test(u)) {
        untilMs = Date.UTC(Number(u.slice(0, 4)), Number(u.slice(4, 6)) - 1, Number(u.slice(6, 8)), 23, 59, 59)
      } else {
        untilMs = parseIcsDateTime(u, { TZID: dtstart.tz }).utcMs
      }
    } catch {
      untilMs = null
    }
  }

  const hardEndMs = untilMs !== null ? Math.min(winEndMs, untilMs) : winEndMs
  if (dtstart.utcMs > hardEndMs) return []

  const bydayTokens = rule.BYDAY ? parseByDay(rule.BYDAY) : []
  const bymonthdays = rule.BYMONTHDAY
    ? rule.BYMONTHDAY.split(",").map((x) => Number.parseInt(x, 10)).filter(Number.isFinite)
    : []

  const results = []
  let emittedTotal = 0
  const { H, M, S } = dtstart.wall

  const accept = (ymd) => {
    const candMs = zonedWallToUtcMs(ymd.y, ymd.m, ymd.d, H, M, S, dtstart.tz)
    if (candMs < dtstart.utcMs) return true
    if (candMs > hardEndMs) return false
    emittedTotal++
    if (countLimit !== null && emittedTotal > countLimit) return false
    const sec = Math.floor(candMs / 1000)
    if (!exdatesSec.has(sec) && candMs >= winStartMs - 86400_000) {
      results.push(candMs)
    }
    return results.length < MAX_OCCURRENCES_PER_EVENT
  }

  const maxSteps = 4000
  if (freq === "DAILY") {
    let cur = { y: dtstart.wall.y, m: dtstart.wall.m, d: dtstart.wall.d }
    if (countLimit === null) {
      const diffDays = Math.floor((winStartMs - dtstart.utcMs) / 86400_000) - interval - 2
      if (diffDays > 0) cur = addDaysYmd(cur.y, cur.m, cur.d, Math.floor(diffDays / interval) * interval)
    }
    for (let i = 0; i < maxSteps; i++) {
      if (!accept(cur)) break
      cur = addDaysYmd(cur.y, cur.m, cur.d, interval)
    }
  } else if (freq === "WEEKLY") {
    const dows = bydayTokens.length
      ? [...new Set(bydayTokens.map((t) => t.wd))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
      : [weekdayOfYmd(dtstart.wall.y, dtstart.wall.m, dtstart.wall.d)]
    const startDowMon0 = (weekdayOfYmd(dtstart.wall.y, dtstart.wall.m, dtstart.wall.d) + 6) % 7
    let monday = addDaysYmd(dtstart.wall.y, dtstart.wall.m, dtstart.wall.d, -startDowMon0)
    if (countLimit === null) {
      const diffWeeks = Math.floor((winStartMs - dtstart.utcMs) / (7 * 86400_000)) - interval - 1
      if (diffWeeks > 0) monday = addDaysYmd(monday.y, monday.m, monday.d, Math.floor(diffWeeks / interval) * interval * 7)
    }
    for (let i = 0; i < maxSteps; i++) {
      let stop = false
      for (const wd of dows) {
        const offset = (wd + 6) % 7
        if (!accept(addDaysYmd(monday.y, monday.m, monday.d, offset))) {
          stop = true
          break
        }
      }
      if (stop) break
      monday = addDaysYmd(monday.y, monday.m, monday.d, interval * 7)
    }
  } else if (freq === "MONTHLY") {
    let year = dtstart.wall.y
    let month = dtstart.wall.m
    for (let i = 0; i < maxSteps; i++) {
      const cands = []
      if (bydayTokens.length) {
        for (const { nth, wd } of bydayTokens) {
          if (nth !== null) {
            const found = nthWeekdayInMonth(year, month, wd, nth)
            if (found) cands.push(found)
          } else {
            const last = daysInMonth(year, month)
            for (let day = 1; day <= last; day++) {
              if (weekdayOfYmd(year, month, day) === wd) cands.push({ y: year, m: month, d: day })
            }
          }
        }
      } else {
        const targetDays = bymonthdays.length ? bymonthdays : [dtstart.wall.d]
        const last = daysInMonth(year, month)
        for (const dn of targetDays) {
          const actual = dn > 0 ? dn : last + 1 + dn
          if (actual >= 1 && actual <= last) cands.push({ y: year, m: month, d: actual })
        }
      }
      cands.sort((a, b) => a.d - b.d)
      const seenDay = new Set()
      let stop = false
      for (const c of cands) {
        if (seenDay.has(c.d)) continue
        seenDay.add(c.d)
        if (!accept(c)) {
          stop = true
          break
        }
      }
      if (stop) break
      const totalM = year * 12 + (month - 1) + interval
      year = Math.floor(totalM / 12)
      month = (totalM % 12) + 1
      if (Date.UTC(year, month - 1, 1) > hardEndMs + 31 * 86400_000) break
    }
  } else if (freq === "YEARLY") {
    let year = dtstart.wall.y
    for (let i = 0; i < 200; i++) {
      if (dtstart.wall.d <= daysInMonth(year, dtstart.wall.m)) {
        if (!accept({ y: year, m: dtstart.wall.m, d: dtstart.wall.d })) break
      }
      year += interval
      if (Date.UTC(year, 0, 1) > hardEndMs + 366 * 86400_000) break
    }
  }

  return results
}

export function parseIcsEvents(icsText, winStartMs, winEndMs, sourceMeta = {}) {
  if (!icsText || Buffer.byteLength(icsText, "utf8") > MAX_ICS_BYTES) return []

  const lines = unfoldLines(icsText)
  const rawEvents = []
  let inEvent = false
  let subDepth = 0
  let cur = null
  let calName = ""

  for (const line of lines) {
    const upper = line.trim().toUpperCase()
    if (upper === "BEGIN:VEVENT") {
      inEvent = true
      subDepth = 0
      cur = { exdates: [], conferences: [], attachments: [] }
      continue
    }
    if (upper === "END:VEVENT" && inEvent) {
      rawEvents.push(cur)
      inEvent = false
      if (rawEvents.length >= MAX_RAW_EVENTS) break
      continue
    }
    if (!inEvent) {
      const p = parsePropLine(line)
      if (p && p.name === "X-WR-CALNAME" && !calName) {
        calName = unescapeIcsText(p.value).trim().slice(0, 80)
      }
      continue
    }
    if (upper.startsWith("BEGIN:")) { subDepth++; continue }
    if (upper.startsWith("END:")) { subDepth = Math.max(0, subDepth - 1); continue }
    if (subDepth > 0) continue

    const parsed = parsePropLine(line)
    if (!parsed) continue
    const { name, params, value } = parsed

    if (name === "UID") cur.uid = value.trim().slice(0, 256)
    else if (name === "SUMMARY") cur.summary = unescapeIcsText(value).trim().slice(0, 240)
    else if (name === "DESCRIPTION") cur.description = unescapeIcsText(value).trim().slice(0, 4000)
    else if (name === "LOCATION") cur.location = unescapeIcsText(value).trim().slice(0, 300)
    else if (name === "URL") cur.url = value.trim().slice(0, 1024)
    else if (name === "STATUS") cur.status = value.trim().toUpperCase()
    else if (name === "RRULE") cur.rrule = value.trim()
    else if (name === "DTSTART") cur.dtstart = { value, params }
    else if (name === "DTEND") cur.dtend = { value, params }
    else if (name === "DURATION") cur.duration = value.trim()
    else if (name === "RECURRENCE-ID") cur.recurrenceId = { value, params }
    else if (name === "EXDATE") {
      for (const item of value.split(",")) {
        if (item.trim()) cur.exdates.push({ value: item.trim(), params })
      }
    } else if (name === "X-GOOGLE-CONFERENCE" || name === "CONFERENCE") {
      cur.conferences.push(value.trim().slice(0, 1024))
    } else if (name === "ATTACH") {
      cur.attachments.push(value.trim().slice(0, 1024))
    } else if (name === "ORGANIZER") {
      cur.organizer = params.CN || value.replace(/^mailto:/i, "").trim()
    }
  }

  const overridden = new Set()
  for (const ev of rawEvents) {
    if (ev.recurrenceId && ev.uid) {
      try {
        const r = parseIcsDateTime(ev.recurrenceId.value, ev.recurrenceId.params)
        overridden.add(`${ev.uid}:${Math.floor(r.utcMs / 1000)}`)
      } catch {}
    }
  }

  const displayCal = sourceMeta.name || calName || "Calendar"
  const normalized = []

  for (const ev of rawEvents) {
    if (ev.status === "CANCELLED" || !ev.dtstart) continue
    let dtstart
    try {
      dtstart = parseIcsDateTime(ev.dtstart.value, ev.dtstart.params)
    } catch {
      continue
    }

    let durationMs = dtstart.allDay ? 86400_000 : 3600_000
    if (ev.dtend) {
      try {
        const dtend = parseIcsDateTime(ev.dtend.value, ev.dtend.params)
        if (dtend.utcMs > dtstart.utcMs) durationMs = dtend.utcMs - dtstart.utcMs
      } catch {}
    } else if (ev.duration) {
      const d = parseDurationMs(ev.duration)
      if (d > 0) durationMs = d
    }

    const exdatesSec = new Set()
    for (const ex of ev.exdates) {
      try {
        const parsedEx = parseIcsDateTime(ex.value, ex.params)
        exdatesSec.add(Math.floor(parsedEx.utcMs / 1000))
      } catch {}
    }

    const uid = ev.uid || `evt-${normalized.length}`
    const startsMs = ev.rrule && !ev.recurrenceId
      ? expandRrule(dtstart, ev.rrule, winStartMs, winEndMs, exdatesSec)
      : [dtstart.utcMs]

    for (const occStartMs of startsMs) {
      const occEpoch = Math.floor(occStartMs / 1000)
      if (ev.rrule && !ev.recurrenceId && overridden.has(`${uid}:${occEpoch}`)) continue
      const occEndMs = occStartMs + durationMs
      if (occEndMs < winStartMs || occStartMs > winEndMs) continue

      normalized.push({
        id: `${sourceMeta.id || "ics"}:${uid}:${occEpoch}`,
        uid,
        title: ev.summary || "(Untitled event)",
        description: ev.description || "",
        location: ev.location || "",
        eventUrl: ev.url || "",
        conferenceUrls: [...ev.conferences],
        attachmentUrls: [...ev.attachments],
        organizer: ev.organizer || "",
        startIso: formatLocalIso(occStartMs),
        endIso: formatLocalIso(occEndMs),
        startEpoch: occEpoch,
        endEpoch: Math.floor(occEndMs / 1000),
        allDay: dtstart.allDay,
        sourceId: sourceMeta.id || "",
        calendarName: displayCal,
        provider: sourceMeta.provider || "ics_url",
        color: sourceMeta.color || "",
      })
    }
  }

  return normalized
}
