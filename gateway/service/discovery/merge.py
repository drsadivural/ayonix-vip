"""De-duplicate discovered devices.

Priority: MAC -> Serial -> ONVIF UUID -> (vendor + ip:port).
When two probes hit the same physical device they are merged into one record
with a combined ``source`` list and a union of ``capabilities``.
"""
from __future__ import annotations

from typing import Iterable, Dict, Any, List


def _norm_mac(v: str | None) -> str | None:
    if not v:
        return None
    return v.lower().replace(":", "").replace("-", "").strip()


def _key(d: Dict[str, Any]) -> str:
    mac = _norm_mac(d.get("mac"))
    if mac:
        return f"mac:{mac}"
    if d.get("serial"):
        return f"serial:{d['serial']}"
    if d.get("onvif_uuid"):
        return f"uuid:{d['onvif_uuid']}"
    return f"ep:{d.get('ip','?')}:{d.get('port',0)}"


def merge(devices: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for d in devices:
        if not d.get("ip"):
            continue
        k = _key(d)
        if k not in out:
            out[k] = {
                "vendor": d.get("vendor") or "Unknown",
                "model": d.get("model") or "Camera",
                "kind": d.get("kind") or "IPC",
                "ip": d["ip"],
                "port": d.get("port") or 80,
                "mac": _norm_mac(d.get("mac")),
                "serial": d.get("serial"),
                "firmware": d.get("firmware"),
                "channels": d.get("channels"),
                "capabilities": dict(d.get("capabilities") or {}),
                "source": list(d.get("source") or []),
                "onvif_xaddr": d.get("onvif_xaddr"),
                "onvif_uuid": d.get("onvif_uuid"),
            }
        else:
            cur = out[k]
            for src in d.get("source") or []:
                if src not in cur["source"]:
                    cur["source"].append(src)
            cur["capabilities"].update(d.get("capabilities") or {})
            for fld in ("mac", "serial", "firmware", "channels", "onvif_xaddr", "onvif_uuid"):
                if not cur.get(fld) and d.get(fld):
                    cur[fld] = d[fld] if fld != "mac" else _norm_mac(d.get(fld))
            # Prefer NVR kind over IPC if any source detected NVR.
            if d.get("kind") == "NVR":
                cur["kind"] = "NVR"
            # Prefer richer vendor name (non "Unknown").
            if cur["vendor"] in ("Unknown", "ONVIF") and d.get("vendor") not in (None, "Unknown", "ONVIF"):
                cur["vendor"] = d["vendor"]
                cur["model"] = d.get("model") or cur["model"]
    return list(out.values())