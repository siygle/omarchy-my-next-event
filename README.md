# My Next Event (`io.github.siygle.my-next-event`)

An Omarchy shell bar plugin that displays your next calendar event across major calendar vendors, detects event types (video meetings, meeting notes, physical locations, focus blocks), and lets you define custom preferred actions per event type or keyword rule.

## Features

- **Multi-Vendor Calendar Support** (pure Node.js ESM stdlib — zero `npm install`, zero build step, works immediately with `omarchy plugin add` and `omarchy plugin update`):
  - **Google Calendar**: OAuth 2.0 PKCE loopback login (Google Calendar API v3), subscribe/share links (`?cid=...`, `embed?src=...`), or private iCal URL.
  - **Microsoft Outlook / 365**: OAuth 2.0 PKCE loopback login (Microsoft Graph `calendarView`), or published `.ics` / `.html` share links.
  - **Apple iCloud & Generic CalDAV**: Native CalDAV discovery + `REPORT` time-range queries with app-specific password (iCloud, Fastmail, Nextcloud, Radicale).
  - **ICS / Webcal URLs & Local `.ics` files**: Full RFC 5545 parsing including `RRULE` expansion, `EXDATE`, `RECURRENCE-ID`, and Windows/IANA timezones (`webcal://`, `webcals://`, `https://`).
- **Smart Event Type Detection**:
  - **Video Meetings**: Google Meet, Zoom, Microsoft Teams, Webex, Jitsi, Slack Huddle, Discord, Whereby.
  - **Meeting Notes**: Obsidian, Notion, Google Docs, Confluence, HackMD, Craft, Coda, Linear, GitHub.
  - **Physical Locations**: One-click Google Maps search link.
  - **Focus / Deep Work**: Keyword detection (`Focus`, `Deep Work`, `No Meetings`, `專注`).
- **Preferred Actions & User-Defined Rules**:
  - Set a preferred primary action per event type (`Meeting`, `Note`, `Location`, `Focus`, `General`) — triggered instantly via **right-click** on the bar widget or **Enter** in the panel.
  - Define custom rules (in-panel UI or `~/.config/omarchy/my-next-event/config.json`) matching event type, title keyword, or calendar name to open URLs, create/open Obsidian meeting notes, run shell commands safely, copy text, or send desktop notifications.
- **Omarchy Native**:
  - Built on Omarchy's native `qs.Ui` components (`KeyboardPanel`, `CursorSurface`, `Button`, `ButtonGroup`, `ToggleSwitch`, `PanelActionButton`, `PanelSectionHeader`, `PanelSeparator`, `TextField`).
  - Follows live Omarchy theme colors, fonts, corner radius, motion (`Style.duration`), and language (`en`, `zh-TW`, automatic fallback).
  - UI-safe (`PlainText` everywhere, neutralized tooltips/notifications, POSIX single-quoted command placeholders, `0600` private config/secrets).

## Install

```bash
omarchy plugin add https://github.com/siygle/omarchy-my-next-event --enable
```

## Bar Interactions

- **Left-click**: Open/close the My Next Event panel.
- **Right-click**: Immediately execute the next event's **preferred primary action** (e.g., Join Google Meet, open Obsidian meeting note, run custom rule).
- **Middle-click**: Force calendar sync.

## IPC Commands

```bash
omarchy-shell io.github.siygle.my-next-event toggle
omarchy-shell io.github.siygle.my-next-event refresh
omarchy-shell io.github.siygle.my-next-event runPrimary
```

## Config & Secrets Locations

- Config (safe to back up): `~/.config/omarchy/my-next-event/config.json`
- Private OAuth tokens & CalDAV passwords (mode `0600`): `~/.local/state/omarchy/my-next-event/secrets.json`
- Event cache (mode `0600`): `~/.local/state/omarchy/my-next-event/cache.json`

## Development & Tests

```bash
node --test test/test_backend.mjs
node test/test_model.mjs
omarchy plugin validate ~/.config/omarchy/plugins/io.github.siygle.my-next-event
```
