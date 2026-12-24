"""Read-only statistics for the local Proxmox node."""
import json
import math
import os
import subprocess
import threading
import time
from collections import deque
from pathlib import Path

PROC = Path("/proc")
HWMON = Path("/sys/class/hwmon")
SAMPLE_SECONDS = 5
HISTORY_SECONDS = 15 * 60
GUEST_SECONDS = 15


def cpu_model():
    try:
        for line in (PROC / "cpuinfo").read_text().splitlines():
            key, _, value = line.partition(":")
            if key.strip() == "model name":
                return value.strip()
    except OSError:
        pass
    return None


def cpu_ticks():
    with (PROC / "stat").open() as stream:
        # The guest fields are already included in user and nice.
        ticks = list(map(int, stream.readline().split()[1:9]))
    return sum(ticks), sum(ticks[3:5])


def memory():
    values = {}
    for line in (PROC / "meminfo").read_text().splitlines():
        key, _, value = line.partition(":")
        if key in ("MemTotal", "MemAvailable"):
            values[key] = int(value.split()[0]) * 1024
    total = values["MemTotal"]
    return {"used": max(0, total - values["MemAvailable"]), "total": total}


def system_disk():
    disk = os.statvfs("/")
    # Match the capacity shown by df, accounting for reserved blocks.
    used = (disk.f_blocks - disk.f_bfree) * disk.f_frsize
    return {"used": used, "total": used + disk.f_bavail * disk.f_frsize, "mount": "/"}


def temperatures():
    packages, entries = [], []
    for device in sorted(HWMON.glob("hwmon*")):
        try:
            driver = (device / "name").read_text().strip()
        except OSError:
            continue
        if driver not in {"coretemp", "k10temp"}:
            continue
        values = []
        for sensor in sorted(device.glob("temp*_input")):
            try:
                label = sensor.with_name(sensor.name.replace("_input", "_label")).read_text().strip()
                value = int(sensor.read_text().strip()) / 1000
            except (OSError, ValueError):
                continue
            if label.startswith(("Package id ", "Core ", "Tccd")) or label in {"Tdie", "Tctl"}:
                values.append({"label": label, "c": value})
        entries.extend(values)
        if driver == "coretemp":
            packages.extend(entry for entry in values if entry["label"].startswith("Package id "))
        else:
            for label in ("Tdie", "Tctl"):
                package = next((entry for entry in values if entry["label"] == label), None)
                if package is not None:
                    packages.append(package)
                    break
    primary = max(packages, key=lambda entry: entry["c"], default=None)
    return {"c": primary["c"] if primary else None,
            "label": primary["label"] if primary else None, "sensors": entries}


def network_counters():
    counters = {}
    for line in (PROC / "net/dev").read_text().splitlines()[2:]:
        name, _, raw = line.partition(":")
        name = name.strip()
        if name == "lo" or name.startswith(("veth", "fwbr", "fwln", "fwpr", "tap")):
            continue
        fields = raw.split()
        if len(fields) >= 16:
            counters[name] = (int(fields[0]), int(fields[8]))
    return counters


def default_interface(interfaces):
    routes = []
    for line in (PROC / "net/route").read_text().splitlines()[1:]:
        fields = line.split()
        if (len(fields) >= 8 and fields[0] in interfaces and fields[1] == "00000000"
                and fields[7] == "00000000" and int(fields[3], 16) & 1):
            routes.append((int(fields[6]), fields[0]))
    return min(routes)[1] if routes else next(iter(interfaces), None)


def numeric(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


class Monitor:
    def __init__(self, node, address, command, stop, log):
        self.node, self.address, self.command, self.stop, self.log = node, address, command, stop, log
        self.model = None
        self.cpus = os.cpu_count()
        self.lock = threading.Lock()
        self.guest_lock = threading.Lock()
        self.latest = None
        self.history = deque(maxlen=HISTORY_SECONDS // SAMPLE_SECONDS + 1)
        self.previous = None
        self.guests_until = 0
        self.guest_cache = {"guests": [], "sampled_at": None, "fresh": False}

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
        now = time.monotonic()
        wall = int(time.time() * 1000)
        ticks, counters = cpu_ticks(), network_counters()
        cpu, networks = None, {}
        before = self.previous
        if before:
            dticks, didle = ticks[0] - before[1][0], ticks[1] - before[1][1]
            if dticks > 0 and 0 <= didle <= dticks:
                cpu = round(100 * (dticks - didle) / dticks, 1)
        for name, (rx, tx) in counters.items():
            rates = {"rx_bps": None, "tx_bps": None}
            if before and name in before[2] and now > before[0]:
                elapsed = now - before[0]
                for key, delta in zip(rates, (rx - before[2][name][0], tx - before[2][name][1])):
                    if delta >= 0:
                        rates[key] = round(delta / elapsed, 1)
            networks[name] = {"rx_bytes": rx, "tx_bytes": tx, **rates}
        self.previous = (now, ticks, counters)
        thermal = temperatures()
        snapshot = {
            "time": wall, "node": self.node, "address": self.address,
            "cpu": {"model": self.model, "threads": self.cpus, "percent": cpu},
            "memory": memory(), "disk": system_disk(), "temperature": thermal,
            "uptime": int(float((PROC / "uptime").read_text().split()[0])),
            "load": [float(v) for v in (PROC / "loadavg").read_text().split()[:3]],
            "default_interface": default_interface(networks), "interfaces": networks,
        }
        with self.lock:
            self.latest = snapshot
            self.history.append({"time": wall, "temperature": thermal["c"], "interfaces": {
                name: [stats["rx_bps"], stats["tx_bps"]] for name, stats in networks.items()}})
            while self.history and self.history[0]["time"] < wall - HISTORY_SECONDS * 1000:
                self.history.popleft()

    def snapshot(self):
        with self.lock:
            latest = self.latest
            return {"host": latest, "history": list(self.history), "interval": SAMPLE_SECONDS,
                    "fresh": latest is not None and 0 <= time.time() - latest["time"] / 1000 < SAMPLE_SECONDS * 3.5}

    def guests(self):
        with self.guest_lock:
            if time.monotonic() < self.guests_until:
                return self.guest_cache
            try:
                result = self.command(["pvesh", "get", "/cluster/resources", "--type", "vm",
                                       "--output-format", "json"], timeout=6)
                if result.returncode:
                    raise ValueError("pvesh returned an error")
                rows = []
                for item in json.loads(result.stdout):
                    kind = item.get("type")
                    if item.get("node") != self.node or kind not in {"qemu", "lxc"} or item.get("template"):
                        continue
                    vmid, status = int(item["vmid"]), item.get("status", "unknown")
                    cpu = numeric(item.get("cpu"))
                    rows.append({"id": vmid, "kind": kind, "name": item.get("name") or f"{kind}-{vmid}",
                                 "status": status, "cpu": round(cpu * 100, 1) if cpu is not None and status == "running" else None,
                                 "mem": numeric(item.get("mem")) if status == "running" else None,
                                 "maxmem": numeric(item.get("maxmem")),
                                 "uptime": numeric(item.get("uptime")) if status == "running" else None})
                self.guest_cache = {"guests": sorted(rows, key=lambda row: row["id"]),
                                    "sampled_at": int(time.time() * 1000), "fresh": True}
            except (OSError, ValueError, TypeError, KeyError, subprocess.TimeoutExpired) as exc:
                self.log.warning("monitor guest inventory unavailable: %s", exc)
                self.guest_cache = {**self.guest_cache, "fresh": False}
            self.guests_until = time.monotonic() + GUEST_SECONDS
            return self.guest_cache
