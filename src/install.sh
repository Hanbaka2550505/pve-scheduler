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
install -m 0644 "$src/app.py" "$dest/app.py"
install -m 0644 "$src/configure.py" "$dest/configure.py"
for file in index.html app.js style.css; do
  install -m 0644 "$src/ui/$file" "$dest/ui/$file"
done
install -m 0644 "$src/pve-scheduler.service" /etc/systemd/system/pve-scheduler.service
if [ ! -e "$data/admin-token" ]; then
  (umask 077; python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > "$data/admin-token")
fi
chmod 0600 "$data/admin-token"
python3 "$src/configure.py"
systemctl daemon-reload
systemctl enable pve-scheduler.service
systemctl restart pve-scheduler.service
echo "安装完成。服务：systemctl status pve-scheduler"
echo "读取登录令牌：cat /var/lib/pve-scheduler/admin-token"
echo "使用上方 HTTPS 地址访问；自签证书需在客户端信任。"
