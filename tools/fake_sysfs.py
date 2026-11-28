#!/usr/bin/env python3
"""Nachgebauten sysfs-Baum für Entwicklung/Vorschau erzeugen.

Die Extension liest statt /sys diesen Baum, wenn FPA_SYSFS_ROOT gesetzt ist.
Die Werte entsprechen den Messungen in diagnostics/probe-20261128-221915.

    ./tools/fake_sysfs.py ZIEL "1=usb-a 2=hdmi 3=netzteil 4=leer"

Karten: leer, hdmi, hdmi-alt (HDMI ohne USB-Gerät), usb-a, ethernet, sd, netzteil, geraet
"""

import sys
from pathlib import Path

SLOT_PORT = {1: 3, 2: 2, 3: 0, 4: 1}                       # aus extension/slotmap.json
SLOT_USB = {1: (8, 1), 2: (2, 2), 3: (6, 1), 4: (2, 1)}    # (Bus, Port) für USB-3-Geräte
SLOT_USB2 = {1: (7, 1), 2: (1, 2), 3: (5, 1), 4: (1, 1)}   # (Bus, Port) für USB-2-Geräte


def write(path: Path, value: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value + "\n")


def build(root: Path, layout: dict[int, str]) -> None:
    write(root / "class/dmi/id/product_name", "Laptop 13 (AMD Ryzen 7040Series)")
    write(root / "class/power_supply/ACAD/online", "1" if "netzteil" in layout.values() else "0")
    bat = root / "class/power_supply/BAT1"
    write(bat / "type", "Battery")
    write(bat / "charge_full", "3741000")
    write(bat / "charge_now", "2810000")
    write(bat / "status", "Charging" if "netzteil" in layout.values() else "Discharging")
    for slot in (1, 2, 3, 4):
        card = layout.get(slot, "leer")
        n = SLOT_PORT[slot]
        port = root / f"class/typec/port{n}"
        partner = root / f"class/typec/port{n}-partner"
        psy = root / f"class/power_supply/ucsi-source-psy-USBC000:00{n + 1}"
        sink = card == "netzteil"
        write(port / "power_role", "source [sink]" if sink or card == "leer" else "[source] sink")
        write(port / "data_role", "host [device]" if sink else "[host] device")
        # Annahme (nicht gemessen): belegt ein Gerät die 3 A, bieten die übrigen Ports nur 1,5 A an
        budget_taken = "geraet" in layout.values() and card != "geraet"
        write(port / "usb_power_delivery/source-capabilities/1:fixed_supply/maximum_current",
              "1500mA" if budget_taken else "3000mA")
        write(psy / "online", "1" if sink else "0")
        write(psy / "voltage_now", "20000000" if sink else "0")
        write(psy / "current_max", "3250000" if sink else "0")
        if card == "leer":
            continue
        write(partner / "supports_usb_power_delivery", "yes" if card in ("hdmi", "hdmi-alt", "netzteil") else "no")
        if card in ("hdmi", "hdmi-alt"):
            write(partner / "usb_power_delivery/sink-capabilities/1:fixed_supply/operational_current", "680mA")
        if card == "geraet":
            write(partner / "usb_power_delivery/sink-capabilities/1:fixed_supply/operational_current", "3000mA")
        usb = {"hdmi": ("32ac", "0002", "HDMI Expansion Card", "12", SLOT_USB2),
               "ethernet": ("0bda", "8156", "USB 10/100/1G/2.5G LAN", "5000", SLOT_USB),
               "sd": ("32ac", "0009", "SD Expansion Card", "5000", SLOT_USB)}.get(card)
        if usb:
            vid, pid, product, speed, table = usb
            bus, p = table[slot]
            dev = root / f"bus/usb/devices/{bus}-{p}"
            for k, v in (("idVendor", vid), ("idProduct", pid), ("product", product), ("speed", speed)):
                write(dev / k, v)


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 1
    layout = {}
    for tok in sys.argv[2].split():
        slot, card = tok.split("=")
        layout[int(slot)] = card
    build(Path(sys.argv[1]), layout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
