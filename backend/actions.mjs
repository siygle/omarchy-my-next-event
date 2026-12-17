// Safe execution of built-in and user-defined event actions.
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { buildTemplateVars } from "./classifier.mjs"

const ALLOWED_URL_SCHEMES = new Set([
  "https:",
  "http:",
  "obsidian:",
  "zoommtg:",
  "msteams:",
  "slack:",
  "notion:",
  "geo:",
])

const PLACEHOLDER_RE = /\{([a-z_]+)\}/g

export function shellQuote(str) {
  const s = String(str ?? "")
  if (s === "") return "''"
  return "'" + s.replace(/'/g, "'\"'\"'") + "'"
}

export function renderPlainTemplate(template, variables) {
  return String(template || "").replace(PLACEHOLDER_RE, (full, key) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : full,
  )
}

// Substitute {placeholders} with POSIX single-quoted values so untrusted event data
// cannot inject shell syntax, command substitution, or parameter expansion.
export function renderShellSafeTemplate(template, variables) {
  return String(template || "").replace(PLACEHOLDER_RE, (full, key) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? shellQuote(variables[key]) : full,
  )
}

export function validateUrl(url) {
  const cleaned = String(url || "").trim()
  if (!cleaned) throw new Error("Empty URL")
  let parsed
  try {
    parsed = new URL(cleaned)
  } catch {
    throw new Error(`Invalid URL: ${cleaned}`)
  }
  if (!ALLOWED_URL_SCHEMES.has(parsed.protocol.toLowerCase())) {
    throw new Error(`Blocked URL scheme: ${parsed.protocol || "(none)"}`)
  }
  return cleaned
}

export function buildObsidianUri(event, action, variables) {
  const template = String(action?.template || "Meetings/{date} {title}").trim()
  if (template.toLowerCase().startsWith("obsidian://")) {
    return validateUrl(renderPlainTemplate(template, variables))
  }

  const noteName = renderPlainTemplate(template, variables).trim() || `${variables.date} ${variables.title}`
  const vault = String(action?.vault || "").trim()

  const contentLines = [
    `# ${variables.title}`,
    "",
    `- Date: ${variables.date} ${variables.time}`,
    `- Calendar: ${variables.calendar}`,
  ]
  if (variables.meeting_url) contentLines.push(`- Meeting: ${variables.meeting_url}`)
  if (variables.note_url) contentLines.push(`- Related Note: ${variables.note_url}`)
  if (variables.location) contentLines.push(`- Location: ${variables.location}`)
  contentLines.push("", "## Agenda", "", "- ", "", "## Notes", "", "- ", "")
  const content = contentLines.join("\n")

  const params = []
  if (vault) params.push(`vault=${encodeURIComponent(vault)}`)
  params.push(`name=${encodeURIComponent(noteName)}`)
  params.push(`content=${encodeURIComponent(content)}`)
  return "obsidian://new?" + params.join("&")
}

function findBin(name) {
  const dirs = (process.env.PATH || "/usr/bin:/bin").split(path.delimiter)
  for (const dir of dirs) {
    if (!dir) continue
    const full = path.join(dir, name)
    try {
      fs.accessSync(full, fs.constants.X_OK)
      return full
    } catch {}
  }
  return null
}

function spawnDetached(argv, env) {
  const child = spawn(argv[0], argv.slice(1), {
    detached: true,
    stdio: "ignore",
    env: env || process.env,
  })
  child.unref()
}

export function executeAction(event, action, dryRun = false) {
  const kind = String(action?.kind || "").toLowerCase()
  const template = String(action?.template || "")
  const variables = buildTemplateVars(event)

  if (kind === "open_url") {
    const url = validateUrl(renderPlainTemplate(template, variables))
    const argv = ["xdg-open", url]
    if (!dryRun) spawnDetached(argv)
    return { ok: true, kind, target: url, argv }
  }

  if (kind === "obsidian_note") {
    const uri = buildObsidianUri(event, action, variables)
    const argv = ["xdg-open", uri]
    if (!dryRun) spawnDetached(argv)
    return { ok: true, kind, target: uri, argv }
  }

  if (kind === "command") {
    if (!template.trim()) throw new Error("Empty command template")
    const rendered = renderShellSafeTemplate(template, variables)
    const env = { ...process.env }
    for (const [k, v] of Object.entries(variables)) {
      env[`MNE_${k.toUpperCase()}`] = v
    }
    const argv = ["sh", "-c", rendered]
    if (!dryRun) spawnDetached(argv, env)
    return { ok: true, kind, command: rendered, argv }
  }

  if (kind === "copy_text") {
    const text = renderPlainTemplate(template, variables)
    if (!text) throw new Error("Nothing to copy")
    if (!dryRun) {
      const wl = findBin("wl-copy")
      const xc = wl ? null : findBin("xclip")
      if (wl) {
        const res = spawnSync(wl, [], { input: text, encoding: "utf8", timeout: 5000 })
        if (res.status !== 0) throw new Error(res.stderr || "wl-copy failed")
      } else if (xc) {
        const res = spawnSync(xc, ["-selection", "clipboard"], { input: text, encoding: "utf8", timeout: 5000 })
        if (res.status !== 0) throw new Error(res.stderr || "xclip failed")
      } else {
        throw new Error("Neither wl-copy nor xclip is installed")
      }
    }
    return { ok: true, kind, copiedLength: text.length }
  }

  if (kind === "notify") {
    const title = String(action?.label || variables.title || "My Next Event").slice(0, 120)
    const body = renderPlainTemplate(template || "{title} ({time})", variables).slice(0, 300)
    const tool = findBin("omarchy-notification-send") || findBin("notify-send")
    if (!tool) throw new Error("No notification tool available")
    const argv = [tool, title, body]
    if (!dryRun) spawnDetached(argv)
    return { ok: true, kind, argv }
  }

  throw new Error(`Unsupported action kind: ${kind}`)
}
