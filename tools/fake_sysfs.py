#!/usr/bin/env python3
"""Nachgebauten sysfs-Baum für Entwicklung/Vorschau erzeugen.

Die Extension liest statt /sys diesen Baum, wenn FPA_SYSFS_ROOT gesetzt ist.
Die Werte entsprechen den Messungen in diagnostics/probe-20261128-221915.

    ./tools/fake_sysfs.py ZIEL "1=usb-a 2=hdmi 3=netzteil 4=leer" [MODELL-ID]

Port-Zuordnung und DMI-Name kommen aus extension/models/<MODELL-ID>.json
(Standard: laptop13-amd7040). Mit MODELL-ID „unbekannt“ entsteht ein Gerät ohne Profil.

Karten: leer, hdmi, hdmi-alt (HDMI ohne USB-Gerät), usb-a, ethernet, sd, netzteil, geraet
"""

import json
import re
import sys
from pathlib import Path

MODELS = Path(__file__).resolve().parent.parent / "extension" / "models"


def load_model(model_id: str) -> dict:
    if model_id == "unbekannt":
        model = json.loads((MODELS / "laptop13-amd7040.json").read_text())
        model["match"] = ["Laptop 99 (Testmodell)"]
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
    write(root / "class/dmi/id/product_name", model["match"][0])
    write(root / "class/power_supply/ACAD/online", "1" if "netzteil" in layout.values() else "0")
    bat = root / "class/power_supply/BAT1"
    write(bat / "type", "Battery")
    write(bat / "charge_full", "3741000")
    write(bat / "charge_now", "2810000")
    write(bat / "status", "Charging" if "netzteil" in layout.values() else "Discharging")
    for key, info in sorted(model["slots"].items(), key=lambda kv: int(kv[0])):
        slot = int(key)
        card = layout.get(slot, "leer")
        n = int(info["typecPort"].removeprefix("port"))
        # usbRootPorts: [USB-2-Port, USB-3-Port] (natürlich sortiert, so misst es probe.py)
        usb2, usb3 = (bus_port(p) for p in (info["usbRootPorts"] + info["usbRootPorts"])[:2])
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
        usb = {"hdmi": ("32ac", "0002", "HDMI Expansion Card", "12", "2.01", usb2),
               "ethernet": ("0bda", "8156", "USB 10/100/1G/2.5G LAN", "5000", "3.20", usb3),
               "sd": ("32ac", "0009", "SD Expansion Card", "5000", "3.20", usb3)}.get(card)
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
        layout[int(slot)] = card
    build(Path(sys.argv[1]), layout, load_model(sys.argv[3] if len(sys.argv) == 4 else "laptop13-amd7040"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
