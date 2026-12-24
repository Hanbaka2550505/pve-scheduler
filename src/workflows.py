"""Scheduled host and guest workflows, with reusable scripts."""
import datetime as dt
import json
import logging
import os
from pathlib import Path
import re
import signal
import subprocess
import time

LOG = logging.getLogger("pve-scheduler")
KINDS = ("vm_start", "vm_shutdown", "vm_reboot", "host_script",
         "guest_script", "host_shutdown", "host_reboot")
POWER = ("host_shutdown", "host_reboot")


def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


class Engine:
    def __init__(self, connect, command, check_guest, validate, matches, next_run,
                 node, operation_lock, stop):
        self.connect = connect
        self.command = command
        self.check_guest = check_guest
        self.validate_schedule = validate
        self.matches = matches
        self.next_run = next_run
        self.node = node
        self.lock = operation_lock
        self.stop = stop
        self.boot = boot_id()

    def init(self):
        with self.connect() as con:
            con.executescript("""
              CREATE TABLE IF NOT EXISTS workflows (
                id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                vmid INTEGER NOT NULL, mode TEXT NOT NULL, at TEXT NOT NULL,
                days TEXT NOT NULL, date TEXT NOT NULL, enabled INTEGER NOT NULL,
                steps TEXT NOT NULL, last_slot TEXT, last_boot TEXT);
              CREATE TABLE IF NOT EXISTS workflow_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, workflow_id INTEGER,
                name TEXT NOT NULL, vmid INTEGER NOT NULL, steps TEXT NOT NULL,
                source TEXT NOT NULL, created TEXT NOT NULL, status TEXT NOT NULL,
                output TEXT NOT NULL DEFAULT '');
              CREATE TABLE IF NOT EXISTS scripts (
                id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
                target TEXT NOT NULL, shell TEXT NOT NULL, body TEXT NOT NULL,
                updated TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS scheduler_meta (
                key TEXT PRIMARY KEY, value TEXT NOT NULL);
            """)
            for table in ("workflows", "workflow_runs"):
                columns = {r["name"] for r in con.execute(f"PRAGMA table_info({table})")}
                if "target" not in columns:
                    con.execute(f"ALTER TABLE {table} ADD COLUMN target TEXT NOT NULL DEFAULT 'qemu'")
            if not con.execute("SELECT 1 FROM scheduler_meta WHERE key='import_schedules'").fetchone():
                for row in con.execute("SELECT * FROM schedules").fetchall():
                    steps = json.dumps([{"type": "vm_" + row["action"]}])
                    con.execute("""INSERT INTO workflows(name,vmid,target,mode,at,days,date,enabled,steps,last_slot)
                      VALUES(?,?,?,?,?,?,?,?,?,?)""",
                      (row["name"], row["vmid"], row["kind"], row["mode"], row["at"],
                       row["days"], row["date"], row["enabled"], steps, row["last_slot"]))
                con.execute("INSERT INTO scheduler_meta VALUES('import_schedules','1')")
            con.execute("""UPDATE workflow_runs SET status='interrupted',steps='[]',
              output=output || ? WHERE status IN ('running','queued')""",
                        ("\n服务已重启，请检查宿主机和虚拟机状态后再执行。",))

    @staticmethod
    def stamp():
        return dt.datetime.now().astimezone().isoformat(timespec="seconds")

    def validate(self, data, con):
        name = data.get("name", "")
        vmid = data.get("vmid")
        target = data.get("target", "qemu")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
            raise ValueError("任务名称须为 1 到 80 字")
        if target not in ("host", "qemu", "lxc"):
            raise ValueError("无效的执行对象")
        if target == "host":
            vmid = 0
        else:
            if type(vmid) is not int:
                raise ValueError("请选择客机")
            self.check_guest(target, vmid)
        mode = data.get("mode")
        if mode == "boot":
            at, days, date = "", "[]", ""
        else:
            if target != "host":
                values = self.validate_schedule({
                    "name": name, "kind": target, "vmid": vmid, "action": "start",
                    "mode": mode, "at": data.get("at"), "days": data.get("days", []),
                    "date": data.get("date", ""), "enabled": data.get("enabled", True)})
            else:
                # Reuse time validation without requiring a guest for host-only plans.
                values = self.validate_schedule_time(name, mode, data)
            _, _, _, _, mode, at, days, date, _ = values
        steps = data.get("steps")
        if not isinstance(steps, list) or not 1 <= len(steps) <= 12:
            raise ValueError("请设置 1 到 12 个步骤")
        clean = []
        for i, step in enumerate(steps):
            if not isinstance(step, dict) or step.get("type") not in KINDS:
                raise ValueError("无效的步骤类型")
            kind = step["type"]
            item = {"type": kind}
            if target == "host" and kind in ("vm_start", "vm_shutdown", "vm_reboot", "guest_script"):
                raise ValueError("宿主机计划不能添加客机步骤")
            if kind in POWER:
                if i != len(steps) - 1 or (target != "host" and not any(s["type"] == "vm_shutdown" for s in clean)):
                    raise ValueError("宿主机电源操作须放在最后，且之前须关闭所选虚拟机")
            if kind in ("host_script", "guest_script"):
                script_id = step.get("script_id")
                timeout = step.get("timeout", 300)
                if type(timeout) is not int or not 10 <= timeout <= 3600:
                    raise ValueError("脚本超时须为 10 到 3600 秒")
                if script_id is not None:
                    if type(script_id) is not int:
                        raise ValueError("无效的脚本")
                    saved = con.execute("SELECT * FROM scripts WHERE id=?", (script_id,)).fetchone()
                    expected = "host" if kind == "host_script" else target
                    if not saved or saved["target"] != expected:
                        raise ValueError("脚本不存在或执行对象不匹配")
                    item.update(script_id=script_id, timeout=timeout)
                    clean.append(item)
                    continue
                script = step.get("script", "")
                if not isinstance(script, str) or not script.strip() or len(script.encode()) > 65536:
                    raise ValueError("脚本不能为空且不能超过 64 KiB")
                item.update(script=script, timeout=timeout)
                if kind == "guest_script":
                    shell = step.get("shell", "sh")
                    if shell not in ("sh", "powershell") or (target != "qemu" and shell != "sh"):
                        raise ValueError("无效的虚拟机脚本语言")
                    item["shell"] = shell
            clean.append(item)
        return (name.strip(), vmid, target, mode, at, days, date,
                int(bool(data.get("enabled", True))), json.dumps(clean, ensure_ascii=False))

    @staticmethod
    def validate_schedule_time(name, mode, data):
        at = data.get("at", "")
        if mode not in ("once", "daily", "weekly") or not isinstance(at, str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", at):
            raise ValueError("计划类型或时间无效")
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
        return name, None, None, None, mode, at, json.dumps(days), date, 1

    def state(self, con):
        items = []
        for row in con.execute("SELECT * FROM workflows ORDER BY id DESC"):
            item = dict(row)
            item["steps"] = json.loads(item["steps"])
            item["days"] = json.loads(item["days"])
            item["enabled"] = bool(item["enabled"])
            item["next_run"] = ("下次宿主机启动" if item["enabled"] else None) if item["mode"] == "boot" else self.next_run(row)
            items.append(item)
        runs = [dict(row) for row in con.execute(
            "SELECT id,workflow_id,name,vmid,target,source,created,status,output FROM workflow_runs ORDER BY id DESC LIMIT 100")]
        for row in con.execute("""SELECT id,name,vmid,kind,source,created,status,output
                                FROM runs ORDER BY id DESC LIMIT 100"""):
            item = dict(row)
            item["target"] = item.pop("kind")
            item["legacy"] = True
            runs.append(item)
        runs.sort(key=lambda r: r["created"], reverse=True)
        scripts = [dict(row) for row in con.execute("SELECT * FROM scripts ORDER BY name,id")]
        return {"workflows": items, "workflow_runs": runs[:100], "scripts": scripts}

    def enqueue(self, con, row, source):
        steps = json.loads(row["steps"])
        for step in steps:
            if "script_id" in step:
                saved = con.execute("SELECT * FROM scripts WHERE id=?", (step.pop("script_id"),)).fetchone()
                if not saved:
                    raise ValueError("引用的脚本不存在")
                step.update(script=saved["body"], shell=saved["shell"])
        con.execute("""INSERT INTO workflow_runs(workflow_id,name,vmid,target,steps,source,created,status)
                    VALUES(?,?,?,?,?,?,?,'queued')""",
                    (row["id"], row["name"], row["vmid"], row["target"],
                     json.dumps(steps, ensure_ascii=False), source, self.stamp()))

    def api(self, path, data):
        if path == "/api/workflows":
            with self.connect() as con:
                con.execute("BEGIN IMMEDIATE")
                values = self.validate(data, con)
                con.execute("""INSERT INTO workflows(name,vmid,target,mode,at,days,date,enabled,steps,last_boot)
                            VALUES(?,?,?,?,?,?,?,?,?,?)""", (*values, self.boot))
            return 200, {"ok": True}
        match = re.fullmatch(r"/api/workflows/(\d+)/(edit|toggle|delete|run)", path)
        if not match:
            return 404, {"error": "不存在"}
        ident, op = int(match[1]), match[2]
        with self.connect() as con:
            con.execute("BEGIN IMMEDIATE")
            row = con.execute("SELECT * FROM workflows WHERE id=?", (ident,)).fetchone()
            if not row:
                return 404, {"error": "任务不存在"}
            if op == "edit":
                values = self.validate(data, con)
                con.execute("""UPDATE workflows SET name=?,vmid=?,target=?,mode=?,at=?,days=?,date=?,
                            enabled=?,steps=?,last_boot=? WHERE id=?""", (*values, self.boot, ident))
            elif op == "toggle":
                if not row["enabled"] and row["mode"] == "once" and self.next_run({**dict(row), "enabled": 1}) is None:
                    raise ValueError("单次计划已过期，请编辑日期")
                con.execute("UPDATE workflows SET enabled=1-enabled,last_boot=? WHERE id=?", (self.boot, ident))
            elif op == "delete":
                con.execute("DELETE FROM workflows WHERE id=?", (ident,))
            else:
                self.enqueue(con, row, "manual")
        return 200, {"ok": True}

    def scripts_api(self, path, data):
        match = re.fullmatch(r"/api/scripts/(\d+)/(edit|delete)", path)
        if path != "/api/scripts" and not match:
            return 404, {"error": "不存在"}
        with self.connect() as con:
            con.execute("BEGIN IMMEDIATE")
            if match:
                ident, op = int(match[1]), match[2]
                saved = con.execute("SELECT * FROM scripts WHERE id=?", (ident,)).fetchone()
                if not saved:
                    return 404, {"error": "脚本不存在"}
                if op == "delete":
                    for row in con.execute("SELECT steps FROM workflows"):
                        if any(s.get("script_id") == ident for s in json.loads(row["steps"])):
                            raise ValueError("脚本已被计划引用，请先移除引用")
                    con.execute("DELETE FROM scripts WHERE id=?", (ident,))
                    return 200, {"ok": True}
            name, target, shell, body = (data.get(k) for k in ("name", "target", "shell", "body"))
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
                raise ValueError("脚本名称须为 1 到 80 字")
            if target not in ("host", "qemu", "lxc") or shell not in ("sh", "powershell"):
                raise ValueError("无效的执行对象或语言")
            if target != "qemu" and shell != "sh":
                raise ValueError("宿主机和容器仅支持 /bin/sh")
            if not isinstance(body, str) or not body.strip() or len(body.encode()) > 65536:
                raise ValueError("脚本不能为空且不能超过 64 KiB")
            if match:
                if target != saved["target"] or shell != saved["shell"]:
                    raise ValueError("已保存脚本的执行对象和语言不可修改")
                con.execute("UPDATE scripts SET name=?,body=?,updated=? WHERE id=?",
                            (name.strip(), body, self.stamp(), ident))
            else:
                if con.execute("SELECT count(*) FROM scripts").fetchone()[0] >= 100:
                    raise ValueError("脚本库最多保存 100 个脚本")
                con.execute("INSERT INTO scripts(name,target,shell,body,updated) VALUES(?,?,?,?,?)",
                            (name.strip(), target, shell, body, self.stamp()))
        return 200, {"ok": True}

    def tick(self, now):
        slot = now.strftime("%Y-%m-%d %H:%M")
        with self.connect() as con:
            con.execute("BEGIN IMMEDIATE")
            for row in con.execute("SELECT * FROM workflows WHERE enabled=1").fetchall():
                due = row["last_boot"] != self.boot if row["mode"] == "boot" else (
                    self.matches(row, now) and row["last_slot"] != slot)
                if due:
                    self.enqueue(con, row, "boot" if row["mode"] == "boot" else "schedule")
                    con.execute("UPDATE workflows SET last_slot=?,last_boot=?,enabled=? WHERE id=?",
                                (slot, self.boot, 0 if row["mode"] == "once" else 1, row["id"]))

    def checked(self, args, timeout=30):
        p = self.command(args, timeout=timeout)
        if p.returncode:
            raise RuntimeError((p.stderr or p.stdout or "PVE 命令失败").strip()[-4000:])
        return p.stdout

    def vm_state(self, vmid, target="qemu"):
        self.check_guest(target, vmid)
        binary = "qm" if target == "qemu" else "pct"
        out = self.checked([binary, "status", str(vmid)])
        if "status: running" in out:
            return "running"
        if "status: stopped" in out:
            return "stopped"
        raise RuntimeError("无法确认虚拟机状态：" + out[:200])

    def run_shell(self, args, step):
        import tempfile
        with tempfile.TemporaryFile() as out:
            p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=out,
                                 stderr=subprocess.STDOUT, start_new_session=True,
                                 env={**os.environ, "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
            try:
                p.communicate(step["script"].encode(), timeout=step["timeout"])
            except subprocess.TimeoutExpired:
                os.killpg(p.pid, signal.SIGKILL)
                p.communicate()
                raise RuntimeError("脚本超时，已终止宿主机上的执行进程组；请检查容器内进程") from None
            out.seek(0, 2)
            out.seek(max(0, out.tell() - 16000))
            result = out.read().decode(errors="replace")
            if p.returncode:
                raise RuntimeError(f"脚本退出码 {p.returncode}：{result}")
            return result

    def guest_script(self, vmid, step):
        if self.vm_state(vmid) != "running":
            raise RuntimeError("虚拟机未运行，请先添加启动步骤")
        # Wait for the agent before sending the script; never resubmit a started script.
        deadline = time.monotonic() + 120
        while True:
            p = self.command(["qm", "guest", "cmd", str(vmid), "get-osinfo"], timeout=15)
            if p.returncode == 0:
                break
            if time.monotonic() >= deadline:
                raise RuntimeError("QEMU Guest Agent 未就绪")
            if self.stop.wait(3):
                raise RuntimeError("服务停止")
        shell = ["/bin/sh", "-s"] if step.get("shell", "sh") == "sh" else [
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "-"]
        p = subprocess.run(["qm", "guest", "exec", str(vmid), "--pass-stdin", "1",
                            "--synchronous", "0", "--", *shell],
                           input=step["script"], capture_output=True, text=True, timeout=30,
                           env={**os.environ, "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
        if p.returncode:
            raise RuntimeError((p.stderr or p.stdout or "虚拟机脚本启动失败")[-4000:])
        pid = json.loads(p.stdout)["pid"]
        deadline = time.monotonic() + step["timeout"]
        while time.monotonic() < deadline and not self.stop.is_set():
            status = json.loads(self.checked(["qm", "guest", "exec-status", str(vmid), str(pid)]))
            if status.get("exited"):
                output = (status.get("out-data", "") + "\n" + status.get("err-data", ""))[-16000:]
                if status.get("exitcode") != 0:
                    raise RuntimeError(f"虚拟机脚本退出码 {status.get('exitcode', '未知')}：{output}")
                return output
            self.stop.wait(2)
        raise RuntimeError(f"等待虚拟机脚本超时或服务停止；客机内进程 PID {pid} 可能仍在运行")

    def execute_step(self, vmid, target, step):
        kind = step["type"]
        if kind == "host_script":
            return self.run_shell(["/bin/sh", "-s"], step)
        if kind == "guest_script":
            if target == "lxc":
                if self.vm_state(vmid, target) != "running":
                    raise RuntimeError("容器未运行，请先添加启动步骤")
                return self.run_shell(["pct", "exec", str(vmid), "--keep-env", "0", "--", "/bin/sh", "-s"], step)
            return self.guest_script(vmid, step)
        if kind in POWER:
            if target != "host" and self.vm_state(vmid, target) != "stopped":
                raise RuntimeError("所选客机尚未关闭，取消宿主机电源操作")
            action = "shutdown" if kind == "host_shutdown" else "reboot"
            return self.checked(["pvesh", "create", f"/nodes/{self.node}/status", "--command", action])
        state = self.vm_state(vmid, target)
        action = kind[3:]
        if (action == "start" and state == "running") or (action == "shutdown" and state == "stopped"):
            return "虚拟机已处于目标状态"
        if action == "reboot" and state != "running":
            raise RuntimeError("虚拟机未运行，无法重启")
        args = ["qm" if target == "qemu" else "pct", action, str(vmid)]
        if action in ("shutdown", "reboot"):
            args += ["--timeout", "120"]
        result = self.checked(args, timeout=300)
        if action == "shutdown" and self.vm_state(vmid, target) != "stopped":
            raise RuntimeError("客机未正常关闭")
        return result

    def update_run(self, ident, status, output):
        with self.connect() as con:
            con.execute("""UPDATE workflow_runs SET status=?,output=?,
                        steps=CASE WHEN ? IN ('success','failed','submitted') THEN '[]' ELSE steps END
                        WHERE id=?""",
                        (status, output[-32000:], status, ident))

    def worker(self):
        while not self.stop.is_set():
            try:
                with self.connect() as con:
                    con.execute("BEGIN IMMEDIATE")
                    row = con.execute("SELECT * FROM workflow_runs WHERE status='queued' ORDER BY id LIMIT 1").fetchone()
                    if row:
                        con.execute("UPDATE workflow_runs SET status='running' WHERE id=?", (row["id"],))
                if not row:
                    self.stop.wait(1)
                    continue
                output, status = "", "success"
                with self.lock:
                    try:
                        if row["target"] != "host":
                            self.check_guest(row["target"], row["vmid"])
                        for i, step in enumerate(json.loads(row["steps"]), 1):
                            if self.stop.is_set():
                                raise RuntimeError("服务正在停止")
                            output += f"步骤 {i}：{step['type']}\n"
                            self.update_run(row["id"], "running", output)
                            result = self.execute_step(row["vmid"], row["target"], step)
                            output += (result or "完成") + "\n"
                            if step["type"] in POWER:
                                status = "submitted"
                            self.update_run(row["id"], "running", output)
                    except Exception as exc:
                        status = "failed"
                        output += "失败：" + str(exc)
                    self.update_run(row["id"], status, output)
                    if status == "submitted":
                        # Keep other scheduled operations from starting while the node shuts down.
                        self.stop.wait(90)
            except Exception:
                LOG.exception("Workflow worker failed")
                self.stop.wait(2)
