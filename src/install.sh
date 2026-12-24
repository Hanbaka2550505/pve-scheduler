#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "请以 root 身份运行。" >&2
  exit 1
fi
for cmd in python3 pvesh qm pct systemctl ip openssl; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "缺少命令：$cmd" >&2; exit 1; }
done
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
dest=/opt/pve-scheduler
data=/var/lib/pve-scheduler
install -d -m 0755 "$dest" "$dest/ui"
install -d -m 0700 "$data"
if [ ! -s "$data/sensor-token" ]; then
  (umask 077; python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > "$data/sensor-token")
fi
if [ ! -f "$data/admin-password.json" ] || [ "${PVE_SCHEDULER_RESET_PASSWORD:-0}" = 1 ]; then
  python3 "$src/set-password.py"
fi
install -m 0644 "$src/app.py" "$dest/app.py"
install -m 0644 "$src/configure.py" "$dest/configure.py"
install -m 0644 "$src/auth.py" "$dest/auth.py"
install -m 0644 "$src/workflows.py" "$dest/workflows.py"
install -m 0644 "$src/set-password.py" "$dest/set-password.py"
for file in index.html app.js workflows.js style.css; do
  install -m 0644 "$src/ui/$file" "$dest/ui/$file"
done
install -m 0644 "$src/pve-scheduler.service" /etc/systemd/system/pve-scheduler.service
python3 "$src/configure.py"
systemctl daemon-reload
systemctl enable pve-scheduler.service
systemctl restart pve-scheduler.service
rm -f "$data/admin-token"
echo "安装完成。服务：systemctl status pve-scheduler"
echo "使用安装时设置的密码登录。"
echo "使用上方 HTTPS 地址访问；自签证书需在客户端信任。"
