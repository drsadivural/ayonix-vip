"""
Always-on alert dispatcher.

Recognition pipeline calls `enqueue_event_alerts(db, event)` after creating
a recognition event. This function checks alert_rules + cooldown and inserts
rows in `alert_jobs`. A background task (`dispatcher_loop`) drains pending
jobs and delivers them via Email (SMTP), Discord webhook, or Meta WhatsApp
Cloud API. Failed jobs are retried with exponential backoff up to 5 times.

Channel config lives in alert_rules.channels JSON, e.g.:

  {
    "email": {
      "enabled": true,
      "smtp_host": "smtp.example.com",
      "smtp_port": 587,
      "smtp_user": "...",
      "smtp_password": "...",
      "smtp_tls": true,
      "from_email": "alerts@ayonix.local",
      "to_emails": ["ops@example.com"]
    },
    "discord": { "enabled": true, "webhook_url": "https://discord.com/api/webhooks/..." },
    "whatsapp": {
      "enabled": true,
      "provider": "meta",
      "meta_token": "...",
      "meta_phone_number_id": "...",
      "to_numbers": ["+15551234567"],
      "template_name": "ayonix_alert"
    }
  }

Environment variables (SMTP_*, DISCORD_WEBHOOK_URL, META_WHATSAPP_TOKEN,
META_WHATSAPP_PHONE_NUMBER_ID, APP_PUBLIC_URL) are used as fallback when the
per-tenant config does not specify a value.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any, Dict, List, Optional

import httpx

logger = logging.getLogger(__name__)

_BACKOFF_SECONDS = [10, 30, 120, 300, 900]  # 5 attempts max
_MAX_ATTEMPTS = 5
_DISPATCH_INTERVAL = 2.0  # seconds between queue polls


# ── Helpers ───────────────────────────────────────────────

def _now_iso() -> str:
    return datetime.utcnow().isoformat()


def _categorize(tags: List[str]) -> str:
    if not tags:
        return "unknown"
    norm = {str(t).lower() for t in tags}
    for cat in ("vip", "shoplifter", "watchlist", "employee", "customer"):
        if cat in norm:
            return cat
    return next(iter(norm)) if norm else "unknown"


def _within_quiet_hours(start: str, end: str, now: Optional[datetime] = None) -> bool:
    if not start or not end:
        return False
    try:
        sh, sm = [int(x) for x in start.split(":")[:2]]
        eh, em = [int(x) for x in end.split(":")[:2]]
    except Exception:
        return False
    n = now or datetime.now()
    cur = n.hour * 60 + n.minute
    s = sh * 60 + sm
    e = eh * 60 + em
    if s == e:
        return False
    if s < e:
        return s <= cur < e
    # overnight (e.g. 22:00 -> 06:00)
    return cur >= s or cur < e


def _backoff_for(attempts: int) -> int:
    idx = min(max(0, attempts - 1), len(_BACKOFF_SECONDS) - 1)
    return _BACKOFF_SECONDS[idx]


# ── Enqueue ───────────────────────────────────────────────

def enqueue_event_alerts(db, event: Dict[str, Any]) -> int:
    """Inspect rules + cooldown then enqueue alert_jobs for each channel.
    Returns the number of jobs enqueued."""
    try:
        tenant_id = event.get("tenant_id") or "default"
        rules = db.get_alert_rules(tenant_id)
        if not rules.get("enabled"):
            return 0

        camera_id = event.get("camera_id") or ""
        camera_filter = rules.get("camera_ids") or []
        if camera_filter and camera_id and camera_id not in camera_filter:
            return 0

        confidence = float(event.get("confidence") or 0.0)
        person_id = event.get("person_id")
        identity_name = event.get("identity_name") or ""
        tags = event.get("tags") or []
        category = _categorize(tags) if person_id else "unknown"
        if person_id and confidence < float(rules.get("min_confidence", 0.6)):
            return 0

        allowed_categories = {str(c).lower() for c in (rules.get("categories") or [])}
        if allowed_categories and category not in allowed_categories:
            return 0

        if _within_quiet_hours(rules.get("quiet_hours_start") or "", rules.get("quiet_hours_end") or ""):
            logger.info("[Alerts] Quiet hours active — suppressing event %s", event.get("event_id"))
            return 0

        cooldown = int(rules.get("cooldown_seconds", 300) or 0)
        person_key = person_id or f"unknown:{(event.get('track_id') or '')[:12]}"
        since = (datetime.utcnow() - timedelta(seconds=cooldown)).isoformat() if cooldown > 0 else "1970"

        channels_cfg = rules.get("channels") or {}
        enqueued = 0
        payload = {
            "event_id": event.get("event_id"),
            "track_id": event.get("track_id"),
            "tenant_id": tenant_id,
            "camera_id": camera_id,
            "camera_name": event.get("camera_name") or camera_id,
            "person_id": person_id,
            "person_key": person_key,
            "identity_name": identity_name or ("Unknown" if not person_id else identity_name),
            "category": category,
            "confidence": round(confidence, 4),
            "thumbnail_url": event.get("thumbnail_url"),
            "timestamp": event.get("timestamp") or _now_iso(),
        }

        for ch_name in ("email", "discord", "whatsapp"):
            ch_cfg = channels_cfg.get(ch_name) or {}
            if not ch_cfg.get("enabled"):
                continue
            if cooldown > 0 and db.get_recent_alert_for(tenant_id, person_key, camera_id, ch_name, since):
                continue
            db.enqueue_alert_job(tenant_id, event.get("event_id") or "", ch_name, payload)
            enqueued += 1

        if enqueued:
            logger.info(
                "[Alerts] Enqueued %d job(s) for event=%s identity=%s cam=%s",
                enqueued, event.get("event_id"), payload["identity_name"], camera_id,
            )
        return enqueued
    except Exception:
        logger.exception("[Alerts] enqueue failed")
        return 0


# ── Channel senders ───────────────────────────────────────

def _format_text(p: Dict[str, Any]) -> str:
    base_url = os.environ.get("APP_PUBLIC_URL", "")
    link = f"{base_url}/events" if base_url else ""
    pct = round(float(p.get("confidence") or 0) * 100, 1)
    lines = [
        f"🚨 Ayonix Alert — {p.get('identity_name') or 'Unknown'}",
        f"Category: {p.get('category', 'unknown')}",
        f"Confidence: {pct}%",
        f"Camera: {p.get('camera_name') or p.get('camera_id')}",
        f"Time: {p.get('timestamp')}",
    ]
    if link:
        lines.append(f"View: {link}")
    return "\n".join(lines)


async def _send_email(cfg: Dict[str, Any], payload: Dict[str, Any]) -> str:
    host = cfg.get("smtp_host") or os.environ.get("SMTP_HOST") or ""
    port = int(cfg.get("smtp_port") or os.environ.get("SMTP_PORT") or 587)
    user = cfg.get("smtp_user") or os.environ.get("SMTP_USER") or ""
    password = cfg.get("smtp_password") or os.environ.get("SMTP_PASSWORD") or ""
    use_tls = bool(cfg.get("smtp_tls", True))
    from_email = cfg.get("from_email") or os.environ.get("SMTP_FROM") or user
    recipients = cfg.get("to_emails") or []
    if not host or not from_email or not recipients:
        raise RuntimeError("SMTP not configured (host/from/to)")

    msg = EmailMessage()
    msg["Subject"] = f"[Ayonix] {payload.get('identity_name') or 'Unknown'} — {payload.get('camera_name')}"
    msg["From"] = from_email
    msg["To"] = ", ".join(recipients)
    msg.set_content(_format_text(payload))

    def _sync_send():
        if use_tls:
            ctx = ssl.create_default_context()
            with smtplib.SMTP(host, port, timeout=20) as s:
                s.ehlo()
                s.starttls(context=ctx)
                if user:
                    s.login(user, password)
                s.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=20) as s:
                if user:
                    s.login(user, password)
                s.send_message(msg)

    await asyncio.to_thread(_sync_send)
    return f"sent to {len(recipients)} recipient(s)"


async def _send_discord(cfg: Dict[str, Any], payload: Dict[str, Any]) -> str:
    webhook = cfg.get("webhook_url") or os.environ.get("DISCORD_WEBHOOK_URL") or ""
    if not webhook:
        raise RuntimeError("Discord webhook_url not configured")
    pct = round(float(payload.get("confidence") or 0) * 100, 1)
    base_url = os.environ.get("APP_PUBLIC_URL", "")
    color_map = {"vip": 0xFFD700, "shoplifter": 0xE53935, "watchlist": 0xFB8C00, "employee": 0x42A5F5, "customer": 0x66BB6A}
    color = color_map.get(payload.get("category", "unknown"), 0x9E9E9E)
    embed: Dict[str, Any] = {
        "title": f"Ayonix — {payload.get('identity_name') or 'Unknown'}",
        "color": color,
        "fields": [
            {"name": "Category", "value": str(payload.get("category", "unknown")).upper(), "inline": True},
            {"name": "Confidence", "value": f"{pct}%", "inline": True},
            {"name": "Camera", "value": str(payload.get("camera_name") or payload.get("camera_id")), "inline": True},
        ],
        "timestamp": payload.get("timestamp"),
    }
    thumb = payload.get("thumbnail_url")
    if thumb and base_url and thumb.startswith("/"):
        embed["thumbnail"] = {"url": f"{base_url}{thumb}"}
    if base_url:
        embed["url"] = f"{base_url}/events"
    body = {"embeds": [embed], "username": "Ayonix"}
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(webhook, json=body)
    if resp.status_code >= 400:
        raise RuntimeError(f"Discord HTTP {resp.status_code}: {resp.text[:300]}")
    return f"discord {resp.status_code}"


async def _send_whatsapp(cfg: Dict[str, Any], payload: Dict[str, Any]) -> str:
    provider = (cfg.get("provider") or "meta").lower()
    if provider != "meta":
        raise RuntimeError(f"WhatsApp provider '{provider}' not supported in this build")
    token = cfg.get("meta_token") or os.environ.get("META_WHATSAPP_TOKEN") or ""
    phone_number_id = cfg.get("meta_phone_number_id") or os.environ.get("META_WHATSAPP_PHONE_NUMBER_ID") or ""
    to_numbers = cfg.get("to_numbers") or []
    if not token or not phone_number_id or not to_numbers:
        raise RuntimeError("Meta WhatsApp not configured (token/phone_number_id/to_numbers)")
    text = _format_text(payload)
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    sent = []
    async with httpx.AsyncClient(timeout=20) as client:
        for to in to_numbers:
            body = {
                "messaging_product": "whatsapp",
                "to": str(to).strip(),
                "type": "text",
                "text": {"body": text[:4000]},
            }
            resp = await client.post(
                f"https://graph.facebook.com/v20.0/{phone_number_id}/messages",
                headers=headers, json=body,
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"Meta WhatsApp HTTP {resp.status_code}: {resp.text[:300]}")
            sent.append(to)
    return f"whatsapp sent to {len(sent)} number(s)"


_SENDERS = {
    "email": _send_email,
    "discord": _send_discord,
    "whatsapp": _send_whatsapp,
}


# ── Test helper ───────────────────────────────────────────

async def send_test_alert(db, channel: str, tenant_id: str = "default") -> Dict[str, Any]:
    rules = db.get_alert_rules(tenant_id)
    cfg = (rules.get("channels") or {}).get(channel) or {}
    sender = _SENDERS.get(channel)
    if not sender:
        raise RuntimeError(f"Unknown channel: {channel}")
    payload = {
        "event_id": "test",
        "tenant_id": tenant_id,
        "camera_id": "test-camera",
        "camera_name": "Test Camera",
        "person_id": None,
        "person_key": "test",
        "identity_name": "Ayonix Test Alert",
        "category": "watchlist",
        "confidence": 0.99,
        "thumbnail_url": None,
        "timestamp": _now_iso(),
    }
    response = await sender(cfg, payload)
    db.insert_alert_delivery_log({
        "alert_job_id": "",
        "event_id": "test",
        "channel": channel,
        "provider": cfg.get("provider", channel),
        "recipient": json.dumps(cfg.get("to_emails") or cfg.get("to_numbers") or [cfg.get("webhook_url", "")])[:500],
        "status": "sent",
        "response": response,
    })
    return {"ok": True, "response": response}


# ── Dispatcher loop ───────────────────────────────────────

async def dispatcher_loop(db):
    """Background task: drains pending alert_jobs and sends them."""
    logger.info("[Alerts] Dispatcher loop starting")
    while True:
        try:
            jobs = db.claim_pending_alert_jobs(limit=10)
            for job in jobs:
                await _process_job(db, job)
        except asyncio.CancelledError:
            logger.info("[Alerts] Dispatcher cancelled")
            return
        except Exception:
            logger.exception("[Alerts] dispatcher tick failed")
        await asyncio.sleep(_DISPATCH_INTERVAL)


async def _process_job(db, job: Dict[str, Any]) -> None:
    job_id = job["id"]
    channel = job["channel"]
    attempts = int(job.get("attempts") or 0) + 1
    payload = {}
    try:
        payload = json.loads(job.get("payload") or "{}")
    except Exception:
        payload = {}

    rules = db.get_alert_rules(job.get("tenant_id") or "default")
    cfg = (rules.get("channels") or {}).get(channel) or {}
    sender = _SENDERS.get(channel)

    db.update_alert_job(job_id, status="sending", attempts=attempts)

    if not sender:
        db.update_alert_job(job_id, status="failed", last_error=f"unknown channel {channel}")
        db.insert_alert_delivery_log({
            "alert_job_id": job_id, "event_id": job.get("event_id", ""), "channel": channel,
            "status": "failed", "response": f"unknown channel {channel}",
        })
        return

    try:
        response = await sender(cfg, payload)
        db.update_alert_job(job_id, status="sent", sent_at=_now_iso(), last_error="")
        db.insert_alert_delivery_log({
            "alert_job_id": job_id, "event_id": job.get("event_id", ""), "channel": channel,
            "provider": cfg.get("provider", channel),
            "recipient": json.dumps(cfg.get("to_emails") or cfg.get("to_numbers") or [cfg.get("webhook_url", "")])[:500],
            "status": "sent", "response": response,
        })
        logger.info("[Alerts] Delivered job=%s channel=%s event=%s", job_id[:8], channel, job.get("event_id", "")[:8])
    except Exception as e:
        err = str(e)[:500]
        if attempts >= _MAX_ATTEMPTS:
            db.update_alert_job(job_id, status="failed", last_error=err)
            logger.warning("[Alerts] Job %s permanently failed: %s", job_id[:8], err)
        else:
            delay = _backoff_for(attempts)
            next_at = (datetime.utcnow() + timedelta(seconds=delay)).isoformat()
            db.update_alert_job(job_id, status="pending", scheduled_at=next_at, last_error=err)
            logger.info("[Alerts] Job %s retry in %ss (attempt %d/%d): %s", job_id[:8], delay, attempts, _MAX_ATTEMPTS, err)
        db.insert_alert_delivery_log({
            "alert_job_id": job_id, "event_id": job.get("event_id", ""), "channel": channel,
            "provider": cfg.get("provider", channel),
            "status": "failed", "response": err,
        })