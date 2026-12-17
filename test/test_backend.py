#!/usr/bin/env python3
"""Unit and security regression tests for My Next Event backend."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.actions import build_obsidian_uri, execute_action, render_shell_safe_template, validate_url
from backend.classifier import build_template_vars, classify_event
from backend.ics_parser import parse_ics_events
from backend.providers import _ensure_https_url, normalize_share_url
from backend.storage import DEFAULT_CONFIG, load_config, save_config


class TestIcsParser(unittest.TestCase):
    def test_parses_rrule_exdate_and_override(self):
        ics = "\r\n".join(
            [
                "BEGIN:VCALENDAR",
                "VERSION:2.0",
                "X-WR-CALNAME:Team Cal",
                "BEGIN:VEVENT",
                "UID:standup-1",
                "DTSTART:20261217T090000Z",
                "DTEND:20261217T093000Z",
                "RRULE:FREQ=DAILY;COUNT=4",
                "EXDATE:20261218T090000Z",
                "SUMMARY:Daily Standup",
                "DESCRIPTION:Join https://meet.google.com/abc-defg-hij\\nNotes: https://www.notion.so/standup-log",
                "END:VEVENT",
                "BEGIN:VEVENT",
                "UID:standup-1",
                "RECURRENCE-ID:20261219T090000Z",
                "DTSTART:20261219T100000Z",
                "DTEND:20261219T103000Z",
                "SUMMARY:Daily Standup (Moved)",
                "END:VEVENT",
                "BEGIN:VEVENT",
                "UID:cancelled-1",
                "STATUS:CANCELLED",
                "DTSTART:20261217T110000Z",
                "DTEND:20261217T120000Z",
                "SUMMARY:Cancelled Event",
                "END:VEVENT",
                "END:VCALENDAR",
            ]
        )
        win_start = datetime(2026, 12, 17, 0, 0, tzinfo=timezone.utc)
        win_end = datetime(2026, 12, 22, 0, 0, tzinfo=timezone.utc)
        events = parse_ics_events(ics, win_start, win_end, {"id": "s1", "name": "Work", "provider": "ics_url"})
        titles = [e["title"] for e in events]
        self.assertEqual(len(events), 3)  # Dec 17, Dec 19 (moved), Dec 20 (Dec 18 excluded)
        self.assertIn("Daily Standup (Moved)", titles)
        self.assertNotIn("Cancelled Event", titles)

    def test_parses_windows_tzid_and_all_day(self):
        ics = "\n".join(
            [
                "BEGIN:VCALENDAR",
                "BEGIN:VEVENT",
                "UID:tz-1",
                "DTSTART;TZID=Taipei Standard Time:20261217T140000",
                "DTEND;TZID=Taipei Standard Time:20261217T150000",
                "SUMMARY:Taipei Sync",
                "END:VEVENT",
                "BEGIN:VEVENT",
                "UID:allday-1",
                "DTSTART;VALUE=DATE:20261218",
                "DTEND;VALUE=DATE:20261219",
                "SUMMARY:Company Holiday",
                "END:VEVENT",
                "END:VCALENDAR",
            ]
        )
        win_start = datetime(2026, 12, 17, 0, 0, tzinfo=timezone.utc)
        win_end = datetime(2026, 12, 20, 0, 0, tzinfo=timezone.utc)
        events = parse_ics_events(ics, win_start, win_end, {"id": "o1", "name": "Outlook", "provider": "ics_url"})
        self.assertEqual(len(events), 2)
        by_uid = {e["uid"]: e for e in events}
        self.assertEqual(by_uid["tz-1"]["startEpoch"], int(datetime(2026, 12, 17, 6, 0, tzinfo=timezone.utc).timestamp()))
        self.assertTrue(by_uid["allday-1"]["allDay"])


class TestClassifierAndRules(unittest.TestCase):
    def test_detects_meeting_and_note_and_respects_preferred_action(self):
        raw = {
            "id": "e1",
            "title": "Architecture Sync",
            "description": "Meet: https://meet.google.com/xyz-abcd-efg\nDoc: https://docs.google.com/document/d/123/edit",
            "location": "",
            "conferenceUrls": [],
            "attachmentUrls": [],
            "startIso": "2026-12-17T15:00:00+08:00",
            "endIso": "2026-12-17T16:00:00+08:00",
            "startEpoch": 1797490800,
            "endEpoch": 1797494400,
            "allDay": False,
            "calendarName": "Work Google",
        }
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        cfg["obsidianVault"] = "SecondBrain"
        ev = classify_event(raw, cfg)
        self.assertEqual(ev["eventType"], "meeting")
        self.assertEqual(ev["meetingService"], "google_meet")
        self.assertEqual(ev["noteService"], "google_docs")
        self.assertEqual(ev["primaryAction"]["id"], "builtin:join_meeting")

        # User prefers Obsidian Note as primary action for meetings
        cfg["preferredActionByType"]["meeting"] = "builtin:obsidian_note"
        ev2 = classify_event(raw, cfg)
        self.assertEqual(ev2["primaryAction"]["id"], "builtin:obsidian_note")

    def test_custom_rule_matching_and_primary_override(self):
        raw = {
            "id": "e2",
            "title": "1:1 with Manager",
            "description": "Zoom: https://us02web.zoom.us/j/5551234",
            "location": "",
            "conferenceUrls": [],
            "attachmentUrls": [],
            "startIso": "2026-12-17T16:00:00+08:00",
            "endIso": "2026-12-17T16:30:00+08:00",
            "startEpoch": 1797494400,
            "endEpoch": 1797496200,
            "allDay": False,
            "calendarName": "Work",
        }
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        cfg["rules"] = [
            {
                "id": "r-1on1",
                "name": "Open 1:1 Note",
                "enabled": True,
                "primary": True,
                "priority": 90,
                "match": {"eventTypes": ["meeting"], "titleContains": "1:1"},
                "action": {
                    "kind": "obsidian_note",
                    "label": "1:1 Note",
                    "icon": "notebook",
                    "template": "1on1/{date}-{title_slug}",
                    "vault": "Work",
                },
            }
        ]
        ev = classify_event(raw, cfg)
        self.assertEqual(ev["primaryAction"]["id"], "rule:r-1on1")
        self.assertEqual(ev["primaryAction"]["label"], "1:1 Note")


class TestSecurityAndSafety(unittest.TestCase):
    def test_shell_template_blocks_command_injection(self):
        malicious_event = {
            "title": "Standup $(touch /tmp/pwned) ; rm -rf / `id` 'quoted'",
            "startIso": "2026-12-17T15:00:00+08:00",
            "calendarName": "Evil;Calendar",
            "meetingUrl": "https://meet.google.com/abc-defg-hij",
            "eventType": "meeting",
        }
        vars_map = build_template_vars(malicious_event)
        rendered = render_shell_safe_template("printf '%s' {title}", vars_map)
        # Execute safely in a subshell and verify literal string comes out without evaluating $(...) or `id`
        out = subprocess.check_output(["sh", "-c", rendered], text=True)
        self.assertEqual(out, malicious_event["title"])

    def test_url_scheme_validation_blocks_dangerous_schemes(self):
        self.assertEqual(validate_url("https://meet.google.com/abc-defg-hij"), "https://meet.google.com/abc-defg-hij")
        self.assertEqual(validate_url("obsidian://open?vault=Work"), "obsidian://open?vault=Work")
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", ""]:
            with self.assertRaises(ValueError):
                validate_url(bad)

    def test_remote_ics_enforces_https(self):
        self.assertEqual(_ensure_https_url("webcal://example.com/a.ics"), "https://example.com/a.ics")
        self.assertEqual(_ensure_https_url("webcals://example.com/a.ics"), "https://example.com/a.ics")
        with self.assertRaises(ValueError):
            _ensure_https_url("http://insecure.example.com/a.ics")

    def test_normalize_google_and_outlook_share_links(self):
        # Google subscribe link with base64 cid (unpadded)
        import base64
        cid_raw = "en.taiwan#holiday@group.v.calendar.google.com"
        cid_b64 = base64.b64encode(cid_raw.encode("utf-8")).decode("ascii").rstrip("=")
        url, converted = normalize_share_url(f"https://calendar.google.com/calendar/u/0?cid={cid_b64}")
        self.assertTrue(converted)
        self.assertEqual(
            url,
            "https://calendar.google.com/calendar/ical/en.taiwan%23holiday%40group.v.calendar.google.com/public/basic.ics",
        )

        # Google embed/public link with src=
        url2, converted2 = normalize_share_url(
            "https://calendar.google.com/calendar/embed?src=c_12345%40group.calendar.google.com&ctz=Asia%2FTaipei"
        )
        self.assertTrue(converted2)
        self.assertEqual(
            url2,
            "https://calendar.google.com/calendar/ical/c_12345%40group.calendar.google.com/public/basic.ics",
        )

        # Google direct private iCal link stays untouched
        priv = "https://calendar.google.com/calendar/ical/me%40gmail.com/private-deadbeef/basic.ics"
        url3, converted3 = normalize_share_url(priv)
        self.assertFalse(converted3)
        self.assertEqual(url3, priv)

        # Outlook HTML publish link converts to .ics
        url4, converted4 = normalize_share_url(
            "https://outlook.live.com/owa/calendar/0000/1111/cid-2222/calendar.html"
        )
        self.assertTrue(converted4)
        self.assertEqual(
            url4,
            "https://outlook.live.com/owa/calendar/0000/1111/cid-2222/calendar.ics",
        )

    def test_obsidian_uri_generation_and_dry_run(self):
        ev = {
            "title": "Design Sync <img src=x>",
            "startIso": "2026-12-17T15:00:00+08:00",
            "calendarName": "Work",
            "meetingUrl": "https://meet.google.com/abc-defg-hij",
            "eventType": "meeting",
        }
        act = {"kind": "obsidian_note", "template": "Meetings/{date} {title}", "vault": "MyVault"}
        uri = build_obsidian_uri(ev, act, build_template_vars(ev))
        self.assertTrue(uri.startswith("obsidian://new?vault=MyVault&name="))
        res = execute_action(ev, act, dry_run=True)
        self.assertTrue(res["ok"])
        self.assertEqual(res["argv"][0], "xdg-open")

    def test_cli_end_to_end_with_isolated_temp_dirs(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = dict(os.environ)
            env["MNE_CONFIG_DIR"] = os.path.join(tmp, "cfg")
            env["MNE_STATE_DIR"] = os.path.join(tmp, "state")

            # Write a local ICS fixture
            now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
            st = (now + timedelta(minutes=15)).strftime("%Y%m%dT%H%M%SZ")
            en = (now + timedelta(minutes=45)).strftime("%Y%m%dT%H%M%SZ")
            ics_path = Path(tmp) / "local.ics"
            ics_path.write_text(
                f"BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:u1\nDTSTART:{st}\nDTEND:{en}\n"
                f"SUMMARY:Local Zoom Call\nDESCRIPTION:https://us02web.zoom.us/j/123456\nEND:VEVENT\nEND:VCALENDAR\n",
                encoding="utf-8",
            )

            cli = [sys.executable, str(ROOT / "bin" / "mne-cli")]
            p1 = subprocess.run(
                cli + ["source-upsert"],
                input=json.dumps({"name": "Local Test", "provider": "ics_file", "filePath": str(ics_path)}),
                text=True,
                capture_output=True,
                env=env,
                check=True,
            )
            self.assertTrue(json.loads(p1.stdout)["ok"])

            p2 = subprocess.run(cli + ["sync"], text=True, capture_output=True, env=env, check=True)
            data = json.loads(p2.stdout)
            self.assertTrue(data["ok"])
            self.assertEqual(data["nextEvent"]["title"], "Local Zoom Call")
            self.assertEqual(data["nextEvent"]["meetingService"], "zoom")

            # Verify file permissions are 0600
            cfg_file = Path(env["MNE_CONFIG_DIR"]) / "config.json"
            self.assertEqual(cfg_file.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
