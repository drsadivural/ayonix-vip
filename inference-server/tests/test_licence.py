"""Licences on the engine's machine (app/licence.py): which machine, which time,
and whether a key lets the engine work. All identifiers here are made up."""
from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import edition, licence  # noqa: E402

DAY = 86400.0
TPM = "5d1c9e0a7b3f4e2d8c6a1b0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d"
NOW = 1_797_000_000.0  # 2026-12-10


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@pytest.fixture()
def vendor(monkeypatch):
    """A signing key of our own, in place of the vendor's (not a strict build)."""
    key = Ed25519PrivateKey.generate()
    pub = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    monkeypatch.setenv("AYONIX_LICENSE_PUBLIC_KEY", b64url(pub))
    monkeypatch.setattr(edition, "STRICT", False)
    monkeypatch.setattr(edition, "BUILD_TIME", 0.0)

    def sign(payload: dict) -> str:
        data = json.dumps(payload).encode()
        return f"{b64url(data)}.{b64url(key.sign(data))}"

    return sign


MACHINE_A = licence.identity_from("linux", {
    "uuid": "7c2a91e4-3b5d-4f6a-9c1e-2d4b6a8c0e1f", "board": "BRD-4471-XK", "serial": "SYS-99812-QZ",
    "disk": ["S3Z2NB0K123456A", "WD-WX81A2345678"], "nic": ["3c:ec:ef:12:34:56"],
    "os": "4f1e2d3c4b5a69788796a5b4c3d2e1f0", "cpu": "Intel(R) Xeon(R) CPU E-2236 @ 3.40GHz",
})
MACHINE_B = licence.identity_from("linux", {
    "uuid": "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d", "board": "BRD-0001-ZZ", "serial": "SYS-00002-AA",
    "disk": ["S3Z2NB0K999999Z"], "nic": ["3c:ec:ef:65:43:21"],
    "os": "0f1e2d3c4b5a69788796a5b4c3d2e1f4", "cpu": "Intel(R) Xeon(R) CPU E-2236 @ 3.40GHz",
})


def v2(sign, identity=MACHINE_A, days=365.0, issued=NOW - DAY, **extra):
    payload = {
        "v": 2, "licenseId": "lic-1", "product": "FRS", "edition": "Enterprise", "customerName": "Example Ltd",
        "issuedUtc": licence._iso(issued), "expiryUtc": licence._iso(issued + days * DAY),
        "machine": {"v": 2, "platform": identity.platform, "parts": [list(p) for p in licence.machine_parts(identity)]},
        "features": {"maxCameras": 8},
    }
    payload.update(extra)
    return sign(payload)


class FakeBoot:
    """The kernel's boot id and uptime, moved by hand."""

    def __init__(self, boot="boot-1", up=3600.0):
        self.boot, self.up = boot, up

    def __call__(self):
        return self.boot, self.up


@pytest.fixture()
def clk(tmp_path):
    c = licence.Clock(tmp_path / "licence-clock.json")
    c.fake = FakeBoot()
    c._boot = c.fake
    return c


# ── values ──────────────────────────────────────────────────────────────────
def test_placeholder_identifiers_are_not_identifiers():
    for bogus in ("To be filled by O.E.M.", "Default string", "0", "   ", None, "System Serial Number", "AAAAAAAA", "N/A"):
        assert licence.norm_serial(bogus) is None
    assert licence.norm_serial(" ab12 cd34 ") == "AB12CD34"
    assert licence.norm_uuid("03000200-0400-0500-0006-000700080009") is None
    assert licence.norm_uuid("FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF") is None
    assert licence.norm_uuid("7C2A91E4-3B5D-4F6A-9C1E-2D4B6A8C0E1F") == "7c2a91e4-3b5d-4f6a-9c1e-2d4b6a8c0e1f"
    # A card's own address, not a made-up (locally administered) or multicast one.
    assert licence.norm_mac("3CECEF123456") == "3c:ec:ef:12:34:56"
    assert licence.norm_mac("02:42:ac:11:00:02") is None
    assert licence.norm_mac("01:00:5e:00:00:01") is None
    assert licence.norm_osid("4f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0") == "4f1e2d3c4b5a69788796a5b4c3d2e1f0"
    assert licence.norm_osid("0" * 32) is None


def test_machine_codes_carry_the_hashes_and_catch_typos():
    parts = licence.machine_parts(MACHINE_A)
    assert {k for k, _ in parts} == {"uuid", "board", "serial", "disk", "nic", "os", "cpu"}
    assert all(len(h) == 16 for _, h in parts)
    # Hashes only: nothing of the identifiers themselves.
    code = licence.machine_code(parts, "linux")
    assert code.startswith("FRS2-") and "BRD" not in code
    assert licence.parse_machine_code(code) == ("linux", parts)
    assert licence.parse_machine_code(" " + code[:20] + "\n" + code[20:]) == ("linux", parts)
    broken = code[:-3] + ("A" if code[-3] != "A" else "B") + code[-2:]
    with pytest.raises(ValueError, match="mistyped"):
        licence.parse_machine_code(broken)
    with pytest.raises(ValueError, match="FRS2-"):
        licence.parse_machine_code("XXXXX-ABCDE")


def test_a_machine_keeps_its_licence_through_a_new_disk_but_not_another_machine():
    licensed = licence.machine_parts(MACHINE_A)
    same = licence.match(licensed, licence.machine_parts(MACHINE_A))
    assert same["ok"] and same["score"] == same["total"] == 13
    new_disk = licence.identity_from("linux", {**{k: v for k, v in MACHINE_A.values.items()}, "disk": ["NEWDISK0001"], "nic": ["3c:ec:ef:00:00:01"]})
    after = licence.match(licensed, licence.machine_parts(new_disk))
    assert after["ok"] and after["missing"] == ["disk", "nic"] and after["score"] == 9
    other = licence.match(licensed, licence.machine_parts(MACHINE_B))
    # Only the CPU model is the same: a copy on other hardware.
    assert not other["ok"] and other["matched"] == ["cpu"]
    # A copy of the disk (same OS installation id) on other hardware: still not.
    clone = licence.identity_from("linux", {**MACHINE_B.values, "os": MACHINE_A.values["os"], "disk": MACHINE_A.values["disk"]})
    assert not licence.match(licensed, licence.machine_parts(clone))["ok"]


def test_one_disk_of_several_is_enough_for_disks():
    licensed = licence.machine_parts(MACHINE_A)
    one_left = licence.identity_from("linux", {**MACHINE_A.values, "disk": ["S3Z2NB0K123456A", "BRANDNEWDISK9"]})
    assert "disk" in licence.match(licensed, licence.machine_parts(one_left))["matched"]


def test_a_machine_with_too_little_to_go_on_says_so():
    bare = licence.identity_from("wsl", {"cpu": "AMD Ryzen 7 5800X"})
    summary = licence.machine_summary(bare)
    assert summary["platform"] == "wsl" and summary["weight"] == 1 and summary["enough"] is False
    assert licence.machine_summary(MACHINE_A)["enough"] is True


# ── signatures ──────────────────────────────────────────────────────────────
def test_the_pure_python_check_agrees_with_cryptography():
    key = Ed25519PrivateKey.generate()
    pub = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    msg = b'{"licenseId":"x","product":"FRS"}'
    sig = key.sign(msg)
    assert licence._verify_pure(pub, msg, sig)
    assert not licence._verify_pure(pub, msg + b" ", sig)
    assert not licence._verify_pure(pub, msg, sig[:63] + bytes([sig[63] ^ 1]))
    assert licence.verify_signature(pub, msg, sig) and not licence.verify_signature(pub, b"other", sig)


def test_the_vendors_key_is_built_in_and_a_customer_build_cannot_replace_it(monkeypatch):
    monkeypatch.setenv("AYONIX_LICENSE_PUBLIC_KEY", b64url(b"\x01" * 32))
    monkeypatch.setattr(edition, "STRICT", False)
    assert licence.public_key() == b"\x01" * 32
    monkeypatch.setattr(edition, "STRICT", True)
    assert licence.public_key() == licence._from_b64url(licence.LICENSE_PUBLIC_KEY)


# ── keys ────────────────────────────────────────────────────────────────────
def test_a_key_for_this_machine_works_and_one_for_another_does_not(vendor, clk):
    key = v2(vendor)
    ok = licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW)
    assert ok.ok and ok.machine["ok"]
    elsewhere = licence.check_key(key, identity=MACHINE_B, clk=clk, now=NOW)
    assert not elsewhere.ok and elsewhere.problem == "machine"
    assert "another machine" in elsewhere.error and "machine code" in elsewhere.error


def test_keys_not_issued_by_the_vendor_are_refused(vendor, clk):
    key = v2(vendor)
    head, sig = key.split(".")
    forged = json.loads(base64.urlsafe_b64decode(head + "=="))
    forged["features"]["maxCameras"] = 999
    tampered = f"{b64url(json.dumps(forged).encode())}.{sig}"
    assert licence.check_key(tampered, identity=MACHINE_A, clk=clk, now=NOW).problem == "signature"
    assert licence.check_key("not a key", clk=clk, now=NOW).problem == "malformed"
    other = Ed25519PrivateKey.generate()
    data = json.dumps({"product": "FRS", "expiryUtc": "2030-01-01T00:00:00Z"}).encode()
    assert licence.check_key(f"{b64url(data)}.{b64url(other.sign(data))}", clk=clk, now=NOW).problem == "signature"


def test_a_customer_build_takes_only_keys_bound_to_its_machine(vendor, clk):
    floating = vendor({"licenseId": "old", "product": "FRS", "expiryUtc": licence._iso(NOW + 30 * DAY),
                       "machineBinding": {"enabled": False}})
    assert licence.check_key(floating, clk=clk, now=NOW, strict=False).ok
    refused = licence.check_key(floating, clk=clk, now=NOW, strict=True)
    assert refused.problem == "strict" and "machine code" in refused.error
    assert licence.check_key(v2(vendor), identity=MACHINE_A, clk=clk, now=NOW, strict=True).ok


def test_expiry(vendor, clk):
    key = v2(vendor, days=10, issued=NOW - 20 * DAY)
    v = licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW)
    assert v.problem == "expired" and "expired on" in v.error


# ── the clock ───────────────────────────────────────────────────────────────
def test_setting_the_clock_back_gains_nothing(vendor, clk):
    key = v2(vendor, days=30, issued=NOW - 29 * DAY)
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW).ok
    clk.fake.up += 2 * DAY
    # Two days later the licence has expired...
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW + 2 * DAY).problem == "expired"
    # ...and setting the clock back a day does not bring it back: the mark kept real time.
    clk.fake.up += 60
    back = licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW + DAY)
    assert back.problem == "expired"


def test_a_clock_set_far_back_stops_the_licence_until_it_is_right(vendor, clk):
    key = v2(vendor)
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW).ok
    clk.fake.up += 120
    v = licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW - 60 * DAY)
    assert v.problem == "clock" and "Set the correct date and time" in v.error
    clk.fake.up += 120
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW + 240).ok


def test_the_clock_set_back_while_the_server_was_off_is_noticed(vendor, clk):
    key = v2(vendor)
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW).ok
    # Switched off, the BIOS clock set back a year, switched on.
    clk.fake.boot, clk.fake.up = "boot-2", 30.0
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW - 365 * DAY).problem == "clock"
    clk.fake.up = 900.0
    assert licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW - 365 * DAY).problem == "clock"


def test_a_clock_set_far_ahead_by_mistake_does_not_take_the_mark_with_it(clk):
    t = clk.tick(now=NOW)
    assert t["trusted"] == NOW and not t["ahead"]
    clk.fake.up += 60
    jumped = clk.tick(now=NOW + 400 * DAY)
    assert jumped["ahead"] and jumped["trusted"] == pytest.approx(NOW + 60)
    # Put right again: nothing to undo.
    clk.fake.up += 60
    fixed = clk.tick(now=NOW + 120)
    assert fixed["problem"] is None and fixed["trusted"] == pytest.approx(NOW + 120)


def test_after_a_boot_the_clock_is_trusted_once_it_has_had_time_to_be_set(clk):
    clk.tick(now=NOW)
    clk.fake.boot, clk.fake.up = "boot-2", 20.0
    # Off for a week. Right after the boot the clock is not taken yet.
    early = clk.tick(now=NOW + 7 * DAY)
    assert early["trusted"] == NOW and not early["anchored"]
    clk.fake.up = 700.0
    later = clk.tick(now=NOW + 7 * DAY + 680)
    assert later["anchored"] and later["trusted"] == pytest.approx(NOW + 7 * DAY + 680)


def test_nothing_earlier_than_the_licence_or_the_servers_own_record_is_believed(vendor, clk):
    # Issued tomorrow by the vendor's clock: this server's clock is two days slow.
    key = v2(vendor, issued=NOW + 2 * DAY)
    v = licence.check_key(key, identity=MACHINE_A, clk=clk, now=NOW)
    assert v.problem == "clock"
    t = clk.tick([NOW + 5 * DAY], now=NOW)
    assert t["trusted"] == NOW + 5 * DAY and t["problem"] == "clock"


def test_a_clock_reset_brings_the_mark_back_once_and_only_from_where_it_was(vendor, clk):
    clk.tick(now=NOW + 400 * DAY)  # set far ahead before anything was seen
    clk.fake.up += 60
    assert clk.tick(now=NOW)["problem"] == "clock"
    mark = clk.mark()
    reset = vendor({"type": "clock-reset", "licenseId": "reset-1", "product": "FRS",
                    "machine": {"v": 2, "parts": [list(p) for p in licence.machine_parts(MACHINE_A)]},
                    "resetFrom": licence._iso(mark), "resetTo": licence._iso(NOW - 60),
                    "issuedUtc": licence._iso(NOW - 60), "expiryUtc": licence._iso(NOW + 7 * DAY)})
    elsewhere = licence.apply_clock_reset(reset, identity=MACHINE_B, clk=clk)
    assert elsewhere == (False, "This clock reset is for another machine.")
    ok, said = licence.apply_clock_reset(reset, identity=MACHINE_A, clk=clk)
    assert ok, said
    clk.fake.up += 60
    assert clk.tick(now=NOW + 60)["problem"] is None
    again = licence.apply_clock_reset(reset, identity=MACHINE_A, clk=clk)
    assert again[0] is False
    # A reset is not a licence, and a licence is not a reset.
    assert licence.check_key(reset, identity=MACHINE_A, clk=clk, now=NOW).problem == "malformed"
    assert licence.apply_clock_reset(v2(vendor), identity=MACHINE_A, clk=clk) == (False, "That is a licence, not a clock reset.")


def _reset_for(vendor, mark, rid="reset-2"):
    return vendor({"type": "clock-reset", "licenseId": rid, "product": "FRS",
                   "machine": {"v": 2, "parts": [list(p) for p in licence.machine_parts(MACHINE_A)]},
                   "resetFrom": licence._iso(mark), "resetTo": licence._iso(NOW),
                   "issuedUtc": licence._iso(NOW), "expiryUtc": licence._iso(NOW + 7 * DAY)})


def test_a_clock_reset_holds_though_the_mark_moved_on_since_the_code(vendor, clk):
    clk.tick(now=NOW + 30 * DAY)  # once far ahead
    clk.fake.up += 60
    assert clk.tick(now=NOW)["problem"] == "clock"
    code_mark = clk.mark()  # what the License page's clock code shows
    # The vendor answers hours later; the server checked its licence meanwhile.
    for _ in range(5):
        clk.fake.up += 3600
        clk.tick(now=NOW + 3600)
    assert clk.mark() > code_mark + 4 * 3600
    ok, said = licence.apply_clock_reset(_reset_for(vendor, code_mark), identity=MACHINE_A, clk=clk)
    assert ok, said
    clk.fake.up += 60
    assert clk.tick(now=NOW + 5 * 3600 + 60)["problem"] is None


def test_a_clock_reset_is_refused_a_week_after_its_code_or_after_another_reset(vendor, clk):
    clk.tick(now=NOW + 30 * DAY)
    clk.fake.up += 60
    clk.tick(now=NOW)
    code_mark = clk.mark()
    clk.fake.up += 8 * DAY
    clk.tick(now=NOW + 8 * DAY)
    late = licence.apply_clock_reset(_reset_for(vendor, code_mark, "late"), identity=MACHINE_A, clk=clk)
    assert late[0] is False and "another state" in late[1]
    # A newer code's reset brings the mark down; an older code is then stale.
    assert licence.apply_clock_reset(_reset_for(vendor, clk.mark(), "newer"), identity=MACHINE_A, clk=clk)[0]
    stale = licence.apply_clock_reset(_reset_for(vendor, code_mark, "older"), identity=MACHINE_A, clk=clk)
    assert stale[0] is False


def test_the_clock_code_names_the_machine_and_the_mark(clk):
    clk.tick(now=NOW)
    code = licence.clock_code(MACHINE_A, clk)
    body = json.loads(base64.urlsafe_b64decode(code[5:] + "=="))
    assert code.startswith("FRSC-") and body["h"] == NOW
    assert licence.parse_machine_code(body["m"])[1] == licence.machine_parts(MACHINE_A)


# ── reading the machine ─────────────────────────────────────────────────────
def _write(path: Path, text) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(text, bytes):
        path.write_bytes(text)
    else:
        path.write_text(text)


def test_a_linux_host_is_read_from_its_sys_and_machine_id(tmp_path, monkeypatch):
    sys_ = tmp_path / "sys"
    dmi = sys_ / "class" / "dmi" / "id"
    _write(dmi / "product_uuid", "7c2a91e4-3b5d-4f6a-9c1e-2d4b6a8c0e1f\n")
    _write(dmi / "board_serial", "To be filled by O.E.M.\n")
    _write(dmi / "product_serial", "SYS-99812-QZ\n")
    # An NVMe disk, a SATA disk known by its VPD page, a USB stick, a loop device.
    _write(sys_ / "block" / "nvme0n1" / "removable", "0")
    _write(sys_ / "block" / "nvme0n1" / "device" / "serial", "  S3Z2NB0K123456A  ")
    _write(sys_ / "block" / "sda" / "removable", "0")
    serial = b"WD-WX81A2345678"
    _write(sys_ / "block" / "sda" / "device" / "vpd_pg80", bytes([0, 0x80, 0, len(serial)]) + serial)
    _write(sys_ / "block" / "sdb" / "removable", "1")
    _write(sys_ / "block" / "sdb" / "device" / "serial", "USBSTICK0001")
    _write(sys_ / "block" / "loop0" / "removable", "0")
    # A PCI card, a USB adapter, Docker's bridge (no device), and an address set by hand.
    pci = sys_ / "devices" / "pci0000:00" / "0000:00:1f.6"
    usb = sys_ / "devices" / "pci0000:00" / "usb1" / "1-1"
    pci.mkdir(parents=True)
    usb.mkdir(parents=True)
    for name, dev, mac, assign in (("eno1", pci, "3c:ec:ef:12:34:56", "0"), ("enx1", usb, "00:e0:4c:68:00:01", "0"),
                                   ("docker0", None, "00:11:22:33:44:55", "0"), ("eno2", pci, "3c:ec:ef:99:99:99", "3")):
        d = sys_ / "class" / "net" / name
        _write(d / "address", mac + "\n")
        _write(d / "addr_assign_type", assign)
        if dev is not None:
            os.symlink(dev, d / "device")
    _write(tmp_path / "etc" / "machine-id", "4f1e2d3c4b5a69788796a5b4c3d2e1f0\n")
    monkeypatch.setattr(licence, "HOST_ROOT", tmp_path)
    monkeypatch.setattr(licence, "_in_wsl", lambda: False)
    monkeypatch.setattr(licence, "_cpu_model", lambda: "Intel(R) Xeon(R) CPU E-2236 @ 3.40GHz")
    monkeypatch.setattr(licence.os, "name", "posix")
    ident = licence.collect_identity()
    assert ident.platform == "linux"
    assert ident.values == {
        "uuid": ["7c2a91e4-3b5d-4f6a-9c1e-2d4b6a8c0e1f"], "serial": ["SYS-99812-QZ"],
        "disk": ["S3Z2NB0K123456A", "WD-WX81A2345678"], "nic": ["3c:ec:ef:12:34:56"],
        "os": ["4f1e2d3c4b5a69788796a5b4c3d2e1f0"], "cpu": ["intel(r) xeon(r) cpu e-2236 @ 3.40ghz"],
    }


def test_in_wsl_the_pc_is_what_windows_wrote_and_the_cpu_what_this_kernel_sees(tmp_path, monkeypatch):
    monkeypatch.setattr(licence, "HOST_ROOT", tmp_path)
    monkeypatch.setattr(licence, "_in_wsl", lambda: True)
    monkeypatch.setattr(licence, "_cpu_model", lambda: "AMD Ryzen 7 5800X 8-Core Processor")
    monkeypatch.setattr(licence.os, "name", "posix")
    missing = licence.collect_identity()
    assert missing.platform == "wsl" and missing.values == {"cpu": ["amd ryzen 7 5800x 8-core processor"]}
    assert "scheduled task" in (missing.note or "")
    _write(tmp_path / "ayonix" / "machine.json", "\ufeff" + json.dumps({
        "v": 1, "uuid": "7C2A91E4-3B5D-4F6A-9C1E-2D4B6A8C0E1F", "board": "BRD-4471-XK", "serial": "Default string",
        "disk": ["S3Z2NB0K123456A"], "nic": ["3C-EC-EF-12-34-56"], "os": "4f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
        "tpm": TPM, "cpu": "something else entirely",
    }))
    ident = licence.collect_identity()
    assert ident.values["cpu"] == ["amd ryzen 7 5800x 8-core processor"]
    assert ident.values["uuid"] == ["7c2a91e4-3b5d-4f6a-9c1e-2d4b6a8c0e1f"] and "serial" not in ident.values
    assert ident.values["tpm"] == [TPM] and ident.values["nic"] == ["3c:ec:ef:12:34:56"]
    assert ident.note is None


# ── the engine's own gate (a customer build) ────────────────────────────────
def test_a_customer_build_answers_nothing_but_its_health_without_a_licence(vendor, clk, monkeypatch):
    async def ok(_request):
        return JSONResponse({"ok": True})

    app = Starlette(routes=[Route("/health", ok), Route("/extract", ok, methods=["POST"]), Route("/licence/machine", ok)])
    client = TestClient(licence.LicenceMiddleware(app))
    monkeypatch.setattr(edition, "STRICT", False)
    assert client.post("/extract").status_code == 200
    monkeypatch.setattr(edition, "STRICT", True)
    monkeypatch.setattr(licence, "_clock", clk)
    monkeypatch.setattr(licence, "this_machine", lambda max_age=600.0: MACHINE_A)
    licence._verdicts.clear()
    assert client.get("/health").status_code == 200
    assert client.get("/licence/machine").status_code == 200
    refused = client.post("/extract")
    assert refused.status_code == 402 and refused.json()["licence"] == "none"
    monkeypatch.setattr(licence, "public_key", lambda: _vendor_public(monkeypatch))
    # In a strict build the key is the built-in one: the test's key is let in by hand here.
    good = v2(vendor, issued=licence.time.time() - DAY)
    assert client.post("/extract", headers={"X-Ayonix-Licence": good}).status_code == 200
    other = v2(vendor, identity=MACHINE_B, issued=licence.time.time() - DAY)
    licence._verdicts.clear()
    wrong = client.post("/extract", headers={"X-Ayonix-Licence": other})
    assert wrong.status_code == 402 and wrong.json()["licence"] == "machine"


def _vendor_public(monkeypatch) -> bytes:
    return licence._from_b64url(os.environ["AYONIX_LICENSE_PUBLIC_KEY"])


# ── device templates on a customer's own server ─────────────────────────────
def test_device_templates_are_made_only_for_a_company_licensed_on_this_machine(vendor, clk, monkeypatch):
    from app import device_templates

    good = v2(vendor, issued=licence.time.time() - DAY)

    class Api:
        def __init__(self):
            self.calls = []

        def rpc(self, name, args):
            self.calls.append((name, args))
            if name == "device_templates_missing":
                return [{"photo_id": "ph-1", "tenant_id": "licensed", "image_url": "t/a.jpg"},
                        {"photo_id": "ph-2", "tenant_id": "unlicensed", "image_url": "t/b.jpg"}]
            return True

        def licence_key(self, tenant_id):
            return good if tenant_id == "licensed" else None

        def photo(self, path):
            return b"face"

    monkeypatch.setattr(edition, "STRICT", True)
    monkeypatch.setattr(licence, "public_key", lambda: _vendor_public(monkeypatch))
    monkeypatch.setattr(licence, "_clock", clk)
    monkeypatch.setattr(licence, "this_machine", lambda max_age=600.0: MACHINE_A)
    licence._verdicts.clear()
    api = Api()
    keeper = device_templates.Keeper(api, lambda data: [0.5] * 512)
    assert keeper.run_once() == 2
    made = [a["p_photo_id"] for n, a in api.calls if n == "add_device_template"]
    gaps = [(a["p_photo_id"], a["p_reason"]) for n, a in api.calls if n == "note_device_template_gap"]
    assert made == ["ph-1"]
    assert gaps == [("ph-2", "the company has no licence for this machine")]
