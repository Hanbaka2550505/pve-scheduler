#!/usr/bin/env python3
"""Set the administrator password from the controlling terminal."""
import getpass
import os
import sys
import warnings
from auth import save_password


def main():
    if os.geteuid() != 0:
        raise SystemExit("请以 root 身份设置密码。")
    try:
        with open("/dev/tty", "w", encoding="utf-8") as tty:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                password = getpass.getpass("设置登录密码（至少 10 个字符）：", stream=tty)
                confirm = getpass.getpass("再次输入密码：", stream=tty)
        if password != confirm:
            raise ValueError("两次输入的密码不一致")
        save_password(password)
    except (OSError, EOFError, ValueError, getpass.GetPassWarning) as exc:
        print(f"设置密码失败：{exc}。请在 PVE Shell 中重新运行。", file=sys.stderr)
        raise SystemExit(1) from None
    print("登录密码已保存。")


if __name__ == "__main__":
    main()
