"""Calendar vendor providers: Google OAuth, Microsoft Graph OAuth, iCloud/CalDAV, ICS URL & file."""

from __future__ import annotations

import base64
import hashlib
import html
import http.server
import json
import secrets
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .ics_parser import MAX_ICS_BYTES, local_tz, parse_ics_events
from .storage import get_source_secret, set_source_secret

HTTP_TIMEOUT = 15
USER_AGENT = "Omarchy-MyNextEvent/1.0"

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_SCOPE = "https://www.googleapis.com/auth/calendar.readonly"

MS_AUTH_TMPL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize"
MS_TOKEN_TMPL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
MS_SCOPE = "offline_access Calendars.Read"


def _decode_google_cid(raw_cid: str) -> str:
    cid = urllib.parse.unquote(raw_cid.strip())
    if not cid:
        return ""
    if "@" in cid:
        return cid
    # Google subscribe links (?cid=...) base64-encode the calendar ID (often without '=' padding).
    padded = cid + "=" * ((4 - len(cid) % 4) % 4)
    for decoder in (base64.urlsafe_b64decode, base64.b64decode):
        try:
            decoded = decoder(padded.encode("ascii")).decode("utf-8").strip()
            if "@" in decoded and not any(ord(ch) < 32 for ch in decoded):
                return decoded
        except Exception:
            continue
    return cid


def normalize_share_url(raw_url: str) -> tuple[str, bool]:
    """Normalize calendar share/subscribe links into an HTTPS ICS URL.

    Returns (https_url, converted_from_web_share_link).
    Supports:
      - webcal:// and webcals://
      - Google Calendar subscribe links (?cid=...) and embed/public links (/calendar/embed?src=...)
      - Outlook / Office 365 published HTML links (.../calendar.html -> .../calendar.ics)
      - Direct HTTPS .ics feeds
    """
    u = raw_url.strip()
    if u.lower().startswith("webcals://"):
        u = "https://" + u[10:]
    elif u.lower().startswith("webcal://"):
        u = "https://" + u[9:]

    parsed = urllib.parse.urlparse(u)
    if parsed.scheme.lower() != "https" or not parsed.netloc:
        raise ValueError("Remote calendar URL must use https://, webcal://, or webcals://")

    host = parsed.netloc.lower()
    qs = urllib.parse.parse_qs(parsed.query)

    # Google Calendar web share / subscribe / embed links
    if host in ("calendar.google.com", "www.google.com") and "/calendar/" in parsed.path:
        if "/ical/" in parsed.path:
            return u, False
        cal_id = ""
        if "cid" in qs and qs["cid"]:
            cal_id = _decode_google_cid(qs["cid"][0])
        elif "src" in qs and qs["src"]:
            cal_id = urllib.parse.unquote(qs["src"][0].strip())
        if cal_id:
            encoded_id = urllib.parse.quote(cal_id, safe="")
            return f"https://calendar.google.com/calendar/ical/{encoded_id}/public/basic.ics", True

    # Outlook / Office 365 published calendar HTML link -> .ics
    if ("outlook.live.com" in host or "outlook.office365.com" in host or "outlook.office.com" in host):
        if "/calendar/" in parsed.path.lower() and parsed.path.lower().endswith(".html"):
            new_path = parsed.path[:-5] + ".ics"
            return urllib.parse.urlunparse(parsed._replace(path=new_path)), True

    return u, False


def _ensure_https_url(raw_url: str) -> str:
    url, _ = normalize_share_url(raw_url)
    return url


def _http_request(
    url: str,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    data: bytes | None = None,
    max_bytes: int = MAX_ICS_BYTES,
) -> tuple[int, dict[str, str], bytes]:
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
            body = resp.read(max_bytes + 1)
            if len(body) > max_bytes:
                raise ValueError("Calendar response exceeded size limit (5 MiB)")
            return resp.status, dict(resp.headers.items()), body
    except urllib.error.HTTPError as exc:
        err_body = exc.read(4096).decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code}: {err_body[:240]}") from exc


# ---------------------------------------------------------------------------
# OAuth 2.0 PKCE Loopback Flow (Google Calendar & Microsoft 365)
# ---------------------------------------------------------------------------

def _pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return verifier, challenge


def _token_post(url: str, payload: dict[str, str]) -> dict[str, Any]:
    encoded = urllib.parse.urlencode(payload).encode("utf-8")
    _, _, body = _http_request(
        url,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        data=encoded,
        max_bytes=256 * 1024,
    )
    return json.loads(body.decode("utf-8"))


def run_oauth_login(source: dict[str, Any], timeout_sec: int = 180) -> dict[str, Any]:
    provider = source["provider"]
    client_id = str(source.get("clientId") or "").strip()
    if not client_id:
        raise ValueError("Missing OAuth Client ID on calendar source")
    sec = get_source_secret(source["id"])
    client_secret = str(sec.get("clientSecret") or "").strip()

    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(24)
    result_box: dict[str, Any] = {}
    done_evt = threading.Event()

    class CallbackHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_response(404)
                self.end_headers()
                return
            qs = urllib.parse.parse_qs(parsed.query)
            if qs.get("state", [""])[0] != state:
                result_box["error"] = "OAuth state mismatch"
            elif "error" in qs:
                result_box["error"] = qs["error"][0]
            elif "code" in qs:
                result_box["code"] = qs["code"][0]
            else:
                result_box["error"] = "Missing authorization code"

            ok = "code" in result_box
            msg = "Connected! You can close this tab and return to Omarchy." if ok else f"Auth failed: {result_box.get('error')}"
            page = (
                "<!doctype html><meta charset=utf-8><title>My Next Event</title>"
                "<body style='font-family:sans-serif;padding:2rem;background:#111;color:#eee'>"
                f"<h2>{html.escape(msg)}</h2></body>"
            ).encode("utf-8")
            self.send_response(200 if ok else 400)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(page)))
            self.end_headers()
            self.wfile.write(page)
            done_evt.set()

        def log_message(self, format, *args):  # noqa: A002
            return

    server = http.server.HTTPServer(("127.0.0.1", 0), CallbackHandler)
    port = server.server_address[1]
    redirect_uri = f"http://127.0.0.1:{port}/callback"

    if provider == "google_oauth":
        auth_base = GOOGLE_AUTH_URL
        token_url = GOOGLE_TOKEN_URL
        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": GOOGLE_SCOPE,
            "access_type": "offline",
            "prompt": "consent",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": state,
        }
    elif provider == "microsoft_oauth":
        tenant = urllib.parse.quote(str(source.get("tenantId") or "common"), safe="")
        auth_base = MS_AUTH_TMPL.format(tenant=tenant)
        token_url = MS_TOKEN_TMPL.format(tenant=tenant)
        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": MS_SCOPE,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": state,
        }
    else:
        server.server_close()
        raise ValueError(f"OAuth not supported for provider: {provider}")

    auth_url = auth_base + "?" + urllib.parse.urlencode(params)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        subprocess.Popen(
            ["xdg-open", auth_url],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        if not done_evt.wait(timeout=timeout_sec):
            raise TimeoutError("Timed out waiting for browser OAuth login")
    finally:
        server.shutdown()
        server.server_close()

    if "error" in result_box:
        raise RuntimeError(f"OAuth error: {result_box['error']}")

    token_payload = {
        "client_id": client_id,
        "grant_type": "authorization_code",
        "code": result_box["code"],
        "redirect_uri": redirect_uri,
        "code_verifier": verifier,
    }
    if client_secret:
        token_payload["client_secret"] = client_secret

    tok = _token_post(token_url, token_payload)
    expires_in = int(tok.get("expires_in", 3600))
    patch = {
        "accessToken": tok.get("access_token", ""),
        "expiresAt": int(time.time()) + max(60, expires_in - 60),
    }
    if tok.get("refresh_token"):
        patch["refreshToken"] = tok["refresh_token"]
    set_source_secret(source["id"], patch)
    return {"ok": True, "sourceId": source["id"], "provider": provider}


def _ensure_oauth_access_token(source: dict[str, Any]) -> str:
    sec = get_source_secret(source["id"])
    access = str(sec.get("accessToken") or "")
    expires_at = int(sec.get("expiresAt") or 0)
    if access and time.time() < expires_at:
        return access

    refresh = str(sec.get("refreshToken") or "")
    if not refresh:
        raise RuntimeError("Not authenticated. Click Connect / Auth in Calendars tab.")

    provider = source["provider"]
    client_id = str(source.get("clientId") or "").strip()
    client_secret = str(sec.get("clientSecret") or "").strip()
    if provider == "google_oauth":
        token_url = GOOGLE_TOKEN_URL
    else:
        tenant = urllib.parse.quote(str(source.get("tenantId") or "common"), safe="")
        token_url = MS_TOKEN_TMPL.format(tenant=tenant)

    payload = {
        "client_id": client_id,
        "grant_type": "refresh_token",
        "refresh_token": refresh,
    }
    if client_secret:
        payload["client_secret"] = client_secret
    if provider == "microsoft_oauth":
        payload["scope"] = MS_SCOPE

    tok = _token_post(token_url, payload)
    new_access = str(tok.get("access_token") or "")
    if not new_access:
        raise RuntimeError("Token refresh did not return an access_token")
    expires_in = int(tok.get("expires_in", 3600))
    patch = {
        "accessToken": new_access,
        "expiresAt": int(time.time()) + max(60, expires_in - 60),
    }
    if tok.get("refresh_token"):
        patch["refreshToken"] = tok["refresh_token"]
    set_source_secret(source["id"], patch)
    return new_access


# ---------------------------------------------------------------------------
# Google Calendar API v3
# ---------------------------------------------------------------------------

def _parse_iso_dt(raw: str) -> datetime:
    s = raw.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=local_tz())
    return dt


def fetch_google_oauth(source: dict[str, Any], win_start: datetime, win_end: datetime) -> list[dict[str, Any]]:
    token = _ensure_oauth_access_token(source)
    cal_id = urllib.parse.quote(str(source.get("calendarId") or "primary"), safe="")
    qs = urllib.parse.urlencode(
        {
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": "250",
            "timeMin": win_start.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
            "timeMax": win_end.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        }
    )
    url = f"https://www.googleapis.com/calendar/v3/calendars/{cal_id}/events?{qs}"
    _, _, body = _http_request(url, headers={"Authorization": f"Bearer {token}"})
    data = json.loads(body.decode("utf-8"))

    cal_name = str(source.get("name") or data.get("summary") or "Google Calendar")
    events: list[dict[str, Any]] = []
    for item in data.get("items") or []:
        if item.get("status") == "cancelled":
            continue
        start_obj = item.get("start") or {}
        end_obj = item.get("end") or {}
        all_day = "date" in start_obj and "dateTime" not in start_obj
        try:
            if all_day:
                sd = datetime.strptime(start_obj["date"], "%Y-%m-%d").replace(tzinfo=local_tz())
                ed = datetime.strptime(end_obj.get("date", start_obj["date"]), "%Y-%m-%d").replace(tzinfo=local_tz())
                if ed <= sd:
                    ed = sd + timedelta(days=1)
            else:
                sd = _parse_iso_dt(start_obj["dateTime"])
                ed = _parse_iso_dt(end_obj.get("dateTime", start_obj["dateTime"]))
                if ed <= sd:
                    ed = sd + timedelta(hours=1)
        except Exception:
            continue

        conf_urls: list[str] = []
        if item.get("hangoutLink"):
            conf_urls.append(str(item["hangoutLink"]))
        for ep in (item.get("conferenceData") or {}).get("entryPoints") or []:
            if ep.get("uri") and ep.get("entryPointType") in ("video", "more", None):
                conf_urls.append(str(ep["uri"]))

        att_urls = [str(a["fileUrl"]) for a in (item.get("attachments") or []) if a.get("fileUrl")]
        uid = str(item.get("id") or "")
        start_epoch = int(sd.astimezone(timezone.utc).timestamp())
        events.append(
            {
                "id": f"{source['id']}:{uid}:{start_epoch}",
                "uid": uid,
                "title": str(item.get("summary") or "(Untitled event)")[:240],
                "description": str(item.get("description") or "")[:4000],
                "location": str(item.get("location") or "")[:300],
                "eventUrl": str(item.get("htmlLink") or "")[:1024],
                "conferenceUrls": conf_urls,
                "attachmentUrls": att_urls,
                "organizer": str((item.get("organizer") or {}).get("displayName") or (item.get("organizer") or {}).get("email") or ""),
                "startIso": sd.astimezone(local_tz()).isoformat(),
                "endIso": ed.astimezone(local_tz()).isoformat(),
                "startEpoch": start_epoch,
                "endEpoch": int(ed.astimezone(timezone.utc).timestamp()),
                "allDay": all_day,
                "sourceId": source["id"],
                "calendarName": cal_name,
                "provider": "google_oauth",
                "color": source.get("color", ""),
            }
        )
    return events


# ---------------------------------------------------------------------------
# Microsoft Graph CalendarView API
# ---------------------------------------------------------------------------

def fetch_microsoft_oauth(source: dict[str, Any], win_start: datetime, win_end: datetime) -> list[dict[str, Any]]:
    token = _ensure_oauth_access_token(source)
    qs = urllib.parse.urlencode(
        {
            "startDateTime": win_start.astimezone(timezone.utc).isoformat(),
            "endDateTime": win_end.astimezone(timezone.utc).isoformat(),
            "$top": "200",
            "$orderby": "start/dateTime",
            "$select": "id,subject,bodyPreview,start,end,isAllDay,isCancelled,location,onlineMeeting,onlineMeetingUrl,webLink,organizer",
        }
    )
    url = f"https://graph.microsoft.com/v1.0/me/calendarView?{qs}"
    _, _, body = _http_request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Prefer": 'outlook.timezone="UTC"',
        },
    )
    data = json.loads(body.decode("utf-8"))
    cal_name = str(source.get("name") or "Outlook")
    events: list[dict[str, Any]] = []

    for item in data.get("value") or []:
        if item.get("isCancelled"):
            continue
        all_day = bool(item.get("isAllDay", False))
        try:
            s_raw = str((item.get("start") or {}).get("dateTime") or "")
            e_raw = str((item.get("end") or {}).get("dateTime") or "")
            sd = datetime.fromisoformat(s_raw[:26]).replace(tzinfo=timezone.utc)
            ed = datetime.fromisoformat(e_raw[:26]).replace(tzinfo=timezone.utc)
            if ed <= sd:
                ed = sd + (timedelta(days=1) if all_day else timedelta(hours=1))
        except Exception:
            continue

        conf_urls: list[str] = []
        om = item.get("onlineMeeting") or {}
        if om.get("joinUrl"):
            conf_urls.append(str(om["joinUrl"]))
        if item.get("onlineMeetingUrl"):
            conf_urls.append(str(item["onlineMeetingUrl"]))

        loc = str((item.get("location") or {}).get("displayName") or "")
        org = str(((item.get("organizer") or {}).get("emailAddress") or {}).get("name") or "")
        uid = str(item.get("id") or "")
        start_epoch = int(sd.timestamp())
        events.append(
            {
                "id": f"{source['id']}:{uid}:{start_epoch}",
                "uid": uid,
                "title": str(item.get("subject") or "(Untitled event)")[:240],
                "description": str(item.get("bodyPreview") or "")[:4000],
                "location": loc[:300],
                "eventUrl": str(item.get("webLink") or "")[:1024],
                "conferenceUrls": conf_urls,
                "attachmentUrls": [],
                "organizer": org,
                "startIso": sd.astimezone(local_tz()).isoformat(),
                "endIso": ed.astimezone(local_tz()).isoformat(),
                "startEpoch": start_epoch,
                "endEpoch": int(ed.timestamp()),
                "allDay": all_day,
                "sourceId": source["id"],
                "calendarName": cal_name,
                "provider": "microsoft_oauth",
                "color": source.get("color", ""),
            }
        )
    return events


# ---------------------------------------------------------------------------
# Apple iCloud & Generic CalDAV (pure stdlib WebDAV / XML)
# ---------------------------------------------------------------------------

def _basic_auth_header(username: str, password: str) -> str:
    raw = f"{username}:{password}".encode("utf-8")
    return "Basic " + base64.b64encode(raw).decode("ascii")


def _dav_request(url: str, method: str, auth: str, depth: str, xml_body: str) -> ET.Element:
    _, _, body = _http_request(
        url,
        method=method,
        headers={
            "Authorization": auth,
            "Depth": depth,
            "Content-Type": "application/xml; charset=utf-8",
        },
        data=xml_body.encode("utf-8"),
    )
    return ET.fromstring(body)


def _find_href(elem: ET.Element, tag_suffix: str) -> str | None:
    for node in elem.iter():
        if node.tag.endswith(tag_suffix):
            for child in node.iter():
                if child.tag.endswith("}href") or child.tag == "href":
                    if child.text and child.text.strip():
                        return child.text.strip()
    return None


def fetch_caldav(source: dict[str, Any], win_start: datetime, win_end: datetime) -> list[dict[str, Any]]:
    base_url = _ensure_https_url(str(source.get("url") or "https://caldav.icloud.com/"))
    username = str(source.get("username") or "").strip()
    sec = get_source_secret(source["id"])
    password = str(sec.get("password") or "").strip()
    if not username or not password:
        raise RuntimeError("Missing CalDAV username or app-specific password")

    auth = _basic_auth_header(username, password)

    # Step 1: Discover current-user-principal
    prop_principal = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>'
    )
    root = _dav_request(base_url, "PROPFIND", auth, "0", prop_principal)
    principal_href = _find_href(root, "}current-user-principal")
    principal_url = urllib.parse.urljoin(base_url, principal_href) if principal_href else base_url

    # Step 2: Discover calendar-home-set
    prop_home = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
        "<d:prop><c:calendar-home-set/></d:prop></d:propfind>"
    )
    root = _dav_request(principal_url, "PROPFIND", auth, "0", prop_home)
    home_href = _find_href(root, "}calendar-home-set")
    home_url = urllib.parse.urljoin(principal_url, home_href) if home_href else principal_url

    # Step 3: List calendars under home_url
    prop_cals = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
        "<d:prop><d:resourcetype/><d:displayname/></d:prop></d:propfind>"
    )
    root = _dav_request(home_url, "PROPFIND", auth, "1", prop_cals)
    cal_filter = {c.lower() for c in (source.get("calendars") or []) if c}

    calendars: list[tuple[str, str]] = []
    for resp in root.iter():
        if not (resp.tag.endswith("}response") or resp.tag == "response"):
            continue
        is_cal = any(n.tag.endswith("}calendar") for n in resp.iter())
        if not is_cal:
            continue
        href = None
        dname = ""
        for n in resp.iter():
            if (n.tag.endswith("}href") or n.tag == "href") and href is None and n.text:
                href = n.text.strip()
            elif (n.tag.endswith("}displayname") or n.tag == "displayname") and n.text:
                dname = n.text.strip()
        if not href:
            continue
        if cal_filter and dname.lower() not in cal_filter:
            continue
        calendars.append((urllib.parse.urljoin(home_url, href), dname or source.get("name") or "CalDAV"))

    if not calendars:
        calendars = [(home_url, source.get("name") or "CalDAV")]

    # Step 4: REPORT calendar-query for each calendar (capped at 12 calendars)
    start_str = win_start.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    end_str = win_end.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    report_xml = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
        "<d:prop><d:getetag/><c:calendar-data/></d:prop>"
        "<c:filter><c:comp-filter name=\"VCALENDAR\"><c:comp-filter name=\"VEVENT\">"
        f'<c:time-range start="{start_str}" end="{end_str}"/>'
        "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"
    )

    all_events: list[dict[str, Any]] = []
    for cal_url, cal_name in calendars[:12]:
        try:
            rep = _dav_request(cal_url, "REPORT", auth, "1", report_xml)
        except Exception:
            continue
        meta = dict(source)
        meta["name"] = cal_name
        for node in rep.iter():
            if node.tag.endswith("}calendar-data") and node.text:
                all_events.extend(parse_ics_events(node.text, win_start, win_end, meta))
    return all_events


# ---------------------------------------------------------------------------
# Generic ICS URL & Local .ics File
# ---------------------------------------------------------------------------

def fetch_ics_url(source: dict[str, Any], win_start: datetime, win_end: datetime) -> list[dict[str, Any]]:
    url, from_share = normalize_share_url(str(source.get("url") or ""))
    try:
        _, _, body = _http_request(url)
    except RuntimeError as exc:
        msg = str(exc)
        if from_share and ("HTTP 404" in msg or "HTTP 403" in msg):
            raise RuntimeError(
                "Calendar share link is private (not publicly readable). "
                "Enable public access, paste Google's Secret iCal URL, or connect via OAuth."
            ) from exc
        raise
    text = body.decode("utf-8", errors="replace")
    if "BEGIN:VCALENDAR" not in text:
        raise RuntimeError(
            "Link did not return an iCalendar (.ics) feed. "
            "Check that the shared calendar is public or use its iCal / webcal URL."
        )
    return parse_ics_events(text, win_start, win_end, source)


def fetch_ics_file(source: dict[str, Any], win_start: datetime, win_end: datetime) -> list[dict[str, Any]]:
    raw_path = str(source.get("filePath") or "").strip()
    if not raw_path:
        raise ValueError("Missing local ICS file path")
    p = Path(raw_path).expanduser()
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f"ICS file not found: {p}")
    if p.stat().st_size > MAX_ICS_BYTES:
        raise ValueError("ICS file exceeds 5 MiB limit")
    text = p.read_text(encoding="utf-8", errors="replace")
    return parse_ics_events(text, win_start, win_end, source)


def fetch_source_events(source: dict[str, Any], win_start: datetime, win_end: datetime) -> list[dict[str, Any]]:
    provider = source["provider"]
    if provider == "google_oauth":
        return fetch_google_oauth(source, win_start, win_end)
    if provider == "microsoft_oauth":
        return fetch_microsoft_oauth(source, win_start, win_end)
    if provider in ("icloud_caldav", "caldav"):
        return fetch_caldav(source, win_start, win_end)
    if provider == "ics_url":
        return fetch_ics_url(source, win_start, win_end)
    if provider == "ics_file":
        return fetch_ics_file(source, win_start, win_end)
    raise ValueError(f"Unknown provider: {provider}")
