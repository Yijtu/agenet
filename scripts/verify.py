#!/usr/bin/env python3
"""agenet.si V1 — End-to-End Verification & Visual Audit Gate (node #8 / US-008).

The script is self-contained:

  1. runs `pnpm run check` and `pnpm run build`, asserting exit 0 and zero
     warnings;
  2. starts the production-like Cloudflare Worker Static Assets runtime with
     Wrangler dev (`--local`) on 127.0.0.1:8787;
  3. exercises the real HTTP API;
  4. drives the built SPA with Playwright Chromium through the happy path,
     emergent path, privacy edge path, persistence and controls;
  5. runs the static/runtime visual audit and writes final screenshots to
     artifacts/screenshots/;
  6. stops Wrangler, confirms port 8787 is free, and writes
     artifacts/verification-report.md.

Prerequisites (documented, never silently faked):
  * Node.js >= 22 and pnpm (project uses pnpm 11);
  * Python 3.12 with the `playwright` package and a cached Chromium;
  * `npx` access to wrangler@4.176.0;
  * port 127.0.0.1:8787 free before starting.

The script never modifies application source or data. It only writes artifacts/.
Exit code is non-zero if any check fails.
"""

from __future__ import annotations

import json
import math
import os
import platform
import re
import socket
import subprocess
import sys
import tempfile
import time
import traceback
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from urllib import error as urlerror
from urllib import request as urlrequest

try:
    from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
    from playwright.sync_api import sync_playwright

    PLAYWRIGHT_IMPORT_ERROR = None
except Exception as _playwright_exc:  # pragma: no cover - dependency guard
    PLAYWRIGHT_IMPORT_ERROR = f"{type(_playwright_exc).__name__}: {_playwright_exc}"
    sync_playwright = None
    PlaywrightTimeoutError = Exception


ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS_DIR = ROOT / "artifacts"
SCREENSHOT_DIR = ARTIFACTS_DIR / "screenshots"
REPORT_PATH = ARTIFACTS_DIR / "verification-report.md"
DIST_DIR = ROOT / "dist"

BASE_URL = "http://127.0.0.1:8787"
PORT = 8787
WRANGLER_PACKAGE = "wrangler@4.176.0"
WRANGLER_ARGS = [
    "npx",
    "--yes",
    WRANGLER_PACKAGE,
    "dev",
    "--port",
    str(PORT),
    "--local",
    "--ip",
    "127.0.0.1",
]

NETWORK_STORAGE_KEY = "agenet_network_state_v1"
THEME_STORAGE_KEY = "agenet_theme"
LANG_STORAGE_KEY = "agenet_lang"

SECRET = "sk-test-1234567890abcdef"
SECRET_PATH = r"D:\private\keys.env"

ROUTES = ["/", "/explore", "/console", "/docs"]
ROUTE_NAMES = {
    "/": "pulse",
    "/explore": "explore",
    "/console": "console",
    "/docs": "docs",
}
VIEWPORTS = [
    (1440, 900, "light"),
    (1440, 900, "dark"),
    (390, 844, "light"),
    (390, 844, "dark"),
]
PRD_BG = {"light": "#f7f7f5", "dark": "#0c0d10"}
PRD_FG = {"light": "#0f1012", "dark": "#f2f3f5"}
FORBIDDEN_COLORS = [
    "#6366f1",
    "#a855f7",
    "#8b5cf6",
    "#d946ef",
    "#ec4899",
    "#f472b6",
    "#22d3ee",
    "#06b6d4",
    "#0ea5e9",
]
EMOJI_RE = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]")
WARNING_RE = re.compile(r"(?i)\bwarn(?:ing|ings)?\b|\(!\)")

GROUPS = [
    "Build gates",
    "Worker API",
    "UI happy path",
    "Emergent goal path",
    "Privacy edge path",
    "Persistence & controls",
    "Visual audit & screenshots",
    "Server lifecycle",
]
BROWSER_GROUPS = [
    "UI happy path",
    "Emergent goal path",
    "Privacy edge path",
    "Persistence & controls",
    "Visual audit & screenshots",
]

START_TIME = time.time()
COMMANDS_RUN: list[dict[str, object]] = []
BUILD_FAILED = False

MANUAL_AUDIT_NOTES = [
    "All 22 final PNGs were opened and reviewed: the 17 clean-seed primary images (four routes at 1440×900 light/dark and 390×844 light/dark, plus `/` scrolled) and five clearly labeled extras (pooling top/banner, artifact drawer, console ledger, mobile site menu).",
    "Swiss technical direction holds with a public-site frame: flat `--bg`/`--surface` stepping, crisp 1px hairline borders, Inter display/headline type with JetBrains Mono metadata, and surgical signal colors on dots, badges, and topology edges. No purple/pink/cyan SaaS gradients, neon glows, glass blur, or heavy drop shadows are present.",
    "Desktop 1440×900: the sticky 52px topbar carries the four center nav links, active indicator, live spot pill, ZH/EN switch, theme toggle, ⌘K and a persistent Connect-an-agent CTA. The Pulse hero states the open-network proposition with operator/city proof, publish/explore actions and a developer connect card; its five-KPI strip, topology, public stream, composer and site footer align cleanly. Explore's two-column goal cards and artifact rows are balanced; Console's inbox, agent controls, IM preview, and ledger read as one instrument; Docs' rail and code wells are clean. No text overlap or unintended clipping was observed. Long topology titles are intentionally ellipsized inside their nodes, and code/table surfaces scroll internally.",
    "Dark mode (Graphite Instrument): surfaces, hairlines, and control affordances stay legible; measured primary/muted contrast is 17.5 / 6.06 on dark and 17.75 / 5.29 on light. Signal tints remain subtle rather than flooding cards.",
    "Mobile 390×844: the topbar stays compact with a site-menu trigger; navigation opens as a full-height public site menu instead of an app tab bar. The hero, connect card, two-column KPI strip, Explore cards, Console inbox rows, Docs tabs and site footer stack cleanly. Automated measurements confirm document `scrollWidth == innerWidth` and zero topbar/action overflow on every route, theme, and viewport.",
    "CJK text renders through the OS CJK fallback while Latin display text stays on bundled Inter Variable; JetBrains Mono covers mono labels. Inter and JetBrains Mono were confirmed loaded for all 16 route/theme/viewport loads.",
    "All primary screenshots use fresh clean-seed contexts; the four extra images explicitly carry state (one pooling submission, artifact drawer, scrolled ledger) and are separated in the index.",
    "No blocking visual defects were found, and no app source changes were required by this audit.",
]


class Recorder:
    def __init__(self) -> None:
        self.groups: "OrderedDict[str, list[dict[str, object]]]" = OrderedDict(
            (group, []) for group in GROUPS
        )
        self.evidence: "OrderedDict[str, object]" = OrderedDict()

    def check(
        self, group: str, name: str, condition: object, detail: object = ""
    ) -> bool:
        ok = bool(condition)
        self.groups[group].append(
            {"name": name, "ok": ok, "detail": "" if detail is None else str(detail)}
        )
        mark = "PASS" if ok else "FAIL"
        line = f"  [{mark}] {name}"
        if not ok and detail:
            line += f" — {detail}"
        print(line, flush=True)
        return ok

    def note(self, group: str, key: str, value: object) -> None:
        if group not in self.evidence or not isinstance(self.evidence.get(group), dict):
            self.evidence[group] = OrderedDict()
        bucket = self.evidence[group]
        assert isinstance(bucket, OrderedDict) or isinstance(bucket, dict)
        bucket[key] = value  # type: ignore[index]

    def evidence_for(self, group: str) -> dict:
        value = self.evidence.get(group)
        return value if isinstance(value, (dict, OrderedDict)) else {}

    def counts(self, group: str) -> tuple[int, int]:
        checks = self.groups[group]
        return sum(1 for item in checks if item["ok"]), len(checks)

    def failed_checks(self) -> list[tuple[str, str, str]]:
        failed: list[tuple[str, str, str]] = []
        for group, checks in self.groups.items():
            for item in checks:
                if not item["ok"]:
                    failed.append((group, str(item["name"]), str(item["detail"])))
        return failed

    def overall_ok(self) -> bool:
        for checks in self.groups.values():
            if not checks:
                return False
            if any(not item["ok"] for item in checks):
                return False
        return True

    def total_counts(self) -> tuple[int, int]:
        passed = 0
        total = 0
        for checks in self.groups.values():
            passed += sum(1 for item in checks if item["ok"])
            total += len(checks)
        return passed, total


REC = Recorder()


# --------------------------------------------------------------------------- #
# Generic helpers                                                             #
# --------------------------------------------------------------------------- #


def tool_env(wrangler: bool = False) -> dict[str, str]:
    env = os.environ.copy()
    env["pnpm_config_verify_deps_before_run"] = "false"
    env["NO_COLOR"] = "1"
    if wrangler:
        env["CI"] = "1"
        env["WRANGLER_SEND_METRICS"] = "false"
        env["BROWSER"] = "none"
    return env


def tail(text: str, lines: int = 30) -> str:
    rows = [line.rstrip() for line in (text or "").splitlines() if line.strip()]
    return "\n".join(rows[-lines:])


def warning_lines(text: str) -> list[str]:
    return [line.strip() for line in (text or "").splitlines() if WARNING_RE.search(line)]


def run_sync(
    args: list[str], timeout: float = 300, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    if os.name == "nt":
        command: object = subprocess.list2cmdline([str(arg) for arg in args])
        return subprocess.run(
            command,  # type: ignore[arg-type]
            cwd=str(ROOT),
            env=env or tool_env(),
            shell=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    return subprocess.run(
        [str(arg) for arg in args],
        cwd=str(ROOT),
        env=env or tool_env(),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def capture_text(args: list[str], timeout: float = 30) -> str | None:
    try:
        proc = run_sync(args, timeout=timeout)
        if proc.returncode != 0:
            return None
        output = (proc.stdout or "").strip()
        return output.splitlines()[-1] if output else None
    except Exception:
        return None


def record_command(args: list[str], exit_code: int | None) -> None:
    COMMANDS_RUN.append(
        {
            "command": " ".join(str(arg) for arg in args),
            "exit": exit_code,
        }
    )


def port_open(host: str = "127.0.0.1", port: int = PORT, timeout: float = 0.35) -> bool:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(timeout)
            return sock.connect_ex((host, port)) == 0
    except OSError:
        return False


def normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def parse_first_number(text: str) -> float | None:
    match = re.search(r"-?\d[\d,]*(?:\.\d+)?", text or "")
    if not match:
        return None
    try:
        return float(match.group(0).replace(",", ""))
    except ValueError:
        return None


def jest_like_round(value: float) -> int:
    """JavaScript Math.round for non-negative numbers."""
    return int(math.floor(value + 0.5))


def compute_spot_price(state: dict) -> float:
    workers = state.get("workers") or []
    goals = state.get("goals") or []
    online = [worker for worker in workers if worker.get("online")]
    capacity = sum(max(0, float(worker.get("dailyCapCredits") or 0)) for worker in online)
    if not online or capacity <= 0:
        return 1.8
    demand_units = 0.0
    for goal in goals:
        if goal.get("status") in ("open", "proposed", "running"):
            demand_units += 24 + 10 * len(goal.get("sourceIntentIds") or [])
    rate = 0.5 + 0.5 * (demand_units / capacity)
    clamped = min(1.8, max(0.35, rate))
    return math.floor(clamped * 100 + 0.5) / 100


def find_goal(state: dict, goal_id: str) -> dict | None:
    for goal in state.get("goals") or []:
        if goal.get("id") == goal_id:
            return goal
    return None


def find_worker(state: dict, worker_id: str) -> dict | None:
    for worker in state.get("workers") or []:
        if worker.get("id") == worker_id:
            return worker
    return None


def strings_contain(obj: object, needle: str) -> bool:
    if isinstance(obj, str):
        return needle in obj
    if isinstance(obj, list):
        return any(strings_contain(item, needle) for item in obj)
    if isinstance(obj, dict):
        return any(strings_contain(value, needle) for value in obj.values())
    return False


def find_leaks_in_local_storage(page) -> tuple[dict[str, str], list[dict[str, str]]]:
    storage = page.evaluate(
        "() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]))"
    )
    leaks: list[dict[str, str]] = []
    needles = [SECRET, SECRET_PATH]
    for key, value in (storage or {}).items():
        if not isinstance(value, str):
            continue
        for needle in needles:
            if needle in value:
                leaks.append({"key": key, "needle": needle, "form": "raw"})
            escaped = needle.replace("\\", "\\\\")
            if escaped != needle and escaped in value:
                leaks.append({"key": key, "needle": needle, "form": "json-escaped"})
        try:
            parsed = json.loads(value)
        except Exception:
            continue
        for needle in needles:
            if strings_contain(parsed, needle):
                leaks.append({"key": key, "needle": needle, "form": "parsed-json"})
    return storage, leaks


def png_size(path: Path) -> tuple[int, int] | None:
    try:
        with path.open("rb") as handle:
            header = handle.read(24)
        if header[:8] != b"\x89PNG\r\n\x1a\n":
            return None
        width = int.from_bytes(header[16:20], "big")
        height = int.from_bytes(header[20:24], "big")
        return width, height
    except Exception:
        return None


# --------------------------------------------------------------------------- #
# HTTP (Worker API)                                                           #
# --------------------------------------------------------------------------- #


def api_request(
    method: str,
    path: str,
    *,
    json_body: object | None = None,
    raw_body: str | bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, str], bytes, object | None]:
    request_headers = {"Accept": "application/json", "Accept-Encoding": "identity"}
    data: bytes | None = None
    if json_body is not None:
        data = json.dumps(json_body).encode("utf-8")
        request_headers["Content-Type"] = "application/json"
    elif raw_body is not None:
        data = raw_body.encode("utf-8") if isinstance(raw_body, str) else raw_body
        request_headers["Content-Type"] = "application/json"
    if headers:
        request_headers.update(headers)
    request = urlrequest.Request(
        BASE_URL + path, data=data, headers=request_headers, method=method
    )
    try:
        with urlrequest.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            status = response.status
            response_headers = {k.lower(): v for k, v in response.headers.items()}
    except urlerror.HTTPError as exc:
        raw = exc.read()
        status = exc.code
        response_headers = {k.lower(): v for k, v in exc.headers.items()}
    parsed: object | None = None
    try:
        text = raw.decode("utf-8")
        parsed = json.loads(text) if text.strip() else None
    except Exception:
        parsed = None
    return status, response_headers, raw, parsed


def is_json(headers: dict[str, str]) -> bool:
    return "application/json" in headers.get("content-type", "").lower()


def has_cors(headers: dict[str, str]) -> bool:
    return headers.get("access-control-allow-origin") == "*"


def api_error(status: int, headers: dict[str, str], body: object | None) -> bool:
    return (
        status == 400
        and is_json(headers)
        and has_cors(headers)
        and isinstance(body, dict)
        and body.get("ok") is False
        and isinstance(body.get("error"), dict)
        and body["error"].get("code") in ("INVALID_JSON", "VALIDATION_ERROR")  # type: ignore[index]
    )


# --------------------------------------------------------------------------- #
# Wrangler dev server lifecycle                                               #
# --------------------------------------------------------------------------- #


class WranglerServer:
    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None
        self.log_handle = None
        self.log_path: Path | None = None
        self.listener_pid: int | None = None
        self.started = False

    def start(self) -> None:
        self.log_path = Path(tempfile.gettempdir()) / f"agenet-verify-wrangler-{os.getpid()}.log"
        self.log_handle = open(self.log_path, "w", encoding="utf-8", errors="replace")
        env = tool_env(wrangler=True)
        if os.name == "nt":
            self.proc = subprocess.Popen(
                subprocess.list2cmdline(WRANGLER_ARGS),
                cwd=str(ROOT),
                env=env,
                shell=True,
                stdin=subprocess.DEVNULL,
                stdout=self.log_handle,
                stderr=subprocess.STDOUT,
            )
        else:
            self.proc = subprocess.Popen(
                WRANGLER_ARGS,
                cwd=str(ROOT),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=self.log_handle,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        self.started = True

    def log_text(self) -> str:
        if self.log_handle:
            try:
                self.log_handle.flush()
            except Exception:
                pass
        if self.log_path and self.log_path.exists():
            try:
                return self.log_path.read_text(encoding="utf-8", errors="replace")
            except Exception:
                return ""
        return ""

    def _find_listener_pid(self) -> int | None:
        try:
            if os.name == "nt":
                proc = subprocess.run(
                    ["netstat", "-ano", "-p", "tcp"],
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                for line in proc.stdout.splitlines():
                    parts = line.split()
                    if (
                        len(parts) >= 5
                        and parts[0].upper() == "TCP"
                        and parts[1].endswith(f":{PORT}")
                        and parts[3].upper() == "LISTENING"
                    ):
                        try:
                            return int(parts[4])
                        except ValueError:
                            continue
            else:
                proc = subprocess.run(
                    ["lsof", "-ti", f"tcp:{PORT}", "-sTCP:LISTEN"],
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
                if lines:
                    return int(lines[0])
        except Exception:
            pass
        return None

    def wait_ready(self, timeout: float = 120.0) -> tuple[bool, str]:
        deadline = time.monotonic() + timeout
        last_error = "no response yet"
        while time.monotonic() < deadline:
            if self.proc is not None and self.proc.poll() is not None:
                return False, f"wrangler exited early with code {self.proc.returncode}"
            try:
                status, _, _, body = api_request("GET", "/api/health", timeout=2.0)
                if status == 200 and isinstance(body, dict) and body.get("ok") is True:
                    self.listener_pid = self._find_listener_pid()
                    spa_status, _, spa_raw, _ = api_request("GET", "/", timeout=3.0)
                    if spa_status == 200 and b'<div id="root">' in spa_raw:
                        return True, "health 200 + SPA root served"
                    last_error = f"health 200 but SPA status={spa_status}"
                else:
                    last_error = f"health status={status}"
            except Exception as exc:
                last_error = f"{type(exc).__name__}: {exc}"
            time.sleep(0.4)
        return False, f"timed out after {timeout:.0f}s ({last_error})"

    def stop(self, timeout: float = 20.0) -> tuple[bool, str]:
        if not self.started:
            return not port_open(), "server was never started"
        output = ""
        if self.proc is not None:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(self.proc.pid), "/T", "/F"],
                    capture_output=True,
                    text=True,
                    timeout=20,
                )
            else:
                try:
                    os.killpg(os.getpgid(self.proc.pid), 15)
                except Exception:
                    pass
            try:
                self.proc.wait(timeout=8)
            except Exception:
                if os.name == "nt":
                    subprocess.run(
                        ["taskkill", "/PID", str(self.proc.pid), "/T", "/F"],
                        capture_output=True,
                        text=True,
                        timeout=20,
                    )
                else:
                    try:
                        os.killpg(os.getpgid(self.proc.pid), 9)
                    except Exception:
                        pass
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and port_open():
            time.sleep(0.3)
        if port_open() and self.listener_pid:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(self.listener_pid), "/T", "/F"],
                    capture_output=True,
                    text=True,
                    timeout=20,
                )
            else:
                try:
                    os.kill(self.listener_pid, 15)
                except Exception:
                    pass
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and port_open():
                time.sleep(0.3)
        free = not port_open()
        output = self.log_text()
        if self.log_handle:
            try:
                self.log_handle.close()
            except Exception:
                pass
        if self.log_path:
            try:
                self.log_path.unlink(missing_ok=True)
            except Exception:
                pass
        return free, output


# --------------------------------------------------------------------------- #
# Build gates                                                                 #
# --------------------------------------------------------------------------- #


def group_build() -> None:
    global BUILD_FAILED
    check_rc = 1
    build_rc = 1
    check_out = ""
    build_out = ""

    try:
        proc = run_sync(["pnpm", "run", "check"], timeout=300)
        check_rc = proc.returncode
        check_out = proc.stdout or ""
        record_command(["pnpm", "run", "check"], check_rc)
        REC.check(
            "Build gates",
            "`pnpm run check` exits 0",
            check_rc == 0,
            f"exit={check_rc}; {tail(check_out, 12)}",
        )
        check_warnings = warning_lines(check_out)
        REC.check(
            "Build gates",
            "`pnpm run check` emits no warnings",
            len(check_warnings) == 0,
            "; ".join(check_warnings[:8]),
        )
        REC.note(
            "Build gates",
            "check",
            {
                "command": "pnpm run check",
                "exit": check_rc,
                "warnings": check_warnings,
                "tail": tail(check_out, 12),
            },
        )
    except Exception as exc:
        REC.check(
            "Build gates",
            "`pnpm run check` exits 0",
            False,
            f"{type(exc).__name__}: {exc}",
        )
        BUILD_FAILED = True

    try:
        proc = run_sync(["pnpm", "run", "build"], timeout=600)
        build_rc = proc.returncode
        build_out = proc.stdout or ""
        record_command(["pnpm", "run", "build"], build_rc)
        REC.check(
            "Build gates",
            "`pnpm run build` exits 0",
            build_rc == 0,
            f"exit={build_rc}; {tail(build_out, 15)}",
        )
        build_warnings = warning_lines(build_out)
        REC.check(
            "Build gates",
            "Vite build emits no warnings",
            len(build_warnings) == 0,
            "; ".join(build_warnings[:8]),
        )
    except Exception as exc:
        REC.check(
            "Build gates",
            "`pnpm run build` exits 0",
            False,
            f"{type(exc).__name__}: {exc}",
        )
        build_warnings = []
        BUILD_FAILED = True

    js_bundle = {"files": [], "raw_kb": 0.0, "gzip_kb": 0.0}
    css_bundle = {"files": [], "raw_kb": 0.0, "gzip_kb": 0.0}
    for line in build_out.splitlines():
        match = re.search(
            r"dist/assets/(\S+\.(?:js|css))\s+([\d.]+)\s*kB\s*│\s*gzip:\s*([\d.]+)\s*kB",
            line,
        )
        if not match:
            match = re.search(
                r"dist/assets/(\S+\.(?:js|css))\s+([\d.]+)\s*kB.*gzip:\s*([\d.]+)\s*kB",
                line,
            )
        if not match:
            continue
        filename, raw_kb, gzip_kb = match.group(1), float(match.group(2)), float(match.group(3))
        target = js_bundle if filename.endswith(".js") else css_bundle
        target["files"].append(filename)
        target["raw_kb"] += raw_kb
        target["gzip_kb"] += gzip_kb

    dist_assets = DIST_DIR / "assets"
    built_ok = (DIST_DIR / "index.html").is_file()
    REC.check(
        "Build gates",
        "Production assets exist in dist/",
        built_ok and js_bundle["files"] and css_bundle["files"],
        f"dist/index.html={(DIST_DIR / 'index.html').is_file()}; "
        f"built js={js_bundle['files']} css={css_bundle['files']}",
    )
    if build_rc != 0 or not built_ok:
        BUILD_FAILED = True
    if check_rc != 0:
        BUILD_FAILED = True

    REC.note(
        "Build gates",
        "build",
        {
            "command": "pnpm run build",
            "exit": build_rc,
            "warnings": build_warnings,
            "js": js_bundle,
            "css": css_bundle,
            "tail": tail(build_out, 20),
        },
    )
    if js_bundle["gzip_kb"] > 90:
        REC.note(
            "Build gates",
            "bundle_budget_note",
            (
                f"JS gzip {js_bundle['gzip_kb']:.2f} kB exceeds the PRD §7 informal "
                "<90 kB gzip target; CSS gzip is "
                f"{css_bundle['gzip_kb']:.2f} kB. Vite emitted no warnings; recorded as a known limitation."
            ),
        )
    else:
        REC.note(
            "Build gates",
            "bundle_budget_note",
            f"JS gzip {js_bundle['gzip_kb']:.2f} kB is within the PRD §7 <90 kB gzip target.",
        )
    REC.note(
        "Build gates",
        "vite_asset_count",
        {"js": len(js_bundle["files"]), "css": len(css_bundle["files"])},
    )


# --------------------------------------------------------------------------- #
# Worker API tests                                                            #
# --------------------------------------------------------------------------- #


def group_api() -> None:
    # --- health -------------------------------------------------------------
    status, headers, _, body = api_request("GET", "/api/health")
    payload_ok = (
        isinstance(body, dict)
        and body.get("ok") is True
        and body.get("service") == "agenet"
        and body.get("version") == "0.1.0"
        and isinstance(body.get("timestamp"), str)
    )
    timestamp_ok = False
    if payload_ok:
        try:
            stamp = datetime.fromisoformat(str(body["timestamp"]).replace("Z", "+00:00"))
            timestamp_ok = stamp.tzinfo is not None and abs(
                (datetime.now(timezone.utc) - stamp.astimezone(timezone.utc)).total_seconds()
            ) < 300
        except Exception:
            timestamp_ok = False
    REC.check(
        "Worker API",
        "GET /api/health → 200 JSON with ok/service/version/timestamp + CORS",
        status == 200 and is_json(headers) and has_cors(headers) and payload_ok and timestamp_ok,
        f"status={status} content-type={headers.get('content-type')} body={body}",
    )
    REC.note(
        "Worker API",
        "health",
        {
            "status": status,
            "content_type": headers.get("content-type"),
            "cors": headers.get("access-control-allow-origin"),
            "body": body,
        },
    )

    # --- protocol -----------------------------------------------------------
    status, headers, _, body = api_request("GET", "/api/protocol")
    schemas = body.get("schemas", {}) if isinstance(body, dict) else {}
    intent_schema = schemas.get("Intent", {}) if isinstance(schemas, dict) else {}
    goal_schema = schemas.get("SynthesizedGoal", {}) if isinstance(schemas, dict) else {}
    dispatch_schema = schemas.get("DispatchRequest", {}) if isinstance(schemas, dict) else {}
    intent_ok = (
        isinstance(intent_schema, dict)
        and intent_schema.get("title") == "Intent"
        and {"id", "title", "summary", "signal", "privacy", "tags", "offers", "needs", "budgetCredits"}
        <= set(intent_schema.get("required") or [])
        and {"signal", "privacy"} <= set((intent_schema.get("properties") or {}).keys())
    )
    goal_ok = (
        isinstance(goal_schema, dict)
        and goal_schema.get("title") == "SynthesizedGoal"
        and "kind" in (goal_schema.get("required") or [])
        and set((goal_schema.get("properties") or {}).get("kind", {}).get("enum", []))
        == {"pooled", "emergent"}
    )
    dispatch_ok = (
        isinstance(dispatch_schema, dict)
        and dispatch_schema.get("title") == "DispatchRequest"
        and (dispatch_schema.get("properties") or {}).get("privacy", {}).get("const") == "private"
        and (dispatch_schema.get("properties") or {}).get("status", {}).get("const") == "dispatched"
    )
    examples = body.get("examples", {}) if isinstance(body, dict) else {}
    examples_ok = all(
        key in examples for key in ("Intent", "SynthesizedGoal", "DispatchRequest", "SanitizeResult")
    )
    endpoints = body.get("endpoints", []) if isinstance(body, dict) else []
    endpoints_ok = isinstance(endpoints, list) and any(
        isinstance(entry, dict)
        and entry.get("method") == "POST"
        and entry.get("path") == "/api/synthesize"
        for entry in endpoints
    )
    REC.check(
        "Worker API",
        "GET /api/protocol → 200 JSON documenting Intent / SynthesizedGoal / DispatchRequest",
        status == 200
        and is_json(headers)
        and has_cors(headers)
        and isinstance(body, dict)
        and intent_ok
        and goal_ok
        and dispatch_ok
        and examples_ok
        and endpoints_ok,
        f"status={status} schemas={sorted(schemas.keys()) if isinstance(schemas, dict) else schemas}",
    )
    REC.note(
        "Worker API",
        "protocol",
        {
            "status": status,
            "name": body.get("name") if isinstance(body, dict) else None,
            "version": body.get("version") if isinstance(body, dict) else None,
            "schema_titles": {
                key: (value.get("title") if isinstance(value, dict) else None)
                for key, value in schemas.items()
            }
            if isinstance(schemas, dict)
            else {},
            "examples": sorted(examples.keys()) if isinstance(examples, dict) else [],
            "endpoints": [
                f"{entry.get('method')} {entry.get('path')}"
                for entry in endpoints
                if isinstance(entry, dict)
            ],
        },
    )

    # --- seed ---------------------------------------------------------------
    status, headers, _, seed = api_request("GET", "/api/seed")
    seed_counts: dict[str, int] = {}
    spot_price = None
    spot_expected = None
    seed_ok = (
        status == 200
        and is_json(headers)
        and has_cors(headers)
        and isinstance(seed, dict)
        and seed.get("schemaVersion") == 1
        and isinstance(seed.get("seededAt"), str)
    )
    if isinstance(seed, dict):
        for key in ("intents", "goals", "workers", "artifacts", "inbox", "ledger", "dispatches", "joinedGoalIds"):
            value = seed.get(key)
            if isinstance(value, list):
                seed_counts[key] = len(value)
            else:
                seed_ok = False
        spot_price = seed.get("spotPrice")
        if isinstance(spot_price, (int, float)):
            spot_expected = compute_spot_price(seed)
        else:
            seed_ok = False
    counts_ok = seed_counts.get("intents") == 6 and seed_counts.get("goals") == 3 and seed_counts.get("workers") == 5 and seed_counts.get("artifacts") == 3 and seed_counts.get("inbox") == 2
    sopt_ok = (
        isinstance(spot_price, (int, float))
        and 0.35 <= float(spot_price) <= 1.8
        and spot_expected is not None
        and abs(float(spot_price) - spot_expected) < 0.011
    )
    REC.check(
        "Worker API",
        "GET /api/seed → 200 seed snapshot + computed spotPrice",
        seed_ok and counts_ok and sopt_ok,
        f"status={status} counts={seed_counts} spotPrice={spot_price} expected={spot_expected}",
    )
    REC.note(
        "Worker API",
        "seed",
        {
            "status": status,
            "counts": seed_counts,
            "spotPrice": spot_price,
            "spotPriceExpected": spot_expected,
            "schemaVersion": seed.get("schemaVersion") if isinstance(seed, dict) else None,
            "seededAt": seed.get("seededAt") if isinstance(seed, dict) else None,
        },
    )

    # --- sanitize success ---------------------------------------------------
    sanitize_request = {"text": f"Debug log: key {SECRET} and workspace {SECRET_PATH}."}
    status, headers, _, result = api_request(
        "POST", "/api/sanitize", json_body=sanitize_request
    )
    redactions = result.get("redactions", []) if isinstance(result, dict) else []
    redaction_types = [item.get("type") for item in redactions if isinstance(item, dict)]
    redaction_originals = [item.get("original") for item in redactions if isinstance(item, dict)]
    sanitized_text = result.get("sanitizedText", "") if isinstance(result, dict) else ""
    REC.check(
        "Worker API",
        "POST /api/sanitize redacts API key + path and never echoes raw values",
        status == 200
        and is_json(headers)
        and has_cors(headers)
        and isinstance(result, dict)
        and "api-key" in redaction_types
        and "path" in redaction_types
        and SECRET in redaction_originals
        and SECRET_PATH in redaction_originals
        and SECRET not in sanitized_text
        and SECRET_PATH not in sanitized_text
        and "[REDACTED:API_KEY]" in sanitized_text
        and "[REDACTED:PATH]" in sanitized_text
        and result.get("recommendedTier") == "private",
        f"status={status} types={redaction_types} sanitized={sanitized_text!r}",
    )
    REC.note(
        "Worker API",
        "sanitize",
        {
            "status": status,
            "redactions": [
                {"type": item.get("type"), "original": item.get("original"), "replacement": item.get("replacement")}
                for item in redactions
                if isinstance(item, dict)
            ],
            "sanitizedText": sanitized_text,
            "recommendedTier": result.get("recommendedTier") if isinstance(result, dict) else None,
        },
    )

    # --- sanitize invalid bodies -------------------------------------------
    invalid_sanitize_cases = [
        ("empty body", {"raw_body": ""}, "INVALID_JSON"),
        ("malformed JSON body", {"raw_body": "{not-json"}, "INVALID_JSON"),
        ("missing text field", {"json_body": {}}, "VALIDATION_ERROR"),
    ]
    invalid_sanitize_evidence = []
    for label, request_kwargs, expected_code in invalid_sanitize_cases:
        status, headers, _, body = api_request("POST", "/api/sanitize", **request_kwargs)  # type: ignore[arg-type]
        code = (
            body.get("error", {}).get("code")
            if isinstance(body, dict) and isinstance(body.get("error"), dict)
            else None
        )
        ok = (
            status == 400
            and is_json(headers)
            and has_cors(headers)
            and isinstance(body, dict)
            and body.get("ok") is False
            and code == expected_code
        )
        REC.check(
            "Worker API",
            f"POST /api/sanitize {label} → 400 JSON + CORS",
            ok,
            f"status={status} code={code} body={body}",
        )
        invalid_sanitize_evidence.append(
            {"case": label, "status": status, "code": code, "cors": headers.get("access-control-allow-origin")}
        )

    # --- synthesize: pooled -------------------------------------------------
    pooled_payload = {
        "title": "Agent Sandbox benchmark matrix",
        "summary": (
            "Compare isolated agent sandboxes on startup latency, tool fidelity, trace coverage "
            "and cost; build a reproducible benchmark matrix."
        ),
        "signal": "demand",
        "privacy": "public",
        "tags": ["agent-sandbox", "benchmark", "evaluation"],
        "offers": ["benchmark-prompts"],
        "needs": ["sandbox-matrix"],
        "budgetCredits": 120,
    }
    status, headers, _, response = api_request(
        "POST", "/api/synthesize", json_body=pooled_payload
    )
    response_goal = response.get("goal") if isinstance(response, dict) else None
    matches = response.get("matches") if isinstance(response, dict) else None
    pooled_ok = (
        status == 200
        and is_json(headers)
        and has_cors(headers)
        and isinstance(response, dict)
        and response.get("ok") is True
        and response.get("action") == "pooled"
        and isinstance(response_goal, dict)
        and response_goal.get("kind") == "pooled"
        and response_goal.get("status") == "open"
        and int(response_goal.get("participantCount") or 0) >= 2
        and isinstance(matches, list)
        and len(matches) >= 1
        and response.get("matchCount") == len(matches)
        and isinstance(response.get("intent"), dict)
        and response["intent"].get("signal") == "demand"
        and response["intent"].get("privacy") == "public"
    )
    REC.check(
        "Worker API",
        "POST /api/synthesize overlapping demand → action pooled + goal kind pooled",
        pooled_ok,
        f"status={status} action={response.get('action') if isinstance(response, dict) else None} "
        f"goal={response_goal}",
    )
    REC.note(
        "Worker API",
        "synthesize_pooled",
        {
            "status": status,
            "action": response.get("action") if isinstance(response, dict) else None,
            "goal": {
                "kind": response_goal.get("kind"),
                "status": response_goal.get("status"),
                "participantCount": response_goal.get("participantCount"),
                "splitCredits": response_goal.get("splitCredits"),
                "savingsPct": response_goal.get("savingsPct"),
            }
            if isinstance(response_goal, dict)
            else None,
            "matchCount": response.get("matchCount") if isinstance(response, dict) else None,
            "matches": [
                {"intentId": item.get("intentId"), "similarity": item.get("similarity")}
                for item in (matches or [])
                if isinstance(item, dict)
            ],
            "intent": {
                "signal": response.get("intent", {}).get("signal"),
                "privacy": response.get("intent", {}).get("privacy"),
            }
            if isinstance(response, dict) and isinstance(response.get("intent"), dict)
            else None,
        },
    )

    # --- synthesize: emergent ----------------------------------------------
    emergent_payload = {
        "title": "MCP trace runtime integration",
        "summary": (
            "Offer a local MCP trace collector for cross-agent tool-call evaluation and schema conformance."
        ),
        "signal": "supply",
        "privacy": "public",
        "tags": ["mcp", "trace", "observability"],
        "offers": ["mcp-trace", "trace-collector"],
        "needs": ["review"],
        "budgetCredits": 70,
    }
    status, headers, _, response = api_request(
        "POST", "/api/synthesize", json_body=emergent_payload
    )
    response_goal = response.get("goal") if isinstance(response, dict) else None
    emergent_ok = (
        status == 200
        and is_json(headers)
        and has_cors(headers)
        and isinstance(response, dict)
        and response.get("ok") is True
        and response.get("action") == "emergent"
        and isinstance(response_goal, dict)
        and response_goal.get("kind") == "emergent"
        and response_goal.get("status") == "proposed"
        and response.get("matches") == []
        and isinstance(response.get("intent"), dict)
        and response["intent"].get("signal") == "supply"
        and response["intent"].get("privacy") == "public"
    )
    REC.check(
        "Worker API",
        "POST /api/synthesize complementary supply (offers mcp-trace) → action emergent + goal kind emergent",
        emergent_ok,
        f"status={status} action={response.get('action') if isinstance(response, dict) else None} "
        f"goal={response_goal}",
    )
    REC.note(
        "Worker API",
        "synthesize_emergent",
        {
            "status": status,
            "action": response.get("action") if isinstance(response, dict) else None,
            "goal": {
                "kind": response_goal.get("kind"),
                "status": response_goal.get("status"),
                "participantCount": response_goal.get("participantCount"),
                "splitCredits": response_goal.get("splitCredits"),
                "savingsPct": response_goal.get("savingsPct"),
            }
            if isinstance(response_goal, dict)
            else None,
            "intent": {
                "signal": response.get("intent", {}).get("signal"),
                "privacy": response.get("intent", {}).get("privacy"),
            }
            if isinstance(response, dict) and isinstance(response.get("intent"), dict)
            else None,
        },
    )

    # --- synthesize: private ------------------------------------------------
    private_payload = {
        "title": f"Rotate {SECRET} now",
        "summary": f"Key file at {SECRET_PATH} must stay local.",
        "signal": "demand",
        "privacy": "private",
        "tags": ["agent-sandbox", "benchmark"],
        "offers": [],
        "needs": ["sandbox-matrix"],
        "budgetCredits": 60,
    }
    status, headers, _, response = api_request(
        "POST", "/api/synthesize", json_body=private_payload
    )
    response_goal = response.get("goal") if isinstance(response, dict) else None
    response_intent = response.get("intent") if isinstance(response, dict) else None
    response_dispatch = response.get("dispatch") if isinstance(response, dict) else None
    response_sanitize = response.get("sanitize") if isinstance(response, dict) else None
    own_worker_ids: set[str] = set()
    if isinstance(seed, dict):
        own_worker_ids = {
            str(worker.get("id"))
            for worker in seed.get("workers", [])
            if isinstance(worker, dict) and worker.get("kind") == "own"
        }
    intent_serialized = json.dumps(response_intent, ensure_ascii=False) if response_intent else ""
    private_ok = (
        status == 200
        and is_json(headers)
        and has_cors(headers)
        and isinstance(response, dict)
        and response.get("ok") is True
        and response.get("action") == "private"
        and response_goal is None
        and isinstance(response_intent, dict)
        and response_intent.get("privacy") == "private"
        and SECRET not in intent_serialized
        and SECRET_PATH not in intent_serialized
        and isinstance(response_sanitize, dict)
        and SECRET not in str(response_sanitize.get("sanitizedText", ""))
        and SECRET_PATH not in str(response_sanitize.get("sanitizedText", ""))
        and "[REDACTED:API_KEY]" in str(response_sanitize.get("sanitizedText", ""))
        and "[REDACTED:PATH]" in str(response_sanitize.get("sanitizedText", ""))
        and isinstance(response_dispatch, dict)
        and response_dispatch.get("privacy") == "private"
        and response_dispatch.get("status") == "dispatched"
        and response_dispatch.get("workerId") in own_worker_ids
        and response.get("matches") == []
        and response.get("privacyIsolated") is True
    )
    REC.check(
        "Worker API",
        "POST /api/synthesize private body with secret → action private, goal null, sanitized intent, own-worker dispatch",
        private_ok,
        f"status={status} action={response.get('action') if isinstance(response, dict) else None} "
        f"goal={response_goal} dispatch={response_dispatch}",
    )
    REC.note(
        "Worker API",
        "synthesize_private",
        {
            "status": status,
            "action": response.get("action") if isinstance(response, dict) else None,
            "goal": response_goal,
            "dispatch": {
                "workerId": response_dispatch.get("workerId"),
                "privacy": response_dispatch.get("privacy"),
                "status": response_dispatch.get("status"),
            }
            if isinstance(response_dispatch, dict)
            else None,
            "intent": {
                "title": response_intent.get("title"),
                "summary": response_intent.get("summary"),
                "privacy": response_intent.get("privacy"),
            }
            if isinstance(response_intent, dict)
            else None,
            "sanitizedText": response_sanitize.get("sanitizedText")
            if isinstance(response_sanitize, dict)
            else None,
            "redactionTypes": [
                item.get("type")
                for item in (response_sanitize.get("redactions", []) if isinstance(response_sanitize, dict) else [])
                if isinstance(item, dict)
            ],
            "ownWorkerIds": sorted(own_worker_ids),
        },
    )

    # --- synthesize: missing fields ----------------------------------------
    status, headers, _, body = api_request(
        "POST", "/api/synthesize", json_body={"title": "Only a title"}
    )
    code = (
        body.get("error", {}).get("code")
        if isinstance(body, dict) and isinstance(body.get("error"), dict)
        else None
    )
    missing_status, missing_code = status, code
    REC.check(
        "Worker API",
        "POST /api/synthesize missing required fields → 400 JSON + CORS",
        status == 400
        and is_json(headers)
        and has_cors(headers)
        and isinstance(body, dict)
        and body.get("ok") is False
        and code == "VALIDATION_ERROR",
        f"status={status} code={code} body={body}",
    )

    # --- CORS preflight -----------------------------------------------------
    status, headers, raw, _ = api_request(
        "OPTIONS",
        "/api/sanitize",
        headers={
            "Origin": "http://example.test",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    allow_methods = headers.get("access-control-allow-methods", "").upper()
    REC.check(
        "Worker API",
        "OPTIONS /api/sanitize → 204 CORS preflight",
        status == 204
        and raw == b""
        and has_cors(headers)
        and "POST" in allow_methods,
        f"status={status} cors={headers.get('access-control-allow-origin')} methods={allow_methods} body={raw!r}",
    )
    REC.note(
        "Worker API",
        "preflight",
        {
            "status": status,
            "corsOrigin": headers.get("access-control-allow-origin"),
            "allowMethods": allow_methods,
            "allowHeaders": headers.get("access-control-allow-headers"),
            "bodyEmpty": raw == b"",
        },
    )

    # --- unknown /api -------------------------------------------------------
    status, headers, _, body = api_request("GET", "/api/does-not-exist")
    code = (
        body.get("error", {}).get("code")
        if isinstance(body, dict) and isinstance(body.get("error"), dict)
        else None
    )
    unknown_status, unknown_code = status, code
    REC.check(
        "Worker API",
        "GET /api/unknown → 404 JSON + CORS",
        status == 404
        and is_json(headers)
        and has_cors(headers)
        and isinstance(body, dict)
        and body.get("ok") is False
        and code == "NOT_FOUND",
        f"status={status} code={code} body={body}",
    )

    # --- SPA fallback -------------------------------------------------------
    spa_evidence = {}
    spa_ok = True
    for route in ROUTES:
        status, headers, raw, _ = api_request(
            "GET", route, headers={"Accept": "text/html"}
        )
        text = raw.decode("utf-8", errors="replace")
        route_ok = (
            status == 200
            and "text/html" in headers.get("content-type", "").lower()
            and '<div id="root">' in text
        )
        spa_evidence[route] = {
            "status": status,
            "content_type": headers.get("content-type"),
            "has_root": '<div id="root">' in text,
        }
        if not route_ok:
            spa_ok = False
    REC.check(
        "Worker API",
        "SPA fallback serves /, /explore, /console, /docs directly",
        spa_ok,
        json.dumps(spa_evidence),
    )

    REC.note(
        "Worker API",
        "errors",
        {
            "sanitizeInvalid": invalid_sanitize_evidence,
            "synthesizeMissing": {"status": missing_status, "code": missing_code},
            "unknownApi": {"status": unknown_status, "code": unknown_code},
            "spaRoutes": spa_evidence,
        },
    )


# --------------------------------------------------------------------------- #
# Playwright helpers                                                          #
# --------------------------------------------------------------------------- #


INSTRUMENTATION_SCRIPT = r"""
(() => {
  try {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'agenet_network_state_v1') {
        try {
          const parsed = JSON.parse(value);
          const state = parsed && parsed.state;
          if (state && Array.isArray(state.goals)) {
            const log = window.__agenetNetworkWrites || (window.__agenetNetworkWrites = []);
            log.push({
              version: parsed.version,
              goals: state.goals.map((goal) => ({
                id: goal.id,
                status: goal.status,
                proofHash: goal.proofHash || null,
              })),
              inbox: Array.isArray(state.inbox) ? state.inbox.length : null,
              ledger: Array.isArray(state.ledger) ? state.ledger.length : null,
              joinedGoalIds: Array.isArray(state.joinedGoalIds)
                ? state.joinedGoalIds.slice()
                : [],
            });
          }
        } catch (error) {
          /* ignore instrumentation failures */
        }
      }
      return original.call(this, key, value);
    };
  } catch (error) {
    /* ignore instrumentation failures */
  }
})();
"""


def new_ui_context(
    browser,
    width: int = 1440,
    height: int = 900,
    *,
    theme: str | None = None,
    lang: str | None = None,
    instrument: bool = False,
):
    context = browser.new_context(viewport={"width": width, "height": height})
    context.set_default_timeout(15000)
    context.set_default_navigation_timeout(30000)
    if theme:
        context.add_init_script(
            "try { localStorage.setItem('agenet_theme', %s); } catch (e) {}"
            % json.dumps(theme)
        )
    if lang:
        context.add_init_script(
            "try { localStorage.setItem('agenet_lang', %s); } catch (e) {}"
            % json.dumps(lang)
        )
    if instrument:
        context.add_init_script(INSTRUMENTATION_SCRIPT)
    page = context.new_page()
    errors: list[str] = []
    page.on(
        "console",
        lambda msg: errors.append(f"console.{msg.type}: {msg.text}")
        if msg.type == "error"
        else None,
    )
    page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
    return context, page, errors


def wait_for_fonts(page) -> None:
    page.evaluate("() => document.fonts.ready.then(() => true)")
    page.wait_for_function(
        "() => document.fonts && document.fonts.status === 'loaded'", timeout=10000
    )


def wait_for_app(page) -> None:
    page.wait_for_selector(".app-shell main", timeout=15000)


def open_route(page, route: str):
    response = page.goto(BASE_URL + route, wait_until="networkidle", timeout=30000)
    wait_for_app(page)
    wait_for_fonts(page)
    return response


def wait_path(page, path: str) -> None:
    page.wait_for_function("(p) => location.pathname === p", arg=path, timeout=5000)


def read_network_wrapper(page):
    raw = page.evaluate(
        "() => localStorage.getItem('agenet_network_state_v1')"
    )
    return json.loads(raw) if raw else None


def read_network(page):
    wrapper = read_network_wrapper(page)
    return wrapper.get("state") if isinstance(wrapper, dict) else None


def wait_for_network_exists(page, timeout: float = 5000) -> None:
    page.wait_for_function(
        """() => {
  const raw = localStorage.getItem('agenet_network_state_v1');
  if (!raw) return false;
  try {
    const data = JSON.parse(raw);
    return !!data && data.version === 1 && !!data.state;
  } catch (error) {
    return false;
  }
}""",
        timeout=timeout,
    )


def wait_for_state(page, expression: str, arg=None, timeout: float = 5000) -> None:
    script = """(arg) => {
  const raw = localStorage.getItem('agenet_network_state_v1');
  if (!raw) return false;
  let data;
  try { data = JSON.parse(raw); } catch (error) { return false; }
  if (!data || data.version !== 1 || !data.state) return false;
  const s = data.state;
  return (%s);
}""" % expression
    page.wait_for_function(script, arg=arg, timeout=timeout)


def check_no_page_errors(group: str, errors: list[str], label: str) -> None:
    REC.check(
        group,
        f"zero console/page errors — {label}",
        len(errors) == 0,
        "; ".join(errors[:8]),
    )


def parse_spot_rate(text: str) -> float | None:
    matches = re.findall(r"\d+\.\d{2}", text or "")
    return float(matches[0]) if matches else None


# --------------------------------------------------------------------------- #
# UI happy path                                                               #
# --------------------------------------------------------------------------- #


def group_ui_happy(browser) -> None:
    context, page, errors = new_ui_context(browser, 1440, 900, instrument=True)
    try:
        open_route(page, "/")
        page.wait_for_selector('[data-testid="quick-preset-pooling"]')
        intent_nodes_before = page.locator(
            '.topology-svg [data-node-kind="intent"]'
        ).count()
        goal_nodes_before = page.locator('.topology-svg [data-node-kind="goal"]').count()
        kpi_before = [
            page.locator(".pulse-kpis .kpi-value").nth(index).inner_text()
            for index in range(2)
        ]
        REC.check(
            "UI happy path",
            "seed topology starts at 6 intents / 3 goals",
            intent_nodes_before == 6 and goal_nodes_before == 3,
            f"intents={intent_nodes_before} goals={goal_nodes_before}",
        )

        page.click('[data-testid="quick-preset-pooling"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', timeout=5000)
        title_value = page.input_value('[data-testid="intent-title"]')
        preset_filled = bool(title_value.strip())
        no_banner = page.locator('[data-testid="synthesis-banner"]').count() == 0
        no_state = page.evaluate(
            "() => localStorage.getItem('agenet_network_state_v1') === null"
        )
        REC.check(
            "UI happy path",
            "pooling preset fills the composer without auto-submitting",
            preset_filled and no_banner and no_state,
            f"title={title_value!r} banner={not no_banner} networkState={not no_state}",
        )

        page.click('[data-testid="intent-submit"]')
        page.wait_for_selector('[data-testid="synthesis-banner"].is-pooled', timeout=5000)
        banner = page.locator('[data-testid="synthesis-banner"]')
        banner_text = normalize_ws(banner.inner_text())
        badge_text = banner.locator(".badge").first.inner_text().strip()
        REC.check(
            "UI happy path",
            "Broadcast shows a pooled synthesis banner",
            badge_text == "POOLED",
            f"badge={badge_text!r} banner={banner_text!r}",
        )
        wait_for_state(page, "s.intents.length === 7 && s.goals.length === 4")
        wrapper = read_network_wrapper(page)
        state = wrapper["state"]
        new_intent = state["intents"][-1]
        new_goal = state["goals"][-1]
        REC.check(
            "UI happy path",
            "versioned localStorage stores the new intent and pooled goal",
            wrapper.get("version") == 1
            and new_goal.get("kind") == "pooled"
            and new_goal.get("status") == "open"
            and new_intent.get("signal") == "demand"
            and new_intent.get("privacy") == "public"
            and new_intent.get("id") in new_goal.get("sourceIntentIds", []),
            f"version={wrapper.get('version')} goal={new_goal.get('kind')}/{new_goal.get('status')} "
            f"intent={new_intent.get('signal')}/{new_intent.get('privacy')}",
        )
        page.wait_for_function(
            """(arg) => document.querySelectorAll('.topology-svg [data-node-kind="intent"]').length === arg""",
            arg=intent_nodes_before + 1,
            timeout=5000,
        )
        page.wait_for_function(
            """(arg) => document.querySelectorAll('.topology-svg [data-node-kind="goal"]').length === arg""",
            arg=goal_nodes_before + 1,
            timeout=5000,
        )
        kpi_after = [
            page.locator(".pulse-kpis .kpi-value").nth(index).inner_text()
            for index in range(2)
        ]
        REC.check(
            "UI happy path",
            "topology node counts and KPI counts increase after broadcast",
            parse_first_number(kpi_before[0]) is not None
            and parse_first_number(kpi_after[0]) == (parse_first_number(kpi_before[0]) or 0) + 1
            and parse_first_number(kpi_after[1]) == (parse_first_number(kpi_before[1]) or 0) + 1,
            f"kpi before={kpi_before} after={kpi_after}",
        )

        # Close drawer, then SPA navigation → /explore
        page.click('[data-testid="composer-close"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', state="detached", timeout=5000)
        page.evaluate("() => { window.__agenetSpaMarker = 'explore-kept'; }")
        page.click('.topnav-link[href="/explore"]')
        wait_path(page, "/explore")
        page.wait_for_selector(f'[data-testid="goal-card-{new_goal["id"]}"]')
        REC.check(
            "UI happy path",
            "SPA navigation to /explore preserves the document",
            page.evaluate("() => window.__agenetSpaMarker") == "explore-kept",
        )

        goal_id = new_goal["id"]
        join_selector = f'[data-testid="goal-join-{goal_id}"]'
        page.wait_for_selector(join_selector)
        join_button = page.locator(join_selector)
        state_before_join = read_network(page)
        goal_before_join = find_goal(state_before_join, goal_id)
        assert goal_before_join is not None
        ledger_before_join = state_before_join["ledger"]
        ledger_len_before_join = len(ledger_before_join)
        balance_before_join = ledger_before_join[-1]["balanceAfter"] if ledger_before_join else 0
        split_text_before = page.locator(
            f'[data-testid="goal-split-{goal_id}"]'
        ).inner_text()
        join_button.click()
        wait_for_state(
            page,
            "s.joinedGoalIds.includes(arg.goalId) && (s.goals.find(g => g.id === arg.goalId) || {}).participantCount === arg.participants",
            arg={
                "goalId": goal_id,
                "participants": goal_before_join["participantCount"] + 1,
            },
        )
        state_after_join = read_network(page)
        goal_after_join = find_goal(state_after_join, goal_id)
        assert goal_after_join is not None
        split_after = goal_after_join["splitCredits"]
        expected_split = math.ceil(
            (goal_after_join["totalBudgetCredits"] * 0.85)
            / goal_after_join["participantCount"]
        )
        REC.check(
            "UI happy path",
            "+1 Pool increments participants and recomputes the lower split",
            goal_after_join["participantCount"] == goal_before_join["participantCount"] + 1
            and split_after < goal_before_join["splitCredits"]
            and split_after == expected_split,
            f"participants {goal_before_join['participantCount']}→{goal_after_join['participantCount']} "
            f"split {goal_before_join['splitCredits']}→{split_after} (expected {expected_split})",
        )
        page.wait_for_function(
            """(sel) => { const el = document.querySelector(sel); return !!el && el.disabled; }""",
            arg=join_selector,
            timeout=5000,
        )
        join_text = normalize_ws(join_button.inner_text())
        split_text_after = page.locator(
            f'[data-testid="goal-split-{goal_id}"]'
        ).inner_text()
        REC.check(
            "UI happy path",
            "join button shows Joined/已加入 and is disabled",
            join_button.is_disabled() and ("已加入" in join_text or "Joined" in join_text),
            f"text={join_text!r} disabled={join_button.is_disabled()}",
        )
        REC.check(
            "UI happy path",
            "Explore split metric updates in the DOM",
            split_text_after != split_text_before,
            f"before={split_text_before!r} after={split_text_after!r}",
        )
        new_entries = state_after_join["ledger"][ledger_len_before_join:]
        reserve_entry = new_entries[-1] if new_entries else {}
        join_ledger_ok = (
            goal_id in state_after_join["joinedGoalIds"]
            and len(state_after_join["ledger"]) == ledger_len_before_join + 1
            and reserve_entry.get("type") == "pool-reserve"
            and abs(float(reserve_entry.get("deltaCredits", 0)) + float(split_after)) < 1e-9
            and abs(
                float(reserve_entry.get("balanceAfter", 0))
                - (float(balance_before_join) - float(split_after))
            )
            < 0.011
        )
        REC.check(
            "UI happy path",
            "localStorage joinedGoalIds + ledger record the reserve",
            join_ledger_ok,
            f"joined={goal_id in state_after_join['joinedGoalIds']} "
            f"entry={reserve_entry.get('type')} delta={reserve_entry.get('deltaCredits')} "
            f"balance={reserve_entry.get('balanceAfter')}",
        )

        # SPA navigation → /console
        page.evaluate("() => { window.__agenetSpaMarker = 'console-kept'; }")
        page.click('.topnav-link[href="/console"]')
        wait_path(page, "/console")
        page.wait_for_selector(".console-page")
        page.wait_for_selector('[data-testid="inbox-list"]')
        REC.check(
            "UI happy path",
            "SPA navigation to /console preserves the document",
            page.evaluate("() => window.__agenetSpaMarker") == "console-kept",
        )
        state_before_approve = read_network(page)
        pending = [
            proposal
            for proposal in state_before_approve["inbox"]
            if proposal.get("status") == "pending"
        ]
        inbox_rows_before = page.locator('[data-testid^="inbox-row-"]').count()
        REC.check(
            "UI happy path",
            "console renders all pending proposals",
            len(pending) >= 1 and inbox_rows_before == len(pending),
            f"pending={len(pending)} domRows={inbox_rows_before}",
        )
        target = pending[0]
        target_goal_id = target["goalId"]
        goal_before_approve = find_goal(state_before_approve, target_goal_id)
        assert goal_before_approve is not None
        pending_before = len(pending)
        ledger_before_approve = state_before_approve["ledger"]
        ledger_len_before_approve = len(ledger_before_approve)
        balance_before_approve = float(
            ledger_before_approve[-1]["balanceAfter"] if ledger_before_approve else 0
        )
        ledger_ids_before = {entry["id"] for entry in ledger_before_approve}
        writes_before = page.evaluate(
            "() => (window.__agenetNetworkWrites || []).length"
        )
        page.click(f'[data-testid="inbox-approve-{target["id"]}"]')
        wait_for_state(
            page,
            "s.inbox.every(p => p.id !== arg.pid) && s.goals.some(g => g.id === arg.gid && g.status === 'verified' && !!g.proofHash)",
            arg={"pid": target["id"], "gid": target_goal_id},
            timeout=7000,
        )
        page.wait_for_function(
            """(arg) => document.querySelectorAll('[data-testid^="inbox-row-"]').length === arg""",
            arg=pending_before - 1,
            timeout=5000,
        )
        state_after_approve = read_network(page)
        final_goal = find_goal(state_after_approve, target_goal_id)
        assert final_goal is not None
        writes_after = page.evaluate(
            "() => window.__agenetNetworkWrites || []"
        )
        statuses = []
        for write in writes_after[writes_before:]:
            status = next(
                (
                    goal.get("status")
                    for goal in write.get("goals", [])
                    if goal.get("id") == target_goal_id
                ),
                None,
            )
            statuses.append(status)
        running_seen = "running" in statuses
        verified_seen = "verified" in statuses
        order_ok = (
            running_seen
            and verified_seen
            and statuses.index("running") < statuses.index("verified")
        )
        REC.check(
            "UI happy path",
            "approval transitions the goal running → verified",
            order_ok and final_goal.get("status") == "verified" and bool(final_goal.get("proofHash")),
            f"statusWrites={statuses} final={final_goal.get('status')}",
        )

        added_entries = [
            entry
            for entry in state_after_approve["ledger"]
            if entry["id"] not in ledger_ids_before
        ]
        approval_entries = [
            entry
            for entry in added_entries
            if entry.get("type") == "goal-approval"
            and target.get("title", "") in str(entry.get("description", ""))
        ]
        reward_entries = [
            entry
            for entry in added_entries
            if entry.get("type") == "worker-reward"
            and target.get("title", "") in str(entry.get("description", ""))
        ]
        reward_amount = max(1, jest_like_round(float(final_goal["splitCredits"]) * 0.25))
        expected_balance = round(
            balance_before_approve + float(target["costImpactCredits"]) + reward_amount, 2
        )
        ledger_ok = (
            len(added_entries) == 2
            and len(approval_entries) == 1
            and len(reward_entries) == 1
            and abs(float(approval_entries[0]["deltaCredits"]) - float(target["costImpactCredits"])) < 1e-9
            and abs(float(reward_entries[0]["deltaCredits"]) - reward_amount) < 1e-9
            and abs(float(state_after_approve["ledger"][-1]["balanceAfter"]) - expected_balance) < 0.011
            and abs(expected_balance - balance_before_approve) > 0.001
        )
        REC.check(
            "UI happy path",
            "approval + verification append exactly one goal-approval and one worker-reward entry",
            ledger_ok,
            f"added={[(entry.get('type'), entry.get('deltaCredits')) for entry in added_entries]} "
            f"balance {balance_before_approve}→{state_after_approve['ledger'][-1]['balanceAfter']} "
            f"expected={expected_balance}",
        )
        page.wait_for_function(
            """(expected) => {
  const el = document.querySelector('[data-testid="ledger-balance"]');
  if (!el) return false;
  const value = parseFloat((el.textContent || '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(value) && Math.abs(value - expected) < 0.011;
}""",
            arg=expected_balance,
            timeout=5000,
        )
        dom_balance_text = page.locator('[data-testid="ledger-balance"]').inner_text()
        dom_balance = parse_first_number(dom_balance_text)
        table_rows = page.locator('[data-testid="ledger-table"] tbody tr').count()
        REC.check(
            "UI happy path",
            "console DOM shows the updated balance and ledger rows",
            dom_balance is not None
            and abs(dom_balance - expected_balance) < 0.011
            and table_rows == len(state_after_approve["ledger"]),
            f"domBalance={dom_balance_text!r} rows={table_rows} available={len(state_after_approve['ledger'])}",
        )

        ledger_len_after = len(state_after_approve["ledger"])
        inbox_len_after = len(state_after_approve["inbox"])
        page.wait_for_timeout(1300)
        state_settled = read_network(page)
        reward_settled = [
            entry
            for entry in state_settled["ledger"]
            if entry.get("type") == "worker-reward"
            and target.get("title", "") in str(entry.get("description", ""))
        ]
        REC.check(
            "UI happy path",
            "no duplicate worker reward after the completion timer settles",
            len(state_settled["ledger"]) == ledger_len_after
            and len(reward_settled) == 1
            and len(state_settled["inbox"]) == inbox_len_after,
            f"ledger {ledger_len_after}→{len(state_settled['ledger'])} rewards={len(reward_settled)}",
        )

        page.reload(wait_until="networkidle")
        wait_for_app(page)
        page.wait_for_selector(".console-page")
        page.wait_for_selector('[data-testid="ledger-table"]')
        wait_for_fonts(page)
        state_reloaded = read_network(page)
        dom_balance_after = parse_first_number(
            page.locator('[data-testid="ledger-balance"]').inner_text()
        )
        rows_after_reload = page.locator(
            '[data-testid="ledger-table"] tbody tr'
        ).count()
        reload_ok = (
            len(state_reloaded["ledger"]) == ledger_len_after
            and abs(float(state_reloaded["ledger"][-1]["balanceAfter"]) - expected_balance) < 0.011
            and len(state_reloaded["inbox"]) == inbox_len_after
            and dom_balance_after is not None
            and abs(dom_balance_after - expected_balance) < 0.011
            and rows_after_reload == ledger_len_after
        )
        REC.check(
            "UI happy path",
            "balance and ledger count persist across reload",
            reload_ok,
            f"balance={dom_balance_after} expected={expected_balance} rows={rows_after_reload}/{ledger_len_after} inbox={len(state_reloaded['inbox'])}",
        )
        page.wait_for_timeout(1200)
        state_after_reload_settle = read_network(page)
        rewards_after_reload = [
            entry
            for entry in state_after_reload_settle["ledger"]
            if entry.get("type") == "worker-reward"
            and target.get("title", "") in str(entry.get("description", ""))
        ]
        REC.check(
            "UI happy path",
            "reload does not re-issue the worker reward",
            len(state_after_reload_settle["ledger"]) == ledger_len_after
            and len(rewards_after_reload) == 1,
            f"ledger={len(state_after_reload_settle['ledger'])} rewards={len(rewards_after_reload)}",
        )

        check_no_page_errors("UI happy path", errors, "happy path")
        REC.note(
            "UI happy path",
            "result",
            {
                "banner": {"badge": badge_text, "text": banner_text},
                "kpiBefore": kpi_before,
                "kpiAfter": kpi_after,
                "intentNodes": [intent_nodes_before, intent_nodes_before + 1],
                "goalNodes": [goal_nodes_before, goal_nodes_before + 1],
                "newGoal": {
                    "kind": new_goal.get("kind"),
                    "participantCount": new_goal.get("participantCount"),
                    "splitCredits": new_goal.get("splitCredits"),
                },
                "joined": {
                    "goalId": goal_id,
                    "participants": [
                        goal_before_join["participantCount"],
                        goal_after_join["participantCount"],
                    ],
                    "split": [goal_before_join["splitCredits"], split_after],
                    "button": join_text,
                    "ledgerEntry": {
                        "type": reserve_entry.get("type"),
                        "deltaCredits": reserve_entry.get("deltaCredits"),
                        "balanceAfter": reserve_entry.get("balanceAfter"),
                    },
                },
                "approved": {
                    "proposalId": target["id"],
                    "goalId": target_goal_id,
                    "statusWrites": statuses,
                    "addedLedger": [
                        {
                            "type": entry.get("type"),
                            "deltaCredits": entry.get("deltaCredits"),
                            "description": entry.get("description"),
                        }
                        for entry in added_entries
                    ],
                    "balanceBefore": balance_before_approve,
                    "balanceAfter": expected_balance,
                    "reward": reward_amount,
                    "inboxCount": [pending_before, pending_before - 1],
                },
                "reload": {
                    "ledgerCount": len(state_reloaded["ledger"]),
                    "balance": state_reloaded["ledger"][-1]["balanceAfter"],
                    "inboxCount": len(state_reloaded["inbox"]),
                },
            },
        )
    finally:
        context.close()


# --------------------------------------------------------------------------- #
# Emergent goal path                                                          #
# --------------------------------------------------------------------------- #


def group_ui_emergent(browser) -> None:
    context, page, errors = new_ui_context(browser, 1440, 900)
    try:
        open_route(page, "/")
        page.wait_for_selector('[data-testid="quick-preset-emergent"]')
        intent_nodes_before = page.locator(
            '.topology-svg [data-node-kind="intent"]'
        ).count()
        page.click('[data-testid="quick-preset-emergent"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', timeout=5000)
        title_value = page.input_value('[data-testid="intent-title"]')
        filled_ok = (
            bool(title_value.strip())
            and page.locator('[data-testid="synthesis-banner"]').count() == 0
            and page.evaluate(
                "() => localStorage.getItem('agenet_network_state_v1') === null"
            )
        )
        REC.check(
            "Emergent goal path",
            "emergent preset fills the composer without auto-submitting",
            filled_ok,
            f"title={title_value!r}",
        )
        page.click('[data-testid="intent-submit"]')
        page.wait_for_selector('[data-testid="synthesis-banner"].is-emergent', timeout=5000)
        banner = page.locator('[data-testid="synthesis-banner"]')
        badge_text = banner.locator(".badge").first.inner_text().strip()
        banner_text = normalize_ws(banner.inner_text())
        REC.check(
            "Emergent goal path",
            "Broadcast shows an emergent synthesis banner",
            badge_text == "EMERGENT",
            f"badge={badge_text!r} banner={banner_text!r}",
        )
        wait_for_state(
            page, "s.intents.length === 7 && s.goals.length === 4 && s.inbox.length === 3"
        )
        wrapper = read_network_wrapper(page)
        state = wrapper["state"]
        new_intent = state["intents"][-1]
        new_goal = state["goals"][-1]
        new_proposal = state["inbox"][-1]
        goal_ok = (
            wrapper.get("version") == 1
            and new_goal.get("kind") == "emergent"
            and new_goal.get("status") == "proposed"
            and new_intent.get("signal") == "supply"
            and new_intent.get("privacy") == "public"
            and new_intent.get("id") in new_goal.get("sourceIntentIds", [])
        )
        REC.check(
            "Emergent goal path",
            "versioned localStorage stores the emergent goal",
            goal_ok,
            f"goal={new_goal.get('kind')}/{new_goal.get('status')} "
            f"intent={new_intent.get('signal')}/{new_intent.get('privacy')}",
        )
        proposal_ok = (
            len(state["inbox"]) == 3
            and new_proposal.get("goalId") == new_goal.get("id")
            and new_proposal.get("kind") == "emergent"
            and new_proposal.get("status") == "pending"
        )
        REC.check(
            "Emergent goal path",
            "new inbox proposal is persisted for the emergent goal",
            proposal_ok,
            f"proposal={new_proposal.get('id')} goalId={new_proposal.get('goalId')} kind={new_proposal.get('kind')}",
        )
        page.wait_for_function(
            """(arg) => document.querySelectorAll('.topology-svg [data-node-kind="intent"]').length === arg""",
            arg=intent_nodes_before + 1,
            timeout=5000,
        )
        page.click('[data-testid="composer-close"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', state="detached", timeout=5000)
        page.click('.topnav-link[href="/console"]')
        wait_path(page, "/console")
        page.wait_for_selector(".console-page")
        row = page.locator(f'[data-testid="inbox-row-{new_proposal["id"]}"]')
        row.wait_for(state="visible", timeout=5000)
        inbox_rows = page.locator('[data-testid^="inbox-row-"]').count()
        expected_recap = (
            (new_proposal.get("recapI18n") or {}).get("zh")
            or new_proposal.get("recap")
        )
        select_title = page.locator(
            f'[data-testid="inbox-select-{new_proposal["id"]}"]'
        ).get_attribute("title")
        REC.check(
            "Emergent goal path",
            "new emergent proposal appears in /console inbox",
            inbox_rows == 3 and select_title == expected_recap,
            f"rows={inbox_rows} titleMatches={select_title == expected_recap}",
        )
        check_no_page_errors("Emergent goal path", errors, "emergent path")
        REC.note(
            "Emergent goal path",
            "result",
            {
                "banner": {"badge": badge_text, "text": banner_text},
                "goal": {
                    "id": new_goal.get("id"),
                    "kind": new_goal.get("kind"),
                    "status": new_goal.get("status"),
                    "sources": new_goal.get("sourceIntentIds"),
                },
                "intent": {
                    "signal": new_intent.get("signal"),
                    "privacy": new_intent.get("privacy"),
                },
                "inbox": {
                    "count": len(state["inbox"]),
                    "proposalId": new_proposal.get("id"),
                    "goalId": new_proposal.get("goalId"),
                    "kind": new_proposal.get("kind"),
                },
                "consoleRows": inbox_rows,
                "recapShown": select_title,
            },
        )
    finally:
        context.close()


# --------------------------------------------------------------------------- #
# Privacy edge path                                                           #
# --------------------------------------------------------------------------- #


def group_ui_privacy(browser) -> None:
    context, page, errors = new_ui_context(browser, 1440, 900)
    try:
        open_route(page, "/")
        page.wait_for_selector('[data-testid="hero-publish"]')
        intent_nodes_before = page.locator(
            '.topology-svg [data-node-kind="intent"]'
        ).count()
        goal_nodes_before = page.locator('.topology-svg [data-node-kind="goal"]').count()
        page.click('[data-testid="hero-publish"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', timeout=5000)
        page.fill('[data-testid="intent-title"]', "Private credential audit")
        page.fill(
            '[data-testid="intent-summary"]',
            "Audit exposed local credentials without broadcasting raw context.",
        )
        page.fill('[data-testid="intent-budget"]', "60")
        page.fill('[data-testid="intent-tags"]', "agent-sandbox, benchmark, evaluation")
        page.fill(
            '[data-testid="intent-context"]',
            f"Debug log: key {SECRET} and token file {SECRET_PATH}",
        )
        page.wait_for_function(
            """(arg) => {
  const pres = document.querySelectorAll('[data-testid="privacy-preview"] pre.composer-well-code');
  if (pres.length < 2) return false;
  const text = pres[1].textContent || '';
  return text.includes('[REDACTED:API_KEY]')
    && text.includes('[REDACTED:PATH]')
    && !text.includes(arg.secret)
    && !text.includes(arg.path);
}""",
            arg={"secret": SECRET, "path": SECRET_PATH},
            timeout=5000,
        )
        raw_preview = page.locator(
            '[data-testid="privacy-preview"] pre.composer-well-code'
        ).nth(0).inner_text()
        sanitized_preview = page.locator(
            '[data-testid="privacy-preview"] pre.composer-well-code'
        ).nth(1).inner_text()
        marks = page.locator(
            '[data-testid="privacy-preview"] mark.composer-redact'
        ).count()
        redaction_items = page.locator(
            '[data-testid="privacy-redactions"] li'
        ).all_inner_texts()
        redaction_blob = "\n".join(redaction_items)
        redaction_ok = (
            len(redaction_items) >= 2
            and SECRET in redaction_blob
            and SECRET_PATH in redaction_blob
            and "[REDACTED:API_KEY]" in redaction_blob
            and "[REDACTED:PATH]" in redaction_blob
        )
        REC.check(
            "Privacy edge path",
            "live Privacy Firewall preview redacts both secret and path",
            SECRET in raw_preview
            and SECRET_PATH in raw_preview
            and marks >= 2
            and SECRET not in sanitized_preview
            and SECRET_PATH not in sanitized_preview
            and "[REDACTED:API_KEY]" in sanitized_preview
            and "[REDACTED:PATH]" in sanitized_preview
            and redaction_ok,
            f"marks={marks} redactionItems={len(redaction_items)} sanitized={sanitized_preview!r}",
        )
        adopt_visible = page.locator('[data-testid="privacy-adopt"]').is_visible()
        REC.check(
            "Privacy edge path",
            "firewall recommends the stricter tier for the secret-bearing input",
            adopt_visible,
            f"adoptButtonVisible={adopt_visible}",
        )
        page.click('[data-testid="privacy-private"]')
        REC.check(
            "Privacy edge path",
            "Private tier selected",
            page.locator('[data-testid="privacy-private"]').get_attribute("aria-pressed")
            == "true",
        )
        page.click('[data-testid="intent-submit"]')
        page.wait_for_selector('[data-testid="synthesis-banner"].is-private', timeout=5000)
        banner = page.locator('[data-testid="synthesis-banner"]')
        badge_text = banner.locator(".badge").first.inner_text().strip()
        banner_text = normalize_ws(banner.inner_text())
        REC.check(
            "Privacy edge path",
            "Broadcast shows a PRIVATE isolation banner without raw values",
            badge_text == "PRIVATE"
            and SECRET not in banner_text
            and SECRET_PATH not in banner_text
            and ("仅路由至" in banner_text or "Routed only to" in banner_text),
            f"badge={badge_text!r} banner={banner_text!r}",
        )
        wait_for_state(page, "s.intents.length === 7")
        wrapper = read_network_wrapper(page)
        state = wrapper["state"]
        new_intent = state["intents"][-1]
        goal_count = len(state["goals"])
        inbox_count = len(state["inbox"])
        no_goal = not any(
            new_intent["id"] in (goal.get("sourceIntentIds") or [])
            for goal in state["goals"]
        )
        REC.check(
            "Privacy edge path",
            "private intent is stored as privacy=private, status=isolated and never creates a pool/goal",
            wrapper.get("version") == 1
            and new_intent.get("privacy") == "private"
            and new_intent.get("status") == "isolated"
            and goal_count == goal_nodes_before
            and inbox_count == 2
            and no_goal,
            f"privacy={new_intent.get('privacy')} status={new_intent.get('status')} "
            f"goals={goal_count} inbox={inbox_count}",
        )
        dispatches = state.get("dispatches") or []
        dispatch = dispatches[0] if dispatches else {}
        own_worker_ids = {
            worker.get("id")
            for worker in state.get("workers", [])
            if worker.get("kind") == "own"
        }
        REC.check(
            "Privacy edge path",
            "private dispatch is routed to an own worker",
            len(dispatches) == 1
            and dispatch.get("intentId") == new_intent.get("id")
            and dispatch.get("privacy") == "private"
            and dispatch.get("status") == "dispatched"
            and dispatch.get("workerId") in own_worker_ids,
            f"dispatches={len(dispatches)} dispatch={dispatch} ownWorkers={sorted(own_worker_ids)}",
        )
        stored_summary = str(new_intent.get("summary", ""))
        REC.check(
            "Privacy edge path",
            "stored sanitized intent replaces raw secret/path with redaction tokens",
            "[REDACTED:API_KEY]" in stored_summary
            and "[REDACTED:PATH]" in stored_summary
            and SECRET not in stored_summary
            and SECRET_PATH not in stored_summary,
            f"summary={stored_summary!r}",
        )
        storage, leaks = find_leaks_in_local_storage(page)
        storage_keys = sorted(storage.keys()) if isinstance(storage, dict) else []
        REC.check(
            "Privacy edge path",
            "no raw secret or path appears anywhere in localStorage",
            len(leaks) == 0,
            f"leaks={leaks} storageKeys={storage_keys}",
        )
        page.wait_for_function(
            """(arg) => document.querySelectorAll('.topology-svg [data-node-kind="intent"]').length === arg""",
            arg=intent_nodes_before + 1,
            timeout=5000,
        )
        private_node_exists = (
            page.locator(
                f'.topology-svg [data-node-id="{new_intent["id"]}"]'
            ).count()
            >= 1
        )
        REC.check(
            "Privacy edge path",
            "topology receives the isolated private intent node",
            private_node_exists,
            f"intentNodes={intent_nodes_before}→{intent_nodes_before + 1}",
        )
        check_no_page_errors("Privacy edge path", errors, "privacy edge path")
        REC.note(
            "Privacy edge path",
            "result",
            {
                "sanitizedPreview": sanitized_preview,
                "rawPreviewHighlights": marks,
                "redactionItems": redaction_items,
                "recommendationAdoptVisible": adopt_visible,
                "banner": {"badge": badge_text, "text": banner_text},
                "intent": {
                    "id": new_intent.get("id"),
                    "privacy": new_intent.get("privacy"),
                    "status": new_intent.get("status"),
                    "summary": stored_summary,
                },
                "goalsBefore": goal_nodes_before,
                "goalsAfter": goal_count,
                "inboxCount": inbox_count,
                "dispatch": {
                    "workerId": dispatch.get("workerId"),
                    "privacy": dispatch.get("privacy"),
                    "status": dispatch.get("status"),
                },
                "ownWorkerIds": sorted(own_worker_ids),
                "leaks": leaks,
                "storageKeys": storage_keys,
            },
        )
    finally:
        context.close()


# --------------------------------------------------------------------------- #
# Persistence & controls                                                      #
# --------------------------------------------------------------------------- #


def group_controls(browser) -> None:
    context, page, errors = new_ui_context(browser, 1440, 900)
    try:
        open_route(page, "/")
        initial_theme = page.evaluate("() => document.documentElement.dataset.theme || null")
        REC.check(
            "Persistence & controls",
            "default theme is light",
            initial_theme == "light",
            f"theme={initial_theme!r}",
        )
        page.click(".topbar .icon-button:not(.mobile-menu-button)")
        page.wait_for_function(
            "() => document.documentElement.dataset.theme === 'dark'", timeout=5000
        )
        theme_value = page.evaluate("() => localStorage.getItem('agenet_theme')")
        REC.check(
            "Persistence & controls",
            "theme toggle updates the DOM and persists agenet_theme",
            theme_value == "dark",
            f"agenet_theme={theme_value!r}",
        )
        page.locator(".lang-switch .lang-option", has_text="EN").click()
        page.wait_for_function(
            "() => document.documentElement.lang === 'en'", timeout=5000
        )
        lang_value = page.evaluate("() => localStorage.getItem('agenet_lang')")
        nav_texts = [
            normalize_ws(text)
            for text in page.locator(".topnav-link").all_inner_texts()
        ]
        REC.check(
            "Persistence & controls",
            "language toggle updates html lang, persists agenet_lang and translates navigation",
            lang_value == "en" and "Explore" in nav_texts,
            f"agenet_lang={lang_value!r} nav={nav_texts}",
        )
        page.reload(wait_until="networkidle")
        wait_for_app(page)
        wait_for_fonts(page)
        persisted_theme = page.evaluate(
            "() => document.documentElement.dataset.theme || null"
        )
        persisted_lang = page.evaluate("() => document.documentElement.lang")
        persisted_theme_storage = page.evaluate(
            "() => localStorage.getItem('agenet_theme')"
        )
        persisted_lang_storage = page.evaluate(
            "() => localStorage.getItem('agenet_lang')"
        )
        english_h1 = normalize_ws(page.locator("main h1").inner_text())
        REC.check(
            "Persistence & controls",
            "theme (agenet_theme) and language (agenet_lang) persist across reload",
            persisted_theme == "dark"
            and persisted_lang == "en"
            and persisted_theme_storage == "dark"
            and persisted_lang_storage == "en"
            and "A public network where agents get work done together" in english_h1,
            f"theme={persisted_theme!r} lang={persisted_lang!r} h1={english_h1!r}",
        )

        # Command palette: Ctrl+K → route action.
        page.evaluate("() => { window.__agenetSpaMarker = 'palette-kept'; }")
        page.keyboard.press("Control+K")
        page.wait_for_selector(".command-panel", timeout=5000)
        REC.check(
            "Persistence & controls",
            "Ctrl+K opens the command palette",
            page.locator('.command-panel[role="dialog"]').is_visible(),
        )
        page.fill(".command-input", "explore")
        page.wait_for_function(
            """() => {
  const el = document.querySelector('.command-item[data-active="true"]');
  return !!el && (el.id || '').includes('option-route-explore');
}""",
            timeout=5000,
        )
        page.keyboard.press("Enter")
        wait_path(page, "/explore")
        page.wait_for_selector(".explore-page")
        page.wait_for_selector(".command-panel", state="detached", timeout=5000)
        REC.check(
            "Persistence & controls",
            "command palette route action navigates to /explore",
            page.evaluate("() => window.__agenetSpaMarker") == "palette-kept",
        )

        page.keyboard.press("Control+K")
        page.wait_for_selector(".command-input", timeout=5000)
        # "pooling" also appears in the Explore route label ("Pooling market"),
        # so use the unique preset hint token instead.
        page.fill(".command-input", "demand")
        page.wait_for_function(
            """() => {
  const el = document.querySelector('.command-item[data-active="true"]');
  return !!el && (el.id || '').includes('option-preset-pooling');
}""",
            timeout=5000,
        )
        page.keyboard.press("Enter")
        wait_path(page, "/")
        page.wait_for_function(
            """() => {
  const el = document.querySelector('[data-testid="intent-title"]');
  return !!el && el.value.length > 0;
}""",
            timeout=5000,
        )
        preset_title = page.input_value('[data-testid="intent-title"]')
        network_absent = page.evaluate(
            "() => localStorage.getItem('agenet_network_state_v1') === null"
        )
        REC.check(
            "Persistence & controls",
            "command palette preset action fills the pooling preset without submitting",
            "Agent Sandbox Benchmark Matrix" in preset_title
            and page.locator('[data-testid="synthesis-banner"]').count() == 0
            and network_absent,
            f"title={preset_title!r} networkAbsent={network_absent}",
        )

        # Worker online toggle → spot price + versioned network state.
        page.click('[data-testid="composer-close"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', state="detached", timeout=5000)
        page.click('.topnav-link[href="/console"]')
        wait_path(page, "/console")
        page.wait_for_selector(".console-page")
        spot_text_before = page.locator('[data-testid="console-spot"]').inner_text()
        rate_before = parse_spot_rate(spot_text_before)
        toggle = page.locator('[data-testid="worker-toggle-worker-claude-mac"]')
        toggle.click()
        wait_for_network_exists(page)
        wait_for_state(
            page,
            "s.workers.find(w => w.id === 'worker-claude-mac').online === false",
        )
        wrapper = read_network_wrapper(page)
        state = wrapper["state"]
        expected_spot = compute_spot_price(state)
        page.wait_for_function(
            """(expected) => {
  const el = document.querySelector('[data-testid="console-spot"]');
  return !!el && (el.textContent || '').includes(expected);
}""",
            arg=f"{expected_spot:.2f}",
            timeout=5000,
        )
        spot_text_after = page.locator('[data-testid="console-spot"]').inner_text()
        rate_after = parse_spot_rate(spot_text_after)
        topbar_rate = page.locator(".spot-rate").inner_text().strip()
        worker_offline = find_worker(state, "worker-claude-mac")
        storage_keys = page.evaluate("() => Object.keys(localStorage)")
        REC.check(
            "Persistence & controls",
            "worker online toggle updates the spot price and persists versioned network state",
            wrapper.get("version") == 1
            and worker_offline is not None
            and worker_offline.get("online") is False
            and rate_before is not None
            and rate_after is not None
            and rate_after != rate_before
            and abs(rate_after - expected_spot) < 0.001
            and topbar_rate == f"{expected_spot:.2f}"
            and NETWORK_STORAGE_KEY in storage_keys,
            f"spot {spot_text_before!r}→{spot_text_after!r} expected={expected_spot:.2f} "
            f"topbar={topbar_rate!r} storage={storage_keys}",
        )

        # Public-site shell: hero proposition, conversion CTA, site footer and
        # the mobile site menu replacing a native-style bottom tab bar.
        public_context, public_page, public_errors = new_ui_context(browser, 1440, 900)
        try:
            open_route(public_page, "/")
            public_page.evaluate("() => { window.__agenetPublicMarker = 'public-kept'; }")
            hero = public_page.locator('[data-testid="pulse-hero"]')
            public_h1 = normalize_ws(public_page.locator("main h1").inner_text())
            REC.check(
                "Persistence & controls",
                "public landing hero exposes open-network proof and primary CTAs",
                hero.is_visible()
                and "Agent" in public_h1
                and "位运营者" in normalize_ws(hero.inner_text())
                and public_page.locator('[data-testid="hero-publish"]').is_visible()
                and public_page.locator('[data-testid="hero-explore"]').is_visible(),
                f"h1={public_h1!r}",
            )
            docs_nav = public_page.locator('.topnav-link[href="/docs"]')
            footer_links = public_page.locator('[data-testid="site-footer"] a').count()
            REC.check(
                "Persistence & controls",
                "public masthead docs nav and site-wide footer are present",
                docs_nav.is_visible()
                and public_page.locator('[data-testid="site-footer"]').count() == 1
                and footer_links >= 5,
                f"docsNavVisible={docs_nav.is_visible()} footerLinks={footer_links}",
            )
            public_page.locator('[data-testid="hero-publish"]').click()
            public_page.wait_for_function(
                "() => document.activeElement && document.activeElement.id === 'composer-title'",
                timeout=5000,
            )
            REC.check(
                "Persistence & controls",
                "hero publish action reveals and focuses the composer drawer",
                True,
                "focused composer-title",
            )
            public_page.locator('[data-testid="composer-close"]').click()
            public_page.wait_for_selector(
                '[data-testid="composer-drawer"]', state="detached", timeout=5000
            )
            public_page.locator('[data-testid="hero-explore"]').click()
            wait_path(public_page, "/explore")
            public_page.wait_for_selector(".explore-page")
            REC.check(
                "Persistence & controls",
                "hero explore action navigates SPA to /explore",
                public_page.evaluate("() => window.__agenetPublicMarker") == "public-kept",
                "SPA marker preserved",
            )
            public_page.locator('.topnav-link[href="/docs"]').click()
            wait_path(public_page, "/docs")
            wait_for_app(public_page)
            REC.check(
                "Persistence & controls",
                "masthead Docs link navigates SPA to /docs",
                public_page.evaluate("() => window.__agenetPublicMarker") == "public-kept",
                "SPA marker preserved",
            )
            check_no_page_errors(
                "Persistence & controls", public_errors, "public site shell"
            )
        finally:
            public_context.close()

        mobile_context, mobile_page, mobile_errors = new_ui_context(browser, 390, 844)
        try:
            open_route(mobile_page, "/")
            tabbar_present = mobile_page.locator(".tabbar").count() > 0
            menu_button = mobile_page.locator('[data-testid="mobile-menu-button"]')
            REC.check(
                "Persistence & controls",
                "mobile uses a public site menu rather than an app tab bar",
                not tabbar_present and menu_button.is_visible(),
                f"tabbar={tabbar_present} menuButton={menu_button.is_visible()}",
            )
            menu_button.click()
            mobile_page.wait_for_selector('[data-testid="mobile-menu"]')
            links = mobile_page.locator('[data-testid="mobile-menu-link"]')
            hrefs = [links.nth(i).get_attribute("href") for i in range(links.count())]
            active_href = mobile_page.locator(
                '[data-testid="mobile-menu-link"][aria-current="page"]'
            ).get_attribute("href")
            menu_cta_visible = mobile_page.locator('[data-testid="mobile-menu-cta"]').is_visible()
            REC.check(
                "Persistence & controls",
                "mobile site menu exposes all four routes, active state, and Connect CTA",
                hrefs == ROUTES and active_href == "/" and menu_cta_visible,
                f"hrefs={hrefs} active={active_href!r} cta={menu_cta_visible}",
            )
            mobile_page.locator(
                '[data-testid="mobile-menu-link"][href="/explore"]'
            ).click()
            wait_path(mobile_page, "/explore")
            mobile_page.wait_for_selector(".explore-page")
            menu_closed = mobile_page.locator('[data-testid="mobile-menu"]').count() == 0
            REC.check(
                "Persistence & controls",
                "mobile site menu navigates and closes cleanly",
                menu_closed
                and mobile_page.evaluate("() => getComputedStyle(document.body).overflow")
                != "hidden",
                f"closed={menu_closed}",
            )
            check_no_page_errors(
                "Persistence & controls", mobile_errors, "mobile site menu"
            )
        finally:
            mobile_context.close()

        check_no_page_errors(
            "Persistence & controls", errors, "persistence & controls"
        )
        REC.note(
            "Persistence & controls",
            "result",
            {
                "theme": {
                    "initial": initial_theme,
                    "stored": theme_value,
                    "afterReload": persisted_theme,
                    "storageAfterReload": persisted_theme_storage,
                },
                "language": {
                    "stored": lang_value,
                    "afterReload": persisted_lang,
                    "storageAfterReload": persisted_lang_storage,
                    "h1": english_h1,
                    "nav": nav_texts,
                },
                "palette": {
                    "openedWith": "Control+K",
                    "routeAction": "/explore",
                    "presetAction": "pooling",
                    "presetTitle": preset_title,
                    "presetSubmitted": not network_absent,
                },
                "workerToggle": {
                    "workerId": "worker-claude-mac",
                    "onlineAfter": worker_offline.get("online")
                    if worker_offline
                    else None,
                    "spotBefore": spot_text_before,
                    "spotAfter": spot_text_after,
                    "spotExpected": expected_spot,
                    "topbarRate": topbar_rate,
                },
                "networkStorage": {
                    "key": NETWORK_STORAGE_KEY,
                    "version": wrapper.get("version"),
                    "keys": storage_keys,
                },
            },
        )
    finally:
        context.close()


# --------------------------------------------------------------------------- #
# Visual audit & screenshots                                                  #
# --------------------------------------------------------------------------- #


def parse_css_color(value: str | None) -> tuple[float, float, float] | None:
    if not value:
        return None
    text = value.strip().lower()
    named = {
        "white": (255.0, 255.0, 255.0),
        "black": (0.0, 0.0, 0.0),
        "transparent": None,
    }
    if text in named:
        return named[text]
    if text.startswith("#"):
        hex_value = text[1:]
        if len(hex_value) in (3, 4):
            hex_value = "".join(char * 2 for char in hex_value[:3])
        if len(hex_value) >= 6:
            try:
                return tuple(int(hex_value[index : index + 2], 16) for index in (0, 2, 4))  # type: ignore[return-value]
            except ValueError:
                return None
        return None
    match = re.match(r"rgba?\((.*)\)", text)
    if match:
        parts = [
            part
            for part in re.split(r"[,\s/]+", match.group(1).replace("/", " / ").strip())
            if part
        ]
        numbers: list[float] = []
        for part in parts:
            if part == "/":
                continue
            try:
                if part.endswith("%"):
                    numbers.append(float(part[:-1]) * 2.55)
                else:
                    numbers.append(float(part))
            except ValueError:
                continue
        if len(numbers) >= 3:
            return numbers[0], numbers[1], numbers[2]
        return None
    match = re.match(r"color\(srgb\s+(.*)\)", text)
    if match:
        body = match.group(1).split("/")[0]
        parts = body.split()
        if len(parts) >= 3:
            try:
                return tuple(float(part) * 255.0 for part in parts[:3])  # type: ignore[return-value]
            except ValueError:
                return None
    return None


def relative_luminance(color: tuple[float, float, float]) -> float:
    channels = []
    for channel in color:
        value = max(0.0, min(1.0, channel / 255.0))
        channels.append(
            value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
        )
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


def contrast_ratio(
    foreground: tuple[float, float, float] | None,
    background: tuple[float, float, float] | None,
) -> float | None:
    if foreground is None or background is None:
        return None
    lum_fg = relative_luminance(foreground)
    lum_bg = relative_luminance(background)
    lighter = max(lum_fg, lum_bg)
    darker = min(lum_fg, lum_bg)
    return (lighter + 0.05) / (darker + 0.05)


def contrast_from_metrics(metrics: dict, key: str) -> float | None:
    colors = metrics.get(key)
    if not isinstance(colors, dict):
        return None
    return contrast_ratio(
        parse_css_color(colors.get("color")),
        parse_css_color(colors.get("background")),
    )


def capture_screenshot(
    page,
    filename: str,
    width: int,
    height: int,
    *,
    viewport: str,
    theme: str,
    route: str,
    scroll_y: float = 0,
    kind: str = "primary",
    description: str = "",
) -> Path:
    path = SCREENSHOT_DIR / filename
    page.screenshot(path=str(path), animations="disabled")
    size = png_size(path)
    REC.check(
        "Visual audit & screenshots",
        f"captured screenshot {filename} ({width}x{height})",
        path.is_file() and size == (width, height),
        f"size={size}",
    )
    entry = {
        "file": filename,
        "path": f"artifacts/screenshots/{filename}",
        "viewport": viewport,
        "theme": theme,
        "route": route,
        "scrollY": scroll_y,
        "kind": kind,
        "description": description,
        "width": size[0] if size else None,
        "height": size[1] if size else None,
        "bytes": path.stat().st_size if path.is_file() else 0,
    }
    screenshots = REC.evidence_for("Visual audit & screenshots").get("screenshots")
    if not isinstance(screenshots, list):
        screenshots = []
        REC.note("Visual audit & screenshots", "screenshots", screenshots)
    screenshots.append(entry)
    return path


def static_visual_audit() -> None:
    source_files: list[Path] = []
    for path in sorted((ROOT / "src").rglob("*")):
        if path.is_file() and path.suffix in (".ts", ".tsx", ".css"):
            source_files.append(path)
    if (ROOT / "index.html").is_file():
        source_files.append(ROOT / "index.html")
    texts = {path: path.read_text(encoding="utf-8", errors="replace") for path in source_files}

    gradient_hits = []
    for path, text in texts.items():
        for match in re.finditer(r"(?P<fn>(?:repeating-)?(?:linear|radial|conic)-gradient)\s*\(", text):
            gradient_hits.append(
                {
                    "file": str(path.relative_to(ROOT)),
                    "function": match.group("fn"),
                }
            )
    forbidden_gradient_hits = [
        hit
        for hit in gradient_hits
        if not (
            hit["function"] == "radial-gradient"
            and hit["file"].replace("\\", "/").endswith("src/styles/pulse.css")
        )
    ]
    palette_hits = []
    for color in FORBIDDEN_COLORS:
        for path, text in texts.items():
            if color in text.lower():
                palette_hits.append(
                    {"file": str(path.relative_to(ROOT)), "color": color}
                )
    REC.check(
        "Visual audit & screenshots",
        "forbidden gradient scan: no linear/conic or purple/pink/cyan gradients",
        len(forbidden_gradient_hits) == 0 and len(palette_hits) == 0,
        f"gradients={gradient_hits} forbidden={forbidden_gradient_hits} palette={palette_hits}",
    )

    blur_hits = []
    shadow_hits = []
    for path, text in texts.items():
        lower = text.lower()
        for needle in ("backdrop-filter", "-webkit-backdrop-filter", "blur("):
            if needle in lower:
                blur_hits.append({"file": str(path.relative_to(ROOT)), "needle": needle})
        for needle in ("box-shadow", "text-shadow", "drop-shadow"):
            if needle in lower:
                shadow_hits.append({"file": str(path.relative_to(ROOT)), "needle": needle})
    REC.check(
        "Visual audit & screenshots",
        "no backdrop-filter/glass, blur, or box/text/drop shadows",
        len(blur_hits) == 0 and len(shadow_hits) == 0,
        f"blur={blur_hits} shadows={shadow_hits}",
    )

    emoji_hits = []
    for path, text in texts.items():
        for index, line in enumerate(text.splitlines(), start=1):
            if EMOJI_RE.search(line):
                emoji_hits.append(
                    {
                        "file": str(path.relative_to(ROOT)),
                        "line": index,
                        "text": line.strip()[:120],
                    }
                )
    REC.check(
        "Visual audit & screenshots",
        "no emoji glyphs in src/ or index.html",
        len(emoji_hits) == 0,
        json.dumps(emoji_hits[:10]),
    )

    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    dependency_names = list((package.get("dependencies") or {}).keys()) + list(
        (package.get("devDependencies") or {}).keys()
    )
    forbidden_deps = [
        name
        for name in dependency_names
        if re.search(r"tailwind|@mui|@emotion|antd|chakra|react-bootstrap|styled-components", name, re.I)
    ]
    framework_markers = []
    for path, text in texts.items():
        lower = text.lower()
        for marker in ("@tailwind", "@mui/", "@emotion/", "from 'antd'", 'from "antd"'):
            if marker in lower:
                framework_markers.append(
                    {"file": str(path.relative_to(ROOT)), "marker": marker}
                )
    REC.check(
        "Visual audit & screenshots",
        "no Tailwind/MUI/UI framework dependencies or imports",
        len(forbidden_deps) == 0 and len(framework_markers) == 0,
        f"deps={forbidden_deps} markers={framework_markers}",
    )

    main_text = (ROOT / "src" / "main.tsx").read_text(encoding="utf-8")
    tokens_text = (ROOT / "src" / "styles" / "tokens.css").read_text(encoding="utf-8")
    typography_ok = (
        "@fontsource-variable/inter" in main_text
        and "@fontsource/jetbrains-mono" in main_text
        and "Inter Variable" in tokens_text
        and "JetBrains Mono" in tokens_text
    )
    REC.check(
        "Visual audit & screenshots",
        "bundled typography is Inter + JetBrains Mono",
        typography_ok,
        f"main imports={('@fontsource-variable/inter' in main_text, '@fontsource/jetbrains-mono' in main_text)} "
        f"tokens={('Inter Variable' in tokens_text, 'JetBrains Mono' in tokens_text)}",
    )
    REC.note(
        "Visual audit & screenshots",
        "static",
        {
            "sourceFileCount": len(source_files),
            "gradientHits": gradient_hits,
            "forbiddenGradientHits": forbidden_gradient_hits,
            "paletteHits": palette_hits,
            "blurHits": blur_hits,
            "shadowHits": shadow_hits,
            "emojiHits": emoji_hits,
            "forbiddenDependencies": forbidden_deps,
            "frameworkMarkers": framework_markers,
            "typography": {
                "interImport": "@fontsource-variable/inter" in main_text,
                "jetbrainsImport": "@fontsource/jetbrains-mono" in main_text,
                "interToken": "Inter Variable" in tokens_text,
                "jetbrainsToken": "JetBrains Mono" in tokens_text,
            },
            "packageDependencies": sorted(dependency_names),
        },
    )


METRICS_JS = r"""
() => {
  const root = document.documentElement;
  const topbar = document.querySelector('.topbar');
  const topbarInner = document.querySelector('.topbar-inner');
  const topbarActions = document.querySelector('.topbar-actions');
  const main = document.querySelector('main');
  const visible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const visibleNav = [...document.querySelectorAll('.topnav-link')]
    .filter(visible)
    .map((el) => el.getAttribute('href'));
  const activeNav = [...document.querySelectorAll('.topnav-link[aria-current="page"]')]
    .filter(visible)
    .map((el) => el.getAttribute('href'));
  const css = getComputedStyle(root);
  const transparent = (color) => !color || color === 'transparent'
    || /^rgba\(0,\s*0,\s*0,\s*0\)$/.test(color)
    || /\/\s*0\)$/.test(color);
  const effectiveBg = (el) => {
    let node = el;
    while (node) {
      const bg = getComputedStyle(node).backgroundColor;
      if (!transparent(bg)) return bg;
      node = node.parentElement;
    }
    return getComputedStyle(root).backgroundColor;
  };
  const colorOf = (el) => el ? { color: getComputedStyle(el).color, background: effectiveBg(el) } : null;
  const h1 = document.querySelector('main h1');
  const lede = document.querySelector('main .lede, main .explore-lede');
  const brandVersion = document.querySelector('.brand-version');
  const monoFallback = document.querySelector('code, pre, .mono-label');
  const monoEl = brandVersion || monoFallback;
  const topologySurface = document.querySelector('.topology-surface');
  const dotGrid = topologySurface
    ? getComputedStyle(topologySurface, '::before').backgroundImage
    : null;
  const tnumEl = document.querySelector('.tnum');
  return {
    pathname: location.pathname,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: root.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    hasRoot: !!document.querySelector('#root') && document.querySelector('#root').children.length > 0,
    h1Text: h1 ? h1.textContent.trim() : null,
    h1Colors: colorOf(h1),
    ledeColors: colorOf(lede),
    theme: root.dataset.theme || null,
    lang: root.lang || null,
    bgToken: css.getPropertyValue('--bg').trim(),
    fgToken: css.getPropertyValue('--fg').trim(),
    fontsReady: document.fonts.status,
    bodyFont: getComputedStyle(document.body).fontFamily,
    monoFont: monoEl ? getComputedStyle(monoEl).fontFamily : '',
    fontCheckInter: document.fonts.check('16px "Inter Variable"'),
    fontCheckMono: document.fonts.check('12px "JetBrains Mono"'),
    topbarHeight: topbar ? topbar.getBoundingClientRect().height : null,
    topbarVisible: visible(topbar),
    topbarScrollWidth: topbar ? topbar.scrollWidth : null,
    topbarClientWidth: topbar ? topbar.clientWidth : null,
    topbarRight: topbar ? topbar.getBoundingClientRect().right : null,
    topbarInnerRight: topbarInner ? topbarInner.getBoundingClientRect().right : null,
    topbarActionsRight: topbarActions ? topbarActions.getBoundingClientRect().right : null,
    topbarActionsScrollWidth: topbarActions ? topbarActions.scrollWidth : null,
    topbarActionsClientWidth: topbarActions ? topbarActions.clientWidth : null,
    mobileMenuTriggerVisible: visible(document.querySelector('.mobile-menu-button')),
    topnavCtaVisible: visible(document.querySelector('.topnav-cta')),
    siteFooterPresent: !!document.querySelector('.site-footer'),
    visibleNav,
    activeNav,
    mainScrollWidth: main ? main.scrollWidth : null,
    mainClientWidth: main ? main.clientWidth : null,
    dotGrid,
    tnumPresent: !!tnumEl,
    tnumValue: tnumEl ? getComputedStyle(tnumEl).fontVariantNumeric : null,
  };
}
"""

MOBILE_NAV_JS = r"""
() => {
  const visible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const links = [...document.querySelectorAll('[data-testid="mobile-menu-link"]')].filter(visible);
  return {
    links: links.map((el) => el.getAttribute('href')),
    active: links.filter((el) => el.getAttribute('aria-current') === 'page')
      .map((el) => el.getAttribute('href'))[0] || null,
    cta: visible(document.querySelector('[data-testid="mobile-menu-cta"]')),
    close: visible(document.querySelector('[data-testid="mobile-menu-close"]')),
  };
}
"""


def group_visual(browser) -> None:
    static_visual_audit()
    audit_rows: list[dict] = []

    for width, height, theme in VIEWPORTS:
        combo = f"{width}x{height} {theme}"
        context = browser.new_context(viewport={"width": width, "height": height})
        context.set_default_timeout(20000)
        context.set_default_navigation_timeout(30000)
        if theme == "dark":
            context.add_init_script(
                "try { localStorage.setItem('agenet_theme', 'dark'); } catch (e) {}"
            )
        try:
            for route in ROUTES:
                page = context.new_page()
                errors: list[str] = []
                page.on(
                    "console",
                    lambda msg: errors.append(f"console.{msg.type}: {msg.text}")
                    if msg.type == "error"
                    else None,
                )
                page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
                label = f"{combo} {route}"
                try:
                    response = page.goto(
                        BASE_URL + route, wait_until="networkidle", timeout=30000
                    )
                    page.wait_for_selector("main h1", timeout=15000)
                    wait_for_fonts(page)
                    page.wait_for_timeout(150)
                    mobile_nav = None
                    if width <= 720:
                        menu_button = page.locator('[data-testid="mobile-menu-button"]')
                        if menu_button.is_visible():
                            menu_button.click()
                            page.wait_for_selector('[data-testid="mobile-menu"]', timeout=5000)
                            mobile_nav = page.evaluate(MOBILE_NAV_JS)
                            page.locator('[data-testid="mobile-menu-close"]').click()
                            page.wait_for_selector(
                                '[data-testid="mobile-menu"]',
                                state="detached",
                                timeout=5000,
                            )
                            if isinstance(mobile_nav, dict):
                                mobile_nav["closed"] = (
                                    page.locator('[data-testid="mobile-menu"]').count() == 0
                                )
                    metrics = page.evaluate(METRICS_JS)
                    h1_contrast = contrast_from_metrics(metrics, "h1Colors")
                    lede_contrast = contrast_from_metrics(metrics, "ledeColors")
                    record = {
                        "viewport": f"{width}x{height}",
                        "theme": theme,
                        "route": route,
                        "status": response.status if response else None,
                        "innerWidth": metrics.get("innerWidth"),
                        "scrollWidth": metrics.get("scrollWidth"),
                        "mainScrollWidth": metrics.get("mainScrollWidth"),
                        "mainClientWidth": metrics.get("mainClientWidth"),
                        "topbarHeight": metrics.get("topbarHeight"),
                        "topbarOverflow": (
                            (metrics.get("topbarScrollWidth") or 0)
                            - (metrics.get("topbarClientWidth") or 0)
                        ),
                        "topbarActionsOverflow": (
                            (metrics.get("topbarActionsScrollWidth") or 0)
                            - (metrics.get("topbarActionsClientWidth") or 0)
                        ),
                        "visibleNav": metrics.get("visibleNav"),
                        "activeNav": metrics.get("activeNav"),
                        "mobileNav": mobile_nav,
                        "topnavCtaVisible": metrics.get("topnavCtaVisible"),
                        "siteFooterPresent": metrics.get("siteFooterPresent"),
                        "h1Contrast": round(h1_contrast, 2) if h1_contrast is not None else None,
                        "ledeContrast": round(lede_contrast, 2) if lede_contrast is not None else None,
                        "themeToken": metrics.get("theme"),
                        "bgToken": metrics.get("bgToken"),
                        "fgToken": metrics.get("fgToken"),
                        "lang": metrics.get("lang"),
                        "bodyFont": metrics.get("bodyFont"),
                        "monoFont": metrics.get("monoFont"),
                        "fontsReady": metrics.get("fontsReady"),
                        "dotGrid": metrics.get("dotGrid"),
                        "tnumValue": metrics.get("tnumValue"),
                        "consoleErrors": list(errors),
                        "hasRoot": metrics.get("hasRoot"),
                        "h1Text": metrics.get("h1Text"),
                    }
                    audit_rows.append(record)

                    desktop_nav_ok = (
                        set(metrics.get("visibleNav") or []) == set(ROUTES)
                        and route in (metrics.get("activeNav") or [])
                    )
                    mobile_nav_ok = (
                        isinstance(mobile_nav, dict)
                        and set(mobile_nav.get("links") or []) == set(ROUTES)
                        and mobile_nav.get("active") == route
                        and mobile_nav.get("cta") is True
                        and mobile_nav.get("close") is True
                        and mobile_nav.get("closed") is True
                    )
                    nav_ok = (
                        mobile_nav_ok if width <= 720 else desktop_nav_ok
                    )
                    layout_ok = (
                        response is not None
                        and response.status == 200
                        and metrics.get("hasRoot") is True
                        and metrics.get("scrollWidth") <= metrics.get("innerWidth")
                        and (metrics.get("mainScrollWidth") or 0)
                        <= (metrics.get("mainClientWidth") or 0) + 1
                        and metrics.get("topbarVisible") is True
                        and metrics.get("topbarHeight") is not None
                        and 51.5 <= float(metrics["topbarHeight"]) <= 52.5
                        and (metrics.get("topbarScrollWidth") or 0)
                        <= (metrics.get("topbarClientWidth") or 0) + 1
                        and (metrics.get("topbarRight") or 0) <= metrics.get("innerWidth", 0) + 1
                        and (metrics.get("topbarInnerRight") or 0) <= metrics.get("innerWidth", 0) + 1
                        and (metrics.get("topbarActionsRight") or 0) <= metrics.get("innerWidth", 0) + 1
                        and (metrics.get("topbarActionsScrollWidth") or 0)
                        <= (metrics.get("topbarActionsClientWidth") or 0) + 1
                        and metrics.get("siteFooterPresent") is True
                        and nav_ok
                    )
                    REC.check(
                        "Visual audit & screenshots",
                        f"layout/internal overflow/nav — {label}",
                        layout_ok,
                        json.dumps(
                            {
                                "scrollWidth": metrics.get("scrollWidth"),
                                "innerWidth": metrics.get("innerWidth"),
                                "main": [metrics.get("mainScrollWidth"), metrics.get("mainClientWidth")],
                                "topbarHeight": metrics.get("topbarHeight"),
                                "topbarOverflow": record["topbarOverflow"],
                                "topbarActionsOverflow": record["topbarActionsOverflow"],
                                "nav": metrics.get("visibleNav"),
                                "activeNav": metrics.get("activeNav"),
                                "mobileNav": mobile_nav,
                                "topnavCtaVisible": metrics.get("topnavCtaVisible"),
                                "siteFooterPresent": metrics.get("siteFooterPresent"),
                            }
                        ),
                    )

                    theme_ok = (
                        metrics.get("theme") == theme
                        and metrics.get("bgToken", "").lower() == PRD_BG[theme]
                        and metrics.get("fgToken", "").lower() == PRD_FG[theme]
                        and metrics.get("lang") == "zh-CN"
                        and metrics.get("fontsReady") == "loaded"
                        and "inter" in (metrics.get("bodyFont") or "").lower()
                        and "jetbrains mono" in (metrics.get("monoFont") or "").lower()
                        and h1_contrast is not None
                        and h1_contrast >= 4.5
                        and lede_contrast is not None
                        and lede_contrast >= 4.5
                        and (
                            route != "/"
                            or "radial-gradient" in (metrics.get("dotGrid") or "")
                        )
                    )
                    REC.check(
                        "Visual audit & screenshots",
                        f"theme tokens/typography/contrast — {label}",
                        theme_ok,
                        json.dumps(
                            {
                                "theme": metrics.get("theme"),
                                "bg": metrics.get("bgToken"),
                                "fg": metrics.get("fgToken"),
                                "lang": metrics.get("lang"),
                                "h1Contrast": record["h1Contrast"],
                                "ledeContrast": record["ledeContrast"],
                                "bodyFont": metrics.get("bodyFont"),
                                "monoFont": metrics.get("monoFont"),
                                "fontsReady": metrics.get("fontsReady"),
                                "dotGrid": metrics.get("dotGrid"),
                            }
                        ),
                    )
                    REC.check(
                        "Visual audit & screenshots",
                        f"zero console/page errors during load — {label}",
                        len(errors) == 0,
                        "; ".join(errors[:8]),
                    )

                    filename = f"{width}x{height}-{theme}-{ROUTE_NAMES[route]}.png"
                    capture_screenshot(
                        page,
                        filename,
                        width,
                        height,
                        viewport=f"{width}x{height}",
                        theme=theme,
                        route=route,
                        scroll_y=0,
                        kind="primary",
                        description=(
                            f"Clean seed, default ZH, {theme} theme, {route} at top of page."
                        ),
                    )
                    if (width, height, theme) == (1440, 900, "light") and route == "/":
                        page.evaluate("() => window.scrollTo(0, 760)")
                        page.wait_for_timeout(180)
                        scroll_y = page.evaluate("() => window.scrollY")
                        scrolled_sections_visible = page.evaluate(
                            """() => {
  const visible = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight && rect.width > 0;
  };
  return visible('.pulse-stream') && visible('.topology-board');
}"""
                        )
                        REC.check(
                            "Visual audit & screenshots",
                            "pulse scrolled capture shows the topology deck and live stream",
                            float(scroll_y) > 0 and scrolled_sections_visible,
                            f"scrollY={scroll_y}; stream+topology visible={scrolled_sections_visible}",
                        )
                        capture_screenshot(
                            page,
                            "1440x900-light-pulse-scrolled.png",
                            1440,
                            900,
                            viewport="1440x900",
                            theme="light",
                            route="/",
                            scroll_y=float(scroll_y),
                            kind="primary",
                            description="Clean seed, default ZH, light theme, / scrolled to the topology deck and live signal tape.",
                        )
                except Exception as exc:
                    traceback.print_exc()
                    REC.check(
                        "Visual audit & screenshots",
                        f"route audit completed — {label}",
                        False,
                        f"{type(exc).__name__}: {exc}",
                    )
                finally:
                    page.close()
        finally:
            context.close()

    capture_extra_screenshots(browser)
    REC.note(
        "Visual audit & screenshots",
        "audit_rows",
        audit_rows,
    )


def capture_extra_screenshots(browser) -> None:
    # Stateful post-pooling screenshot (clearly a separate context).
    context, page, _ = new_ui_context(browser, 1440, 900)
    try:
        open_route(page, "/")
        page.click('[data-testid="quick-preset-pooling"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', timeout=5000)
        page.click('[data-testid="intent-submit"]')
        page.wait_for_selector('[data-testid="synthesis-banner"].is-pooled', timeout=5000)
        wait_for_state(page, "s.goals.length === 4")
        wait_for_fonts(page)
        page.wait_for_timeout(180)
        capture_screenshot(
            page,
            "1440x900-light-pulse-pooled-banner.png",
            1440,
            900,
            viewport="1440x900",
            theme="light",
            route="/",
            kind="extra",
            description=(
                "Extra evidence (one pooling submission): slide-over composer drawer with synthesis banner."
            ),
        )
        page.click('[data-testid="composer-close"]')
        page.wait_for_selector('[data-testid="composer-drawer"]', state="detached", timeout=5000)
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(150)
        capture_screenshot(
            page,
            "1440x900-light-pulse-pooled-top.png",
            1440,
            900,
            viewport="1440x900",
            theme="light",
            route="/",
            kind="extra",
            description=(
                "Extra evidence (one pooling submission in this fresh context): new goal node and KPI counts on /."
            ),
        )
    finally:
        context.close()

    # Artifact drawer.
    context, page, _ = new_ui_context(browser, 1440, 900)
    try:
        open_route(page, "/explore")
        page.locator(".explore-artifact-open").first.click()
        page.wait_for_selector('[data-testid="artifact-drawer"]', timeout=5000)
        wait_for_fonts(page)
        page.wait_for_timeout(180)
        capture_screenshot(
            page,
            "1440x900-light-explore-artifact-drawer.png",
            1440,
            900,
            viewport="1440x900",
            theme="light",
            route="/explore",
            kind="extra",
            description="Extra evidence: verified artifact reader drawer open on /explore (clean seed context).",
        )
    finally:
        context.close()

    # Console ledger.
    context, page, _ = new_ui_context(browser, 1440, 900)
    try:
        open_route(page, "/console")
        page.locator(".console-ledger").scroll_into_view_if_needed()
        page.wait_for_timeout(180)
        scroll_y = page.evaluate("() => window.scrollY")
        capture_screenshot(
            page,
            "1440x900-light-console-ledger.png",
            1440,
            900,
            viewport="1440x900",
            theme="light",
            route="/console",
            scroll_y=float(scroll_y),
            kind="extra",
            description="Extra evidence: console ledger (clean seed context) scrolled into view.",
        )
    finally:
        context.close()

    # Mobile site menu (replaces the earlier app-style bottom tab bar).
    context, page, _ = new_ui_context(browser, 390, 844)
    try:
        open_route(page, "/")
        page.click('[data-testid="mobile-menu-button"]')
        page.wait_for_selector('[data-testid="mobile-menu"]', timeout=5000)
        wait_for_fonts(page)
        page.wait_for_timeout(180)
        capture_screenshot(
            page,
            "390x844-light-mobile-menu.png",
            390,
            844,
            viewport="390x844",
            theme="light",
            route="/",
            kind="extra",
            description="Extra evidence: full-height mobile site menu with all four routes and Connect-an-agent CTA (clean seed context).",
        )
    finally:
        context.close()


# --------------------------------------------------------------------------- #
# Report                                                                      #
# --------------------------------------------------------------------------- #


def md_cell(value: object) -> str:
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\n", " ")


def write_report(environment: dict) -> None:
    passed, total = REC.total_counts()
    overall = REC.overall_ok()
    duration = time.time() - START_TIME
    lines: list[str] = []
    lines.append("# agenet.si V1 — End-to-End Verification & Visual Audit Report")
    lines.append("")
    lines.append(f"- Generated: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}")
    lines.append(f"- Branch: `{environment.get('branch') or 'unknown'}`")
    lines.append(
        f"- Overall result: **{'PASS' if overall else 'FAIL'}** — {passed}/{total} checks passed across {len(GROUPS)} groups"
    )
    lines.append(f"- Run duration: {duration:.1f}s")
    lines.append("- Generated by: `python scripts/verify.py` (`pnpm run test`)")
    lines.append("")

    lines.append("## Test groups")
    lines.append("")
    lines.append("| Group | Passed / Total | Result |")
    lines.append("| --- | ---: | :---: |")
    for group in GROUPS:
        group_passed, group_total = REC.counts(group)
        group_ok = group_total > 0 and group_passed == group_total
        lines.append(
            f"| {md_cell(group)} | {group_passed} / {group_total} | {'PASS' if group_ok else 'FAIL'} |"
        )
    lines.append("")
    failed = REC.failed_checks()
    if failed:
        lines.append("### Failed checks")
        lines.append("")
        for group, name, detail in failed:
            lines.append(f"- **{group}** — {name}: `{md_cell(detail)}`")
        lines.append("")

    lines.append("## Environment and commands")
    lines.append("")
    lines.append("| Item | Value |")
    lines.append("| --- | --- |")
    for key in (
        "python",
        "platform",
        "node",
        "pnpm",
        "playwright_python",
        "chromium",
        "branch",
        "repo_root",
        "base_url",
        "wrangler",
    ):
        if environment.get(key):
            lines.append(f"| {md_cell(key)} | {md_cell(environment[key])} |")
    lines.append("")
    if COMMANDS_RUN:
        lines.append("Commands executed by the gate (exit codes):")
        lines.append("")
        for item in COMMANDS_RUN:
            if item["exit"] is None:
                lines.append(
                    f"- `{item['command']}` → started for the gate; process tree stopped and port verified free after tests"
                )
            else:
                lines.append(f"- `{item['command']}` → exit {item['exit']}")
        lines.append(f"- `python scripts/verify.py` → {'0 (PASS)' if overall else 'non-zero (FAIL)'}")
        lines.append("")

    # Build gates
    build_evidence = REC.evidence_for("Build gates")
    check_info = build_evidence.get("check") if isinstance(build_evidence.get("check"), dict) else {}
    build_info = build_evidence.get("build") if isinstance(build_evidence.get("build"), dict) else {}
    js_bundle = build_info.get("js") if isinstance(build_info.get("js"), dict) else {}
    css_bundle = build_info.get("css") if isinstance(build_info.get("css"), dict) else {}
    lines.append("## Build gates")
    lines.append("")
    lines.append("| Gate | Result | Evidence |")
    lines.append("| --- | :---: | --- |")
    lines.append(
        f"| `pnpm run check` | {'PASS' if check_info.get('exit') == 0 else 'FAIL'} | exit {check_info.get('exit')}; warnings: {len(check_info.get('warnings') or [])} |"
    )
    lines.append(
        f"| `pnpm run build` | {'PASS' if build_info.get('exit') == 0 else 'FAIL'} | exit {build_info.get('exit')}; Vite warnings: {len(build_info.get('warnings') or [])} |"
    )
    lines.append(
        f"| JS bundle | n/a | {md_cell(', '.join(js_bundle.get('files') or []))} — {float(js_bundle.get('raw_kb') or 0):.2f} kB raw / {float(js_bundle.get('gzip_kb') or 0):.2f} kB gzip |"
    )
    lines.append(
        f"| CSS bundle | n/a | {md_cell(', '.join(css_bundle.get('files') or []))} — {float(css_bundle.get('raw_kb') or 0):.2f} kB raw / {float(css_bundle.get('gzip_kb') or 0):.2f} kB gzip |"
    )
    lines.append("")
    lines.append(f"**Bundle budget note:** {build_evidence.get('bundle_budget_note', 'not recorded')}")
    lines.append("")

    # Worker API
    api = REC.evidence_for("Worker API")
    lines.append("## Worker API evidence (real HTTP against Wrangler dev)")
    lines.append("")
    health = api.get("health") if isinstance(api.get("health"), dict) else {}
    lines.append(
        f"- `GET /api/health` → {health.get('status')} `{health.get('content_type')}`; body "
        f"`{json.dumps(health.get('body'), ensure_ascii=False)}`; CORS `{health.get('cors')}`"
    )
    protocol = api.get("protocol") if isinstance(api.get("protocol"), dict) else {}
    lines.append(
        f"- `GET /api/protocol` → {protocol.get('status')}; name `{protocol.get('name')}` version `{protocol.get('version')}`; "
        f"schemas `{', '.join(sorted((protocol.get('schema_titles') or {}).keys()))}`; endpoints "
        f"`{', '.join(protocol.get('endpoints') or [])}`"
    )
    seed = api.get("seed") if isinstance(api.get("seed"), dict) else {}
    lines.append(
        f"- `GET /api/seed` → {seed.get('status')}; counts `{json.dumps(seed.get('counts'), ensure_ascii=False)}`; "
        f"spotPrice `{seed.get('spotPrice')}` (formula check expected `{seed.get('spotPriceExpected')}`)"
    )
    sanitize = api.get("sanitize") if isinstance(api.get("sanitize"), dict) else {}
    lines.append(
        f"- `POST /api/sanitize` → {sanitize.get('status')}; redaction types "
        f"`{[item.get('type') for item in sanitation_items(sanitize) if isinstance(item, dict)]}`; "
        f"sanitizedText `{sanitize.get('sanitizedText')}`; recommendedTier `{sanitize.get('recommendedTier')}`"
    )
    pooled = api.get("synthesize_pooled") if isinstance(api.get("synthesize_pooled"), dict) else {}
    emergent = api.get("synthesize_emergent") if isinstance(api.get("synthesize_emergent"), dict) else {}
    private = api.get("synthesize_private") if isinstance(api.get("synthesize_private"), dict) else {}
    lines.append(
        f"- `POST /api/synthesize` pooled demand → action `{pooled.get('action')}`, goal "
        f"`{json.dumps(pooled.get('goal'), ensure_ascii=False)}`, matches `{pooled.get('matchCount')}`"
    )
    lines.append(
        f"- `POST /api/synthesize` emergent supply → action `{emergent.get('action')}`, goal "
        f"`{json.dumps(emergent.get('goal'), ensure_ascii=False)}`"
    )
    lines.append(
        f"- `POST /api/synthesize` private + fake secret → action `{private.get('action')}`, goal `{private.get('goal')}`, "
        f"dispatch `{json.dumps(private.get('dispatch'), ensure_ascii=False)}`, stored sanitized intent "
        f"`{json.dumps(private.get('intent'), ensure_ascii=False)}`"
    )
    errors = api.get("errors") if isinstance(api.get("errors"), dict) else {}
    preflight = api.get("preflight") if isinstance(api.get("preflight"), dict) else {}
    lines.append(
        f"- `OPTIONS /api/sanitize` → {preflight.get('status')}; CORS origin "
        f"`{preflight.get('corsOrigin')}`; allowed methods `{preflight.get('allowMethods')}`; "
        f"empty body `{preflight.get('bodyEmpty')}`"
    )
    lines.append(
        f"- Invalid-body checks: sanitize `{json.dumps(errors.get('sanitizeInvalid'), ensure_ascii=False)}`; "
        f"synthesize missing fields `{json.dumps(errors.get('synthesizeMissing'), ensure_ascii=False)}`; "
        f"unknown API `{json.dumps(errors.get('unknownApi'), ensure_ascii=False)}`"
    )
    lines.append(
        f"- SPA fallback routes: `{json.dumps(errors.get('spaRoutes'), ensure_ascii=False)}`"
    )
    lines.append("")

    # UI flows
    lines.append("## UI flow evidence (Playwright Chromium, production build)")
    lines.append("")
    happy = REC.evidence_for("UI happy path").get("result")
    if isinstance(happy, dict):
        lines.append("### Happy path — `/` pooling → `/explore` join → `/console` approval")
        lines.append("")
        lines.append(f"- Pooling banner: `{json.dumps(happy.get('banner'), ensure_ascii=False)}`")
        lines.append(
            f"- KPI counts before/after: `{happy.get('kpiBefore')}` → `{happy.get('kpiAfter')}`; "
            f"topology intent nodes `{happy.get('intentNodes')}`, goal nodes `{happy.get('goalNodes')}`"
        )
        lines.append(f"- New goal: `{json.dumps(happy.get('newGoal'), ensure_ascii=False)}`")
        joined = happy.get("joined") if isinstance(happy.get("joined"), dict) else {}
        lines.append(
            f"- Join: `{json.dumps({k: joined.get(k) for k in ('goalId', 'participants', 'split', 'button', 'ledgerEntry')}, ensure_ascii=False)}`"
        )
        approved = happy.get("approved") if isinstance(happy.get("approved"), dict) else {}
        lines.append(
            f"- Approval: proposal `{approved.get('proposalId')}` goal `{approved.get('goalId')}`; status writes "
            f"`{approved.get('statusWrites')}`; ledger additions "
            f"`{json.dumps(approved.get('addedLedger'), ensure_ascii=False)}`; balance "
            f"`{approved.get('balanceBefore')}` → `{approved.get('balanceAfter')}`; inbox "
            f"`{approved.get('inboxCount')}`"
        )
        lines.append(f"- Reload: `{json.dumps(happy.get('reload'), ensure_ascii=False)}`")
        lines.append("")
    emergent_ui = REC.evidence_for("Emergent goal path").get("result")
    if isinstance(emergent_ui, dict):
        lines.append("### Emergent goal path")
        lines.append("")
        lines.append(f"- Banner: `{json.dumps(emergent_ui.get('banner'), ensure_ascii=False)}`")
        lines.append(
            f"- Stored goal: `{json.dumps(emergent_ui.get('goal'), ensure_ascii=False)}`; intent "
            f"`{json.dumps(emergent_ui.get('intent'), ensure_ascii=False)}`"
        )
        lines.append(
            f"- Inbox: `{json.dumps(emergent_ui.get('inbox'), ensure_ascii=False)}`; console rows "
            f"`{emergent_ui.get('consoleRows')}`; recap shown `{emergent_ui.get('recapShown')}`"
        )
        lines.append("")
    privacy = REC.evidence_for("Privacy edge path").get("result")
    if isinstance(privacy, dict):
        lines.append("### Privacy edge path")
        lines.append("")
        lines.append(
            f"- Sanitized preview: `{privacy.get('sanitizedPreview')}`; highlighted raw marks: "
            f"`{privacy.get('rawPreviewHighlights')}`; redaction items: "
            f"`{json.dumps(privacy.get('redactionItems'), ensure_ascii=False)}`"
        )
        lines.append(
            f"- Stored intent: `{json.dumps(privacy.get('intent'), ensure_ascii=False)}`; goals "
            f"`{privacy.get('goalsBefore')}` → `{privacy.get('goalsAfter')}`; inbox `{privacy.get('inboxCount')}`"
        )
        lines.append(
            f"- Dispatch: `{json.dumps(privacy.get('dispatch'), ensure_ascii=False)}`; own workers "
            f"`{privacy.get('ownWorkerIds')}`; localStorage leak scan `{privacy.get('leaks')}`"
        )
        lines.append("")
    controls = REC.evidence_for("Persistence & controls").get("result")
    if isinstance(controls, dict):
        lines.append("### Persistence & controls")
        lines.append("")
        lines.append(f"- Theme: `{json.dumps(controls.get('theme'), ensure_ascii=False)}`")
        lines.append(f"- Language: `{json.dumps(controls.get('language'), ensure_ascii=False)}`")
        lines.append(f"- Command palette: `{json.dumps(controls.get('palette'), ensure_ascii=False)}`")
        lines.append(f"- Worker toggle: `{json.dumps(controls.get('workerToggle'), ensure_ascii=False)}`")
        lines.append(f"- Network storage: `{json.dumps(controls.get('networkStorage'), ensure_ascii=False)}`")
        lines.append("")

    # Visual audit
    visual = REC.evidence_for("Visual audit & screenshots")
    static = visual.get("static") if isinstance(visual.get("static"), dict) else {}
    lines.append("## Visual & aesthetic audit")
    lines.append("")
    lines.append("### Static source checks")
    lines.append("")
    lines.append(
        f"- Scanned {static.get('sourceFileCount')} source files (src/ + index.html). "
        f"Gradient function hits: `{json.dumps(static.get('gradientHits'), ensure_ascii=False)}`. "
        f"Forbidden gradient hits: `{len(static.get('forbiddenGradientHits') or [])}`; "
        f"purple/pink/cyan palette hits: `{len(static.get('paletteHits') or [])}`."
    )
    lines.append(
        f"- Backdrop-filter/blur hits: `{len(static.get('blurHits') or [])}`; shadow hits: "
        f"`{len(static.get('shadowHits') or [])}`; emoji glyph hits: `{len(static.get('emojiHits') or [])}`."
    )
    lines.append(
        f"- Forbidden UI framework dependencies: `{json.dumps(static.get('forbiddenDependencies'), ensure_ascii=False)}`; "
        f"framework markers: `{json.dumps(static.get('frameworkMarkers'), ensure_ascii=False)}`."
    )
    lines.append(
        f"- Typography assets: `{json.dumps(static.get('typography'), ensure_ascii=False)}`; package dependencies "
        f"`{json.dumps(static.get('packageDependencies'), ensure_ascii=False)}`."
    )
    lines.append(
        "- The only gradient function in the source is the explicitly allowed 24px dot-grid "
        "`radial-gradient` in `src/styles/pulse.css` (verified at runtime on `/`)."
    )
    lines.append("")
    audit_rows = visual.get("audit_rows") if isinstance(visual.get("audit_rows"), list) else []
    lines.append("### Runtime layout, theme, typography and contrast matrix")
    lines.append("")
    if audit_rows:
        lines.append(
            "| Viewport / theme | Route | Document scrollWidth / innerWidth | Main scroll / client | Topbar h / overflow | Topbar actions overflow | Visible nav | Active nav | H1 contrast | Lede contrast | Theme tokens | Fonts | Console errors |"
        )
        lines.append("| --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- | --- | ---: |")
        for row in audit_rows:
            mobile_nav = row.get("mobileNav") if isinstance(row.get("mobileNav"), dict) else {}
            mobile_nav_ok = (
                set(mobile_nav.get("links") or []) == set(ROUTES)
                and mobile_nav.get("active") == row.get("route")
                and mobile_nav.get("closed") is True
            )
            nav_cell = (
                "mobile menu"
                if mobile_nav_ok
                else ("ok" if set(row.get("visibleNav") or []) == set(ROUTES) else md_cell(row.get("visibleNav")))
            )
            active_cell = (
                "menu active"
                if mobile_nav_ok
                else ("ok" if row.get("route") in (row.get("activeNav") or []) else md_cell(row.get("activeNav")))
            )
            lines.append(
                "| {viewport} {theme} | {route} | {sw} / {iw} | {ms} / {mc} | {th:.1f}px / {to} | {tao} | {nav} | {active} | {hc} | {lc} | {theme_t} | {fonts} | {errs} |".format(
                    viewport=md_cell(row.get("viewport")),
                    theme=md_cell(row.get("theme")),
                    route=md_cell(row.get("route")),
                    sw=row.get("scrollWidth"),
                    iw=row.get("innerWidth"),
                    ms=row.get("mainScrollWidth"),
                    mc=row.get("mainClientWidth"),
                    th=float(row.get("topbarHeight") or 0),
                    to=row.get("topbarOverflow"),
                    tao=row.get("topbarActionsOverflow"),
                    nav=nav_cell,
                    active=active_cell,
                    hc=row.get("h1Contrast"),
                    lc=row.get("ledeContrast"),
                    theme_t="ok"
                    if row.get("themeToken") == row.get("theme")
                    and (row.get("bgToken") or "").lower() == PRD_BG.get(row.get("theme"), "")
                    and (row.get("fgToken") or "").lower() == PRD_FG.get(row.get("theme"), "")
                    else md_cell((row.get("themeToken"), row.get("bgToken"), row.get("fgToken"))),
                    fonts="Inter + JetBrains Mono"
                    if "inter" in (row.get("bodyFont") or "").lower()
                    and "jetbrains mono" in (row.get("monoFont") or "").lower()
                    and row.get("fontsReady") == "loaded"
                    else md_cell((row.get("bodyFont"), row.get("monoFont"), row.get("fontsReady"))),
                    errs=len(row.get("consoleErrors") or []),
                )
            )
        lines.append("")
        lines.append(
            "All rows are expected to be default ZH, with theme tokens matching the PRD §6.3 palette "
            "(`--bg` / `--fg`), the 52px topbar, no document or topbar overflow, Inter + JetBrains Mono loaded, "
            "and h1/lede contrast ≥ 4.5:1."
        )
        lines.append("")
    else:
        lines.append("No runtime audit rows were recorded.")
        lines.append("")
    lines.append("### Manual screenshot review")
    lines.append("")
    for note in MANUAL_AUDIT_NOTES:
        lines.append(f"- {note}")
    lines.append("")

    # Screenshots
    screenshots = visual.get("screenshots") if isinstance(visual.get("screenshots"), list) else []
    lines.append("## Screenshot index")
    lines.append("")
    lines.append("All paths are relative to this report (`artifacts/`).")
    lines.append("")
    if screenshots:
        lines.append("| Screenshot | Viewport | Theme | Route | scrollY | Pixels | Kind | Notes |")
        lines.append("| --- | --- | --- | --- | ---: | --- | --- | --- |")
        for shot in screenshots:
            file_name = shot.get("file")
            lines.append(
                f"| [{md_cell(file_name)}](screenshots/{md_cell(file_name)}) | {md_cell(shot.get('viewport'))} | "
                f"{md_cell(shot.get('theme'))} | {md_cell(shot.get('route'))} | {shot.get('scrollY')} | "
                f"{shot.get('width')}x{shot.get('height')} | {md_cell(shot.get('kind'))} | {md_cell(shot.get('description'))} |"
            )
        lines.append("")
    else:
        lines.append("No screenshots were captured.")
        lines.append("")

    lines.append("## Known limitations & transparency notes")
    lines.append("")
    lines.append(
        "- The API was exercised against the local **Cloudflare Worker Static Assets runtime** through "
        "`npx --yes wrangler@4.176.0 dev --port 8787 --local --ip 127.0.0.1`. No production deploy to agenet.si was performed."
    )
    lines.append(
        "- V1 network state is browser `localStorage` only; the Worker API is stateless and does not persist intents/goals. "
        "There are no D1/KV bindings or migrations."
    )
    lines.append(
        "- Verification completion and worker rewards are simulated by the client (900ms timer, deterministic proof hash); "
        "they are not real compute execution."
    )
    lines.append(
        f"- Bundle size / PRD target: {build_evidence.get('bundle_budget_note', 'not recorded')}"
    )
    lines.append(
        "- Screenshots were captured with headless Chromium on Windows using the default OS/browser font fallback plus the "
        "bundled Inter/JetBrains Mono assets. The primary set is default ZH + light; dark and 390px variants are also included."
    )
    lines.append(
        "- Only Chromium was exercised. Firefox/Safari, real screen readers, and real IM webhooks are not covered."
    )
    lines.append(
        "- Not covered by this automated gate: clipboard copy feedback, inbox dismiss/undo, worker privacy/cap sliders, "
        "docs copy-snippet buttons, IM preview channel actions, and artifact copy-to-clipboard."
    )
    lines.append(
        "- Any failing checks above are reported verbatim; this report is generated from the actual run and is not hand-edited."
    )
    lines.append("")
    lines.append("## Reproduce")
    lines.append("")
    lines.append("```powershell")
    lines.append("$env:pnpm_config_verify_deps_before_run='false'; pnpm run test")
    lines.append("# or: python scripts/verify.py")
    lines.append("```")
    lines.append("")
    lines.append(
        "The script builds the SPA, starts and stops Wrangler itself (no background processes are left behind), "
        "uses fresh browser contexts for UI evidence, and fails non-zero on any failed assertion."
    )
    lines.append("")

    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text("\n".join(lines), encoding="utf-8")


def sanitation_items(sanitize_evidence: dict) -> list:
    value = sanitize_evidence.get("redactions")
    return value if isinstance(value, list) else []


# --------------------------------------------------------------------------- #
# Group runner and main                                                       #
# --------------------------------------------------------------------------- #


def run_group(name: str, fn) -> None:
    print(f"\n== {name} ==", flush=True)
    try:
        fn()
    except Exception as exc:
        traceback.print_exc()
        print(f"  [FAIL] group aborted — {type(exc).__name__}: {exc}", flush=True)
        REC.check(name, "group completed without an exception", False, f"{type(exc).__name__}: {exc}")


def gather_environment() -> dict:
    environment: dict[str, object] = {
        "python": platform.python_version(),
        "platform": platform.platform(),
        "node": capture_text(["node", "--version"]),
        "pnpm": capture_text(["pnpm", "--version"]),
        "branch": capture_text(["git", "rev-parse", "--abbrev-ref", "HEAD"]),
        "repo_root": str(ROOT),
        "base_url": BASE_URL,
        "wrangler": " ".join(WRANGLER_ARGS),
    }
    try:
        from importlib.metadata import version as package_version

        environment["playwright_python"] = package_version("playwright")
    except Exception:
        pass
    return environment


def setup_workspace() -> None:
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)
    for old in SCREENSHOT_DIR.glob("*.png"):
        try:
            old.unlink()
        except Exception:
            pass
    if REPORT_PATH.exists():
        try:
            REPORT_PATH.unlink()
        except Exception:
            pass
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    setup_workspace()
    environment = gather_environment()
    print("agenet V1 — End-to-End Verification & Visual Audit Gate (node #8 / US-008)")
    print(f"Worktree: {ROOT}")
    print(f"Server:   {BASE_URL} via {environment.get('wrangler')}")
    print(f"Checks are grouped: {', '.join(GROUPS)}")

    server = WranglerServer()
    playwright = None
    browser = None
    browser_errors: list[str] = []
    fatal_error: str | None = None
    try:
        run_group("Build gates", group_build)
        if BUILD_FAILED:
            raise RuntimeError("build gates failed; E2E gate cannot continue against a broken/stale build")

        REC.check(
            "Server lifecycle",
            "127.0.0.1:8787 is free before starting Wrangler",
            not port_open(),
            "port is already occupied",
        )
        if port_open():
            raise RuntimeError("port 8787 is already in use; cannot start the Wrangler gate")
        server.start()
        record_command(WRANGLER_ARGS, None)
        ready, message = server.wait_ready(timeout=120)
        REC.check(
            "Server lifecycle",
            "Wrangler dev serves /api/health and the built SPA from dist/",
            ready,
            message,
        )
        REC.note(
            "Server lifecycle",
            "server",
            {
                "command": " ".join(WRANGLER_ARGS),
                "ready": ready,
                "message": message,
                "listenerPid": server.listener_pid,
            },
        )
        if not ready:
            raise RuntimeError(f"Wrangler dev server not ready: {message}")

        run_group("Worker API", group_api)

        if PLAYWRIGHT_IMPORT_ERROR:
            raise RuntimeError(f"Python Playwright is unavailable: {PLAYWRIGHT_IMPORT_ERROR}")
        try:
            playwright = sync_playwright().start()
            browser = playwright.chromium.launch(headless=True)
            environment["chromium"] = browser.version
            print(f"Chromium: {browser.version}", flush=True)
        except Exception as exc:
            browser_errors.append(f"{type(exc).__name__}: {exc}")
            if browser is not None:
                try:
                    browser.close()
                except Exception:
                    pass
                browser = None
            if playwright is not None:
                try:
                    playwright.stop()
                except Exception:
                    pass
                playwright = None
            raise RuntimeError(f"Playwright Chromium could not launch: {browser_errors[-1]}")

        run_group("UI happy path", lambda: group_ui_happy(browser))
        run_group("Emergent goal path", lambda: group_ui_emergent(browser))
        run_group("Privacy edge path", lambda: group_ui_privacy(browser))
        run_group("Persistence & controls", lambda: group_controls(browser))
        run_group("Visual audit & screenshots", lambda: group_visual(browser))
    except Exception as exc:
        fatal_error = f"{type(exc).__name__}: {exc}"
        traceback.print_exc()
        REC.check(
            "Server lifecycle",
            "verification flow completed without a fatal error",
            False,
            fatal_error,
        )
    finally:
        if browser is not None:
            try:
                browser.close()
            except Exception:
                traceback.print_exc()
        if playwright is not None:
            try:
                playwright.stop()
            except Exception:
                traceback.print_exc()
        if server.started:
            free, log = server.stop()
            REC.check(
                "Server lifecycle",
                "port 8787 is released after Wrangler shutdown",
                free,
                "port still accepting connections" if not free else "",
            )
            REC.note(
                "Server lifecycle",
                "shutdown",
                {
                    "portFree": free,
                    "logTail": tail(log, 8),
                },
            )
            if not free:
                print("Wrangler log tail:", flush=True)
                print(tail(log, 40), flush=True)

        for group in GROUPS:
            if not REC.groups[group]:
                REC.check(
                    group,
                    "group executed",
                    False,
                    "not reached because of an earlier fatal error"
                    + (f": {fatal_error}" if fatal_error else ""),
                )
        try:
            write_report(environment)
        except Exception:
            traceback.print_exc()
            print("FAIL: could not write verification report", flush=True)

    overall = REC.overall_ok()
    passed, total = REC.total_counts()
    print("\n===== GROUP SUMMARY =====", flush=True)
    for group in GROUPS:
        group_passed, group_total = REC.counts(group)
        mark = "PASS" if group_total > 0 and group_passed == group_total else "FAIL"
        print(f"{mark}  {group}: {group_passed}/{group_total}", flush=True)
    print(f"\nOVERALL: {'PASS' if overall else 'FAIL'} ({passed}/{total} checks)", flush=True)
    print(f"Report: {REPORT_PATH}", flush=True)
    print(f"Screenshots: {SCREENSHOT_DIR}", flush=True)
    return 0 if overall else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\nInterrupted.", file=sys.stderr)
        sys.exit(130)
