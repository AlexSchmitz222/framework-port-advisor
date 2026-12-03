#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Creates a fake sysfs tree for development and previews.

The extension reads this tree instead of /sys when FPA_SYSFS_ROOT is set.
Values follow the measurements in diagnostics/probe-20261128-221915.

    ./tools/fake_sysfs.py TARGET "1=usb-a 2=hdmi 3=charger 4=empty" [MODEL-ID]

Port mapping and DMI name come from extension/models/<MODEL-ID>.json
(default: laptop13-amd7040). MODEL-ID "unknown" creates a device without a profile.

Cards: empty, hdmi, hdmi-alt (HDMI without USB device), usb-a, ethernet, sd, charger, device,
       usb-mouse (USB-A card with a mouse that has a long product name)
"""

import json
import re
import sys
from pathlib import Path

MODELS = Path(__file__).resolve().parent.parent / "extension" / "models"
CARDS = {"empty", "hdmi", "hdmi-alt", "usb-a", "ethernet", "sd", "charger", "device", "usb-mouse"}


def load_model(model_id: str) -> dict:
    if model_id == "unknown":
        model = json.loads((MODELS / "laptop13-amd7040.json").read_text())
        model["match"] = ["Laptop 99 (test model)"]
        return model
    return json.loads((MODELS / f"{model_id}.json").read_text())


def bus_port(root_port: str) -> tuple[int, int]:
    """'usb7-port1' → (7, 1)"""
    m = re.fullmatch(r"usb(\d+)-port(\d+)", root_port)
    return int(m.group(1)), int(m.group(2))


def write(path: Path, value: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value + "\n")


def build(root: Path, layout: dict[int, str], model: dict) -> None:
    charger = "charger" in layout.values()
    write(root / "class/dmi/id/product_name", model["match"][0])
    write(root / "class/power_supply/ACAD/type", "Mains")
    write(root / "class/power_supply/ACAD/online", "1" if charger else "0")
    bat = root / "class/power_supply/BAT1"
    write(bat / "type", "Battery")
    write(bat / "charge_full", "3741000")
    write(bat / "charge_now", "2810000")
    write(bat / "status", "Charging" if charger else "Discharging")
    for key, info in sorted(model["slots"].items(), key=lambda kv: int(kv[0])):
        slot = int(key)
        card = layout.get(slot, "empty")
        n = int(info["typecPort"].removeprefix("port"))
        # usbRootPorts: [USB 2 port, USB 3 port] (natural sort order, as measured by probe.py)
        usb2, usb3 = (bus_port(p) for p in (info["usbRootPorts"] + info["usbRootPorts"])[:2])
        port = root / f"class/typec/port{n}"
        partner = root / f"class/typec/port{n}-partner"
        psy = root / f"class/power_supply/ucsi-source-psy-USBC000:00{n + 1}"
        sink = card == "charger"
        write(port / "power_role", "source [sink]" if sink or card == "empty" else "[source] sink")
        write(port / "data_role", "host [device]" if sink else "[host] device")
        # Assumption (not measured): when a device holds the 3 A, the other ports only offer 1.5 A
        budget_taken = "device" in layout.values() and card != "device"
        write(port / "usb_power_delivery/source-capabilities/1:fixed_supply/maximum_current",
              "1500mA" if budget_taken else "3000mA")
        write(psy / "type", "USB")
        write(psy / "online", "1" if sink else "0")
        write(psy / "voltage_now", "20000000" if sink else "0")
        write(psy / "current_max", "3250000" if sink else "0")
        if card == "empty":
            continue
        write(partner / "supports_usb_power_delivery", "yes" if card in ("hdmi", "hdmi-alt", "charger") else "no")
        if card in ("hdmi", "hdmi-alt"):
            write(partner / "usb_power_delivery/sink-capabilities/1:fixed_supply/operational_current", "680mA")
        if card == "device":
            write(partner / "usb_power_delivery/sink-capabilities/1:fixed_supply/operational_current", "3000mA")
        usb = {"hdmi": ("32ac", "0002", "HDMI Expansion Card", "12", "2.01", usb2),
               "ethernet": ("0bda", "8156", "USB 10/100/1G/2.5G LAN", "5000", "3.20", usb3),
               "sd": ("32ac", "0009", "SD Expansion Card", "5000", "3.20", usb3),
               "usb-mouse": ("046d", "c08a", "Logitech MX Vertical Advanced Ergonomic Mouse", "12", "2.00",
                             usb2)}.get(card)
        if usb:
            vid, pid, product, speed, version, (bus, p) = usb
            dev = root / f"bus/usb/devices/{bus}-{p}"
            for k, v in (("idVendor", vid), ("idProduct", pid), ("product", product), ("speed", speed),
                         ("version", version)):
                write(dev / k, v)


def main() -> int:
    if len(sys.argv) not in (3, 4):
        print(__doc__)
        return 1
    layout = {}
    for tok in sys.argv[2].split():
        slot, card = tok.split("=")
        if card not in CARDS:
            print(f"unknown card {card!r} – allowed: {', '.join(sorted(CARDS))}", file=sys.stderr)
            return 1
        layout[int(slot)] = card
    build(Path(sys.argv[1]), layout, load_model(sys.argv[3] if len(sys.argv) == 4 else "laptop13-amd7040"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
