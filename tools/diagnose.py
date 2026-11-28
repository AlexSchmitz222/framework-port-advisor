#!/usr/bin/env python3
"""Diagnose-Schnappschuss für framework-port-advisor.

Gibt den Zustand der USB-C-Ports (/sys/class/typec), der USB4/Thunderbolt-
Geräte und aller USB-Geräte (/sys/bus/usb/devices) aus – samt aufgelöstem
sysfs-Pfad und dem zuständigen Controller (USB4-Router-xHCI vs. reines xHCI).

Nur Standardbibliothek, kein Root nötig.

Beispiele:
    ./tools/diagnose.py "slot1=hdmi slot2=leer slot3=usb-a slot4=netzteil"
    ./tools/diagnose.py --save "slot1=hdmi slot2=leer slot3=usb-a slot4=netzteil"
    ./tools/diagnose.py -o /tmp/test.txt "slot1=leer"
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import platform
import re
import sys
from pathlib import Path

SYS_TYPEC = Path("/sys/class/typec")
SYS_USB = Path("/sys/bus/usb/devices")
SYS_TB = Path("/sys/bus/thunderbolt/devices")
SYS_PCI = Path("/sys/bus/pci/devices")
SYS_DMI = Path("/sys/class/dmi/id")

REPO_ROOT = Path(__file__).resolve().parent.parent
DIAG_DIR = REPO_ROOT / "diagnostics"

# Attribute, die nichts Brauchbares liefern oder Nebenwirkungen haben.
SKIP_ATTRS = {"uevent", "remove", "descriptors", "new_id", "remove_id",
              "bind", "unbind", "config", "rom", "resource"}

PCI_CLASS_XHCI = "0x0c0330"
PCI_CLASS_USB4_NHI = "0x0c0340"

USB_CLASSES = {
    "00": "per-interface", "01": "audio", "02": "comm", "03": "hid",
    "05": "physical", "06": "image", "07": "printer", "08": "storage",
    "09": "hub", "0a": "cdc-data", "0b": "smartcard", "0d": "security",
    "0e": "video", "0f": "healthcare", "10": "av", "11": "billboard",
    "12": "typec-bridge", "dc": "diagnostic", "e0": "wireless",
    "ef": "misc", "fe": "app-specific", "ff": "vendor",
}


# --------------------------------------------------------------------------
# Hilfsfunktionen
# --------------------------------------------------------------------------

def read(path: Path, limit: int = 4096) -> str | None:
    """sysfs-Attribut lesen; None, wenn nicht vorhanden/lesbar."""
    try:
        with open(path, "rb") as f:
            data = f.read(limit)
    except OSError:
        return None
    text = data.decode("utf-8", "replace").strip()
    return " | ".join(line.strip() for line in text.splitlines()) if "\n" in text else text


def natural_key(s: str):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]


def realpath(p: Path) -> str:
    try:
        return str(p.resolve())
    except OSError:
        return "?"


def link_target(p: Path) -> str | None:
    try:
        return os.readlink(p)
    except OSError:
        return None


def dump_attrs(d: Path, indent: str, out: list[str], skip: set[str] = frozenset()) -> None:
    """Alle lesbaren regulären Dateien eines sysfs-Verzeichnisses ausgeben."""
    try:
        entries = sorted(os.scandir(d), key=lambda e: natural_key(e.name))
    except OSError:
        return
    for e in entries:
        if e.name in SKIP_ATTRS or e.name in skip:
            continue
        try:
            if not e.is_file(follow_symlinks=False):
                continue
        except OSError:
            continue
        val = read(Path(e.path))
        if val is not None:
            out.append(f"{indent}{e.name}={val}")


def dump_links(d: Path, indent: str, out: list[str],
               skip: set[str] = frozenset({"subsystem", "driver", "firmware_node", "of_node"})) -> None:
    """Symlinks eines Verzeichnisses (z. B. usb2-port1, usb_power_delivery) ausgeben."""
    try:
        entries = sorted(os.scandir(d), key=lambda e: natural_key(e.name))
    except OSError:
        return
    for e in entries:
        if e.name in skip or not e.is_symlink():
            continue
        out.append(f"{indent}{e.name} -> {realpath(Path(e.path))}")


def subdirs(d: Path, pattern: str) -> list[Path]:
    rx = re.compile(pattern)
    try:
        return sorted((p for p in d.iterdir() if rx.fullmatch(p.name) and p.is_dir()),
                      key=lambda p: natural_key(p.name))
    except OSError:
        return []


# --------------------------------------------------------------------------
# PCI / Controller-Klassifizierung
# --------------------------------------------------------------------------

PCI_ADDR_RX = re.compile(r"[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]")


def pci_chain(sys_path: str) -> list[str]:
    """Alle PCI-Adressen im aufgelösten Pfad, von der Wurzel nach unten."""
    return [part for part in sys_path.split("/") if PCI_ADDR_RX.fullmatch(part)]


def pci_info(addr: str) -> dict[str, str | None]:
    d = SYS_PCI / addr
    drv = link_target(d / "driver")
    return {
        "addr": addr,
        "id": f"{(read(d / 'vendor') or '?')[2:]}:{(read(d / 'device') or '?')[2:]}",
        "class": read(d / "class"),
        "driver": os.path.basename(drv) if drv else None,
        "removable": read(d / "removable"),
    }


_controller_cache: dict[str, str] = {}


def classify_controller(addr: str) -> str:
    """xHCI einordnen: USB4-Router-xHCI, xHCI hinter Tunnel (Dock) oder intern."""
    if addr in _controller_cache:
        return _controller_cache[addr]

    chain = pci_chain(realpath(SYS_PCI / addr))
    info = pci_info(addr)
    parts = []

    # Hinter einem USB4/TB-PCIe-Tunnel (Dock, eGPU …)?
    tunneled = any(read(SYS_PCI / a / "removable") == "removable" for a in chain)

    # USB4-Host-Router: NHI im selben PCI-Gerät (gleiche Domain:Bus:Device).
    base = addr.rsplit(".", 1)[0]
    nhis = []
    for fn in range(8):
        sib = f"{base}.{fn}"
        if sib != addr and read(SYS_PCI / sib / "class") == PCI_CLASS_USB4_NHI:
            nhis.append(sib)

    if info["class"] != PCI_CLASS_XHCI:
        parts.append(f"kein xHCI (class {info['class']})")
    if tunneled:
        parts.append("xHCI hinter USB4/TB-Tunnel (externes Gerät/Dock)")
    elif nhis:
        parts.append(f"USB4/Thunderbolt-Router-xHCI (NHI {', '.join(nhis)})")
    else:
        parts.append("xHCI (ohne USB4)")

    result = "; ".join(parts)
    _controller_cache[addr] = result
    return result


def controller_of(sys_path: str) -> str | None:
    """Letzte PCI-Adresse vor dem usbN-Rootbus = xHCI-Controller."""
    m = re.search(r"/([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7])/usb\d+(/|$)", sys_path)
    return m.group(1) if m else None


# --------------------------------------------------------------------------
# Abschnitte
# --------------------------------------------------------------------------

def section_header(marker: str, now: dt.datetime) -> list[str]:
    out = ["# framework-port-advisor diagnose", f"timestamp={now.isoformat(timespec='seconds')}",
           f"marker={marker}", f"kernel={platform.release()}"]
    for attr in ("sys_vendor", "product_name", "product_version", "bios_version", "bios_date"):
        val = read(SYS_DMI / attr)
        if val is not None:
            out.append(f"dmi.{attr}={val}")
    return out


def section_typec() -> list[str]:
    out = ["", "## Type-C-Ports (/sys/class/typec)"]
    ports = subdirs(SYS_TYPEC, r"port\d+")
    if not ports:
        out.append("(keine Type-C-Ports gefunden)")
        return out

    for port in ports:
        name = port.name
        out.append("")
        out.append(f"[{name}] {realpath(port)}")
        dump_attrs(port, "  ", out)
        dump_links(port, "  link.", out, skip={"subsystem", "device", "firmware_node", "power"})
        loc = port / "physical_location"
        if loc.is_dir():
            vals = []
            dump_attrs(loc, "", vals)
            out.append("  physical_location: " + " ".join(vals))

        # Alternate Modes, die der Port selbst unterstützt (portN.M)
        for am in subdirs(SYS_TYPEC, rf"{name}\.\d+"):
            vals = []
            dump_attrs(am, "", vals, skip={"description"})
            out.append(f"  altmode {am.name}: " + " ".join(vals))

        partner = SYS_TYPEC / f"{name}-partner"
        if partner.exists():
            out.append(f"  partner: {realpath(partner)}")
            dump_attrs(partner, "    ", out)
            ident = partner / "identity"
            if ident.is_dir():
                vals = []
                dump_attrs(ident, "", vals)
                out.append("    identity: " + " ".join(vals))
            for am in subdirs(partner, rf"{name}-partner\.\d+"):
                vals = []
                dump_attrs(am, "", vals, skip={"description"})
                out.append(f"    altmode {am.name}: " + " ".join(vals))
            pd = partner / "usb_power_delivery"
            if pd.exists():
                out.append(f"    usb_power_delivery -> {realpath(pd)}")
        else:
            out.append("  partner: (keiner)")

        cable = SYS_TYPEC / f"{name}-cable"
        if cable.exists():
            out.append(f"  cable: {realpath(cable)}")
            dump_attrs(cable, "    ", out)
            ident = cable / "identity"
            if ident.is_dir():
                vals = []
                dump_attrs(ident, "", vals)
                out.append("    identity: " + " ".join(vals))
    return out


def section_thunderbolt(show_serial: bool) -> list[str]:
    out = ["", "## USB4/Thunderbolt (/sys/bus/thunderbolt/devices)"]
    try:
        devs = sorted(SYS_TB.iterdir(), key=lambda p: natural_key(p.name))
    except OSError:
        out.append("(nicht vorhanden)")
        return out
    for dev in devs:
        out.append("")
        out.append(f"[{dev.name}] {realpath(dev)}")
        skip = {"key", "boot_acl", "nvm_authenticate", "nvm_authenticate_on_disconnect"}
        if not show_serial:
            skip.add("unique_id")
        dump_attrs(dev, "  ", out, skip=skip)
        for p in subdirs(dev, r"usb4_port\d+"):
            vals = []
            dump_attrs(p, "", vals)
            out.append(f"  {p.name}: " + " ".join(vals))
    return out


def section_controllers() -> list[str]:
    out = ["", "## USB-Controller und Root-Hub-Ports"]
    roots = sorted((p for p in SYS_USB.glob("usb*") if re.fullmatch(r"usb\d+", p.name)),
                   key=lambda p: natural_key(p.name))
    for root in roots:
        rp = realpath(root)
        ctrl = controller_of(rp)
        out.append("")
        out.append(f"[{root.name}] {rp}")
        out.append(f"  speed={read(root / 'speed')} version={read(root / 'version')} "
                   f"maxchild={read(root / 'maxchild')}")
        if ctrl:
            info = pci_info(ctrl)
            out.append(f"  controller={ctrl} pci_id={info['id']} class={info['class']} "
                       f"driver={info['driver']}")
            out.append(f"  typ={classify_controller(ctrl)}")
            out.append(f"  pci_pfad={' > '.join(pci_chain(rp))}")
        busnum = root.name[3:]
        for port in subdirs(root / f"{busnum}-0:1.0", rf"usb{busnum}-port\d+"):
            fields = []
            for attr in ("connect_type", "location", "state"):
                val = read(port / attr)
                if val is not None:
                    fields.append(f"{attr}={val}")
            for ln in ("peer", "connector", "device"):
                if (port / ln).exists():
                    fields.append(f"{ln}->{os.path.basename(realpath(port / ln))}")
            out.append(f"  {port.name}: " + " ".join(fields))
    return out


def interface_summary(dev: Path) -> list[str]:
    res = []
    for intf in subdirs(dev, rf"{re.escape(dev.name)}:\d+\.\d+"):
        cls = read(intf / "bInterfaceClass") or "??"
        drv = link_target(intf / "driver")
        res.append(f"{intf.name.split(':', 1)[1]}={USB_CLASSES.get(cls, cls)}"
                   f"/{os.path.basename(drv) if drv else '-'}")
    return res


def section_usb_devices(show_serial: bool) -> list[str]:
    out = ["", "## USB-Geräte (/sys/bus/usb/devices)"]
    try:
        devs = [p for p in SYS_USB.iterdir() if ":" not in p.name]
    except OSError:
        out.append("(nicht vorhanden)")
        return out
    devs.sort(key=lambda p: natural_key(p.name))

    for dev in devs:
        rp = realpath(dev)
        is_root = dev.name.startswith("usb")
        vid, pid = read(dev / "idVendor") or "????", read(dev / "idProduct") or "????"
        cls = read(dev / "bDeviceClass") or "??"
        ctrl = controller_of(rp)

        out.append("")
        out.append(f"[{dev.name}]{' (Root-Hub)' if is_root else ''} {vid}:{pid} "
                   f"{read(dev / 'manufacturer') or '-'} / {read(dev / 'product') or '-'}")
        out.append(f"  pfad={rp}")
        out.append(f"  speed={read(dev / 'speed')}Mbit/s version={read(dev / 'version')} "
                   f"bus={read(dev / 'busnum')} dev={read(dev / 'devnum')} "
                   f"devpath={read(dev / 'devpath')} class={USB_CLASSES.get(cls, cls)} "
                   f"removable={read(dev / 'removable')}")
        lanes = (read(dev / "rx_lanes"), read(dev / "tx_lanes"))
        if any(lanes):
            out.append(f"  lanes rx={lanes[0]} tx={lanes[1]}")
        serial = read(dev / "serial")
        if serial and show_serial and not is_root:
            out.append(f"  serial={serial}")
        intfs = interface_summary(dev)
        if intfs:
            out.append("  interfaces: " + " ".join(intfs))
        if ctrl:
            out.append(f"  controller={ctrl} ({classify_controller(ctrl)})")
        # Upstream-Port am Hub, an dem das Gerät hängt (z. B. 1-0:1.0/usb1-port4)
        if not is_root:
            port_link = dev / "port"
            if port_link.exists():
                out.append(f"  hub_port={'/'.join(realpath(port_link).split('/')[-2:])}")
    return out


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------

def slugify(s: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9=._-]+", "_", s).strip("_")
    return slug[:100] or "ohne-markierung"


def main() -> int:
    ap = argparse.ArgumentParser(
        description="Schnappschuss von Type-C-Ports, USB4/TB und USB-Geräten.")
    ap.add_argument("marker", nargs="*",
                    help='freie Markierung, z. B. "slot1=hdmi slot2=leer slot3=usb-a slot4=leer"')
    ap.add_argument("-s", "--save", action="store_true",
                    help=f"zusätzlich unter {DIAG_DIR.relative_to(REPO_ROOT)}/ speichern")
    ap.add_argument("-o", "--output", type=Path,
                    help="zusätzlich in diese Datei schreiben")
    ap.add_argument("--serial", action="store_true",
                    help="Seriennummern und TB-unique_id mit ausgeben (Vorsicht beim Committen)")
    ap.add_argument("-q", "--quiet", action="store_true",
                    help="nichts auf stdout ausgeben (nur mit --save/--output sinnvoll)")
    args = ap.parse_args()

    marker = " ".join(args.marker).strip()
    now = dt.datetime.now().astimezone()

    lines: list[str] = []
    lines += section_header(marker, now)
    lines += section_typec()
    lines += section_thunderbolt(args.serial)
    lines += section_controllers()
    lines += section_usb_devices(args.serial)
    text = "\n".join(lines) + "\n"

    if not args.quiet:
        sys.stdout.write(text)

    targets = []
    if args.save:
        DIAG_DIR.mkdir(parents=True, exist_ok=True)
        targets.append(DIAG_DIR / f"{now.strftime('%Y%m%d-%H%M%S')}_{slugify(marker)}.txt")
    if args.output:
        targets.append(args.output)
    for t in targets:
        t.parent.mkdir(parents=True, exist_ok=True)
        t.write_text(text, encoding="utf-8")
        print(f"gespeichert: {t}", file=sys.stderr)

    if args.quiet and not targets:
        print("Hinweis: --quiet ohne --save/--output gibt nichts aus.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
