"""Event classification (meeting services, notes, location, focus) and custom action rules."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any
from urllib.parse import quote, urlparse

URL_RE = re.compile(
    r"(?:https?|obsidian|zoommtg|msteams|slack|notion)://[^\s<>\"'()\[\]{}]+",
    re.IGNORECASE,
)

MEETING_PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    ("google_meet", "Google Meet", re.compile(r"https?://meet\.google\.com/[a-z0-9-]+", re.I)),
    ("zoom", "Zoom", re.compile(r"(?:https?://(?:[a-z0-9-]+\.)?zoom\.(?:us|com)/(?:j|my|w|wc)/[^\s<>\"']+|zoommtg://[^\s<>\"']+)", re.I)),
    ("teams", "Microsoft Teams", re.compile(r"(?:https?://teams\.(?:microsoft|live)\.com/[^\s<>\"']+|msteams://[^\s<>\"']+)", re.I)),
    ("webex", "Webex", re.compile(r"https?://(?:[a-z0-9-]+\.)?webex\.com/(?:meet|join|wbxmjs)[^\s<>\"']*", re.I)),
    ("jitsi", "Jitsi Meet", re.compile(r"https?://meet\.jit\.si/[^\s<>\"']+", re.I)),
    ("slack_huddle", "Slack Huddle", re.compile(r"(?:https?://app\.slack\.com/huddle/[^\s<>\"']+|slack://[^\s<>\"']+)", re.I)),
    ("discord", "Discord", re.compile(r"https?://(?:discord\.gg|discord\.com/channels)/[^\s<>\"']+", re.I)),
    ("custom_video", "Video Call", re.compile(r"https?://(?:whereby\.com|cal\.com/video|gather\.town/app)/[^\s<>\"']+", re.I)),
]

NOTE_PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    ("obsidian", "Obsidian", re.compile(r"obsidian://[^\s<>\"']+", re.I)),
    ("notion", "Notion", re.compile(r"(?:https?://(?:www\.)?notion\.(?:so|site)/[^\s<>\"']+|notion://[^\s<>\"']+)", re.I)),
    ("google_docs", "Google Docs", re.compile(r"https?://docs\.google\.com/(?:document|spreadsheets|presentation)/[^\s<>\"']+", re.I)),
    ("confluence", "Confluence", re.compile(r"https?://[a-z0-9-]+\.atlassian\.net/wiki/[^\s<>\"']+", re.I)),
    ("hackmd", "HackMD", re.compile(r"https?://hackmd\.io/[^\s<>\"']+", re.I)),
    ("craft", "Craft", re.compile(r"https?://(?:docs\.)?craft\.do/[^\s<>\"']+", re.I)),
    ("coda", "Coda", re.compile(r"https?://coda\.io/[^\s<>\"']+", re.I)),
    ("linear", "Linear", re.compile(r"https?://linear\.app/[^\s<>\"']+", re.I)),
    ("github", "GitHub", re.compile(r"https?://github\.com/[^\s<>\"']+/(?:issues|pull|discussions)/[^\s<>\"']+", re.I)),
]

FOCUS_KEYWORDS_RE = re.compile(
    r"\b(focus|deep\s*work|no\s*meetings?|heads?\s*down|coding\s*block|study|writing\s*block)\b|專注|深度工作",
    re.IGNORECASE,
)

VIRTUAL_LOCATION_RE = re.compile(
    r"^(online|remote|virtual|zoom|google\s*meet|teams|microsoft\s*teams|webex|slack|phone|call|tbd|n/a|-)$",
    re.IGNORECASE,
)


def _strip_trailing_punct(url: str) -> str:
    return url.rstrip(".,;:!?)\"'`>")


def _extract_urls(event: dict[str, Any]) -> list[str]:
    candidates: list[str] = []
    for key in ("conferenceUrls", "attachmentUrls"):
        val = event.get(key)
        if isinstance(val, list):
            for u in val:
                if isinstance(u, str) and u.strip():
                    candidates.append(_strip_trailing_punct(u.strip()))
    for key in ("location", "description", "eventUrl"):
        text = str(event.get(key) or "")
        for m in URL_RE.findall(text):
            candidates.append(_strip_trailing_punct(m))
    # Deduplicate preserving order
    seen: set[str] = set()
    out: list[str] = []
    for u in candidates:
        if u not in seen:
            seen.add(u)
            out.append(u)
    return out


def _detect_meeting(urls: list[str], conference_urls: list[str]) -> tuple[str, str, str]:
    """Return (service_key, service_label, meeting_url)."""
    for u in urls:
        for key, label, pattern in MEETING_PATTERNS:
            if pattern.search(u):
                return key, label, u
    for u in conference_urls:
        parsed = urlparse(u)
        if parsed.scheme in ("https", "http"):
            return "custom_video", "Video Call", u
    return "", "", ""


def _detect_note(urls: list[str]) -> tuple[str, str, str]:
    """Return (note_service_key, note_label, note_url)."""
    for u in urls:
        for key, label, pattern in NOTE_PATTERNS:
            if pattern.search(u):
                return key, label, u
    return "", "", ""


def _detect_physical_location(event: dict[str, Any]) -> str:
    loc = str(event.get("location") or "").strip()
    if not loc:
        return ""
    if URL_RE.fullmatch(loc) or VIRTUAL_LOCATION_RE.fullmatch(loc):
        return ""
    # Strip embedded URLs if location is "Room 4B (https://meet.google.com/...)"
    cleaned = URL_RE.sub("", loc).strip(" ()[]-|,")
    if not cleaned or VIRTUAL_LOCATION_RE.fullmatch(cleaned):
        return ""
    return cleaned


def _slugify(text: str) -> str:
    s = re.sub(r"[^\w\s-]", "", text, flags=re.UNICODE).strip()
    s = re.sub(r"[-\s]+", "-", s)
    return s[:64] or "meeting"


def build_template_vars(event: dict[str, Any]) -> dict[str, str]:
    start_iso = str(event.get("startIso") or "")
    date_part = ""
    time_part = ""
    try:
        dt = datetime.fromisoformat(start_iso)
        date_part = dt.strftime("%Y-%m-%d")
        time_part = dt.strftime("%H:%M")
    except Exception:
        date_part = start_iso[:10]
        time_part = start_iso[11:16]

    title = str(event.get("title") or "")
    location = str(event.get("physicalLocation") or event.get("location") or "")
    return {
        "title": title,
        "title_url": quote(title, safe=""),
        "title_slug": _slugify(title),
        "start_iso": start_iso,
        "date": date_part,
        "time": time_part,
        "calendar": str(event.get("calendarName") or ""),
        "location": location,
        "location_url": quote(location, safe=""),
        "meeting_url": str(event.get("meetingUrl") or ""),
        "note_url": str(event.get("noteUrl") or ""),
        "event_url": str(event.get("eventUrl") or ""),
        "event_type": str(event.get("eventType") or "general"),
        "meeting_service": str(event.get("meetingService") or ""),
        "description": str(event.get("description") or "")[:500],
    }


def _match_text(haystack: str, needle: str, use_regex: bool) -> bool:
    if not needle:
        return True
    if use_regex:
        try:
            return re.search(needle, haystack, re.IGNORECASE) is not None
        except re.error:
            return False
    return needle.lower() in haystack.lower()


def rule_matches(rule: dict[str, Any], event: dict[str, Any]) -> bool:
    if not rule.get("enabled", True):
        return False
    m = rule.get("match") or {}
    ev_types = m.get("eventTypes") or []
    if ev_types and event.get("eventType") not in ev_types:
        return False
    services = m.get("meetingServices") or []
    if services and event.get("meetingService") not in services:
        return False
    use_regex = bool(m.get("useRegex", False))
    if not _match_text(str(event.get("title") or ""), str(m.get("titleContains") or ""), use_regex):
        return False
    if not _match_text(str(event.get("calendarName") or ""), str(m.get("calendarContains") or ""), use_regex):
        return False
    if not _match_text(str(event.get("description") or ""), str(m.get("descriptionContains") or ""), use_regex):
        return False
    if not _match_text(str(event.get("location") or ""), str(m.get("locationContains") or ""), use_regex):
        return False
    return True


def classify_event(event: dict[str, Any], config: dict[str, Any]) -> dict[str, Any]:
    """Enrich a normalized event dict with eventType, detected services, and ordered actions."""
    enriched = dict(event)
    urls = _extract_urls(enriched)
    conference_urls = list(enriched.get("conferenceUrls") or [])

    meeting_service, meeting_label, meeting_url = _detect_meeting(urls, conference_urls)
    note_service, note_label, note_url = _detect_note(urls)
    physical_location = _detect_physical_location(enriched)

    if enriched.get("allDay"):
        event_type = "all_day"
    elif meeting_url:
        event_type = "meeting"
    elif note_url:
        event_type = "note"
    elif FOCUS_KEYWORDS_RE.search(str(enriched.get("title") or "")):
        event_type = "focus"
    elif physical_location:
        event_type = "location"
    else:
        event_type = "general"

    enriched["eventType"] = event_type
    enriched["meetingService"] = meeting_service
    enriched["meetingServiceLabel"] = meeting_label
    enriched["meetingUrl"] = meeting_url
    enriched["noteService"] = note_service
    enriched["noteServiceLabel"] = note_label
    enriched["noteUrl"] = note_url
    enriched["physicalLocation"] = physical_location

    actions: list[dict[str, Any]] = []

    # 1. Built-in smart actions based on detected event attributes
    if meeting_url:
        actions.append(
            {
                "id": "builtin:join_meeting",
                "kind": "open_url",
                "label": f"Join {meeting_label}",
                "icon": "video",
                "template": meeting_url,
                "source": "builtin",
                "isPrimary": False,
            }
        )

    if note_url:
        actions.append(
            {
                "id": "builtin:open_note",
                "kind": "open_url",
                "label": f"Open {note_label}",
                "icon": "note",
                "template": note_url,
                "source": "builtin",
                "isPrimary": False,
            }
        )

    if physical_location:
        maps_url = f"https://www.google.com/maps/search/?api=1&query={quote(physical_location, safe='')}"
        actions.append(
            {
                "id": "builtin:open_maps",
                "kind": "open_url",
                "label": "Open Maps",
                "icon": "map",
                "template": maps_url,
                "source": "builtin",
                "isPrimary": False,
            }
        )

    # Built-in Obsidian meeting note helper when user configured an Obsidian vault
    vault = str(config.get("obsidianVault") or "").strip()
    if vault and event_type in ("meeting", "note", "focus"):
        actions.append(
            {
                "id": "builtin:obsidian_note",
                "kind": "obsidian_note",
                "label": "Obsidian Note",
                "icon": "notebook",
                "template": "Meetings/{date} {title}",
                "vault": vault,
                "source": "builtin",
                "isPrimary": False,
            }
        )

    # 2. User-defined custom rules (sorted by descending priority)
    rules = sorted(
        list(config.get("rules") or []),
        key=lambda r: int(r.get("priority", 50)),
        reverse=True,
    )
    primary_rule_id: str | None = None
    for rule in rules:
        if not rule_matches(rule, enriched):
            continue
        act = rule.get("action") or {}
        action_id = f"rule:{rule['id']}"
        actions.append(
            {
                "id": action_id,
                "kind": act.get("kind", "open_url"),
                "label": act.get("label") or rule.get("name") or "Run",
                "icon": act.get("icon") or "bolt",
                "template": act.get("template") or "",
                "vault": act.get("vault") or vault,
                "source": "rule",
                "ruleId": rule["id"],
                "isPrimary": False,
            }
        )
        if rule.get("primary") and primary_rule_id is None:
            primary_rule_id = action_id

    # 3. Utility fallback actions
    if meeting_url:
        actions.append(
            {
                "id": "builtin:copy_meeting_link",
                "kind": "copy_text",
                "label": "Copy Link",
                "icon": "link",
                "template": meeting_url,
                "source": "builtin",
                "isPrimary": False,
            }
        )
    elif enriched.get("eventUrl"):
        actions.append(
            {
                "id": "builtin:open_event",
                "kind": "open_url",
                "label": "Open Event",
                "icon": "open",
                "template": str(enriched["eventUrl"]),
                "source": "builtin",
                "isPrimary": False,
            }
        )

    # 4. Determine preferred primary action
    prefs = config.get("preferredActionByType") or {}
    preferred_id = str(prefs.get(event_type) or "auto")

    chosen_idx: int | None = None
    if preferred_id != "auto":
        for idx, act in enumerate(actions):
            if act["id"] == preferred_id:
                chosen_idx = idx
                break
    if chosen_idx is None and primary_rule_id is not None:
        for idx, act in enumerate(actions):
            if act["id"] == primary_rule_id:
                chosen_idx = idx
                break
    if chosen_idx is None and actions:
        chosen_idx = 0

    if chosen_idx is not None:
        primary_action = actions.pop(chosen_idx)
        primary_action["isPrimary"] = True
        actions.insert(0, primary_action)
        enriched["primaryAction"] = primary_action
    else:
        enriched["primaryAction"] = None

    enriched["actions"] = actions
    return enriched
