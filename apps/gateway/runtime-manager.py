"""Runs as the sandbox user. Only the gateway supplies the expected digest."""
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

root = Path.home() / ".vectrabot"
base = root / "runtime"
current = base / "current"
previous = base / "previous"
pending = base / "pending"


def link(path, target):
    tmp = path.with_suffix(".next")
    tmp.unlink(missing_ok=True)
    tmp.symlink_to(target)
    os.replace(tmp, path)


def hook(folder, action):
    if folder is None:
        return
    script = folder / action
    if script.exists():
        subprocess.run([str(script)], cwd=folder, timeout=15, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)


def stage(archive, digest):
    dest = base / digest
    if dest.exists():
        return dest
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        with archive.open("rb") as stream:
            if hashlib.sha256(stream.read()).hexdigest() != digest:
                raise ValueError("digest")
            stream.seek(0)
            with zipfile.ZipFile(stream) as bundle:
                if sum(i.file_size for i in bundle.infolist()) > 256 * 1024**2:
                    raise ValueError("size")
                for item in bundle.infolist():
                    path = Path(item.filename)
                    if path.is_absolute() or ".." in path.parts or item.is_dir():
                        raise ValueError("path")
                    out = Path(tmp) / path
                    out.parent.mkdir(parents=True, exist_ok=True)
                    with out.open("xb") as output, bundle.open(item) as source:
                        shutil.copyfileobj(source, output)
                    out.chmod(0o700 if item.external_attr >> 16 & 0o111 else 0o600)
        if not os.access(Path(tmp) / "health", os.X_OK):
            raise ValueError("health")
        if (Path(tmp) / "start").exists() != (Path(tmp) / "stop").exists():
            raise ValueError("service")
        os.rename(tmp, dest)
    return dest


def rollback():
    new = pending.resolve(strict=True)
    old = previous.resolve(strict=True) if previous.is_symlink() else None
    try:
        hook(new, "stop")
    finally:
        if old:
            link(current, old)
            hook(old, "start")
            hook(old, "health")
        else:
            current.unlink(missing_ok=True)
    pending.unlink()


def record(version):
    temp = base / "version.next"
    temp.write_text(str(version) + "\n")
    os.replace(temp, base / "version")


def update(archive, digest, version):
    if len(digest) != 64 or any(c not in "abcdef0123456789" for c in digest):
        raise ValueError("digest")
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / "update.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return "busy"
        if pending.is_symlink():
            rollback()
        old = current.resolve(strict=True) if current.is_symlink() else None
        installed = int((base / "version").read_text()) if (base / "version").exists() else 0
        if version < installed or (version == installed and old != base / digest):
            return "stale"
        if old == base / digest:
            record(version)
            return "current"
        rejected = base / "rejected"
        if rejected.exists() and int(rejected.read_text()) >= version:
            return "rejected"
        new = stage(archive, digest)
        hook(new, "preflight")
        if old:
            link(previous, old)
        else:
            previous.unlink(missing_ok=True)
        link(pending, new)
        try:
            hook(old, "stop")
            link(current, new)
            hook(new, "start")
            hook(new, "health")
        except Exception:
            rollback()
            rejected.write_text(str(version))
            return "rolled-back"
        pending.unlink()
        record(version)
        return "installed"


if __name__ == "__main__":
    source = Path(sys.argv[1])
    try:
        print(update(source, sys.argv[2], int(sys.argv[3])))
    except Exception:
        print("failed")
        sys.exit(1)
    finally:
        source.unlink(missing_ok=True)
