#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "请在 PVE 上以 root 身份运行：sh deploy-pve-scheduler.sh" >&2
  exit 1
fi
for cmd in python3 pvesh qm pct systemctl base64 sha256sum ip openssl; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "缺少命令：$cmd" >&2; exit 1; }
done
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
cat > "$tmp/payload.b64" <<'PVE_PAYLOAD'
__PAYLOAD__
PVE_PAYLOAD
base64 -d "$tmp/payload.b64" > "$tmp/payload.zip"
printf '%s  %s\n' '__SHA256__' "$tmp/payload.zip" | sha256sum -c -
python3 -m zipfile -e "$tmp/payload.zip" "$tmp/src"
sh "$tmp/src/pve-scheduler/install.sh"
