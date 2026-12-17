"""Demo event generator for previewing all event types and states without network calls."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .classifier import classify_event
from .ics_parser import local_tz


def generate_demo_events(config: dict[str, Any], now: datetime | None = None) -> list[dict[str, Any]]:
    base = (now or datetime.now(local_tz())).replace(second=0, microsecond=0)
    raw = [
        {
            "id": "demo:design-sync",
            "uid": "demo-design-sync",
            "title": "Design System Sync",
            "description": "Weekly review.\nAgenda & notes: https://docs.google.com/document/d/1DemoAgendaDoc/edit",
            "location": "https://meet.google.com/abc-defg-hij",
            "eventUrl": "https://calendar.google.com/calendar/event?eid=demo1",
            "conferenceUrls": ["https://meet.google.com/abc-defg-hij"],
            "attachmentUrls": ["https://docs.google.com/document/d/1DemoAgendaDoc/edit"],
            "organizer": "Alex Chen",
            "start": base + timedelta(minutes=8),
            "end": base + timedelta(minutes=53),
            "allDay": False,
            "sourceId": "demo-google",
            "calendarName": "Work Google",
            "provider": "google_oauth",
            "color": "#7aa2f7",
        },
        {
            "id": "demo:product-review",
            "uid": "demo-product-review",
            "title": "Q4 Roadmap & Launch Review",
            "description": "Zoom: https://us02web.zoom.us/j/89123456789\nPrep doc: https://www.notion.so/roadmap-q4-notes",
            "location": "Zoom",
            "eventUrl": "",
            "conferenceUrls": ["https://us02web.zoom.us/j/89123456789"],
            "attachmentUrls": [],
            "organizer": "Maya Lin",
            "start": base + timedelta(hours=1, minutes=30),
            "end": base + timedelta(hours=2, minutes=30),
            "allDay": False,
            "sourceId": "demo-outlook",
            "calendarName": "Outlook 365",
            "provider": "microsoft_oauth",
            "color": "#bb9af7",
        },
        {
            "id": "demo:focus-block",
            "uid": "demo-focus-block",
            "title": "Deep Work: Architecture RFC",
            "description": "Draft notes: obsidian://open?vault=Work&file=RFC-Calendar",
            "location": "",
            "eventUrl": "",
            "conferenceUrls": [],
            "attachmentUrls": [],
            "organizer": "Me",
            "start": base + timedelta(hours=3),
            "end": base + timedelta(hours=5),
            "allDay": False,
            "sourceId": "demo-icloud",
            "calendarName": "Personal iCloud",
            "provider": "icloud_caldav",
            "color": "#9ece6a",
        },
        {
            "id": "demo:coffee-chat",
            "uid": "demo-coffee-chat",
            "title": "Coffee with Jordan",
            "description": "Catch up on Omarchy plugins.",
            "location": "Simple Kaffa Flagship, Taipei",
            "eventUrl": "",
            "conferenceUrls": [],
            "attachmentUrls": [],
            "organizer": "Jordan",
            "start": base + timedelta(hours=6),
            "end": base + timedelta(hours=7),
            "allDay": False,
            "sourceId": "demo-icloud",
            "calendarName": "Personal iCloud",
            "provider": "icloud_caldav",
            "color": "#e0af68",
        },
        {
            "id": "demo:teams-standup",
            "uid": "demo-teams-standup",
            "title": "Engineering Standup",
            "description": "Join Teams: https://teams.microsoft.com/l/meetup-join/demo-room",
            "location": "Microsoft Teams",
            "eventUrl": "",
            "conferenceUrls": ["https://teams.microsoft.com/l/meetup-join/demo-room"],
            "attachmentUrls": [],
            "organizer": "Eng Team",
            "start": base + timedelta(days=1, hours=1),
            "end": base + timedelta(days=1, hours=1, minutes=30),
            "allDay": False,
            "sourceId": "demo-outlook",
            "calendarName": "Outlook 365",
            "provider": "microsoft_oauth",
            "color": "#bb9af7",
        },
    ]

    out: list[dict[str, Any]] = []
    for item in raw:
        sd = item.pop("start")
        ed = item.pop("end")
        item["startIso"] = sd.astimezone(local_tz()).isoformat()
        item["endIso"] = ed.astimezone(local_tz()).isoformat()
        item["startEpoch"] = int(sd.astimezone(timezone.utc).timestamp())
        item["endEpoch"] = int(ed.astimezone(timezone.utc).timestamp())
        out.append(classify_event(item, config))
    return out
