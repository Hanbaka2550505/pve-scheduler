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

## 宿主机与虚拟机协同

登录后打开「协同任务」，选择一台本节点的 QEMU 虚拟机，设置触发方式并按顺序添加步骤。支持每天、每周、单次和宿主机启动后触发。

可选模板：

- 关闭虚拟机后关闭宿主机。
- 关闭虚拟机后重启宿主机。
- 宿主机启动后启动虚拟机；也可继续添加脚本步骤。
- 在宿主机和虚拟机内依次执行脚本。

步骤失败时停止后续步骤。宿主机关闭或重启须为最后一步，且执行前所选虚拟机必须已关闭。宿主机电源操作会影响其他客机，由 PVE 处理其关机。宿主机关机后本服务无法自行开机；需要物理电源、BIOS 定时开机或外部唤醒。避免与 PVE 的虚拟机开机自启配置重复冲突。

宿主机脚本由 root 使用 `/bin/sh` 执行。虚拟机脚本通过 QEMU Guest Agent 执行，需在 PVE 启用 Agent 并在客机内安装、启动它。支持 Linux `/bin/sh` 和 Windows PowerShell。脚本以 Agent 的权限运行；脚本内容保存在本地数据库，请勿在其中填写密码等秘密。

脚本可设置 10 到 3600 秒的等待时间。虚拟机脚本超时后，客机内进程可能仍在运行，请检查后再重试。服务重启时未完成的协同任务标记为中断，不自动重跑。协同记录显示在「协同任务」页面。

## 源码与打包

- `src/`：服务、网页和安装卸载源码。
- `tools/deploy-template.sh`：一键部署脚本模板。
- `tools/build.py`：生成根目录的部署脚本、卸载脚本和源码压缩包。

修改源码后，在仓库根目录执行：

```sh
python3 tools/build.py
```

提交源码和生成的文件后，一键部署命令即可使用新版本。

