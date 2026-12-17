#!/usr/bin/env node
// Unit and security regression tests for the Node.js ESM backend.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { buildObsidianUri, executeAction, renderShellSafeTemplate, validateUrl } from "../backend/actions.mjs"
import { buildTemplateVars, classifyEvent } from "../backend/classifier.mjs"
import { parseIcsEvents } from "../backend/ics_parser.mjs"
import { ensureHttpsUrl, normalizeShareUrl } from "../backend/providers.mjs"
import { DEFAULT_CONFIG } from "../backend/storage.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")

test("ICS parser handles RRULE, EXDATE, RECURRENCE-ID override, and STATUS:CANCELLED", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "X-WR-CALNAME:Team Cal",
    "BEGIN:VEVENT",
    "UID:standup-1",
    "DTSTART:20261217T090000Z",
    "DTEND:20261217T093000Z",
    "RRULE:FREQ=DAILY;COUNT=4",
    "EXDATE:20261218T090000Z",
    "SUMMARY:Daily Standup",
    "DESCRIPTION:Join https://meet.google.com/abc-defg-hij\\nNotes: https://www.notion.so/standup-log",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:standup-1",
    "RECURRENCE-ID:20261219T090000Z",
    "DTSTART:20261219T100000Z",
    "DTEND:20261219T103000Z",
    "SUMMARY:Daily Standup (Moved)",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:cancelled-1",
    "STATUS:CANCELLED",
    "DTSTART:20261217T110000Z",
    "DTEND:20261217T120000Z",
    "SUMMARY:Cancelled Event",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n")

  const winStart = Date.UTC(2026, 11, 17, 0, 0, 0)
  const winEnd = Date.UTC(2026, 11, 22, 0, 0, 0)
  const events = parseIcsEvents(ics, winStart, winEnd, { id: "s1", name: "Work", provider: "ics_url" })
  const titles = events.map((e) => e.title)
  assert.equal(events.length, 3)
  assert.ok(titles.includes("Daily Standup (Moved)"))
  assert.ok(!titles.includes("Cancelled Event"))
})

test("ICS parser resolves Windows TZID and all-day VALUE=DATE events", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:tz-1",
    "DTSTART;TZID=Taipei Standard Time:20261217T140000",
    "DTEND;TZID=Taipei Standard Time:20261217T150000",
    "SUMMARY:Taipei Sync",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:allday-1",
    "DTSTART;VALUE=DATE:20261218",
    "DTEND;VALUE=DATE:20261219",
    "SUMMARY:Company Holiday",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\n")

  const winStart = Date.UTC(2026, 11, 17, 0, 0, 0)
  const winEnd = Date.UTC(2026, 11, 20, 0, 0, 0)
  const events = parseIcsEvents(ics, winStart, winEnd, { id: "o1", name: "Outlook", provider: "ics_url" })
  assert.equal(events.length, 2)
  const byUid = Object.fromEntries(events.map((e) => [e.uid, e]))
  assert.equal(byUid["tz-1"].startEpoch, Math.floor(Date.UTC(2026, 11, 17, 6, 0, 0) / 1000))
  assert.equal(byUid["allday-1"].allDay, true)
})

test("classifier detects meeting + note services and honors preferredActionByType", () => {
  const raw = {
    id: "e1",
    title: "Architecture Sync",
    description: "Meet: https://meet.google.com/xyz-abcd-efg\nDoc: https://docs.google.com/document/d/123/edit",
    location: "",
    conferenceUrls: [],
    attachmentUrls: [],
    startIso: "2026-12-17T15:00:00+08:00",
    endIso: "2026-12-17T16:00:00+08:00",
    startEpoch: 1797490800,
    endEpoch: 1797494400,
    allDay: false,
    calendarName: "Work Google",
  }
  const cfg = structuredClone(DEFAULT_CONFIG)
  cfg.obsidianVault = "SecondBrain"
  const ev = classifyEvent(raw, cfg)
  assert.equal(ev.eventType, "meeting")
  assert.equal(ev.meetingService, "google_meet")
  assert.equal(ev.noteService, "google_docs")
  assert.equal(ev.primaryAction.id, "builtin:join_meeting")

  cfg.preferredActionByType.meeting = "builtin:obsidian_note"
  const ev2 = classifyEvent(raw, cfg)
  assert.equal(ev2.primaryAction.id, "builtin:obsidian_note")
})

test("custom rules match events and can override primary action", () => {
  const raw = {
    id: "e2",
    title: "1:1 with Manager",
    description: "Zoom: https://us02web.zoom.us/j/5551234",
    location: "",
    conferenceUrls: [],
    attachmentUrls: [],
    startIso: "2026-12-17T16:00:00+08:00",
    endIso: "2026-12-17T16:30:00+08:00",
    startEpoch: 1797494400,
    endEpoch: 1797496200,
    allDay: false,
    calendarName: "Work",
  }
  const cfg = structuredClone(DEFAULT_CONFIG)
  cfg.rules = [
    {
      id: "r-1on1",
      name: "Open 1:1 Note",
      enabled: true,
      primary: true,
      priority: 90,
      match: { eventTypes: ["meeting"], titleContains: "1:1" },
      action: {
        kind: "obsidian_note",
        label: "1:1 Note",
        icon: "notebook",
        template: "1on1/{date}-{title_slug}",
        vault: "Work",
      },
    },
  ]
  const ev = classifyEvent(raw, cfg)
  assert.equal(ev.primaryAction.id, "rule:r-1on1")
  assert.equal(ev.primaryAction.label, "1:1 Note")
})

test("shell template escaping blocks command injection from untrusted invite titles", () => {
  const malicious = {
    title: "Standup $(touch /tmp/pwned) ; rm -rf / `id` 'quoted'",
    startIso: "2026-12-17T15:00:00+08:00",
    calendarName: "Evil;Calendar",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    eventType: "meeting",
  }
  const rendered = renderShellSafeTemplate("printf '%s' {title}", buildTemplateVars(malicious))
  const out = execFileSync("sh", ["-c", rendered], { encoding: "utf8" })
  assert.equal(out, malicious.title)
})

test("URL validation blocks dangerous schemes", () => {
  assert.equal(validateUrl("https://meet.google.com/abc-defg-hij"), "https://meet.google.com/abc-defg-hij")
  assert.equal(validateUrl("obsidian://open?vault=Work"), "obsidian://open?vault=Work")
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", ""]) {
    assert.throws(() => validateUrl(bad))
  }
})

test("remote URL normalization enforces HTTPS and converts Google/Outlook/webcal share links", () => {
  assert.equal(ensureHttpsUrl("webcal://example.com/a.ics"), "https://example.com/a.ics")
  assert.equal(ensureHttpsUrl("webcals://example.com/a.ics"), "https://example.com/a.ics")
  assert.throws(() => ensureHttpsUrl("http://insecure.example.com/a.ics"))

  const cidRaw = "en.taiwan#holiday@group.v.calendar.google.com"
  const cidB64 = Buffer.from(cidRaw, "utf8").toString("base64").replace(/=+$/, "")
  const r1 = normalizeShareUrl(`https://calendar.google.com/calendar/u/0?cid=${cidB64}`)
  assert.equal(r1.fromShare, true)
  assert.equal(
    r1.url,
    "https://calendar.google.com/calendar/ical/en.taiwan%23holiday%40group.v.calendar.google.com/public/basic.ics",
  )

  const r2 = normalizeShareUrl(
    "https://calendar.google.com/calendar/embed?src=c_12345%40group.calendar.google.com&ctz=Asia%2FTaipei",
  )
  assert.equal(r2.fromShare, true)
  assert.equal(
    r2.url,
    "https://calendar.google.com/calendar/ical/c_12345%40group.calendar.google.com/public/basic.ics",
  )

  const priv = "https://calendar.google.com/calendar/ical/me%40gmail.com/private-deadbeef/basic.ics"
  const r3 = normalizeShareUrl(priv)
  assert.equal(r3.fromShare, false)
  assert.equal(r3.url, priv)

  const r4 = normalizeShareUrl("https://outlook.live.com/owa/calendar/0000/1111/cid-2222/calendar.html")
  assert.equal(r4.fromShare, true)
  assert.equal(r4.url, "https://outlook.live.com/owa/calendar/0000/1111/cid-2222/calendar.ics")
})

test("Obsidian URI generation and dry-run action execution", () => {
  const ev = {
    title: "Design Sync <img src=x>",
    startIso: "2026-12-17T15:00:00+08:00",
    calendarName: "Work",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    eventType: "meeting",
  }
  const act = { kind: "obsidian_note", template: "Meetings/{date} {title}", vault: "MyVault" }
  const uri = buildObsidianUri(ev, act, buildTemplateVars(ev))
  assert.ok(uri.startsWith("obsidian://new?vault=MyVault&name="))
  const res = executeAction(ev, act, true)
  assert.equal(res.ok, true)
  assert.equal(res.argv[0], "xdg-open")
})

test("CLI end-to-end with isolated config/state dirs and 0600 permissions", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mne-test-"))
  try {
    const env = {
      ...process.env,
      MNE_CONFIG_DIR: path.join(tmp, "cfg"),
      MNE_STATE_DIR: path.join(tmp, "state"),
    }
    const now = new Date(Math.floor(Date.now() / 60_000) * 60_000)
    const fmt = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")
    const icsPath = path.join(tmp, "local.ics")
    fs.writeFileSync(
      icsPath,
      `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:u1\nDTSTART:${fmt(now.getTime() + 15 * 60_000)}\nDTEND:${fmt(now.getTime() + 45 * 60_000)}\nSUMMARY:Local Zoom Call\nDESCRIPTION:https://us02web.zoom.us/j/123456\nEND:VEVENT\nEND:VCALENDAR\n`,
      "utf8",
    )

    const cli = path.join(ROOT, "bin", "mne-cli.mjs")
    const p1 = spawnSync("node", [cli, "source-upsert"], {
      input: JSON.stringify({ name: "Local Test", provider: "ics_file", filePath: icsPath }),
      encoding: "utf8",
      env,
    })
    assert.equal(p1.status, 0, p1.stderr)
    assert.equal(JSON.parse(p1.stdout).ok, true)

    const p2 = spawnSync("node", [cli, "sync"], { encoding: "utf8", env })
    assert.equal(p2.status, 0, p2.stderr)
    const data = JSON.parse(p2.stdout)
    assert.equal(data.ok, true)
    assert.equal(data.nextEvent.title, "Local Zoom Call")
    assert.equal(data.nextEvent.meetingService, "zoom")

    const mode = fs.statSync(path.join(env.MNE_CONFIG_DIR, "config.json")).mode & 0o777
    assert.equal(mode, 0o600)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
