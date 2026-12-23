# PVE 计划中心

中文网页服务，管理本节点 QEMU 虚拟机和 LXC 容器的定时启动、正常关机与重启。支持每天、每周、单次计划和执行记录。

## 一键部署

在 PVE 的 Shell 中以 root 执行：

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/deploy-pve-scheduler.sh | sh
```

服务监听 `127.0.0.1:8765`。在电脑上建立 SSH 隧道，将 `PVE_IP` 替换为宿主机地址：

```sh
ssh -N -L 8765:127.0.0.1:8765 root@PVE_IP
```

浏览器打开 http://127.0.0.1:8765/ 。在 PVE Shell 中用以下命令读取登录令牌：

```sh
cat /var/lib/pve-scheduler/admin-token
```

## 一键卸载

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/uninstall-pve-scheduler.sh | sh
```

卸载保留 `/var/lib/pve-scheduler` 中的计划、记录和令牌。

## 文件与说明

- `deploy-pve-scheduler.sh`：内置项目的部署脚本。
- `uninstall-pve-scheduler.sh`：卸载脚本。
- `pve-scheduler.zip`：项目源码和中文说明。

要求 PVE、Python 3、systemd。服务以 root 调用 PVE 管理命令，仅监听本机，通过 SSH 隧道访问。计划按宿主机本地时间执行，停机期间错过的任务不会补执行。
