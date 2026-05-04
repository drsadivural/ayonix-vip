from __future__ import annotations

import ctypes
import json
import os
import sys
from pathlib import Path
from typing import Dict, Iterable


def _val(name: str, default: str) -> str:
    owner = sys.modules.get("build_info")
    return str(getattr(owner, name, default))


def identity_dict(executable: str = "AyonixGateway") -> Dict[str, str]:
    return {
        "schema": _val("BUILD_SCHEMA", "ayonix-build-identity-v1"),
        "executable": executable,
        "app_version": _val("APP_VERSION", "1.0.0"),
        "installer_version": _val("INSTALLER_VERSION", "1.0.0"),
        "git_commit": _val("GIT_COMMIT", "dev"),
        "build_timestamp": _val("BUILD_TIMESTAMP", "dev"),
        "build_mode": _val("BUILD_MODE", "source"),
    }


def identity_line(executable: str = "AyonixGateway") -> str:
    data = identity_dict(executable)
    return "BUILD_IDENTITY " + " ".join(f"{k}={v}" for k, v in data.items())


def identity_json(executable: str = "AyonixGateway") -> str:
    return json.dumps(identity_dict(executable), sort_keys=True)


def version_text(executable: str = "AyonixGateway") -> str:
    return identity_line(executable)


def _write_parent_console(text: str) -> None:
    line = text if text.endswith("\n") else text + "\n"
    try:
        sys.stdout.write(line)
        sys.stdout.flush()
    except Exception:
        pass
    if os.name != "nt":
        return
    try:
        kernel32 = ctypes.windll.kernel32
        ATTACH_PARENT_PROCESS = -1
        STD_OUTPUT_HANDLE = -11
        if kernel32.AttachConsole(ATTACH_PARENT_PROCESS):
            try:
                handle = kernel32.GetStdHandle(STD_OUTPUT_HANDLE)
                if handle and handle != ctypes.c_void_p(-1).value:
                    written = ctypes.c_ulong(0)
                    kernel32.WriteConsoleW(handle, line, len(line), ctypes.byref(written), None)
            finally:
                kernel32.FreeConsole()
    except Exception:
        pass


def emit_version_if_requested(argv: Iterable[str] | None = None, executable: str = "AyonixGateway") -> bool:
    args = list(sys.argv if argv is None else argv)
    if not any(arg.lower() in {"--version", "-v", "/version"} for arg in args[1:]):
        return False
    text = version_text(executable)
    output_file = os.environ.get("AYONIX_VERSION_OUTPUT_FILE")
    if output_file:
        try:
            Path(output_file).write_text(text + "\n", encoding="utf-8")
        except Exception:
            pass
    _write_parent_console(text)
    return True


def require_identity_match(expected_version: str, expected_installer_version: str | None = None) -> bool:
    if _val("APP_VERSION", "1.0.0") != expected_version:
        return False
    if expected_installer_version is not None and _val("INSTALLER_VERSION", "1.0.0") != expected_installer_version:
        return False
    return True