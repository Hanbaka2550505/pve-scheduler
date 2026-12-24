from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import base64
import hashlib

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
FILES = (
    "app.py", "auth.py", "workflows.py", "set-password.py", "configure.py", "install.sh", "uninstall.sh",
    "pve-scheduler.service", "README.md",
    "ui/index.html", "ui/app.js", "ui/workflows.js", "ui/style.css",
)


def main():
    archive = ROOT / "pve-scheduler.zip"
    with ZipFile(archive, "w", compression=ZIP_DEFLATED) as out:
        for name in FILES:
            info = ZipInfo("pve-scheduler/" + name, (2020, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
            out.writestr(info, (SRC / name).read_bytes().replace(b"\r\n", b"\n"))
        example = ROOT / "examples" / "read-host-cpu-temperature.sh"
        info = ZipInfo("pve-scheduler/examples/read-host-cpu-temperature.sh", (2020, 1, 1, 0, 0, 0))
        info.compress_type = ZIP_DEFLATED
        info.external_attr = 0o100755 << 16
        out.writestr(info, example.read_bytes().replace(b"\r\n", b"\n"))
    payload = archive.read_bytes()
    template = (ROOT / "tools" / "deploy-template.sh").read_text(encoding="utf-8")
    encoded = base64.encodebytes(payload).decode("ascii").rstrip("\n")
    script = template.replace("__PAYLOAD__", encoded).replace("__SHA256__", hashlib.sha256(payload).hexdigest())
    (ROOT / "deploy-pve-scheduler.sh").write_bytes(script.encode("utf-8"))
    (ROOT / "uninstall-pve-scheduler.sh").write_bytes((SRC / "uninstall.sh").read_bytes().replace(b"\r\n", b"\n"))
    print("已生成部署脚本、卸载脚本和源码压缩包。")


if __name__ == "__main__":
    main()
