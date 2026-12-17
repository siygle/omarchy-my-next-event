"""Configuration, private secret storage, and cache management."""

from __future__ import annotations

import json
import os
import re
import secrets
import tempfile
from pathlib import Path
from typing import Any

MAX_SOURCES = 32
MAX_RULES = 64
MAX_TEXT_LEN = 512
MAX_URL_LEN = 2048
MAX_TEMPLATE_LEN = 1024

VALID_PROVIDERS = {
    "google_oauth",
    "microsoft_oauth",
    "icloud_caldav",
    "caldav",
    "ics_url",
    "ics_file",
}

VALID_EVENT_TYPES = {
    "meeting",
    "note",
    "location",
    "focus",
    "all_day",
    "general",
}

VALID_ACTION_KINDS = {
    "open_url",
    "obsidian_note",
    "command",
    "copy_text",
    "notify",
}

VALID_MEETING_SERVICES = {
    "google_meet",
    "zoom",
    "teams",
    "webex",
    "jitsi",
    "slack_huddle",
    "discord",
    "custom_video",
}

DEFAULT_CONFIG: dict[str, Any] = {
    "version": 1,
    "refreshMinutes": 5,
    "lookaheadHours": 48,
    "urgentMinutes": 10,
    "showAllDay": False,
    "maxBarTitleChars": 24,
    "notifyBeforeMinutes": 5,
    "obsidianVault": "",
    "preferredActionByType": {
        "meeting": "auto",
        "note": "auto",
        "location": "auto",
        "focus": "auto",
        "general": "auto",
    },
    "sources": [],
    "rules": [],
}


def config_dir() -> Path:
    base = os.environ.get("MNE_CONFIG_DIR")
    if base:
        return Path(base)
    xdg = os.environ.get("XDG_CONFIG_HOME")
    root = Path(xdg) if xdg else Path.home() / ".config"
    return root / "omarchy" / "my-next-event"


def state_dir() -> Path:
    base = os.environ.get("MNE_STATE_DIR")
    if base:
        return Path(base)
    xdg = os.environ.get("XDG_STATE_HOME")
    root = Path(xdg) if xdg else Path.home() / ".local" / "state"
    return root / "omarchy" / "my-next-event"


def config_path() -> Path:
    return config_dir() / "config.json"


def secrets_path() -> Path:
    return state_dir() / "secrets.json"


def cache_path() -> Path:
    return state_dir() / "cache.json"


def _ensure_private_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path, 0o700)
    except OSError:
        pass


def atomic_write_json(path: Path, payload: Any) -> None:
    _ensure_private_dir(path.parent)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        os.chmod(tmp_path, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp_path, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        raw = path.read_text(encoding="utf-8")
        if len(raw) > 10 * 1024 * 1024:
            return default
        data = json.loads(raw)
        return data
    except Exception:
        return default


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        n = int(val)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _clean_str(val: Any, max_len: int = MAX_TEXT_LEN) -> str:
    if val is None:
        return ""
    s = str(val).replace("\x00", "").strip()
    return s[:max_len]


def _slug_id(prefix: str, candidate: Any = None) -> str:
    s = _clean_str(candidate, 64)
    if s and re.fullmatch(r"[a-zA-Z0-9._-]{1,64}", s):
        return s
    return f"{prefix}-{secrets.token_hex(4)}"


def sanitize_source(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    provider = _clean_str(raw.get("provider"), 32).lower()
    if provider not in VALID_PROVIDERS:
        return None
    src: dict[str, Any] = {
        "id": _slug_id("src", raw.get("id")),
        "name": _clean_str(raw.get("name"), 80) or provider,
        "provider": provider,
        "enabled": bool(raw.get("enabled", True)),
        "color": _clean_str(raw.get("color"), 16),
    }
    if provider == "ics_url":
        src["url"] = _clean_str(raw.get("url"), MAX_URL_LEN)
    elif provider == "ics_file":
        src["filePath"] = _clean_str(raw.get("filePath"), MAX_URL_LEN)
    elif provider in ("icloud_caldav", "caldav"):
        default_url = "https://caldav.icloud.com/" if provider == "icloud_caldav" else ""
        src["url"] = _clean_str(raw.get("url") or default_url, MAX_URL_LEN)
        src["username"] = _clean_str(raw.get("username"), 160)
        cal_filter = raw.get("calendars")
        if isinstance(cal_filter, list):
            src["calendars"] = [_clean_str(c, 120) for c in cal_filter[:20] if _clean_str(c, 120)]
        else:
            src["calendars"] = []
    elif provider == "google_oauth":
        src["clientId"] = _clean_str(raw.get("clientId"), 256)
        src["calendarId"] = _clean_str(raw.get("calendarId") or "primary", 160)
    elif provider == "microsoft_oauth":
        src["clientId"] = _clean_str(raw.get("clientId"), 256)
        src["tenantId"] = _clean_str(raw.get("tenantId") or "common", 128)
    return src


def sanitize_rule(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    action_raw = raw.get("action") if isinstance(raw.get("action"), dict) else {}
    kind = _clean_str(action_raw.get("kind"), 32).lower()
    if kind not in VALID_ACTION_KINDS:
        return None
    match_raw = raw.get("match") if isinstance(raw.get("match"), dict) else {}

    ev_types = [
        _clean_str(t, 24).lower()
        for t in (match_raw.get("eventTypes") or [])
        if _clean_str(t, 24).lower() in VALID_EVENT_TYPES
    ]
    services = [
        _clean_str(s, 32).lower()
        for s in (match_raw.get("meetingServices") or [])
        if _clean_str(s, 32).lower() in VALID_MEETING_SERVICES
    ]

    return {
        "id": _slug_id("rule", raw.get("id")),
        "name": _clean_str(raw.get("name"), 80) or "Custom Rule",
        "enabled": bool(raw.get("enabled", True)),
        "primary": bool(raw.get("primary", False)),
        "priority": _clamp_int(raw.get("priority", 50), 50, 0, 1000),
        "match": {
            "eventTypes": ev_types,
            "meetingServices": services,
            "titleContains": _clean_str(match_raw.get("titleContains"), 160),
            "calendarContains": _clean_str(match_raw.get("calendarContains"), 160),
            "descriptionContains": _clean_str(match_raw.get("descriptionContains"), 160),
            "locationContains": _clean_str(match_raw.get("locationContains"), 160),
            "useRegex": bool(match_raw.get("useRegex", False)),
        },
        "action": {
            "kind": kind,
            "label": _clean_str(action_raw.get("label"), 48) or _clean_str(raw.get("name"), 48) or "Run",
            "icon": _clean_str(action_raw.get("icon"), 24) or "bolt",
            "template": _clean_str(action_raw.get("template"), MAX_TEMPLATE_LEN),
            "vault": _clean_str(action_raw.get("vault"), 120),
        },
    }


def sanitize_config(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raw = {}
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    cfg["refreshMinutes"] = _clamp_int(raw.get("refreshMinutes"), 5, 0, 120)
    cfg["lookaheadHours"] = _clamp_int(raw.get("lookaheadHours"), 48, 1, 336)
    cfg["urgentMinutes"] = _clamp_int(raw.get("urgentMinutes"), 10, 1, 60)
    cfg["showAllDay"] = bool(raw.get("showAllDay", False))
    cfg["maxBarTitleChars"] = _clamp_int(raw.get("maxBarTitleChars"), 24, 8, 60)
    cfg["notifyBeforeMinutes"] = _clamp_int(raw.get("notifyBeforeMinutes"), 5, 0, 60)
    cfg["obsidianVault"] = _clean_str(raw.get("obsidianVault"), 120)

    pref_raw = raw.get("preferredActionByType")
    if isinstance(pref_raw, dict):
        prefs = dict(cfg["preferredActionByType"])
        for k in list(prefs.keys()):
            val = _clean_str(pref_raw.get(k), 96)
            if val:
                prefs[k] = val
        cfg["preferredActionByType"] = prefs

    sources: list[dict[str, Any]] = []
    seen_src: set[str] = set()
    for item in (raw.get("sources") or [])[:MAX_SOURCES]:
        cleaned = sanitize_source(item)
        if cleaned and cleaned["id"] not in seen_src:
            seen_src.add(cleaned["id"])
            sources.append(cleaned)
    cfg["sources"] = sources

    rules: list[dict[str, Any]] = []
    seen_rules: set[str] = set()
    for item in (raw.get("rules") or [])[:MAX_RULES]:
        cleaned = sanitize_rule(item)
        if cleaned and cleaned["id"] not in seen_rules:
            seen_rules.add(cleaned["id"])
            rules.append(cleaned)
    cfg["rules"] = rules
    return cfg


def load_config() -> dict[str, Any]:
    raw = read_json(config_path(), {})
    return sanitize_config(raw)


def save_config(raw: dict[str, Any]) -> dict[str, Any]:
    cfg = sanitize_config(raw)
    atomic_write_json(config_path(), cfg)
    return cfg


def load_secrets() -> dict[str, dict[str, Any]]:
    raw = read_json(secrets_path(), {})
    if not isinstance(raw, dict):
        return {}
    return {str(k): v for k, v in raw.items() if isinstance(v, dict)}


def save_secrets(data: dict[str, dict[str, Any]]) -> None:
    atomic_write_json(secrets_path(), data)


def get_source_secret(source_id: str) -> dict[str, Any]:
    return dict(load_secrets().get(source_id, {}))


def set_source_secret(source_id: str, patch: dict[str, Any]) -> None:
    all_sec = load_secrets()
    cur = dict(all_sec.get(source_id, {}))
    for k, v in patch.items():
        if v is None:
            cur.pop(k, None)
        else:
            cur[str(k)] = v
    all_sec[source_id] = cur
    save_secrets(all_sec)


def delete_source_secret(source_id: str) -> None:
    all_sec = load_secrets()
    if source_id in all_sec:
        del all_sec[source_id]
        save_secrets(all_sec)


def load_cache() -> dict[str, Any]:
    raw = read_json(cache_path(), {})
    return raw if isinstance(raw, dict) else {}


def save_cache(data: dict[str, Any]) -> None:
    atomic_write_json(cache_path(), data)
