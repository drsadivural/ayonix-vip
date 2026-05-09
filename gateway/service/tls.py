"""Self-signed TLS cert management for the gateway HTTPS listener.

Generates a long-lived self-signed certificate the first time the gateway
starts, stored at ~/.ayonix-gateway/certs/. The cert covers `localhost`,
`127.0.0.1`, and every detected non-loopback IPv4 address so operators on
the same LAN can reach https://<lan-ip>:17611 without hostname errors.

Operators must accept the self-signed cert once per browser (it is NOT
trusted by default). This is acceptable for an internal LAN gateway.
"""
from __future__ import annotations

import datetime as _dt
import ipaddress
import logging
import os
import socket
from pathlib import Path
from typing import List, Tuple

from .config import CONFIG_DIR

logger = logging.getLogger("ayonix.tls")

CERT_DIR = CONFIG_DIR / "certs"
CERT_FILE = CERT_DIR / "gateway.crt"
KEY_FILE = CERT_DIR / "gateway.key"

_CERT_VALID_YEARS = 5


def _detect_local_ips() -> List[str]:
    ips: List[str] = []
    try:
        import netifaces  # type: ignore
        for iface in netifaces.interfaces():
            try:
                addrs = netifaces.ifaddresses(iface).get(netifaces.AF_INET, [])
            except Exception:
                continue
            for a in addrs:
                ip = a.get("addr")
                if ip and ip != "127.0.0.1":
                    ips.append(ip)
    except Exception:
        try:
            ips.append(socket.gethostbyname(socket.gethostname()))
        except Exception:
            pass
    # de-dup, preserve order
    seen, out = set(), []
    for ip in ips:
        if ip not in seen:
            seen.add(ip)
            out.append(ip)
    return out


def ensure_self_signed_cert() -> Tuple[Path, Path]:
    """Return (cert_path, key_path), generating both if missing or unreadable."""
    CERT_DIR.mkdir(parents=True, exist_ok=True)
    if CERT_FILE.exists() and KEY_FILE.exists() and CERT_FILE.stat().st_size > 0:
        return CERT_FILE, KEY_FILE

    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    logger.info("Generating self-signed TLS certificate for gateway HTTPS listener")

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, "Ayonix Camera Gateway"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Ayonix"),
        ]
    )
    san_entries: List[x509.GeneralName] = [
        x509.DNSName("localhost"),
        x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
    ]
    for ip in _detect_local_ips():
        try:
            san_entries.append(x509.IPAddress(ipaddress.ip_address(ip)))
        except Exception:
            continue
    try:
        san_entries.append(x509.DNSName(socket.gethostname()))
    except Exception:
        pass

    now = _dt.datetime.utcnow()
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - _dt.timedelta(days=1))
        .not_valid_after(now + _dt.timedelta(days=365 * _CERT_VALID_YEARS))
        .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(private_key=key, algorithm=hashes.SHA256())
    )

    KEY_FILE.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    CERT_FILE.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    try:
        os.chmod(KEY_FILE, 0o600)
    except Exception:
        pass
    logger.info(f"Self-signed cert written: {CERT_FILE} (SAN includes {len(san_entries)} entries)")
    return CERT_FILE, KEY_FILE