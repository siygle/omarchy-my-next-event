#!/usr/bin/env node
// Regression tests for Model.js including markup neutralization on tooltips/bar labels.

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const modelSrc = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8")
  .replace(/^\.pragma library\s*/m, "")

const ctx = { console }
vm.createContext(ctx)
vm.runInContext(modelSrc, ctx)

// 1. Markup neutralization for untrusted calendar text reaching tooltips/notifications
const payload = '<img src="https://evil.invalid/track"> <b>Standup</b> & "quotes"\x00\x07'
const safe = ctx.neutralizeText(payload, 200)
assert.equal(safe.includes("<"), false, "Must strip/replace '<' to prevent Qt AutoText rich-text interpretation")
assert.equal(safe.includes(">"), false, "Must strip/replace '>' to prevent Qt AutoText rich-text interpretation")
assert.equal(safe.includes("&"), false, "Must strip/replace '&' entities")
assert.equal(safe.includes("\x00"), false, "Must strip control characters")

// 2. Tooltip sink neutralizes malicious event title, calendar name, and action label
const maliciousEv = {
  id: "m1",
  title: '<a href="https://evil.invalid">Click</a> <img src="x">',
  calendarName: "<b>Work</b> & Co",
  eventType: "meeting",
  startEpoch: 2000,
  endEpoch: 3600,
  primaryAction: { label: "<i>Join</i>" }
}
const tip = ctx.formatTooltip(maliciousEv, 1500, "15:00 – 15:30", null)
assert.equal(tip.includes("<"), false, "Tooltip must never contain raw '<'")
assert.equal(tip.includes(">"), false, "Tooltip must never contain raw '>'")
assert.equal(tip.includes("&"), false, "Tooltip must never contain raw '&'")

// 3. Event selection and urgency logic
const events = [
  { id: "past", title: "Done", startEpoch: 100, endEpoch: 500, allDay: false },
  { id: "allday", title: "Holiday", startEpoch: 0, endEpoch: 86400, allDay: true },
  { id: "soon", title: "Design Sync", eventType: "meeting", startEpoch: 1400, endEpoch: 3200, allDay: false }
]
const nextNoAllDay = ctx.selectNextEvent(events, 1000, false)
assert.equal(nextNoAllDay.id, "soon")
assert.equal(ctx.isEventUrgent(nextNoAllDay, 1000, 10), true, "400s < 600s urgent threshold")
assert.equal(ctx.isEventUrgent(nextNoAllDay, 1000, 5), false, "400s > 300s urgent threshold")

const nextWithAllDay = ctx.selectNextEvent(events, 1000, true)
assert.equal(nextWithAllDay.id, "allday")

// 4. Bar label formatting (horizontal & vertical)
const hLabel = ctx.formatBarLabel(nextNoAllDay, 1000, 24, false, null, null)
assert.match(hLabel, /7m · Design Sync/)
const vLabel = ctx.formatBarLabel(nextNoAllDay, 1000, 24, true, null, null)
assert.match(vLabel, /\n7m$/)

// 5. All QML files use PlainText (no bare Text {} with untrusted dynamic text)
const pluginDir = path.join(__dirname, "..")
for (const fname of fs.readdirSync(pluginDir)) {
  if (!fname.endsWith(".qml") || fname === "PlainText.qml") continue
  const src = fs.readFileSync(path.join(pluginDir, fname), "utf8")
  assert.equal(/\bText\s*\{/.test(src), false, `${fname} should use PlainText instead of bare Text`)
}

console.log("Model.js & UI safety tests passed!")
