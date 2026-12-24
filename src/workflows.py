"""Scheduled host and QEMU workflows. Executed serially on this PVE node."""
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
            """)
            con.execute("""UPDATE workflow_runs SET status='interrupted',steps='[]',
              output=output || ? WHERE status IN ('running','queued')""",
                        ("\n服务已重启，请检查宿主机和虚拟机状态后再执行。",))

    @staticmethod
    def stamp():
        return dt.datetime.now().astimezone().isoformat(timespec="seconds")

    def validate(self, data):
        name = data.get("name", "")
        vmid = data.get("vmid")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
            raise ValueError("任务名称须为 1 到 80 字")
        if type(vmid) is not int:
            raise ValueError("请选择虚拟机")
        self.check_guest("qemu", vmid)
        mode = data.get("mode")
        if mode == "boot":
            at, days, date = "", "[]", ""
        else:
            values = self.validate_schedule({
                "name": name, "kind": "qemu", "vmid": vmid, "action": "start",
                "mode": mode, "at": data.get("at"), "days": data.get("days", []),
                "date": data.get("date", ""), "enabled": data.get("enabled", True)})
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
            if kind in POWER:
                if i != len(steps) - 1 or not any(s["type"] == "vm_shutdown" for s in clean):
                    raise ValueError("宿主机电源操作须放在最后，且之前须关闭所选虚拟机")
            if kind in ("host_script", "guest_script"):
                script = step.get("script", "")
                timeout = step.get("timeout", 300)
                if not isinstance(script, str) or not script.strip() or len(script.encode()) > 65536:
                    raise ValueError("脚本不能为空且不能超过 64 KiB")
                if type(timeout) is not int or not 10 <= timeout <= 3600:
                    raise ValueError("脚本超时须为 10 到 3600 秒")
                item.update(script=script, timeout=timeout)
                if kind == "guest_script":
                    shell = step.get("shell", "sh")
                    if shell not in ("sh", "powershell"):
                        raise ValueError("无效的虚拟机脚本语言")
                    item["shell"] = shell
            clean.append(item)
        return (name.strip(), vmid, mode, at, days, date,
                int(bool(data.get("enabled", True))), json.dumps(clean, ensure_ascii=False))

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
            "SELECT id,workflow_id,name,vmid,source,created,status,output FROM workflow_runs ORDER BY id DESC LIMIT 100")]
        return {"workflows": items, "workflow_runs": runs}

    def enqueue(self, con, row, source):
        con.execute("""INSERT INTO workflow_runs(workflow_id,name,vmid,steps,source,created,status)
                    VALUES(?,?,?,?,?,?,'queued')""",
                    (row["id"], row["name"], row["vmid"], row["steps"], source, self.stamp()))

    def api(self, path, data):
        if path == "/api/workflows":
            values = self.validate(data)
            with self.connect() as con:
                con.execute("""INSERT INTO workflows(name,vmid,mode,at,days,date,enabled,steps,last_boot)
                            VALUES(?,?,?,?,?,?,?,?,?)""", (*values, self.boot))
            return 200, {"ok": True}
        match = re.fullmatch(r"/api/workflows/(\d+)/(edit|toggle|delete|run)", path)
        if not match:
            return 404, {"error": "不存在"}
        ident, op = int(match[1]), match[2]
        values = self.validate(data) if op == "edit" else None
        with self.connect() as con:
            con.execute("BEGIN IMMEDIATE")
            row = con.execute("SELECT * FROM workflows WHERE id=?", (ident,)).fetchone()
            if not row:
                return 404, {"error": "任务不存在"}
            if op == "edit":
                con.execute("""UPDATE workflows SET name=?,vmid=?,mode=?,at=?,days=?,date=?,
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

    def vm_state(self, vmid):
        self.check_guest("qemu", vmid)
        out = self.checked(["qm", "status", str(vmid)])
        if "status: running" in out:
            return "running"
        if "status: stopped" in out:
            return "stopped"
        raise RuntimeError("无法确认虚拟机状态：" + out[:200])

    def host_script(self, step):
        import tempfile
        with tempfile.TemporaryFile() as out:
            p = subprocess.Popen(["/bin/sh", "-s"], stdin=subprocess.PIPE, stdout=out,
                                 stderr=subprocess.STDOUT, start_new_session=True,
                                 env={**os.environ, "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
            try:
                p.communicate(step["script"].encode(), timeout=step["timeout"])
            except subprocess.TimeoutExpired:
                os.killpg(p.pid, signal.SIGKILL)
                p.communicate()
                raise RuntimeError("宿主机脚本超时，已终止进程组") from None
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

    def execute_step(self, vmid, step):
        kind = step["type"]
        if kind == "host_script":
            return self.host_script(step)
        if kind == "guest_script":
            return self.guest_script(vmid, step)
        if kind in POWER:
            if self.vm_state(vmid) != "stopped":
                raise RuntimeError("所选虚拟机尚未关闭，取消宿主机电源操作")
            action = "shutdown" if kind == "host_shutdown" else "reboot"
            return self.checked(["pvesh", "create", f"/nodes/{self.node}/status", "--command", action])
        state = self.vm_state(vmid)
        action = kind[3:]
        if (action == "start" and state == "running") or (action == "shutdown" and state == "stopped"):
            return "虚拟机已处于目标状态"
        if action == "reboot" and state != "running":
            raise RuntimeError("虚拟机未运行，无法重启")
        args = ["qm", action, str(vmid)]
        if action in ("shutdown", "reboot"):
            args += ["--timeout", "120"]
        result = self.checked(args, timeout=300)
        if action == "shutdown" and self.vm_state(vmid) != "stopped":
            raise RuntimeError("虚拟机未正常关闭")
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
                        self.check_guest("qemu", row["vmid"])
                        for i, step in enumerate(json.loads(row["steps"]), 1):
                            if self.stop.is_set():
                                raise RuntimeError("服务正在停止")
                            output += f"步骤 {i}：{step['type']}\n"
                            self.update_run(row["id"], "running", output)
                            result = self.execute_step(row["vmid"], step)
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
