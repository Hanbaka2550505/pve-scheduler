# PVE 计划中心

管理本节点 QEMU 虚拟机和 LXC 容器的启动、正常关机和重启计划。支持每天、每周和单次计划及执行记录。

## 安装

在 PVE Shell 中以 root 执行 `sh install.sh`。首次安装或从令牌版本升级时，输入并确认至少 10 个字符的登录密码。输入不会显示。再次安装保留密码；设置 `PVE_SCHEDULER_RESET_PASSWORD=1` 可重新设置。

默认自动选择本机 IPv4。需要指定时执行：

```sh
PVE_SCHEDULER_BIND=你的PVE内网IPv4 sh install.sh
```

打开脚本输出的 HTTPS 地址，使用密码登录。自签证书需在客户端核对指纹后设置信任。

修改密码：

```sh
python3 /opt/pve-scheduler/set-password.py
systemctl restart pve-scheduler
```

## 管理

```sh
systemctl status pve-scheduler
journalctl -u pve-scheduler -n 100 --no-pager
sh uninstall.sh
```

卸载保留 `/var/lib/pve-scheduler` 中的计划、记录、密码和证书，以及监听地址配置。计划按宿主机本地时间执行，停机期间错过的任务不会补执行。服务以 root 调用本机 PVE 命令。
