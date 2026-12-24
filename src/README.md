# PVE 计划中心

独立中文网页服务，管理当前 PVE 节点的 QEMU 虚拟机和 LXC 容器定时启动、正常关机、重启。支持每天、每周和单次计划及执行记录。

## 安装

在 PVE Shell 中以 root 运行仓库 README 中的一键部署命令，或解压源码后运行 `sh install.sh`。需要 Python 3.9+、systemd、PVE 命令、ip 和 openssl。

安装时自动选择默认 IPv4 路由的源地址；没有默认路由时尝试主机名和本机地址。多网口环境可显式指定：

```sh
PVE_SCHEDULER_BIND=你的PVE内网IPv4 sh install.sh
```

远程一键安装时，在管道右侧设置环境变量，例如：

```sh
curl -fsSL https://raw.githubusercontent.com/Hanbaka2550505/pve-scheduler/main/deploy-pve-scheduler.sh | PVE_SCHEDULER_BIND=你的PVE内网IPv4 sh
```

脚本生成自签 HTTPS 证书，输出 `https://地址:8765/`。从 PVE Shell 读取登录令牌：

```sh
cat /var/lib/pve-scheduler/admin-token
```

自签证书需由客户端信任。可在 PVE 上查看 SHA-256 指纹：

```sh
openssl x509 -in /var/lib/pve-scheduler/tls.crt -noout -fingerprint -sha256
```

通过可信的 SSH 连接复制 `/var/lib/pve-scheduler/tls.crt` 到客户端，核对指纹后按客户端系统的证书管理方式设置信任。私钥 `tls.key` 留在 PVE。若防火墙阻止连接，请仅对需要访问的内网来源放行 TCP 8765。

## 修改监听地址

```sh
PVE_SCHEDULER_BIND=新的PVE内网IPv4 python3 /opt/pve-scheduler/configure.py
systemctl restart pve-scheduler
```

地址必须是 PVE 已配置的 IPv4。重新运行配置会按新地址生成证书，客户端需重新核对并信任。重装时会保留仍有效的原地址和令牌。

## 使用与管理

登录后新建计划，选择客机、操作和执行时间。可编辑、启停、手动执行并查看记录。时间按宿主机本地时区，停机期间错过的计划不会补执行。单次计划派发后自动停用。同一客机操作串行执行；正常关机和重启等待超时为 120 秒。

```sh
systemctl status pve-scheduler
journalctl -u pve-scheduler -n 100 --no-pager
sh uninstall.sh
```

卸载保留 `/var/lib/pve-scheduler` 的计划、记录、令牌及证书，以及 `/etc/pve-scheduler.env`。服务以 root 调用本机 PVE 命令，访问令牌请妥善保管。HA 管理的客机应先确认 HA 策略与计划不冲突。
