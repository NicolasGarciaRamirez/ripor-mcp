#!/usr/bin/env python3
"""Recolecta actividad de opencode, commits y PRs para el autoreporte RIPOR.

Solo lee: la base de opencode se abre en modo read-only. No crea tasks ni
registra reportes.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

HOME = Path.home()
REPO_ROOT = Path(__file__).resolve().parent.parent
OPENCODE_DB = HOME / ".local/share/opencode/opencode.db"
DEFAULT_CONFIG_ENV = HOME / ".config/ripor-autoreporte/autoreporte.env"
LOCAL_ENV = REPO_ROOT / ".env"
DEFAULT_PROJECTS_ROOT = HOME / "www/fiduprevisora"
ROOT = DEFAULT_PROJECTS_ROOT
STATE_DIR = Path(os.environ.get("AUTOREPORTE_STATE") or HOME / ".local/state/ripor-autoreporte")
EXCLUDE_DIRS = {ROOT / "ripor", REPO_ROOT}
AUTHOR_EMAIL = ""
AUTHOR_NAME = ""
CONFIG_ENV_KEYS = (
    "AUTHOR_EMAIL",
    "AUTHOR_NAME",
    "PROJECTS_ROOT",
    "OPENCODE_DB",
    "AUTOREPORTE_STATE",
    "AUTOREPORTE_TIMEZONE",
    "RIPOR_PROJECT_ID",
    "RIPOR_TASK_ID",
    "RIPOR_TRANSPORT",
    "AZURE_DEVOPS_PAT",
    "AZURE_ORG",
    "AZURE_PROJECT",
    "AZURE_ASSIGNEE",
)

INTERESTING = re.compile(
    r"(?i)\b("
    r"git\s+(commit|push|merge|rebase|cherry-pick|tag|reset|checkout|switch)|"
    r"gh\s+pr|az\s+repos\s+pr|"
    r"php\s+artisan\s+(test|migrate|seed|queue|schedule)|"
    r"phpunit|pest|npm\s+(test|run)|composer\s+(test|install|update)|"
    r"docker|deploy|kubectl|terraform|ansible|make"
    r")\b"
)
TRIVIAL = re.compile(
    r"(?i)^\s*(git\s+(status|diff|log|branch|show|fetch|remote)|"
    r"ls|cat|grep|rg|find|sed|awk|head|tail|pwd|cd|echo)\b"
)
PR_URL_RE = re.compile(r"https://dev\.azure\.com/[^\s)\"']+/pullrequest/\d+")
REDACTIONS = [
    (re.compile(r"(?i)(token|pat|password|secret|authorization|bearer|api[_-]?key)\s*[:=]\s*[^\s,;]+"), r"\1=[REDACTED]"),
    (re.compile(r"(?i)https://[^@\s]+@dev\.azure\.com"), "https://[REDACTED]@dev.azure.com"),
    (re.compile(r"sk-[A-Za-z0-9_-]{10,}"), "[REDACTED]"),
    (re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"), "[REDACTED]"),
]


def load_env(path: Path) -> dict[str, str]:
    data: dict[str, str] = {}
    if not path.exists():
        return data
    for raw in path.read_text(errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:]
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        data[key] = value
    return data


def config_path() -> Path:
    override = os.environ.get("AUTOREPORTE_ENV")
    if override:
        return Path(override)
    local = REPO_ROOT / "autoreporte.env"
    if local.exists():
        return local
    return DEFAULT_CONFIG_ENV


def load_config() -> dict[str, str]:
    cfg = load_env(LOCAL_ENV)
    for key, value in load_env(config_path()).items():
        if value != "":
            cfg[key] = value
    for key in CONFIG_ENV_KEYS:
        value = os.environ.get(key)
        if value:
            cfg[key] = value
    return cfg


def git_config_value(key: str) -> str:
    try:
        process = subprocess.run(
            ["git", "config", "--global", key],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        return process.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def apply_runtime_config(config: dict[str, str]) -> None:
    global ROOT, EXCLUDE_DIRS, AUTHOR_EMAIL, AUTHOR_NAME, OPENCODE_DB, STATE_DIR
    projects_root = config.get("PROJECTS_ROOT") or str(DEFAULT_PROJECTS_ROOT)
    ROOT = Path(projects_root).expanduser()
    EXCLUDE_DIRS = {ROOT / "ripor", REPO_ROOT}
    AUTHOR_EMAIL = (
        config.get("AUTHOR_EMAIL")
        or git_config_value("user.email")
        or config.get("AZURE_ASSIGNEE", "")
    )
    AUTHOR_NAME = config.get("AUTHOR_NAME") or git_config_value("user.name")
    OPENCODE_DB = Path(
        config.get("OPENCODE_DB")
        or str(HOME / ".local/share/opencode/opencode.db")
    ).expanduser()
    state = config.get("AUTOREPORTE_STATE")
    if state:
        STATE_DIR = Path(state).expanduser()


def redact(text: object) -> str:
    value = "" if text is None else str(text)
    for pattern, replacement in REDACTIONS:
        value = pattern.sub(replacement, value)
    return value


def clip(text: object, limit: int) -> str:
    value = " ".join(str(text).split())
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 1)] + "…"


def day_bounds(date_str: str, tz_name: str) -> tuple[dt.datetime, dt.datetime, int, int]:
    tz = ZoneInfo(tz_name)
    day = dt.datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=tz)
    start = day
    end = day + dt.timedelta(days=1)
    return start, end, int(start.timestamp() * 1000), int(end.timestamp() * 1000)


def is_in_scope(directory: str) -> bool:
    try:
        path = Path(directory).resolve()
    except OSError:
        return False
    if path != ROOT and ROOT not in path.parents:
        return False
    for excluded in EXCLUDE_DIRS:
        if path == excluded or excluded in path.parents:
            return False
    return True


def relative_file(directory: str, file_path: object) -> str:
    try:
        path = Path(str(file_path)).resolve()
        base = Path(directory).resolve()
        if base in path.parents:
            return str(path.relative_to(base))
    except OSError:
        pass
    return Path(str(file_path)).name


def interesting_command(command: str) -> bool:
    if not command:
        return False
    command = command.strip()
    if re.match(r"(?i)^\s*docker\s+(ps|images|version|info)\b", command):
        return False
    if (
        re.match(r"(?i)^\s*docker\s+exec\b", command)
        and re.search(r"(?i)\b(cat|grep|ls|find|head|tail|sed|awk)\b", command)
        and not re.search(r"(?i)\b(php artisan|phpunit|phpstan|pint|composer)\b", command)
    ):
        return False
    if TRIVIAL.match(command) and not re.search(
        r"(?i)\b(commit|push|merge|rebase|cherry-pick)\b", command
    ):
        return False
    return bool(INTERESTING.search(command))


def collect_sessions(
    start_ms: int, end_ms: int, tz_name: str
) -> list[dict[str, object]]:
    if not OPENCODE_DB.exists():
        return []
    connection = sqlite3.connect(
        f"file:{OPENCODE_DB}?mode=ro", uri=True, timeout=15
    )
    connection.row_factory = sqlite3.Row
    tz = ZoneInfo(tz_name)
    sessions: list[dict[str, object]] = []
    query = """
        SELECT s.id, s.directory, s.title,
               MIN(p.time_created) AS first_ms,
               MAX(p.time_created) AS last_ms
        FROM part p
        JOIN session s ON s.id = p.session_id
        WHERE p.time_created >= ? AND p.time_created < ?
        GROUP BY s.id
        ORDER BY last_ms
    """
    for row in connection.execute(query, (start_ms, end_ms)):
        directory = row["directory"] or ""
        if not is_in_scope(directory):
            continue
        session_id = row["id"]
        roles: dict[str, str | None] = {}
        for message in connection.execute(
            "SELECT id, data FROM message WHERE session_id = ? AND time_created >= ? AND time_created < ?",
            (session_id, start_ms, end_ms),
        ):
            try:
                payload = json.loads(message["data"])
            except (TypeError, ValueError):
                continue
            roles[message["id"]] = payload.get("role")

        user_texts: list[str] = []
        assistant_texts: list[str] = []
        tools: list[dict[str, object]] = []
        files: list[str] = []
        pr_urls: list[str] = []

        for part in connection.execute(
            "SELECT message_id, time_created, data FROM part WHERE session_id = ? AND time_created >= ? AND time_created < ? ORDER BY time_created",
            (session_id, start_ms, end_ms),
        ):
            try:
                payload = json.loads(part["data"])
            except (TypeError, ValueError):
                continue
            role = roles.get(part["message_id"])
            part_type = payload.get("type")
            if part_type == "text":
                if payload.get("synthetic"):
                    continue
                text = redact(payload.get("text", ""))
                if role == "user":
                    user_texts.append(clip(text, 450))
                elif role == "assistant":
                    assistant_texts.append(clip(text, 650))
                continue
            if part_type != "tool":
                continue
            tool = payload.get("tool")
            state = payload.get("state") or {}
            inputs = state.get("input") or {}
            status = state.get("status")
            if tool == "bash":
                command = inputs.get("command", "")
                if interesting_command(command):
                    output = ""
                    if re.search(r"(?i)git\s+(commit|push)|gh\s+pr|az\s+repos\s+pr", command):
                        output = clip(redact(state.get("output", "")), 600)
                    tools.append(
                        {
                            "tool": "bash",
                            "command": clip(redact(command), 800),
                            "status": status,
                            "output": output,
                        }
                    )
            elif tool in {"edit", "write"}:
                file_path = inputs.get("filePath") or inputs.get("path")
                if file_path:
                    files.append(relative_file(directory, file_path))
            elif tool == "task":
                description = inputs.get("description") or inputs.get("prompt") or ""
                if description:
                    tools.append(
                        {
                            "tool": "task",
                            "description": clip(redact(description), 350),
                        }
                    )
            for match in PR_URL_RE.findall(json.dumps(payload, ensure_ascii=False)):
                pr_urls.append(match)

        user_texts = unique(user_texts)[:3]
        assistant_texts = unique(assistant_texts)[-2:]
        files = unique(files)[:8]
        pr_urls = unique(pr_urls)[:10]
        tools = dedupe_tools(tools)[:10]

        if not (user_texts or assistant_texts or tools or files or pr_urls):
            continue

        first = dt.datetime.fromtimestamp(row["first_ms"] / 1000, tz)
        last = dt.datetime.fromtimestamp(row["last_ms"] / 1000, tz)
        sessions.append(
            {
                "id": session_id,
                "directory": directory,
                "repo": Path(directory).name,
                "title": redact(row["title"] or ""),
                "first": first.strftime("%H:%M"),
                "last": last.strftime("%H:%M"),
                "user_texts": user_texts,
                "assistant_texts": assistant_texts,
                "files": files,
                "tools": tools,
                "pr_urls": pr_urls,
            }
        )
    connection.close()
    return sessions


def unique(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result


def dedupe_tools(tools: list[dict[str, object]]) -> list[dict[str, object]]:
    seen: set[str] = set()
    result: list[dict[str, object]] = []
    for tool in tools:
        if tool.get("tool") == "bash":
            command = str(tool.get("command", ""))
            command = re.sub(r"\s*2>&1\s*\|\s*(tail|head)\s+-?\d+\s*$", "", command)
            command = re.sub(r"\s*\|\s*(tail|head)\s+-?\d+\s*$", "", command)
            tool["command"] = command.strip()
        key = json.dumps(tool, sort_keys=True, ensure_ascii=False)
        if key in seen:
            continue
        seen.add(key)
        result.append(tool)
    return result


def collect_commits(start: dt.datetime, end: dt.datetime) -> list[dict[str, str]]:
    commits: list[dict[str, str]] = []
    seen: set[str] = set()
    if not ROOT.exists():
        return commits
    for directory in sorted(ROOT.iterdir()):
        if not (directory / ".git").exists():
            continue
        try:
            process = subprocess.run(
                [
                    "git",
                    "-C",
                    str(directory),
                    "log",
                    "--all",
                    "--since",
                    start.isoformat(),
                    "--until",
                    end.isoformat(),
                    "--pretty=format:%H%x1f%ad%x1f%an%x1f%ae%x1f%s",
                    "--date=iso-strict",
                ],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        for line in process.stdout.splitlines():
            fields = line.split("\x1f")
            if len(fields) != 5:
                continue
            commit_hash, author_date, author_name, author_email, subject = fields
            email_match = bool(AUTHOR_EMAIL) and AUTHOR_EMAIL.lower() in author_email.lower()
            name_match = bool(AUTHOR_NAME) and AUTHOR_NAME.lower() in author_name.lower()
            if not (email_match or name_match):
                continue
            if commit_hash in seen:
                continue
            seen.add(commit_hash)
            commits.append(
                {
                    "repo": directory.name,
                    "hash": commit_hash[:10],
                    "date": author_date,
                    "author": author_name,
                    "subject": clip(redact(subject), 240),
                }
            )
    commits.sort(key=lambda item: item["date"], reverse=True)
    return commits[:120]


def azure_get(url: str, token: str) -> dict[str, object]:
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": "Basic " + base64.b64encode(f":{token}".encode()).decode(),
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.loads(response.read().decode("utf-8"))


def collect_prs(
    config: dict[str, str],
    start: dt.datetime,
    end: dt.datetime,
    warnings: list[str],
) -> list[dict[str, object]]:
    token = config.get("AZURE_DEVOPS_PAT") or config.get("AZURE_DEVOPS_CODE_PAT")
    if not token:
        warnings.append("Sin PAT de Azure DevOps: no se consultaron PRs.")
        return []
    org = config.get("AZURE_ORG", "Linktic")
    project = config.get("AZURE_PROJECT", "384 - CORE FIDUPREVISORA")
    encoded_project = urllib.parse.quote(project, safe="")
    try:
        connection = azure_get(
            f"https://dev.azure.com/{org}/_apis/connectionData?api-version=7.0-preview",
            token,
        )
        user_id = (connection.get("authenticatedUser") or {}).get("id")
    except urllib.error.HTTPError as error:
        warnings.append(f"No se pudo autenticar contra Azure DevOps (HTTP {error.code}).")
        return []
    except Exception as error:  # noqa: BLE001
        warnings.append(f"No se pudo autenticar contra Azure DevOps: {error}")
        return []
    if not user_id:
        warnings.append("Azure DevOps no devolvió el usuario autenticado.")
        return []
    query = (
        f"https://dev.azure.com/{org}/{encoded_project}/_apis/git/pullrequests?"
        "searchCriteria.status=all"
        f"&searchCriteria.creatorId={urllib.parse.quote(str(user_id))}"
        f"&searchCriteria.minTime={urllib.parse.quote(start.isoformat())}"
        f"&searchCriteria.maxTime={urllib.parse.quote(end.isoformat())}"
        "&$top=50&api-version=7.0"
    )
    try:
        payload = azure_get(query, token)
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            warnings.append(
                "El PAT no tiene permiso Code (Read): no se pudieron leer los PRs."
            )
        else:
            warnings.append(f"Error consultando PRs: HTTP {error.code}.")
        return []
    except Exception as error:  # noqa: BLE001
        warnings.append(f"Error consultando PRs: {error}")
        return []
    result: list[dict[str, object]] = []
    for pr in payload.get("value", []):
        repository = (pr.get("repository") or {}).get("name", "")
        pr_id = pr.get("pullRequestId")
        result.append(
            {
                "id": pr_id,
                "repo": repository,
                "title": clip(redact(pr.get("title", "")), 320),
                "status": pr.get("status"),
                "created": pr.get("creationDate"),
                "source": str(pr.get("sourceRefName", "")).replace("refs/heads/", ""),
                "target": str(pr.get("targetRefName", "")).replace("refs/heads/", ""),
                "url": (
                    f"https://dev.azure.com/{org}/{encoded_project}/_git/"
                    f"{urllib.parse.quote(repository)}/pullrequest/{pr_id}"
                ),
            }
        )
    result.sort(key=lambda item: str(item.get("created") or ""), reverse=True)
    return result


def build_markdown(
    date_str: str,
    generated_at: str,
    sessions: list[dict[str, object]],
    commits: list[dict[str, str]],
    prs: list[dict[str, object]],
    warnings: list[str],
) -> str:
    lines: list[str] = [f"# Actividad {date_str}", "", f"Generado: {generated_at}", ""]
    if not sessions and not commits and not prs:
        lines.extend(["Sin actividad detectada.", ""])
    if sessions:
        lines.extend(["## Resumen de sesiones", ""])
        for session in sessions:
            lines.append(f"- {session['repo']}: {session['title']}")
        lines.append("")
        lines.extend(["## Sesiones de opencode", ""])
        for session in sessions:
            lines.append(f"### {session['repo']} — {session['title']}")
            lines.append(f"Horario: {session['first']} a {session['last']}")
            for text in session["user_texts"]:
                lines.append(f"- Usuario: {text}")
            for text in session["assistant_texts"]:
                lines.append(f"- Asistente: {text}")
            for tool in session["tools"]:
                if tool.get("tool") == "bash":
                    lines.append(
                        f"- Bash ({tool.get('status', '')}): {tool.get('command', '')}"
                    )
                    if tool.get("output"):
                        lines.append(f"  Salida: {tool['output']}")
                elif tool.get("tool") == "task":
                    lines.append(f"- Subtarea: {tool.get('description', '')}")
            if session["files"]:
                lines.append("- Archivos: " + ", ".join(session["files"]))
            if session["pr_urls"]:
                lines.append("- PRs en sesión: " + ", ".join(session["pr_urls"]))
            lines.append("")
    if commits:
        lines.extend(["## Commits del día", ""])
        for commit in commits:
            lines.append(
                f"- {commit['repo']} | {commit['hash']} | {commit['subject']}"
            )
        lines.append("")
    if prs:
        lines.extend(["## PRs creados por ti", ""])
        for pr in prs:
            lines.append(
                f"- {pr['repo']} | #{pr['id']} | {pr['title']} | {pr['status']} | "
                f"{pr['source']} -> {pr['target']} | {pr['url']}"
            )
        lines.append("")
    if warnings:
        lines.extend(["## Advertencias", ""])
        lines.extend([f"- {warning}" for warning in warnings])
        lines.append("")
    markdown = "\n".join(lines)
    if len(markdown) > 30000:
        markdown = markdown[:29800] + "\n\n[Digest truncado por tamaño]\n"
    return markdown


def main() -> int:
    config = load_config()
    apply_runtime_config(config)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", default=None, help="Fecha YYYY-MM-DD (local)")
    parser.add_argument(
        "--output-dir",
        default=str(STATE_DIR / "digests"),
        help="Directorio de salida",
    )
    args = parser.parse_args()

    tz_name = config.get("AUTOREPORTE_TIMEZONE", "America/Bogota")
    date_str = args.date or dt.datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d")
    try:
        start, end, start_ms, end_ms = day_bounds(date_str, tz_name)
    except Exception as error:  # noqa: BLE001
        print(f"Fecha inválida: {error}", file=sys.stderr)
        return 2

    warnings: list[str] = []
    sessions = collect_sessions(start_ms, end_ms, tz_name)
    commits = collect_commits(start, end)
    prs = collect_prs(config, start, end, warnings)
    generated_at = dt.datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d %H:%M:%S %Z")
    markdown = build_markdown(date_str, generated_at, sessions, commits, prs, warnings)
    canonical = "\n".join(
        line for line in markdown.splitlines() if not line.startswith("Generado:")
    )
    digest_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    markdown_path = output_dir / f"{date_str}.md"
    json_path = output_dir / f"{date_str}.json"
    markdown_path.write_text(markdown, encoding="utf-8")
    payload = {
        "date": date_str,
        "generated_at": generated_at,
        "timezone": tz_name,
        "hash": digest_hash,
        "sessions": sessions,
        "commits": commits,
        "prs": prs,
        "warnings": warnings,
        "markdown": str(markdown_path),
    }
    json_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        json.dumps(
            {
                "ok": True,
                "date": date_str,
                "markdown": str(markdown_path),
                "json": str(json_path),
                "hash": digest_hash,
                "sessions": len(sessions),
                "commits": len(commits),
                "prs": len(prs),
                "warnings": warnings,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
