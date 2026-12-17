"""Safe execution of built-in and user-defined event actions."""

from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
from typing import Any
from urllib.parse import quote, urlparse

from .classifier import build_template_vars

ALLOWED_URL_SCHEMES = {
    "https",
    "http",
    "obsidian",
    "zoommtg",
    "msteams",
    "slack",
    "notion",
    "geo",
}

PLACEHOLDER_RE = re.compile(r"\{([a-z_]+)\}")


def render_plain_template(template: str, variables: dict[str, str]) -> str:
    def _sub(match: re.Match[str]) -> str:
        key = match.group(1)
        return variables.get(key, match.group(0))

    return PLACEHOLDER_RE.sub(_sub, template)


def render_shell_safe_template(template: str, variables: dict[str, str]) -> str:
    """Substitute {placeholders} with shlex.quote()-escaped values so untrusted event data cannot inject shell syntax."""
    def _sub(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in variables:
            return match.group(0)
        return shlex.quote(variables[key])

    return PLACEHOLDER_RE.sub(_sub, template)


def validate_url(url: str) -> str:
    cleaned = url.strip()
    if not cleaned:
        raise ValueError("Empty URL")
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in ALLOWED_URL_SCHEMES:
        raise ValueError(f"Blocked URL scheme: {parsed.scheme or '(none)'}")
    return cleaned


def build_obsidian_uri(event: dict[str, Any], action: dict[str, Any], variables: dict[str, str]) -> str:
    template = str(action.get("template") or "Meetings/{date} {title}").strip()
    if template.lower().startswith("obsidian://"):
        return validate_url(render_plain_template(template, variables))

    note_name = render_plain_template(template, variables).strip() or f"{variables['date']} {variables['title']}"
    vault = str(action.get("vault") or "").strip()

    content_lines = [
        f"# {variables['title']}",
        "",
        f"- Date: {variables['date']} {variables['time']}",
        f"- Calendar: {variables['calendar']}",
    ]
    if variables["meeting_url"]:
        content_lines.append(f"- Meeting: {variables['meeting_url']}")
    if variables["note_url"]:
        content_lines.append(f"- Related Note: {variables['note_url']}")
    if variables["location"]:
        content_lines.append(f"- Location: {variables['location']}")
    content_lines.extend(["", "## Agenda", "", "- ", "", "## Notes", "", "- ", ""])
    content = "\n".join(content_lines)

    params = []
    if vault:
        params.append(f"vault={quote(vault, safe='')}")
    params.append(f"name={quote(note_name, safe='')}")
    params.append(f"content={quote(content, safe='')}")
    return "obsidian://new?" + "&".join(params)


def _spawn_detached(argv: list[str], env: dict[str, str] | None = None) -> None:
    subprocess.Popen(
        argv,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        env=env,
    )


def execute_action(
    event: dict[str, Any],
    action: dict[str, Any],
    dry_run: bool = False,
) -> dict[str, Any]:
    """Execute an event action safely and return a structured result dict."""
    kind = str(action.get("kind") or "").lower()
    template = str(action.get("template") or "")
    variables = build_template_vars(event)

    if kind == "open_url":
        url = validate_url(render_plain_template(template, variables))
        argv = ["xdg-open", url]
        if not dry_run:
            _spawn_detached(argv)
        return {"ok": True, "kind": kind, "target": url, "argv": argv}

    if kind == "obsidian_note":
        uri = build_obsidian_uri(event, action, variables)
        argv = ["xdg-open", uri]
        if not dry_run:
            _spawn_detached(argv)
        return {"ok": True, "kind": kind, "target": uri, "argv": argv}

    if kind == "command":
        if not template.strip():
            raise ValueError("Empty command template")
        rendered = render_shell_safe_template(template, variables)
        env = dict(os.environ)
        for k, v in variables.items():
            env[f"MNE_{k.upper()}"] = v
        argv = ["sh", "-c", rendered]
        if not dry_run:
            _spawn_detached(argv, env=env)
        return {"ok": True, "kind": kind, "command": rendered, "argv": argv}

    if kind == "copy_text":
        text = render_plain_template(template, variables)
        if not text:
            raise ValueError("Nothing to copy")
        if not dry_run:
            if shutil.which("wl-copy"):
                subprocess.run(["wl-copy"], input=text.encode("utf-8"), check=True, timeout=5)
            elif shutil.which("xclip"):
                subprocess.run(["xclip", "-selection", "clipboard"], input=text.encode("utf-8"), check=True, timeout=5)
            else:
                raise RuntimeError("Neither wl-copy nor xclip is installed")
        return {"ok": True, "kind": kind, "copiedLength": len(text)}

    if kind == "notify":
        title = str(action.get("label") or variables["title"] or "My Next Event")[:120]
        body = render_plain_template(template or "{title} ({time})", variables)[:300]
        tool = shutil.which("omarchy-notification-send") or shutil.which("notify-send")
        if not tool:
            raise RuntimeError("No notification tool available")
        argv = [tool, title, body]
        if not dry_run:
            _spawn_detached(argv)
        return {"ok": True, "kind": kind, "argv": argv}

    raise ValueError(f"Unsupported action kind: {kind}")
