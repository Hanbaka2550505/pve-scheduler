# PVE 计划中心

中文网页服务，管理本节点 QEMU 虚拟机和 LXC 容器的定时启动、正常关机与重启。支持每天、每周、单次计划和执行记录。

## 一键部署或升级

在 PVE Shell 中以 root 执行：

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/deploy-pve-scheduler.sh | sh
```

默认自动选择 PVE 的 IPv4 地址并启用 HTTPS，安装结束会显示访问地址。多网口环境可指定本机地址：

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/deploy-pve-scheduler.sh | PVE_SCHEDULER_BIND=你的PVE内网IPv4 sh
```

首次安装或从令牌版本升级时，脚本会在 PVE Shell 中提示输入并确认登录密码（至少 6 个字符）。输入时不显示字符。打开输出的 `https://地址:8765/`，使用密码登录。

再次升级会保留密码。需要修改密码时，在 PVE Shell 执行：

```sh
python3 /opt/pve-scheduler/set-password.py
systemctl restart pve-scheduler
```

也可在一键安装时强制重新设置：

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/deploy-pve-scheduler.sh | PVE_SCHEDULER_RESET_PASSWORD=1 sh
```

安装需在有终端的 PVE Shell 中执行。密码以加盐哈希保存。

自签证书需由客户端信任。先在 PVE 查看证书指纹：

```sh
openssl x509 -in /var/lib/pve-scheduler/tls.crt -noout -fingerprint -sha256
```

通过可信 SSH 连接复制 `/var/lib/pve-scheduler/tls.crt` 到客户端，核对指纹后按客户端系统的证书管理方式设置信任。私钥留在 PVE。若防火墙阻止访问，请仅对需要访问的内网来源放行 TCP 8765。

## 修改监听地址

```sh
PVE_SCHEDULER_BIND=新的PVE内网IPv4 python3 /opt/pve-scheduler/configure.py
systemctl restart pve-scheduler
```

地址必须已配置在 PVE 上。地址变更会生成新证书，客户端需重新核对并信任。重装保留计划、密码和仍有效的监听地址。

## 一键卸载

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/uninstall-pve-scheduler.sh | sh
```

卸载保留 `/var/lib/pve-scheduler` 中的计划、记录、密码和证书，以及监听地址配置。

## 文件

- `deploy-pve-scheduler.sh`：内置项目的部署脚本。
- `uninstall-pve-scheduler.sh`：卸载脚本。
- `pve-scheduler.zip`：源码和中文说明。

要求 PVE、Python 3.9+、systemd、ip 和 openssl。服务以 root 调用本机 PVE 管理命令。计划按宿主机本地时间执行，停机期间错过的任务不会补执行。

## 计划任务与自定义脚本

「计划任务」统一管理宿主机、QEMU 虚拟机和 LXC 容器。选择执行对象、每天/每周/单次/宿主机启动后触发，添加一个或多个步骤。升级时旧计划自动合并，旧执行记录可在「执行记录」查看。

在「自定义脚本」中编写并保存脚本，再到计划的脚本步骤中选择脚本库；也可以直接在步骤中编写。脚本库修改后，下一次入队使用新内容；已入队任务使用当时的副本。被计划引用的脚本须先移除引用才能删除。

### 从飞牛读取 PVE CPU 温度

升级后，在 PVE Shell 将飞牛地址加入允许列表并重启服务：

```sh
printf '%s\n' 'PVE_SCHEDULER_SENSOR_ALLOW=127.0.0.1,192.168.55.5,192.168.55.55' >> /etc/pve-scheduler.env
systemctl restart pve-scheduler
```

安装或升级时会生成 `/var/lib/pve-scheduler/sensor-token`。飞牛侧脚本见 `examples/read-host-cpu-temperature.sh`；先通过可信 SSH 连接将此令牌复制为飞牛上的 `/etc/pve-host-temperature.token`（权限设为 0600），将 `/var/lib/pve-scheduler/tls.crt` 复制为 `/etc/ssl/certs/pve-scheduler.crt`，再运行该脚本。接口同时检查来源 IP 和只读令牌。修改白名单后重启服务。

此接口提供脚本读取温度。飞牛内置系统设置页是否能显示外部传感器，取决于飞牛对自定义温度源的支持。

宿主机脚本使用 root 的 `/bin/sh`。LXC 脚本使用容器内的 `/bin/sh`。QEMU 脚本支持 Linux `/bin/sh` 和 Windows PowerShell，需要在 PVE 启用并在客机内安装、启动 QEMU Guest Agent。请勿在脚本中保存密码等秘密。

例如：选择虚拟机，添加「正常关闭客机」和「重启宿主机」两个步骤。失败时停止后续步骤。宿主机电源操作须放在最后；选择客机时还须先关闭该客机。电源操作会影响其他客机，由 PVE 处理其关机。

脚本等待时间为 10 到 3600 秒。客机脚本超时后进程可能仍在运行，请检查后重试。服务重启时未完成的协同任务标记为中断，不自动重跑。宿主机关机后需物理电源、BIOS 定时开机或外部唤醒。避免与 PVE 的开机自启配置冲突。

## 源码与打包

- `src/`：服务、网页和安装卸载源码。
- `tools/deploy-template.sh`：一键部署脚本模板。
- `tools/build.py`：生成根目录的部署脚本、卸载脚本和源码压缩包。

修改源码后，在仓库根目录执行：

```sh
python3 tools/build.py
```

提交源码和生成的文件后，一键部署命令即可使用新版本。

