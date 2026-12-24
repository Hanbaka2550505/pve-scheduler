"""Password storage for the local scheduler."""
import hashlib
import hmac
import json
import os
import secrets
import tempfile
from pathlib import Path

DATA = Path(os.environ.get("PVE_SCHEDULER_DATA", "/var/lib/pve-scheduler"))
PASSWORD_FILE = DATA / "admin-password.json"
ITERATIONS = 600_000


def save_password(password):
    if not 10 <= len(password) <= 1024:
        raise ValueError("密码长度须为 10 到 1024 个字符")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ITERATIONS)
    record = {"iterations": ITERATIONS, "salt": salt.hex(), "hash": digest.hex()}
    DATA.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, name = tempfile.mkstemp(dir=DATA, prefix=".password-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(record, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(name, PASSWORD_FILE)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def verify_password(password):
    if not isinstance(password, str) or not 1 <= len(password) <= 1024:
        return False
    record = json.loads(PASSWORD_FILE.read_text(encoding="utf-8"))
    salt = bytes.fromhex(record["salt"])
    expected = bytes.fromhex(record["hash"])
    iterations = int(record["iterations"])
    if len(salt) != 16 or len(expected) != 32 or not 100_000 <= iterations <= 2_000_000:
        raise ValueError("密码文件格式错误")
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return hmac.compare_digest(actual, expected)
