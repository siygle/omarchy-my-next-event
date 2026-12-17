"""Pure-stdlib RFC 5545 iCalendar (ICS) parser with bounded RRULE expansion."""

from __future__ import annotations

import calendar
import re
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

MAX_ICS_BYTES = 5 * 1024 * 1024
MAX_RAW_EVENTS = 2000
MAX_OCCURRENCES_PER_EVENT = 200

WEEKDAY_MAP = {
    "MO": 0,
    "TU": 1,
    "WE": 2,
    "TH": 3,
    "FR": 4,
    "SA": 5,
    "SU": 6,
}

# Common Windows -> IANA timezone aliases used by Outlook/Exchange ICS feeds.
WINDOWS_TZ_MAP = {
    "UTC": "UTC",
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


def local_tz():
    return datetime.now().astimezone().tzinfo or timezone.utc


def resolve_tz(tzid: str | None):
    if not tzid:
        return local_tz()
    cleaned = tzid.strip().strip('"')
    if cleaned in WINDOWS_TZ_MAP:
        cleaned = WINDOWS_TZ_MAP[cleaned]
    try:
        return ZoneInfo(cleaned)
    except Exception:
        return local_tz()


def unfold_lines(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    for line in text.split("\n"):
        if line.startswith((" ", "\t")) and out:
            out[-1] += line[1:]
        else:
            out.append(line)
    return out


def unescape_ics_text(val: str) -> str:
    return (
        val.replace("\\n", "\n")
        .replace("\\N", "\n")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\")
    )


def parse_prop_line(line: str) -> tuple[str, dict[str, str], str] | None:
    # Split NAME;PARAM=VAL:VALUE while respecting quoted parameter values.
    in_quotes = False
    colon_idx = -1
    for idx, ch in enumerate(line):
        if ch == '"':
            in_quotes = not in_quotes
        elif ch == ":" and not in_quotes:
            colon_idx = idx
            break
    if colon_idx <= 0:
        return None
    head = line[:colon_idx]
    value = line[colon_idx + 1 :]

    parts: list[str] = []
    cur: list[str] = []
    in_quotes = False
    for ch in head:
        if ch == '"':
            in_quotes = not in_quotes
            cur.append(ch)
        elif ch == ";" and not in_quotes:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur))

    name = parts[0].strip().upper()
    params: dict[str, str] = {}
    for p in parts[1:]:
        if "=" in p:
            k, v = p.split("=", 1)
            params[k.strip().upper()] = v.strip().strip('"')
    return name, params, value


def parse_ics_datetime(value: str, params: dict[str, str]) -> tuple[datetime, bool]:
    """Return (aware_datetime_in_local_or_specified_tz, is_all_day)."""
    v = value.strip()
    is_date = params.get("VALUE", "").upper() == "DATE" or (len(v) == 8 and v.isdigit())
    if is_date:
        d = datetime.strptime(v[:8], "%Y%m%d").date()
        return datetime.combine(d, time(0, 0), tzinfo=local_tz()), True

    if v.endswith("Z"):
        dt = datetime.strptime(v[:15], "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)
        return dt, False

    tz = resolve_tz(params.get("TZID"))
    dt = datetime.strptime(v[:15], "%Y%m%dT%H%M%S").replace(tzinfo=tz)
    return dt, False


def parse_duration(val: str) -> timedelta:
    m = re.fullmatch(
        r"([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?",
        val.strip().upper(),
    )
    if not m:
        return timedelta(hours=1)
    sign = -1 if m.group(1) == "-" else 1
    weeks = int(m.group(2) or 0)
    days = int(m.group(3) or 0)
    hours = int(m.group(4) or 0)
    minutes = int(m.group(5) or 0)
    seconds = int(m.group(6) or 0)
    return sign * timedelta(weeks=weeks, days=days, hours=hours, minutes=minutes, seconds=seconds)


def _parse_rrule(rrule_str: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for part in rrule_str.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip().upper()] = v.strip().upper()
    return out


def _nth_weekday_in_month(year: int, month: int, weekday: int, nth: int) -> date | None:
    last_day = calendar.monthrange(year, month)[1]
    matches = [
        date(year, month, day)
        for day in range(1, last_day + 1)
        if date(year, month, day).weekday() == weekday
    ]
    if not matches:
        return None
    if nth > 0:
        return matches[nth - 1] if nth <= len(matches) else None
    if nth < 0:
        idx = len(matches) + nth
        return matches[idx] if 0 <= idx < len(matches) else None
    return None


def _parse_byday_tokens(byday: str) -> list[tuple[int | None, int]]:
    out: list[tuple[int | None, int]] = []
    for tok in byday.split(","):
        tok = tok.strip().upper()
        m = re.fullmatch(r"([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)", tok)
        if m:
            nth = int(m.group(1)) if m.group(1) else None
            out.append((nth, WEEKDAY_MAP[m.group(2)]))
    return out


def _expand_rrule(
    dtstart: datetime,
    rrule_str: str,
    window_start: datetime,
    window_end: datetime,
    exdates_utc: set[int],
) -> list[datetime]:
    rule = _parse_rrule(rrule_str)
    freq = rule.get("FREQ")
    if freq not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY"):
        return [dtstart]

    try:
        interval = max(1, min(366, int(rule.get("INTERVAL", "1"))))
    except ValueError:
        interval = 1

    count_limit: int | None = None
    if "COUNT" in rule:
        try:
            count_limit = max(1, min(2000, int(rule["COUNT"])))
        except ValueError:
            count_limit = None

    until_utc: datetime | None = None
    if "UNTIL" in rule:
        try:
            u_raw = rule["UNTIL"]
            if len(u_raw) == 8 and u_raw.isdigit():
                d = datetime.strptime(u_raw, "%Y%m%d").date()
                until_utc = datetime.combine(d, time(23, 59, 59), tzinfo=timezone.utc)
            elif u_raw.endswith("Z"):
                until_utc = datetime.strptime(u_raw[:15], "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)
            else:
                until_utc = datetime.strptime(u_raw[:15], "%Y%m%dT%H%M%S").replace(tzinfo=dtstart.tzinfo).astimezone(timezone.utc)
        except Exception:
            until_utc = None

    win_start_utc = window_start.astimezone(timezone.utc)
    win_end_utc = window_end.astimezone(timezone.utc)
    hard_end_utc = min(win_end_utc, until_utc) if until_utc else win_end_utc

    if dtstart.astimezone(timezone.utc) > hard_end_utc:
        return []

    byday_tokens = _parse_byday_tokens(rule["BYDAY"]) if "BYDAY" in rule else []
    bymonthdays: list[int] = []
    if "BYMONTHDAY" in rule:
        for t in rule["BYMONTHDAY"].split(","):
            try:
                bymonthdays.append(int(t))
            except ValueError:
                pass

    results: list[datetime] = []
    tz = dtstart.tzinfo
    start_time = dtstart.timetz().replace(tzinfo=None)
    emitted_total = 0

    def _accept(cand_date: date) -> bool:
        nonlocal emitted_total
        cand = datetime.combine(cand_date, start_time, tzinfo=tz)
        if cand < dtstart:
            return True
        cand_utc = cand.astimezone(timezone.utc)
        if cand_utc > hard_end_utc:
            return False
        emitted_total += 1
        if count_limit is not None and emitted_total > count_limit:
            return False
        epoch = int(cand_utc.timestamp())
        if epoch not in exdates_utc and cand_utc >= win_start_utc - timedelta(days=1):
            results.append(cand)
        return len(results) < MAX_OCCURRENCES_PER_EVENT

    max_steps = 4000
    if freq == "DAILY":
        cur_date = dtstart.date()
        # Fast-forward when no COUNT limit and dtstart is far in the past.
        if count_limit is None and cur_date < (win_start_utc.date() - timedelta(days=interval + 2)):
            delta_days = (win_start_utc.date() - cur_date).days - interval - 2
            jumps = max(0, delta_days // interval)
            cur_date = cur_date + timedelta(days=jumps * interval)
        for _ in range(max_steps):
            if not _accept(cur_date):
                break
            cur_date += timedelta(days=interval)

    elif freq == "WEEKLY":
        days_of_week = sorted({wd for _, wd in byday_tokens}) if byday_tokens else [dtstart.weekday()]
        week_monday = dtstart.date() - timedelta(days=dtstart.weekday())
        if count_limit is None and week_monday < (win_start_utc.date() - timedelta(weeks=interval + 1)):
            delta_weeks = (win_start_utc.date() - week_monday).days // 7 - interval - 1
            jumps = max(0, delta_weeks // interval)
            week_monday += timedelta(weeks=jumps * interval)
        for _ in range(max_steps):
            stop = False
            for wd in days_of_week:
                if not _accept(week_monday + timedelta(days=wd)):
                    stop = True
                    break
            if stop:
                break
            week_monday += timedelta(weeks=interval)

    elif freq == "MONTHLY":
        year, month = dtstart.year, dtstart.month
        for _ in range(max_steps):
            cands: list[date] = []
            if byday_tokens:
                for nth, wd in byday_tokens:
                    if nth is not None:
                        d = _nth_weekday_in_month(year, month, wd, nth)
                        if d:
                            cands.append(d)
                    else:
                        last_day = calendar.monthrange(year, month)[1]
                        for day in range(1, last_day + 1):
                            d = date(year, month, day)
                            if d.weekday() == wd:
                                cands.append(d)
            else:
                target_days = bymonthdays or [dtstart.day]
                last_day = calendar.monthrange(year, month)[1]
                for day_num in target_days:
                    actual = day_num if day_num > 0 else last_day + 1 + day_num
                    if 1 <= actual <= last_day:
                        cands.append(date(year, month, actual))
            stop = False
            for d in sorted(set(cands)):
                if not _accept(d):
                    stop = True
                    break
            if stop:
                break
            total_m = (year * 12 + (month - 1)) + interval
            year, month = divmod(total_m, 12)
            month += 1
            if datetime(year, month, 1, tzinfo=timezone.utc) > hard_end_utc + timedelta(days=31):
                break

    elif freq == "YEARLY":
        year = dtstart.year
        for _ in range(200):
            last_day = calendar.monthrange(year, dtstart.month)[1]
            if dtstart.day <= last_day:
                if not _accept(date(year, dtstart.month, dtstart.day)):
                    break
            year += interval
            if year > hard_end_utc.year + 1:
                break

    return results


def parse_ics_events(
    ics_text: str,
    window_start: datetime,
    window_end: datetime,
    source_meta: dict[str, Any],
) -> list[dict[str, Any]]:
    """Parse an ICS string and return normalized event dicts inside [window_start, window_end]."""
    if not ics_text or len(ics_text.encode("utf-8", errors="ignore")) > MAX_ICS_BYTES:
        return []

    lines = unfold_lines(ics_text)
    raw_events: list[dict[str, Any]] = []
    in_event = False
    in_subcomponent = 0
    cur: dict[str, Any] = {}
    cal_name = ""

    for line in lines:
        upper = line.strip().upper()
        if upper == "BEGIN:VEVENT":
            in_event = True
            in_subcomponent = 0
            cur = {"exdates": [], "conferences": [], "attachments": []}
            continue
        if upper == "END:VEVENT" and in_event:
            raw_events.append(cur)
            in_event = False
            if len(raw_events) >= MAX_RAW_EVENTS:
                break
            continue
        if not in_event:
            parsed = parse_prop_line(line)
            if parsed and parsed[0] == "X-WR-CALNAME" and not cal_name:
                cal_name = unescape_ics_text(parsed[2]).strip()[:80]
            continue

        if upper.startswith("BEGIN:"):
            in_subcomponent += 1
            continue
        if upper.startswith("END:"):
            in_subcomponent = max(0, in_subcomponent - 1)
            continue
        if in_subcomponent > 0:
            # Ignore nested VALARM blocks
            continue

        parsed = parse_prop_line(line)
        if not parsed:
            continue
        name, params, val = parsed

        if name == "UID":
            cur["uid"] = val.strip()[:256]
        elif name == "SUMMARY":
            cur["summary"] = unescape_ics_text(val).strip()[:240]
        elif name == "DESCRIPTION":
            cur["description"] = unescape_ics_text(val).strip()[:4000]
        elif name == "LOCATION":
            cur["location"] = unescape_ics_text(val).strip()[:300]
        elif name == "URL":
            cur["url"] = val.strip()[:1024]
        elif name == "STATUS":
            cur["status"] = val.strip().upper()
        elif name == "RRULE":
            cur["rrule"] = val.strip()
        elif name == "DTSTART":
            cur["dtstart"] = (val, params)
        elif name == "DTEND":
            cur["dtend"] = (val, params)
        elif name == "DURATION":
            cur["duration"] = val.strip()
        elif name == "RECURRENCE-ID":
            cur["recurrence_id"] = (val, params)
        elif name == "EXDATE":
            for item in val.split(","):
                item = item.strip()
                if item:
                    cur["exdates"].append((item, params))
        elif name in ("X-GOOGLE-CONFERENCE", "CONFERENCE"):
            cur["conferences"].append(val.strip()[:1024])
        elif name == "ATTACH":
            cur["attachments"].append(val.strip()[:1024])
        elif name == "ORGANIZER":
            cur["organizer"] = params.get("CN") or val.replace("mailto:", "").strip()

    # Collect overridden recurrence instances (UID, recurrence_id_epoch) so masters skip them.
    overridden: set[tuple[str, int]] = set()
    for ev in raw_events:
        if "recurrence_id" in ev and ev.get("uid"):
            try:
                rdt, _ = parse_ics_datetime(*ev["recurrence_id"])
                overridden.add((ev["uid"], int(rdt.astimezone(timezone.utc).timestamp())))
            except Exception:
                pass

    win_start_utc = window_start.astimezone(timezone.utc)
    win_end_utc = window_end.astimezone(timezone.utc)
    display_cal = source_meta.get("name") or cal_name or "Calendar"

    normalized: list[dict[str, Any]] = []
    for ev in raw_events:
        if ev.get("status") == "CANCELLED":
            continue
        if "dtstart" not in ev:
            continue
        try:
            dtstart, is_all_day = parse_ics_datetime(*ev["dtstart"])
        except Exception:
            continue

        duration = timedelta(days=1) if is_all_day else timedelta(hours=1)
        if "dtend" in ev:
            try:
                dtend, _ = parse_ics_datetime(*ev["dtend"])
                if dtend > dtstart:
                    duration = dtend - dtstart
            except Exception:
                pass
        elif "duration" in ev:
            d = parse_duration(ev["duration"])
            if d.total_seconds() > 0:
                duration = d

        exdates_utc: set[int] = set()
        for ex_val, ex_params in ev.get("exdates", []):
            try:
                ex_dt, _ = parse_ics_datetime(ex_val, ex_params)
                exdates_utc.add(int(ex_dt.astimezone(timezone.utc).timestamp()))
            except Exception:
                pass

        uid = ev.get("uid") or f"evt-{len(normalized)}"
        if "rrule" in ev and "recurrence_id" not in ev:
            starts = _expand_rrule(dtstart, ev["rrule"], window_start, window_end, exdates_utc)
        else:
            starts = [dtstart]

        for occ_start in starts:
            occ_start_utc = occ_start.astimezone(timezone.utc)
            occ_epoch = int(occ_start_utc.timestamp())
            if "rrule" in ev and "recurrence_id" not in ev and (uid, occ_epoch) in overridden:
                continue
            occ_end = occ_start + duration
            occ_end_utc = occ_end.astimezone(timezone.utc)
            if occ_end_utc < win_start_utc or occ_start_utc > win_end_utc:
                continue

            normalized.append(
                {
                    "id": f"{source_meta.get('id', 'ics')}:{uid}:{occ_epoch}",
                    "uid": uid,
                    "title": ev.get("summary") or "(Untitled event)",
                    "description": ev.get("description", ""),
                    "location": ev.get("location", ""),
                    "eventUrl": ev.get("url", ""),
                    "conferenceUrls": list(ev.get("conferences", [])),
                    "attachmentUrls": list(ev.get("attachments", [])),
                    "organizer": ev.get("organizer", ""),
                    "startIso": occ_start.astimezone(local_tz()).isoformat(),
                    "endIso": occ_end.astimezone(local_tz()).isoformat(),
                    "startEpoch": occ_epoch,
                    "endEpoch": int(occ_end_utc.timestamp()),
                    "allDay": is_all_day,
                    "sourceId": source_meta.get("id", ""),
                    "calendarName": display_cal,
                    "provider": source_meta.get("provider", "ics_url"),
                    "color": source_meta.get("color", ""),
                }
            )

    return normalized
