#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "请在 PVE 上以 root 身份运行：sh uninstall-pve-scheduler.sh" >&2
  exit 1
fi
if [ -f /etc/systemd/system/pve-scheduler.service ]; then
  systemctl disable --now pve-scheduler.service
  rm -f /etc/systemd/system/pve-scheduler.service
fi
rm -f /opt/pve-scheduler/app.py /opt/pve-scheduler/configure.py /opt/pve-scheduler/auth.py /opt/pve-scheduler/set-password.py /opt/pve-scheduler/workflows.py /opt/pve-scheduler/ui/index.html /opt/pve-scheduler/ui/app.js /opt/pve-scheduler/ui/workflows.js /opt/pve-scheduler/ui/style.css \
  /opt/pve-scheduler/monitor.py /opt/pve-scheduler/ui/monitor.js /opt/pve-scheduler/ui/monitor.css
rmdir /opt/pve-scheduler/ui /opt/pve-scheduler 2>/dev/null || true
systemctl daemon-reload
echo "卸载完成。计划、记录、密码和证书保留在 /var/lib/pve-scheduler。"
