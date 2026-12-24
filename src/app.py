#!/usr/bin/env python3
"""Local Proxmox guest scheduler. Python 3.9+, standard library only."""
import datetime as dt
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import ssl
import subprocess
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from auth import PASSWORD_FILE, verify_password
from workflows import Engine

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("PVE_SCHEDULER_DATA", "/var/lib/pve-scheduler"))
DB = DATA / "scheduler.db"
PORT = 8765
BIND = os.environ.get("PVE_SCHEDULER_BIND", "127.0.0.1")
SENSOR_ALLOW = {item.strip() for item in os.environ.get("PVE_SCHEDULER_SENSOR_ALLOW", "").split(",") if item.strip()}
NODE = os.uname().nodename.split(".")[0]
SESSIONS = {}
SESSION_LOCK = threading.Lock()
LOGIN_LOCK = threading.Lock()
LOGIN_FAILURES = {}
PASSWORD_WORKERS = threading.BoundedSemaphore(4)
GUEST_LOCK = threading.Lock()
OPERATION_LOCK = threading.Lock()
GUEST_CACHE = (0, [])
STOP = threading.Event()
LOG = logging.getLogger("pve-scheduler")


def connect():
    con = sqlite3.connect(DB, timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA busy_timeout=15000")
    return con


def init_db():
    DATA.mkdir(parents=True, exist_ok=True, mode=0o700)
    with connect() as con:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript("""
        CREATE TABLE IF NOT EXISTS schedules (
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL,
          vmid INTEGER NOT NULL, action TEXT NOT NULL, mode TEXT NOT NULL,
          at TEXT NOT NULL, days TEXT NOT NULL, date TEXT NOT NULL,
          enabled INTEGER NOT NULL, last_slot TEXT);
        CREATE TABLE IF NOT EXISTS runs (
          id INTEGER PRIMARY KEY, schedule_id INTEGER, name TEXT NOT NULL,
          kind TEXT NOT NULL, vmid INTEGER NOT NULL, action TEXT NOT NULL,
          source TEXT NOT NULL, created TEXT NOT NULL, started TEXT,
          finished TEXT, status TEXT NOT NULL, output TEXT NOT NULL DEFAULT '');
        """)
        con.execute("UPDATE runs SET status='interrupted', finished=?, output=output || ? WHERE status='running'",
                    (stamp(), "\nService restarted; check guest state before retrying."))


def stamp():
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def command(args, timeout=30):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout,
                          env={**os.environ, "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"},
                          stdin=subprocess.DEVNULL, check=False)


def guests():
    global GUEST_CACHE
    with GUEST_LOCK:
        if time.monotonic() - GUEST_CACHE[0] < 15:
            return GUEST_CACHE[1]
        result = []
        for kind, endpoint in (("qemu", "qemu"), ("lxc", "lxc")):
            p = command(["pvesh", "get", f"/nodes/{NODE}/{endpoint}", "--output-format", "json"])
            if p.returncode:
                raise RuntimeError(p.stderr.strip() or "无法读取 PVE 客机列表")
            for item in json.loads(p.stdout):
                result.append({"kind": kind, "vmid": int(item["vmid"]),
                               "name": item.get("name") or f'{kind}-{item["vmid"]}',
                               "template": bool(item.get("template")),
                               "status": item.get("status", "unknown")})
        result.sort(key=lambda x: x["vmid"])
        GUEST_CACHE = (time.monotonic(), result)
        return result


def check_guest(kind, vmid):
    if kind not in ("qemu", "lxc") or not isinstance(vmid, int) or not 100 <= vmid <= 999999999:
        raise ValueError("无效的客机")
    if not any(g["kind"] == kind and g["vmid"] == vmid and not g["template"] for g in guests()):
        raise ValueError("客机不存在于当前节点")


def validate(data):
    name = str(data.get("name", "")).strip()
    if not 1 <= len(name) <= 80:
        raise ValueError("任务名称须为 1 到 80 字")
    kind = data.get("kind")
    vmid = data.get("vmid")
    if type(vmid) is not int:
        raise ValueError("请选择客机")
    check_guest(kind, vmid)
    action = data.get("action")
    mode = data.get("mode")
    at = data.get("at", "")
    if action not in ("start", "shutdown", "reboot") or mode not in ("once", "daily", "weekly"):
        raise ValueError("无效的操作或计划类型")
    if not isinstance(at, str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", at):
        raise ValueError("时间格式须为 HH:MM")
    days = data.get("days", [])
    if not isinstance(days, list) or any(type(d) is not int or d not in range(7) for d in days):
        raise ValueError("无效的星期")
    days = sorted(set(days)) if mode == "weekly" else []
    if mode == "weekly" and not days:
        raise ValueError("请至少选择一天")
    date = data.get("date", "") if mode == "once" else ""
    if mode == "once":
        try:
            when = dt.datetime.strptime(date + " " + at, "%Y-%m-%d %H:%M")
        except (ValueError, TypeError):
            raise ValueError("日期格式无效") from None
        if when < dt.datetime.now().replace(second=0, microsecond=0):
            raise ValueError("单次计划时间不能早于当前时间")
    return (name, kind, vmid, action, mode, at, json.dumps(days), date,
            int(bool(data.get("enabled", True))))


def matches(row, now):
    if not row["enabled"] or row["at"] != now.strftime("%H:%M"):
        return False
    if row["mode"] == "once":
        return row["date"] == now.strftime("%Y-%m-%d")
    if row["mode"] == "weekly":
        return now.weekday() in json.loads(row["days"])
    return True


def next_run(row, now=None):
    now = now or dt.datetime.now()
    if not row["enabled"]:
        return None
    if row["mode"] == "once":
        value = row["date"] + " " + row["at"]
        return value if dt.datetime.strptime(value, "%Y-%m-%d %H:%M") >= now.replace(second=0, microsecond=0) else None
    for offset in range(8):
        day = now.date() + dt.timedelta(days=offset)
        candidate = dt.datetime.combine(day, dt.time.fromisoformat(row["at"]))
        slot = candidate.strftime("%Y-%m-%d %H:%M")
        if candidate >= now.replace(second=0, microsecond=0) and matches(row, candidate) and row["last_slot"] != slot:
            return slot
    return None


def enqueue(con, row, source):
    con.execute("""INSERT INTO runs(schedule_id,name,kind,vmid,action,source,created,status)
                   VALUES(?,?,?,?,?,?,?,'queued')""",
                (row["id"], row["name"], row["kind"], row["vmid"], row["action"], source, stamp()))


def scheduler():
    while not STOP.is_set():
        try:
            engine.tick(dt.datetime.now())
        except Exception:
            LOG.exception("Scheduler tick failed")
        STOP.wait(5)


def worker():
    while not STOP.is_set():
        try:
            with connect() as con:
                con.execute("BEGIN IMMEDIATE")
                row = con.execute("""SELECT q.* FROM runs q WHERE q.status='queued'
                  AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.status='running'
                                  AND r.kind=q.kind AND r.vmid=q.vmid)
                  ORDER BY q.id LIMIT 1""").fetchone()
                if row:
                    con.execute("UPDATE runs SET status='running', started=? WHERE id=?", (stamp(), row["id"]))
            if not row:
                STOP.wait(1)
                continue
            try:
                with OPERATION_LOCK:
                    check_guest(row["kind"], row["vmid"])
                    binary = "qm" if row["kind"] == "qemu" else "pct"
                    args = [binary, row["action"], str(row["vmid"])]
                    if row["action"] in ("shutdown", "reboot"):
                        args += ["--timeout", "120"]
                    proc = command(args, timeout=300)
                status = "success" if proc.returncode == 0 else "failed"
                output = (proc.stdout + "\n" + proc.stderr).strip()[-16000:]
                if not output:
                    output = f"命令退出码 {proc.returncode}"
            except subprocess.TimeoutExpired:
                status, output = "failed", "命令超时；请在 PVE 检查客机状态后重试。"
            except Exception as exc:
                status, output = "failed", str(exc)[:16000]
            with connect() as con:
                con.execute("UPDATE runs SET status=?, output=?, finished=? WHERE id=?",
                            (status, output, stamp(), row["id"]))
        except Exception:
            LOG.exception("Worker failed")
            STOP.wait(2)


def schedule_json(row):
    item = dict(row)
    item["days"] = json.loads(item["days"])
    item["next_run"] = next_run(row)
    item["enabled"] = bool(item["enabled"])
    return item


class Handler(BaseHTTPRequestHandler):
    server_version = "PVE-Scheduler"

    def log_message(self, fmt, *args):
        LOG.info("%s %s", self.client_address[0], fmt % args)

    def send(self, status, body, content_type="application/json; charset=utf-8", cookie=None):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def session(self):
        try:
            c = SimpleCookie(self.headers.get("Cookie", ""))
            key = c["pves_session"].value
            with SESSION_LOCK:
                value = SESSIONS.get(key)
                if value and value[0] > time.monotonic():
                    return key, value[1]
                SESSIONS.pop(key, None)
        except (KeyError, ValueError):
            pass
        return None, None

    def allowed_host(self):
        return self.headers.get("Host", "") in (f"{BIND}:{PORT}", f"127.0.0.1:{PORT}", f"localhost:{PORT}")

    def body(self):
        size = int(self.headers.get("Content-Length", "0"))
        if size < 0 or size > 1048576:
            raise ValueError("请求过大")
        if self.headers.get_content_type() != "application/json":
            raise ValueError("需要 JSON 请求")
        value = json.loads(self.rfile.read(size))
        if not isinstance(value, dict):
            raise ValueError("需要 JSON 对象")
        return value

    def do_GET(self):
        if not self.allowed_host():
            return self.send(403, {"error": "Host 不允许"})
        path = urlsplit(self.path).path
        assets = {"/": ("index.html", "text/html; charset=utf-8"),
                  "/workflows.js": ("workflows.js", "text/javascript; charset=utf-8"),
                  "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                  "/style.css": ("style.css", "text/css; charset=utf-8")}
        if path in assets:
            file, mime = assets[path]
            return self.send(200, (ROOT / "ui" / file).read_bytes(), mime)
        if path == "/api/host/temperature":
            if not SENSOR_ALLOW or self.client_address[0] not in SENSOR_ALLOW:
                return self.send(403, {"error": "来源地址不在温度只读白名单"})
            supplied = self.headers.get("Authorization", "")
            try:
                expected = (DATA / "sensor-token").read_text().strip()
            except OSError:
                return self.send(503, {"error": "温度接口未配置"})
            if not hmac.compare_digest(supplied.encode(), ("Bearer " + expected).encode()):
                return self.send(401, {"error": "温度接口令牌错误"})
            try:
                result = command(["sensors", "-j"], timeout=5)
                if result.returncode:
                    raise RuntimeError(result.stderr.strip() or "sensors 命令失败")
                devices = json.loads(result.stdout)
                cpu = next((value for key, value in devices.items()
                            if key.startswith("coretemp-isa-") and isinstance(value, dict)), None)
                if cpu is None:
                    raise RuntimeError("未找到 CPU coretemp 传感器")
                package = next((value for key, value in cpu.items()
                                if key.startswith("Package id ") and isinstance(value, dict)), None)
                core_temps = [float(value) for key, sensor in cpu.items()
                              if key.startswith("Core ") and isinstance(sensor, dict)
                              for label, value in sensor.items() if label.endswith("_input")
                              and isinstance(value, (int, float))]
                package_c = next((float(value) for key, value in package.items()
                                  if key.endswith("_input") and isinstance(value, (int, float))), None) if package else None
                if package_c is None and not core_temps:
                    raise RuntimeError("CPU 温度传感器没有有效读数")
                return self.send(200, {"package_c": package_c, "cores_c": core_temps,
                                       "source": "PVE coretemp", "time": stamp()})
            except (OSError, ValueError, TypeError, RuntimeError, json.JSONDecodeError) as exc:
                return self.send(503, {"error": str(exc)})
        key, csrf = self.session()
        if not key:
            return self.send(401, {"error": "请登录"})
        try:
            if path == "/api/state":
                with connect() as con:
                    workflow_state = engine.state(con)
                return self.send(200, {"guests": guests(),
                                       "node": NODE, "time": stamp(), "csrf": csrf, **workflow_state})
            return self.send(404, {"error": "不存在"})
        except Exception as exc:
            LOG.exception("GET failed")
            return self.send(503, {"error": str(exc)})

    def do_POST(self):
        if not self.allowed_host():
            return self.send(403, {"error": "Host 不允许"})
        origin = self.headers.get("Origin")
        if origin and origin != "https://" + self.headers.get("Host", ""):
            return self.send(403, {"error": "Origin 不允许"})
        path = urlsplit(self.path).path
        try:
            data = self.body()
            if path == "/api/login":
                address = self.client_address[0]
                now = time.monotonic()
                with LOGIN_LOCK:
                    failures, until = LOGIN_FAILURES.get(address, (0, 0))
                    if until <= now:
                        LOGIN_FAILURES.pop(address, None)
                        failures = 0
                    if failures >= 5:
                        return self.send(429, {"error": "登录失败次数过多，请一分钟后重试"})
                if not PASSWORD_WORKERS.acquire(blocking=False):
                    return self.send(429, {"error": "登录请求过多，请稍后重试"})
                try:
                    valid = verify_password(data.get("password", ""))
                finally:
                    PASSWORD_WORKERS.release()
                with LOGIN_LOCK:
                    if not valid:
                        count, deadline = LOGIN_FAILURES.get(address, (0, 0))
                        if deadline <= now:
                            count, deadline = 0, now + 60
                        if len(LOGIN_FAILURES) >= 4096 and address not in LOGIN_FAILURES:
                            LOGIN_FAILURES.pop(next(iter(LOGIN_FAILURES)))
                        LOGIN_FAILURES[address] = (count + 1, deadline)
                    else:
                        LOGIN_FAILURES.pop(address, None)
                if not valid:
                    return self.send(401, {"error": "密码错误"})
                key, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
                with SESSION_LOCK:
                    now = time.monotonic()
                    for k in list(SESSIONS):
                        if SESSIONS[k][0] <= now:
                            del SESSIONS[k]
                    SESSIONS[key] = (now + 28800, csrf)
                return self.send(200, {"ok": True}, cookie=f"pves_session={key}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800")
            key, csrf = self.session()
            if not key or not hmac.compare_digest(self.headers.get("X-CSRF-Token", ""), csrf):
                return self.send(403, {"error": "会话已过期，请重新登录"})
            if path == "/api/logout":
                with SESSION_LOCK:
                    SESSIONS.pop(key, None)
                return self.send(200, {"ok": True}, cookie="pves_session=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")
            if path == "/api/workflows" or path.startswith("/api/workflows/"):
                status, result = engine.api(path, data)
                return self.send(status, result)
            if path == "/api/scripts" or path.startswith("/api/scripts/"):
                status, result = engine.scripts_api(path, data)
                return self.send(status, result)
            if path == "/api/schedules" or path.startswith("/api/schedules/"):
                return self.send(410, {"error": "计划已合并，请刷新页面"})
            return self.send(404, {"error": "不存在"})
        except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
            return self.send(400, {"error": str(exc)})
        except Exception as exc:
            LOG.exception("POST failed")
            return self.send(503, {"error": str(exc)})


class TLSServer(ThreadingHTTPServer):
    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(30)
        return self.tls_context.wrap_socket(sock, server_side=True,
                                            do_handshake_on_connect=False), address


engine = Engine(connect, command, check_guest, validate, matches, next_run,
                NODE, OPERATION_LOCK, STOP)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    init_db()
    engine.init()
    if not PASSWORD_FILE.is_file():
        raise SystemExit("Missing administrator password; run install.sh first")
    for target in (scheduler, worker, worker, engine.worker):
        threading.Thread(target=target, daemon=True).start()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(DATA / "tls.crt", DATA / "tls.key")
    server = TLSServer((BIND, PORT), Handler)
    server.tls_context = context
    LOG.info("Listening on https://%s:%s", BIND, PORT)
    try:
        server.serve_forever()
    finally:
        STOP.set()
        server.server_close()


if __name__ == "__main__":
    main()
