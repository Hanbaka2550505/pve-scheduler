# PVE 计划中心

管理本节点 QEMU 虚拟机和 LXC 容器的启动、正常关机和重启计划。支持每天、每周和单次计划及执行记录。

## 安装

在 PVE Shell 中以 root 执行 `sh install.sh`。首次安装或从令牌版本升级时，输入并确认至少 6 个字符的登录密码。输入不会显示。再次安装保留密码；设置 `PVE_SCHEDULER_RESET_PASSWORD=1` 可重新设置。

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

## 协同任务

在网页选择「协同任务」，选定本节点 QEMU 虚拟机，按顺序添加启动、关闭、重启、宿主机脚本或虚拟机脚本步骤。触发方式支持每天、每周、单次和宿主机启动后。宿主机关机或重启必须是最后一步，且所选虚拟机须先关闭。电源操作会影响其他客机。

宿主机脚本以 root 通过 `/bin/sh` 执行。虚拟机脚本需要启用并运行 QEMU Guest Agent，支持 Linux shell 和 Windows PowerShell。脚本保存在本地数据库，请勿填写秘密。虚拟机脚本等待超时后进程可能继续运行。服务重启后未完成的协同任务不会自动重跑。

宿主机关机后需物理电源、BIOS 定时开机或外部唤醒。请避免与 PVE 开机自启配置冲突。
