"""
PyInstaller entry point for the Ayonix Gateway Service.

We can't point PyInstaller directly at `service/main.py` because that module
uses relative imports (`from .config import ...`), which fail when the file is
executed as `__main__`. This wrapper imports the package properly.
"""

import sys
import traceback
from pathlib import Path


def _crash_log(exc: BaseException) -> None:
    try:
        config_dir = Path.home() / ".ayonix-gateway"
        config_dir.mkdir(parents=True, exist_ok=True)
        with open(config_dir / "service-crash.log", "a", encoding="utf-8") as f:
            import time
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {exc}\n{traceback.format_exc()}\n")
    except Exception:
        pass


if __name__ == "__main__":
    try:
        from service.main import run
        run()
    except BaseException as e:
        _crash_log(e)
        # Re-raise so non-frozen runs still surface the error
        raise