#!/usr/bin/env node
// CLI bridge for the Omarchy "My Next Event" plugin (pure Node.js stdlib ESM).
import { executeAction } from "../backend/actions.mjs"
import { classifyEvent } from "../backend/classifier.mjs"
import { generateDemoEvents } from "../backend/demo.mjs"
import { formatLocalIso } from "../backend/ics_parser.mjs"
import { fetchSourceEvents, runOAuthLogin } from "../backend/providers.mjs"
import {
  deleteSourceSecret,
  getSourceSecret,
  loadCache,
  loadConfig,
  sanitizeRule,
  sanitizeSource,
  saveCache,
  saveConfig,
  setSourceSecret,
} from "../backend/storage.mjs"

const MAX_OUTPUT_EVENTS = 250

function emit(payload, code = 0) {
  process.stdout.write(JSON.stringify(payload) + "\n")
  process.exit(code)
}

async function readStdinJson() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  return raw ? JSON.parse(raw) : {}
}

function sourceViews(config, errors = {}) {
  return (config.sources || []).map((src) => {
    const sec = getSourceSecret(src.id)
    const authenticated = Boolean(sec.password || sec.refreshToken || sec.accessToken)
    return { ...src, authenticated, lastError: errors[src.id] || "" }
  })
}

function pickNextEvent(events, nowEpoch, showAllDay) {
  let candidates = events.filter((e) => Number(e.endEpoch || 0) > nowEpoch)
  if (!showAllDay) {
    const timed = candidates.filter((e) => !e.allDay)
    if (timed.length) candidates = timed
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => (Number(a.startEpoch) - Number(b.startEpoch)) || (Number(a.endEpoch) - Number(b.endEpoch)))
  return candidates[0]
}

async function cmdSync(flags) {
  const config = loadConfig()
  const nowMs = Date.now()
  const nowEpoch = Math.floor(nowMs / 1000)
  const syncedAt = formatLocalIso(nowMs)

  if (flags.demo) {
    const events = generateDemoEvents(config, nowMs)
    const nextEvent = pickNextEvent(events, nowEpoch, Boolean(config.showAllDay))
    return emit({
      ok: true,
      demo: true,
      syncedAt,
      syncedEpoch: nowEpoch,
      nextEvent,
      events,
      sources: sourceViews(config),
      config,
      errors: {},
    })
  }

  const winStartMs = nowMs - 6 * 3600_000
  const winEndMs = nowMs + Number(config.lookaheadHours || 48) * 3600_000

  const rawEvents = []
  const errors = {}
  const enabledSources = (config.sources || []).filter((s) => s.enabled !== false)

  // Fetch all enabled sources concurrently for snappier multi-vendor sync
  const results = await Promise.allSettled(
    enabledSources.map((src) => fetchSourceEvents(src, winStartMs, winEndMs).then((evs) => ({ src, evs }))),
  )
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    const src = enabledSources[i]
    if (r.status === "fulfilled") rawEvents.push(...r.value.evs)
    else errors[src.id] = String(r.reason?.message || r.reason || "Sync error").slice(0, 240)
  }

  const classified = rawEvents
    .map((e) => classifyEvent(e, config))
    .sort((a, b) => (Number(a.startEpoch) - Number(b.startEpoch)) || (Number(a.endEpoch) - Number(b.endEpoch)))
    .slice(0, MAX_OUTPUT_EVENTS)

  const nextEvent = pickNextEvent(classified, nowEpoch, Boolean(config.showAllDay))
  const cachePayload = {
    ok: true,
    demo: false,
    syncedAt,
    syncedEpoch: nowEpoch,
    nextEvent,
    events: classified,
    errors,
  }
  saveCache(cachePayload)
  return emit({ ...cachePayload, sources: sourceViews(config, errors), config })
}

function cmdStatus() {
  const config = loadConfig()
  const cache = loadCache()
  const nowEpoch = Math.floor(Date.now() / 1000)
  const reclassified = (Array.isArray(cache.events) ? cache.events : [])
    .map((e) => classifyEvent(e, config))
    .sort((a, b) => (Number(a.startEpoch) - Number(b.startEpoch)) || (Number(a.endEpoch) - Number(b.endEpoch)))
  const nextEvent = pickNextEvent(reclassified, nowEpoch, Boolean(config.showAllDay))
  const errors = cache.errors && typeof cache.errors === "object" ? cache.errors : {}

  return emit({
    ok: true,
    demo: false,
    syncedAt: cache.syncedAt || "",
    syncedEpoch: Number(cache.syncedEpoch || 0),
    nextEvent,
    events: reclassified,
    sources: sourceViews(config, errors),
    config,
    errors,
  })
}

async function cmdConfigSave() {
  const data = await readStdinJson()
  const cur = loadConfig()
  const merged = data && typeof data === "object" && !Array.isArray(data) ? { ...cur, ...data } : cur
  const saved = saveConfig(merged)
  return emit({ ok: true, config: saved, sources: sourceViews(saved) })
}

async function cmdSourceUpsert() {
  const body = await readStdinJson()
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return emit({ ok: false, error: "Expected JSON object" }, 1)
  }
  const secretPatch = body.secret
  delete body.secret
  const cleaned = sanitizeSource(body)
  if (!cleaned) return emit({ ok: false, error: "Invalid calendar source" }, 1)

  const cfg = loadConfig()
  const sources = [...(cfg.sources || [])]
  const idx = sources.findIndex((s) => s.id === cleaned.id)
  if (idx >= 0) sources[idx] = cleaned
  else sources.push(cleaned)
  cfg.sources = sources
  const saved = saveConfig(cfg)

  if (secretPatch && typeof secretPatch === "object" && Object.keys(secretPatch).length > 0) {
    setSourceSecret(cleaned.id, secretPatch)
  }
  return emit({ ok: true, source: cleaned, config: saved, sources: sourceViews(saved) })
}

function cmdSourceDelete(sourceId) {
  const cfg = loadConfig()
  cfg.sources = (cfg.sources || []).filter((s) => s.id !== sourceId)
  const saved = saveConfig(cfg)
  deleteSourceSecret(sourceId)
  return emit({ ok: true, config: saved, sources: sourceViews(saved) })
}

async function cmdRuleUpsert() {
  const body = await readStdinJson()
  const cleaned = sanitizeRule(body)
  if (!cleaned) return emit({ ok: false, error: "Invalid rule definition" }, 1)

  const cfg = loadConfig()
  const rules = [...(cfg.rules || [])]
  const idx = rules.findIndex((r) => r.id === cleaned.id)
  if (idx >= 0) rules[idx] = cleaned
  else rules.push(cleaned)
  cfg.rules = rules
  const saved = saveConfig(cfg)
  return emit({ ok: true, rule: cleaned, config: saved })
}

function cmdRuleDelete(ruleId) {
  const cfg = loadConfig()
  cfg.rules = (cfg.rules || []).filter((r) => r.id !== ruleId)
  const saved = saveConfig(cfg)
  return emit({ ok: true, config: saved })
}

async function cmdAuth(sourceId, timeoutSec) {
  const cfg = loadConfig()
  const target = (cfg.sources || []).find((s) => s.id === sourceId)
  if (!target) return emit({ ok: false, error: `Unknown source: ${sourceId}` }, 1)
  const res = await runOAuthLogin(target, timeoutSec)
  return emit(res)
}

async function cmdRunAction(dryRun) {
  const body = await readStdinJson()
  if (!body || typeof body !== "object" || typeof body.event !== "object" || typeof body.action !== "object") {
    return emit({ ok: false, error: "Expected {event, action} JSON on stdin" }, 1)
  }
  const res = executeAction(body.event, body.action, dryRun)
  return emit(res)
}

async function main() {
  const args = process.argv.slice(2)
  const cmd = args[0]
  const flags = {
    demo: args.includes("--demo"),
    dryRun: args.includes("--dry-run"),
  }
  const timeoutIdx = args.indexOf("--timeout")
  const timeoutSec = timeoutIdx >= 0 ? (Number.parseInt(args[timeoutIdx + 1], 10) || 180) : 180

  try {
    switch (cmd) {
      case "sync": return await cmdSync(flags)
      case "status": return cmdStatus()
      case "config-get": {
        const config = loadConfig()
        return emit({ ok: true, config, sources: sourceViews(config) })
      }
      case "config-save": return await cmdConfigSave()
      case "source-upsert": return await cmdSourceUpsert()
      case "source-delete": return cmdSourceDelete(args[1] || "")
      case "rule-upsert": return await cmdRuleUpsert()
      case "rule-delete": return cmdRuleDelete(args[1] || "")
      case "auth": return await cmdAuth(args[1] || "", timeoutSec)
      case "run-action": return await cmdRunAction(flags.dryRun)
      default:
        return emit({ ok: false, error: `Unknown command: ${cmd || "(none)"}` }, 1)
    }
  } catch (err) {
    return emit({ ok: false, error: String(err?.message || err) }, 1)
  }
}

main()
