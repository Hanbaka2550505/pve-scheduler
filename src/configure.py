#!/usr/bin/env python3
"""Configure the local IPv4 listener and its TLS certificate as root."""
import ipaddress
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile

DATA = Path("/var/lib/pve-scheduler")
ENV = Path("/etc/pve-scheduler.env")


def local_addresses():
    result = subprocess.run(["ip", "-j", "-4", "addr", "show"], check=True,
                            capture_output=True, text=True)
    return {a["local"] for interface in json.loads(result.stdout)
            for a in interface.get("addr_info", []) if a.get("family") == "inet"}


def detect(addresses):
    route = subprocess.run(["ip", "-j", "-4", "route", "get", "1.1.1.1"],
                           capture_output=True, text=True)
    if route.returncode == 0:
        for item in json.loads(route.stdout):
            addr = item.get("prefsrc") or item.get("src")
            if addr in addresses and not ipaddress.ip_address(addr).is_loopback:
                return addr
    try:
        candidates = socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        candidates = []
    for addr in candidates:
        if addr in addresses and not ipaddress.ip_address(addr).is_loopback:
            return addr
    candidates = sorted(a for a in addresses if not ipaddress.ip_address(a).is_loopback
                        and not ipaddress.ip_address(a).is_link_local)
    if len(candidates) == 1:
        return candidates[0]
    raise SystemExit("无法自动确定监听地址，请设置 PVE_SCHEDULER_BIND 为 PVE 的 IPv4 地址。")


def main():
    if os.geteuid() != 0:
        raise SystemExit("请以 root 身份运行。")
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    addresses = local_addresses()
    requested = os.environ.get("PVE_SCHEDULER_BIND")
    if not requested and ENV.exists():
        line = ENV.read_text().strip()
        if line.startswith("PVE_SCHEDULER_BIND="):
            previous = line.split("=", 1)[1]
            if previous in addresses:
                requested = previous
    bind = detect(addresses) if not requested or requested == "auto" else requested
    try:
        addr = ipaddress.IPv4Address(bind)
    except ipaddress.AddressValueError:
        raise SystemExit("监听地址必须是本机 IPv4 地址。") from None
    if str(addr) not in addresses or addr.is_unspecified or addr.is_multicast:
        raise SystemExit("监听地址必须是本机已配置的 IPv4 地址。")
    cert, key, marker = DATA / "tls.crt", DATA / "tls.key", DATA / "tls-bind"
    valid = cert.exists() and key.exists() and marker.exists() and marker.read_text().strip() == bind
    if valid:
        valid = subprocess.run(["openssl", "x509", "-checkend", "2592000", "-noout", "-in", str(cert)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if not valid:
        with tempfile.TemporaryDirectory(dir=DATA) as temp:
            t = Path(temp)
            (t / "openssl.cnf").write_text("[req]\ndistinguished_name=dn\n[dn]\n")
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:3072", "-nodes",
                            "-config", str(t / "openssl.cnf"),
                            "-days", "825", "-subj", "/CN=PVE-Scheduler",
                            "-addext", f"subjectAltName=IP:{bind},IP:127.0.0.1,DNS:localhost",
                            "-addext", "basicConstraints=critical,CA:FALSE",
                            "-addext", "extendedKeyUsage=serverAuth",
                            "-keyout", str(t / "key"), "-out", str(t / "cert")],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            (t / "key").chmod(0o600)
            (t / "cert").chmod(0o644)
            os.replace(t / "key", key)
            os.replace(t / "cert", cert)
        marker.write_text(bind + "\n")
    old_env = {}
    if ENV.exists():
        for line in ENV.read_text().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                if k == "PVE_SCHEDULER_SENSOR_ALLOW":
                    old_env[k] = v
    ENV.write_text("PVE_SCHEDULER_BIND=" + bind + "\n" +
                   "PVE_SCHEDULER_SENSOR_ALLOW=" + old_env.get("PVE_SCHEDULER_SENSOR_ALLOW", "") + "\n")
    ENV.chmod(0o600)
    print("监听地址：https://" + bind + ":8765/")


if __name__ == "__main__":
    main()
