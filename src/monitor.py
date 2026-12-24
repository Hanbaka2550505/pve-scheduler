"""Read-only monitoring of the local Proxmox node.

Fast counters are sampled independently of browsers. PVE inventories are
cached separately so a slow pvesh call does not block the sampler.
"""
import json
import math
import os
import subprocess
import threading
import time
from collections import deque
from pathlib import Path

PROC = Path("/proc")
SYS = Path("/sys")
HWMON = SYS / "class/hwmon"
SAMPLE_SECONDS = 5
HISTORY_SECONDS = 15 * 60
GUEST_SECONDS = 15


def read(path, default=None):
    try:
        return path.read_text().strip()
    except (OSError, UnicodeError):
        return default


def numeric(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


def cpu_model():
    for line in (read(PROC / "cpuinfo", "") or "").splitlines():
        key, _, value = line.partition(":")
        if key.strip() == "model name":
            return value.strip()
    return None


def cpu_ticks():
    result = {}
    for line in (PROC / "stat").read_text().splitlines():
        fields = line.split()
        if not fields or (fields[0] != "cpu" and not (
                fields[0].startswith("cpu") and fields[0][3:].isdigit())):
            continue
        # Guest time is included in user/nice; omit it from the total.
        values = list(map(int, fields[1:9]))
        if len(values) < 8:
            values.extend([0] * (8 - len(values)))
        result[fields[0]] = {
            "total": sum(values), "idle": values[3] + values[4],
            "wait": values[4], "user": values[0] + values[1],
            "system": values[2] + values[5] + values[6], "steal": values[7],
        }
    return result


def cpu_delta(current, previous):
    if not previous:
        return {key: None for key in ("percent", "iowait", "user", "system", "steal")}
    total = current["total"] - previous["total"]
    if total <= 0:
        return {key: None for key in ("percent", "iowait", "user", "system", "steal")}

    def ratio(key):
        delta = current[key] - previous[key]
        return round(100 * delta / total, 1) if 0 <= delta <= total else None

    idle = ratio("idle")
    return {"percent": round(100 - idle, 1) if idle is not None else None,
            "iowait": ratio("wait"), "user": ratio("user"),
            "system": ratio("system"), "steal": ratio("steal")}


def memory():
    values = {}
    for line in (PROC / "meminfo").read_text().splitlines():
        key, _, value = line.partition(":")
        if key in {"MemTotal", "MemAvailable", "MemFree", "Buffers", "Cached",
                   "SReclaimable", "Shmem", "SwapTotal", "SwapFree"}:
            values[key] = int(value.split()[0]) * 1024
    total = values["MemTotal"]
    available = values.get("MemAvailable")
    swap_total, swap_free = values.get("SwapTotal"), values.get("SwapFree")
    return {
        "total": total, "available": available,
        "used": max(0, total - available) if available is not None else None,
        "free": values.get("MemFree"), "buffers": values.get("Buffers"),
        "cached": values.get("Cached"), "reclaimable": values.get("SReclaimable"),
        "shared": values.get("Shmem"),
        "swap": {"total": swap_total,
                 "used": max(0, swap_total - swap_free) if swap_total is not None and swap_free is not None else None},
    }


def system_disk():
    disk = os.statvfs("/")
    # Match df's usable capacity, accounting for reserved blocks.
    used = (disk.f_blocks - disk.f_bfree) * disk.f_frsize
    return {"used": used, "total": used + disk.f_bavail * disk.f_frsize, "mount": "/"}


def temperatures():
    packages, entries = [], []
    for device in sorted(HWMON.glob("hwmon*")):
        driver = read(device / "name")
        if driver not in {"coretemp", "k10temp"}:
            continue
        values = []
        for sensor in sorted(device.glob("temp*_input")):
            label = read(sensor.with_name(sensor.name.replace("_input", "_label")))
            try:
                value = int(read(sensor, "")) / 1000
            except ValueError:
                continue
            if label and (label.startswith(("Package id ", "Core ", "Tccd")) or label in {"Tdie", "Tctl"}):
                values.append({"label": label, "c": value})
        entries.extend(values)
        if driver == "coretemp":
            packages.extend(entry for entry in values if entry["label"].startswith("Package id "))
        else:
            package = next((v for name in ("Tdie", "Tctl") for v in values if v["label"] == name), None)
            if package:
                packages.append(package)
    primary = max(packages, key=lambda entry: entry["c"], default=None)
    return {"c": primary["c"] if primary else None,
            "label": primary["label"] if primary else None, "sensors": entries}


def network_counters():
    counters = {}
    for line in (PROC / "net/dev").read_text().splitlines()[2:]:
        name, _, raw = line.partition(":")
        name = name.strip()
        if name == "lo":
            continue
        fields = raw.split()
        if len(fields) >= 16:
            values = list(map(int, fields))
            counters[name] = {"rx_bytes": values[0], "rx_packets": values[1],
                              "rx_errors": values[2], "rx_drops": values[3],
                              "tx_bytes": values[8], "tx_packets": values[9],
                              "tx_errors": values[10], "tx_drops": values[11]}
    return counters


def default_interface(interfaces):
    routes = []
    for line in (read(PROC / "net/route", "") or "").splitlines()[1:]:
        fields = line.split()
        try:
            if (len(fields) >= 8 and fields[0] in interfaces and fields[1] == "00000000"
                    and fields[7] == "00000000" and int(fields[3], 16) & 1):
                routes.append((int(fields[6]), fields[0]))
        except ValueError:
            continue
    return min(routes)[1] if routes else next(iter(interfaces), None)


def disk_counters():
    """Read kernel counters of physical whole disks; no SMART or disk wakeups."""
    rows = {}
    for device in (SYS / "block").glob("*"):
        name = device.name
        try:
            # Exclude partitions, loop, device mapper and other virtual devices.
            if "/devices/virtual/" in device.resolve().as_posix():
                continue
            stat = list(map(int, (device / "stat").read_text().split()))
            size = int(read(device / "size", "0")) * 512
            if len(stat) < 11:
                continue
            rows[name] = {
                "name": name, "model": read(device / "device/model"),
                "size": size or None,
                "rotational": read(device / "queue/rotational"),
                "read_ops": stat[0], "read_bytes": stat[2] * 512,
                "write_ops": stat[4], "write_bytes": stat[6] * 512,
                "busy_ms": stat[9],
            }
        except (OSError, ValueError):
            continue
    return rows


def rate(current, previous, elapsed):
    if previous is None or elapsed is None or elapsed <= 0:
        return None
    delta = current - previous
    return round(delta / elapsed, 1) if delta >= 0 else None


class Monitor:
    def __init__(self, node, address, command, stop, log):
        self.node, self.address, self.command, self.stop, self.log = node, address, command, stop, log
        self.model = None
        self.cpus = os.cpu_count()
        self.lock = threading.Lock()
        self.cache_locks = {key: threading.Lock() for key in ("guests", "storage", "tasks", "network")}
        self.cache = {}
        self.previous_guests = {}
        self.latest = None
        self.history = deque(maxlen=HISTORY_SECONDS // SAMPLE_SECONDS + 1)
        self.previous = None

    def run(self):
        self.model = cpu_model()
        while not self.stop.is_set():
            start = time.monotonic()
            try:
                self.sample()
            except (OSError, ValueError, KeyError) as exc:
                self.log.warning("monitor sample unavailable: %s", exc)
            self.stop.wait(max(0, SAMPLE_SECONDS - (time.monotonic() - start)))

    def sample(self):
        now, wall = time.monotonic(), int(time.time() * 1000)
        ticks, counters, disks = cpu_ticks(), network_counters(), disk_counters()
        before = self.previous
        elapsed = now - before["time"] if before else None
        cpu = cpu_delta(ticks.get("cpu", {}), before["cpu"].get("cpu") if before else None)
        cores = [{"name": name, **cpu_delta(value, before["cpu"].get(name) if before else None)}
                 for name, value in sorted(ticks.items(), key=lambda v: (len(v[0]), v[0])) if name != "cpu"]
        networks = {}
        for name, values in counters.items():
            old = before["network"].get(name) if before else None
            networks[name] = {**values,
                              "rx_bps": rate(values["rx_bytes"], old["rx_bytes"] if old else None, elapsed),
                              "tx_bps": rate(values["tx_bytes"], old["tx_bytes"] if old else None, elapsed)}
        disk_rows = []
        for name, values in disks.items():
            old = before["disks"].get(name) if before else None
            row = dict(values)
            for counter, key in (("read_bytes", "read_bps"), ("write_bytes", "write_bps"),
                                 ("read_ops", "read_iops"), ("write_ops", "write_iops")):
                row[key] = rate(values[counter], old[counter] if old else None, elapsed)
            busy = rate(values["busy_ms"], old["busy_ms"] if old else None, elapsed)
            row["busy_percent"] = min(100, round(busy / 10, 1)) if busy is not None else None
            disk_rows.append(row)
        self.previous = {"time": now, "cpu": ticks, "network": counters, "disks": disks}
        thermal, mem = temperatures(), memory()
        snapshot = {
            "time": wall, "node": self.node, "address": self.address,
            "kernel": os.uname().release,
            "cpu": {"model": self.model, "threads": self.cpus, "cores": cores, **cpu},
            "memory": mem, "disk": system_disk(), "disks": sorted(disk_rows, key=lambda d: d["name"]),
            "temperature": thermal,
            "uptime": int(float((PROC / "uptime").read_text().split()[0])),
            "load": [float(v) for v in (PROC / "loadavg").read_text().split()[:3]],
            "default_interface": default_interface(networks), "interfaces": networks,
        }
        with self.lock:
            self.latest = snapshot
            # Avoid storing hundreds of ephemeral tap/firewall interfaces in every history sample.
            self.history.append({
                "time": wall, "cpu": cpu["percent"], "iowait": cpu["iowait"],
                "memory": round(100 * mem["used"] / mem["total"], 1) if mem["used"] is not None and mem["total"] else None,
                "temperature": thermal["c"],
                "interfaces": {name: [stats["rx_bps"], stats["tx_bps"]]
                               for name, stats in networks.items()
                               if not name.startswith(("veth", "fwbr", "fwln", "fwpr", "tap"))},
            })
            while self.history and self.history[0]["time"] < wall - HISTORY_SECONDS * 1000:
                self.history.popleft()

    def snapshot(self):
        with self.lock:
            latest = self.latest
            return {"host": latest, "history": list(self.history), "interval": SAMPLE_SECONDS,
                    "fresh": latest is not None and 0 <= time.time() - latest["time"] / 1000 < SAMPLE_SECONDS * 3.5}

    def cached(self, key, seconds, fetch):
        with self.cache_locks[key]:
            cached = self.cache.get(key)
            if cached and time.monotonic() < cached["until"]:
                return cached["data"]
            try:
                data = {key: fetch(), "sampled_at": int(time.time() * 1000), "fresh": True}
            except (OSError, ValueError, TypeError, KeyError, subprocess.TimeoutExpired) as exc:
                self.log.warning("monitor %s unavailable: %s", key, exc)
                data = {**(cached["data"] if cached else {key: [], "sampled_at": None}), "fresh": False}
            self.cache[key] = {"until": time.monotonic() + seconds, "data": data}
            return data

    def pve_list(self, *args):
        result = self.command(["pvesh", "get", *args, "--output-format", "json"], timeout=8)
        if result.returncode:
            raise ValueError("pvesh returned an error")
        data = json.loads(result.stdout)
        if not isinstance(data, list):
            raise ValueError("unexpected PVE response")
        return data

    def guests(self):
        return self.cached("guests", GUEST_SECONDS, self._guests)

    def _guests(self):
        items = self.pve_list("/cluster/resources", "--type", "vm")
        now = time.monotonic()
        previous, next_previous, rows = self.previous_guests, {}, []
        for item in items:
            kind = item.get("type")
            if item.get("node") != self.node or kind not in {"qemu", "lxc"} or item.get("template"):
                continue
            vmid, status = int(item["vmid"]), item.get("status", "unknown")
            running = status == "running"
            cpu, uptime = numeric(item.get("cpu")), numeric(item.get("uptime"))
            counters = {key: numeric(item.get(key)) for key in ("diskread", "diskwrite", "netin", "netout")}
            old = previous.get((kind, vmid))
            elapsed = now - old["time"] if old and running and old["uptime"] is not None and uptime is not None and uptime >= old["uptime"] else None
            rates = {}
            for counter, output in (("diskread", "disk_read_bps"), ("diskwrite", "disk_write_bps"),
                                    ("netin", "net_rx_bps"), ("netout", "net_tx_bps")):
                value, earlier = counters[counter], old["counters"].get(counter) if old else None
                rates[output] = rate(value, earlier, elapsed) if value is not None else None
            if running:
                next_previous[(kind, vmid)] = {"time": now, "uptime": uptime, "counters": counters}
            rows.append({
                "id": vmid, "kind": kind, "name": item.get("name") or f"{kind}-{vmid}",
                "status": status, "cpu": round(cpu * 100, 1) if cpu is not None and running else None,
                "maxcpu": numeric(item.get("maxcpu")), "mem": numeric(item.get("mem")) if running else None,
                "maxmem": numeric(item.get("maxmem")), "uptime": uptime if running else None,
                "disk": numeric(item.get("disk")) if kind == "lxc" and running else None,
                "maxdisk": numeric(item.get("maxdisk")), **rates,
            })
        self.previous_guests = next_previous
        return sorted(rows, key=lambda row: row["id"])

    def storage(self):
        return self.cached("storage", 30, self._storage)

    def _storage(self):
        rows = []
        for item in self.pve_list(f"/nodes/{self.node}/storage"):
            rows.append({
                "name": item.get("storage"), "type": item.get("type"),
                "active": bool(item["active"]) if "active" in item else None,
                "enabled": bool(item["enabled"]) if "enabled" in item else None,
                "shared": bool(item.get("shared")), "content": item.get("content"),
                "used": numeric(item.get("used")), "total": numeric(item.get("total")),
                "available": numeric(item.get("avail")),
            })
        return sorted(rows, key=lambda row: str(row["name"] or ""))

    def tasks(self):
        return self.cached("tasks", 30, self._tasks)

    def _tasks(self):
        try:
            items = self.pve_list(f"/nodes/{self.node}/tasks", "--limit", "50", "--source", "all")
        except ValueError:
            # Older PVE versions may not support the source selector.
            items = self.pve_list(f"/nodes/{self.node}/tasks", "--limit", "50")
        return [{"type": item.get("type"), "id": item.get("id"), "user": item.get("user"),
                 "starttime": numeric(item.get("starttime")), "endtime": numeric(item.get("endtime")),
                 "status": item.get("status"), "upid": item.get("upid")} for item in items]

    def network(self):
        return self.cached("network", 30, self._network)

    def _network(self):
        def ip(*args):
            result = self.command(["ip", "-j", *args], timeout=6)
            if result.returncode:
                raise ValueError("ip returned an error")
            value = json.loads(result.stdout)
            if not isinstance(value, list):
                raise ValueError("unexpected ip response")
            return value

        links, addresses = ip("-details", "link", "show"), ip("address", "show")
        ip_by_name = {item.get("ifname"): item for item in addresses}
        names_by_index = {item.get("ifindex"): item.get("ifname") for item in links}
        rows = []
        for link in links:
            name = link.get("ifname")
            if not name or name == "lo":
                continue
            path = SYS / "class/net" / name
            info = link.get("linkinfo") or {}
            kind = info.get("info_kind") or ("physical" if (path / "device").exists() else "virtual")
            master = link.get("master")
            if isinstance(master, int):
                master = names_by_index.get(master)
            addresses_for_link = ip_by_name.get(name, {}).get("addr_info") or []
            ips = [f'{addr.get("local")}/{addr.get("prefixlen")}' for addr in addresses_for_link
                   if addr.get("local") and addr.get("scope") != "link"]
            speed, duplex = None, None
            if (path / "device").exists():
                try:
                    speed = int(read(path / "speed", ""))
                    if speed <= 0:
                        speed = None
                except ValueError:
                    pass
                duplex = read(path / "duplex")
                if duplex not in {"full", "half"}:
                    duplex = None
            rows.append({
                "name": name, "kind": kind, "master": master, "state": link.get("operstate"),
                "mtu": numeric(link.get("mtu")), "mac": link.get("address"),
                "addresses": ips, "speed_mbps": speed, "duplex": duplex,
            })
        return sorted(rows, key=lambda row: row["name"])
