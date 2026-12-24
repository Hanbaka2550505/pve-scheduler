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

## 计划任务与自定义脚本

在「计划任务」中选择宿主机、虚拟机或 LXC 容器，设置触发时间并添加步骤。旧计划升级后自动合并。执行记录在「执行记录」查看。

在「自定义脚本」中保存脚本后，可在计划步骤中引用，也可直接在步骤中编写。脚本修改后对下一次入队生效；被引用的脚本不能删除。

宿主机和 LXC 使用 `/bin/sh`；QEMU 支持 Linux shell 和 Windows PowerShell，需启用 QEMU Guest Agent。脚本以管理员权限执行，请勿保存秘密。客机脚本等待超时后进程可能继续运行。

宿主机电源操作须放在最后；选择客机时须先关闭该客机。电源操作影响其他客机。宿主机关机后需物理电源、BIOS 定时开机或外部唤醒。服务重启不会自动重跑未完成的协同任务。

## 从飞牛读取宿主机 CPU 温度

管理员在 `/etc/pve-scheduler.env` 设置 `PVE_SCHEDULER_SENSOR_ALLOW` 为允许访问的 IP 列表后重启服务。飞牛使用 HTTPS 路径 `/api/host/temperature`，并发送 `Authorization: Bearer` 只读令牌。令牌在 `/var/lib/pve-scheduler/sensor-token`；TLS 证书在 `/var/lib/pve-scheduler/tls.crt`。飞牛脚本示例见仓库 `examples/read-host-cpu-temperature.sh`。该接口提供脚本数据，不会自动修改飞牛系统设置页。
