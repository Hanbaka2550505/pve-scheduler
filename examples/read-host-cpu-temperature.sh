#!/bin/sh
set -eu

SENSOR_URL=${PVE_SENSOR_URL:-https://192.168.55.5:8765/api/host/temperature}
TOKEN_FILE=${PVE_SENSOR_TOKEN_FILE:-/etc/pve-host-temperature.token}
CERT_FILE=${PVE_SENSOR_CERT_FILE:-/etc/ssl/certs/pve-scheduler.crt}

if [ ! -r "$TOKEN_FILE" ] || [ ! -r "$CERT_FILE" ]; then
  echo "请先把 PVE 温度只读令牌和 TLS 证书复制到本机。" >&2
  exit 1
fi

curl --fail --silent --show-error --cacert "$CERT_FILE" \
  -H "Authorization: Bearer $(cat "$TOKEN_FILE")" "$SENSOR_URL" |
  python3 -c '
import json, sys
d = json.load(sys.stdin)
cores = ", ".join(f"{x:.1f}°C" for x in d["cores_c"])
print(f"CPU Package: {d['package_c']:.1f}°C")
print(f"CPU 核心: {cores}")
print(f"采样时间: {d['time']}")
'
