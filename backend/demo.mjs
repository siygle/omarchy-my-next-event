// Demo event generator for previewing all event types and states without network calls.
import { classifyEvent } from "./classifier.mjs"
import { formatLocalIso } from "./ics_parser.mjs"

export function generateDemoEvents(config, nowMs = Date.now()) {
  const baseMs = Math.floor(nowMs / 60_000) * 60_000
  const min = 60_000
  const hr = 3600_000
  const day = 86400_000

  const raw = [
    {
      id: "demo:design-sync",
      uid: "demo-design-sync",
      title: "Design System Sync",
      description: "Weekly review.\nAgenda & notes: https://docs.google.com/document/d/1DemoAgendaDoc/edit",
      location: "https://meet.google.com/abc-defg-hij",
      eventUrl: "https://calendar.google.com/calendar/event?eid=demo1",
      conferenceUrls: ["https://meet.google.com/abc-defg-hij"],
      attachmentUrls: ["https://docs.google.com/document/d/1DemoAgendaDoc/edit"],
      organizer: "Alex Chen",
      startMs: baseMs + 8 * min,
      endMs: baseMs + 53 * min,
      allDay: false,
      sourceId: "demo-google",
      calendarName: "Work Google",
      provider: "google_oauth",
      color: "#7aa2f7",
    },
    {
      id: "demo:product-review",
      uid: "demo-product-review",
      title: "Q4 Roadmap & Launch Review",
      description: "Zoom: https://us02web.zoom.us/j/89123456789\nPrep doc: https://www.notion.so/roadmap-q4-notes",
      location: "Zoom",
      eventUrl: "",
      conferenceUrls: ["https://us02web.zoom.us/j/89123456789"],
      attachmentUrls: [],
      organizer: "Maya Lin",
      startMs: baseMs + 90 * min,
      endMs: baseMs + 150 * min,
      allDay: false,
      sourceId: "demo-outlook",
      calendarName: "Outlook 365",
      provider: "microsoft_oauth",
      color: "#bb9af7",
    },
    {
      id: "demo:focus-block",
      uid: "demo-focus-block",
      title: "Deep Work: Architecture RFC",
      description: "Draft notes: obsidian://open?vault=Work&file=RFC-Calendar",
      location: "",
      eventUrl: "",
      conferenceUrls: [],
      attachmentUrls: [],
      organizer: "Me",
      startMs: baseMs + 3 * hr,
      endMs: baseMs + 5 * hr,
      allDay: false,
      sourceId: "demo-icloud",
      calendarName: "Personal iCloud",
      provider: "icloud_caldav",
      color: "#9ece6a",
    },
    {
      id: "demo:coffee-chat",
      uid: "demo-coffee-chat",
      title: "Coffee with Jordan",
      description: "Catch up on Omarchy plugins.",
      location: "Simple Kaffa Flagship, Taipei",
      eventUrl: "",
      conferenceUrls: [],
      attachmentUrls: [],
      organizer: "Jordan",
      startMs: baseMs + 6 * hr,
      endMs: baseMs + 7 * hr,
      allDay: false,
      sourceId: "demo-icloud",
      calendarName: "Personal iCloud",
      provider: "icloud_caldav",
      color: "#e0af68",
    },
    {
      id: "demo:teams-standup",
      uid: "demo-teams-standup",
      title: "Engineering Standup",
      description: "Join Teams: https://teams.microsoft.com/l/meetup-join/demo-room",
      location: "Microsoft Teams",
      eventUrl: "",
      conferenceUrls: ["https://teams.microsoft.com/l/meetup-join/demo-room"],
      attachmentUrls: [],
      organizer: "Eng Team",
      startMs: baseMs + day + hr,
      endMs: baseMs + day + 90 * min,
      allDay: false,
      sourceId: "demo-outlook",
      calendarName: "Outlook 365",
      provider: "microsoft_oauth",
      color: "#bb9af7",
    },
  ]

  return raw.map(({ startMs, endMs, ...rest }) =>
    classifyEvent(
      {
        ...rest,
        startIso: formatLocalIso(startMs),
        endIso: formatLocalIso(endMs),
        startEpoch: Math.floor(startMs / 1000),
        endEpoch: Math.floor(endMs / 1000),
      },
      config,
    ),
  )
}
