#!/usr/bin/env python3
"""Interaktiver Slot-Test für framework-port-advisor.

Ablauf: Alle Slots leer machen, einmal Enter – danach führt das Tool
automatisch durch alle Schritte („Karte X in Slot N“ → „wieder raus“ → …).
Einstecken und Herausziehen werden per Polling auf sysfs erkannt.

Pro physischem Slot wird ermittelt:
  - Type-C-Port (/sys/class/typec/portN),
  - xHCI-Root-Ports (USB 2 + USB 3, z. B. usb5-port1 / usb6-port1),
  - Controller (USB4-Router-xHCI oder reines xHCI),
  - DisplayPort-Alt-Mode (mit HDMI-Karte),
  - angebotener Strom (Source-Capabilities, 1500 mA / 3000 mA).

Ergebnis: Zusammenfassung + Modellprofil-Entwurf (modell-entwurf.json) unter
diagnostics/probe-<zeitstempel>/. Bei einem bekannten Modell (extension/models/,
~/.config/framework-port-advisor/models/) kommen Slot-Namen und -Nummern aus dessen
Profil; bei einem neuen Modell sind die Matrix-Felder (display, usb, usbAHighPower)
mit null vorbelegt und müssen aus Frameworks Knowledge Base ergänzt werden.

Nur Standardbibliothek, kein Root.

    ./tools/probe.py                       # Karten im Menü wählen
    ./tools/probe.py ethernet hdmi usb-a   # direkt mit diesen Karten
    ./tools/probe.py --slots 2,4 sd        # nur bestimmte Slots
    ./tools/probe.py --slots 1,2,3,4,5,6   # neues Modell mit 6 Slots
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import select
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import diagnose as dg  # noqa: E402

# Slot-Nummer → Bezeichnung; wird in main() aus dem passenden Modellprofil gefüllt.
SLOTS: dict[int, str] = {}
MODEL_DIRS = [dg.REPO_ROOT / "extension" / "models",
              Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "framework-port-advisor" / "models"]


def find_model(product: str | None) -> dict | None:
    """Modellprofil zum DMI-Produktnamen (eigene Profile überschreiben mitgelieferte)."""
    found = None
    for d in MODEL_DIRS:
        for f in sorted(d.glob("*.json")) if d.is_dir() else []:
            try:
                m = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            if product and product in m.get("match", []):
                found = m
    return found

CARDS = {
    "ethernet": ("Ethernet-Karte", "USB 3 – zeigt den SuperSpeed-Port"),
    "hdmi":     ("HDMI-Karte", "zeigt DisplayPort-Alt-Mode (nur USB 2)"),
    "sd":       ("SD-Karte", "USB 3 – nur mit eingesteckter SD-Karte/Adapter sichtbar"),
    "usb-a":    ("USB-A-Karte", "ohne Stick: zeigt, ob die Karte allein VBUS belegt"),
    "usb-c":    ("USB-C-Karte", "nur mit angeschlossenem Gerät (Karte ist passiv)"),
    "netzteil": ("USB-C-Netzteil", "Stromtest: lädt der Laptop über diesen Slot? (direkt oder über USB-C-Karte)"),
    "pd-geraet": ("USB-C-Gerät zum Laden", "Stromtest: z. B. Handy – wie viel mA bietet der Slot an?"),
}
POWER_CARDS = {"netzteil", "pd-geraet"}
DEFAULT_CARDS = ["ethernet", "hdmi", "sd", "usb-a"]

DP_SVID = "ff01"
POLL = 0.25         # s zwischen zwei Abfragen
SETTLE = 1.2        # s ohne weitere Änderung, bevor „eingesteckt“ als stabil gilt
MIN_AFTER_DETECT = 3.5  # s nach der ersten Erkennung mindestens warten (HDMI: USB-Gerät kommt spät
                        # und verschwindet nach ~2 s wieder, PD-Aushandlung braucht ebenfalls Zeit)
TIMEOUT = 120.0     # s ohne Erkennung → Schritt überspringen

# --------------------------------------------------------------------------
# Ausgabe
# --------------------------------------------------------------------------

TTY = sys.stdout.isatty()


def c(code: str, s: str) -> str:
    return f"\033[{code}m{s}\033[0m" if TTY else s


def bold(s): return c("1", s)
def green(s): return c("32", s)
def yellow(s): return c("33", s)
def red(s): return c("31", s)
def dim(s): return c("2", s)
def cyan(s): return c("36", s)


def status_line(s: str) -> None:
    if TTY:
        print(f"\r\033[K{s}", end="", flush=True)


def clear_status() -> None:
    if TTY:
        print("\r\033[K", end="", flush=True)


# --------------------------------------------------------------------------
# Strukturierter Schnappschuss
# --------------------------------------------------------------------------

def _altmodes(d: Path, prefix: str) -> list[dict]:
    res = []
    for am in dg.subdirs(d, rf"{re.escape(prefix)}\.\d+"):
        svid = (dg.read(am / "svid") or "").lower().removeprefix("0x")
        res.append({"svid": svid, "active": dg.read(am / "active"), "mode": dg.read(am / "mode")})
    return res


def _pd_currents(pd: Path, caps: str, attr: str) -> list[int]:
    """mA-Werte aus usb_power_delivery/<caps>/*/<attr> (z. B. '3000mA')."""
    res = []
    try:
        entries = list((pd / caps).iterdir())
    except OSError:
        return res
    for e in entries:
        val = dg.read(e / attr)
        if val and val.endswith("mA") and val[:-2].isdigit():
            res.append(int(val[:-2]))
    return res


def root_port_of(name: str) -> str | None:
    """'5-1.3' -> 'usb5-port1' (Root-Port, an dem der Baum hängt)."""
    m = re.fullmatch(r"(\d+)-(\d+)(?:\..*)?", name)
    return f"usb{m.group(1)}-port{m.group(2)}" if m else None


def peer_of(root_port: str) -> str | None:
    m = re.fullmatch(r"usb(\d+)-port\d+", root_port)
    if not m:
        return None
    p = dg.SYS_USB / f"usb{m.group(1)}" / f"{m.group(1)}-0:1.0" / root_port / "peer"
    return os.path.basename(dg.realpath(p)) if p.exists() else None


def snapshot() -> dict:
    typec = {}
    for port in dg.subdirs(dg.SYS_TYPEC, r"port\d+"):
        name = port.name
        partner = dg.SYS_TYPEC / f"{name}-partner"
        has_partner = partner.exists()
        src = _pd_currents(port / "usb_power_delivery", "source-capabilities", "maximum_current")
        typec[name] = {
            "data_role": dg.read(port / "data_role"),
            "power_role": dg.read(port / "power_role"),
            "power_operation_mode": dg.read(port / "power_operation_mode"),
            "source_max_ma": max(src) if src else None,
            "partner": has_partner,
            "partner_pd": dg.read(partner / "supports_usb_power_delivery") if has_partner else None,
            "partner_sink_ma": (max(_pd_currents(partner / "usb_power_delivery", "sink-capabilities",
                                                 "operational_current"), default=None)
                                if has_partner else None),
            "partner_altmodes": _altmodes(partner, f"{name}-partner") if has_partner else [],
        }

    usb = {}
    try:
        devs = [p for p in dg.SYS_USB.iterdir() if ":" not in p.name and not p.name.startswith("usb")]
    except OSError:
        devs = []
    for dev in devs:
        rp = dg.realpath(dev)
        ctrl = dg.controller_of(rp)
        usb[dev.name] = {
            "id": f"{dg.read(dev / 'idVendor')}:{dg.read(dev / 'idProduct')}",
            "product": dg.read(dev / "product"),
            "manufacturer": dg.read(dev / "manufacturer"),
            "speed": dg.read(dev / "speed"),
            "root_port": root_port_of(dev.name),
            "controller": ctrl,
            "controller_type": dg.classify_controller(ctrl) if ctrl else None,
            "path": rp,
        }

    psy = {}
    for d in sorted(Path("/sys/class/power_supply").glob("ucsi-source-psy-*")):
        m = re.search(r"(\d+)$", d.name)
        port = f"port{int(m.group(1)) - 1}" if m else d.name   # USBC000:001 → port0
        psy[port] = {k: dg.read(d / k) for k in ("online", "voltage_now", "current_max", "status")}
    power = {"ac_online": dg.read(Path("/sys/class/power_supply/ACAD/online")),
             "battery": dg.read(Path("/sys/class/power_supply/BAT1/status"))}

    tb = {}
    try:
        routers = [p for p in dg.SYS_TB.iterdir() if re.fullmatch(r"\d+-\d+", p.name)]
    except OSError:
        routers = []
    for r in routers:
        for p in dg.subdirs(r, r"usb4_port\d+"):
            tb[f"{r.name}/{p.name}"] = dg.read(p / "link")
    return {"typec": typec, "usb": usb, "tb": tb, "psy": psy, "power": power}


def diff(before: dict, after: dict) -> dict:
    """Was ist in `after` neu, weg oder anders als in `before`?"""
    d = {"typec_new_partner": [], "typec_lost_partner": [], "typec_changed": [],
         "usb_new": {}, "usb_gone": [], "tb_changed": {}, "psy_online": []}
    for name, a in after["typec"].items():
        b = before["typec"].get(name)
        if b is None:
            continue
        if a["partner"] and not b["partner"]:
            d["typec_new_partner"].append(name)
        elif b["partner"] and not a["partner"]:
            d["typec_lost_partner"].append(name)
        elif a != b:
            d["typec_changed"].append(name)
    for name, dev in after["usb"].items():
        old = before["usb"].get(name)
        if old is None or old["id"] != dev["id"]:
            d["usb_new"][name] = dev
    d["usb_gone"] = [n for n in before["usb"] if n not in after["usb"]]
    for k, v in after["tb"].items():
        if before["tb"].get(k) != v:
            d["tb_changed"][k] = v
    for port, v in after.get("psy", {}).items():
        if v.get("online") == "1" and before.get("psy", {}).get(port, {}).get("online") != "1":
            d["psy_online"].append(port)
    return d


def something_added(d: dict) -> bool:
    return bool(d["typec_new_partner"] or d["usb_new"] or d["psy_online"])


def something_removed(d: dict) -> bool:
    return bool(d["typec_lost_partner"] or d["usb_gone"])


def full_report(marker: str) -> str:
    now = dt.datetime.now().astimezone()
    lines = dg.section_header(marker, now) + dg.section_typec() + dg.section_thunderbolt(False) \
        + dg.section_controllers() + dg.section_usb_devices(False)
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------
# Warten / Eingabe
# --------------------------------------------------------------------------

class Quit(Exception):
    pass


_inbuf = b""


def stdin_line(timeout: float | None) -> str | None:
    """Eine Zeile von stdin, falls innerhalb von `timeout` s verfügbar (None = blockierend).

    Liest ungepuffert per os.read, damit select() und Zeilenpuffer nicht auseinanderlaufen.
    """
    global _inbuf
    fd = sys.stdin.fileno()
    deadline = None if timeout is None else time.monotonic() + timeout
    while b"\n" not in _inbuf:
        remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
        r, _, _ = select.select([fd], [], [], remaining)
        if not r:
            return None
        chunk = os.read(fd, 1024)
        if not chunk:
            raise Quit
        _inbuf += chunk
    line, _inbuf = _inbuf.split(b"\n", 1)
    return line.decode(errors="replace").strip().lower()


def prompt(msg: str) -> str:
    print(msg, end="", flush=True)
    return stdin_line(None) or ""


def wait_insert(base: dict, label: str) -> tuple[str, dict, dict]:
    """Warten, bis gegenüber `base` etwas dazukommt und SETTLE s stabil ist.

    Verschwindet stattdessen etwas (jemand zieht eine andere Karte), wird die
    Referenz still nachgeführt. Rückgabe: (status, snapshot, neue base).
    """
    start = time.monotonic()
    last = base
    changed_at = start
    detected_at = None
    seen_usb: dict = {}          # auch kurzlebige Geräte (HDMI-Billboard) festhalten
    spin = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏" if TTY else "|/-\\"
    i = 0
    while True:
        line = stdin_line(POLL)
        if line is not None:
            clear_status()
            if line.startswith("q"):
                raise Quit
            return "skip", snapshot(), base
        cur = snapshot()
        now = time.monotonic()
        if cur != last:
            last, changed_at = cur, now
        d = diff(base, cur)
        if something_removed(d) and not something_added(d):
            base = cur                                    # Referenz nachführen
            detected_at, seen_usb = None, {}
        if something_added(d):
            detected_at = detected_at or now
            seen_usb.update(d["usb_new"])
        if (detected_at and now - changed_at >= SETTLE and now - detected_at >= MIN_AFTER_DETECT):
            clear_status()
            cur["_seen_usb"] = seen_usb
            return "ok", cur, base
        if now - start > TIMEOUT:
            clear_status()
            return "timeout", cur, base
        state = "erkannt, warte bis stabil" if something_added(d) else "warte"
        status_line(dim(f"   {spin[i % len(spin)]} {label}: {state} … {int(now - start)}s"
                        "   [s+Enter überspringen, q+Enter beenden]"))
        i += 1


def wait_remove(base: dict, label: str) -> str:
    """Warten, bis gegenüber `base` nichts mehr zusätzlich steckt."""
    start = time.monotonic()
    spin = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏" if TTY else "|/-\\"
    i = 0
    while True:
        line = stdin_line(POLL)
        if line is not None:
            clear_status()
            if line.startswith("q"):
                raise Quit
            return "skip"
        if not something_added(diff(base, snapshot())):
            clear_status()
            return "ok"
        if time.monotonic() - start > TIMEOUT:
            clear_status()
            return "timeout"
        status_line(dim(f"   {spin[i % len(spin)]} {label} … {int(time.monotonic() - start)}s"
                        "   [Enter = weiter, q+Enter beenden]"))
        i += 1


def wait_all_empty(slots: list[int]) -> dict:
    """Einmal Enter; danach prüfen, ob noch Type-C-Partner stecken."""
    print(bold(f"Zieh jetzt alle Karten aus den Slots {', '.join(map(str, slots))} "
               f"(auch das Netzteil – der Laptop läuft kurz auf Akku)."))
    if prompt(dim("Enter, wenn alles leer ist … ")).startswith("q"):
        raise Quit
    while True:
        snap = snapshot()
        occupied = [p for p, t in snap["typec"].items() if t["partner"]]
        if not occupied:
            print(green("✔ Alle Type-C-Ports leer."))
            return snap
        print(yellow(f"! Noch belegt: {', '.join(occupied)} – Karte(n) ziehen."))
        print(dim("  Enter = trotzdem starten (diese Ports gelten dann als Ausgangszustand)"))
        while True:
            line = stdin_line(POLL)
            if line is not None:
                if line.startswith("q"):
                    raise Quit
                return snapshot()
            if not any(t["partner"] for t in snapshot()["typec"].values()):
                break


# --------------------------------------------------------------------------
# Auswertung
# --------------------------------------------------------------------------

def describe(d: dict, snap: dict) -> dict:
    """Aus einem Diff die für den Slot relevanten Fakten ableiten."""
    typec_ports = d["typec_new_partner"] or d["typec_changed"] or d["psy_online"]
    usb_new = {**snap.get("_seen_usb", {}), **d["usb_new"]}
    transient = sorted(set(usb_new) - set(d["usb_new"]))
    root_ports, controllers, devices = set(), {}, []
    max_speed = 0
    for name, dev in sorted(usb_new.items(), key=lambda kv: dg.natural_key(kv[0])):
        devices.append(f"{name} {dev['id']} {dev['product'] or '?'} ({dev['speed']} Mbit/s)"
                       + (" [nur kurz sichtbar]" if name in transient else ""))
        if dev["root_port"]:
            root_ports.add(dev["root_port"])
        if dev["controller"]:
            controllers[dev["controller"]] = dev["controller_type"]
        try:
            max_speed = max(max_speed, int(float(dev["speed"] or 0)))
        except ValueError:
            pass
    for rp in list(root_ports):           # Peer ergänzen: usb5-port1 → + usb6-port1
        peer = peer_of(rp)
        if peer:
            root_ports.add(peer)
    power = {p: {k: snap["typec"][p][k] for k in
                 ("power_role", "power_operation_mode", "source_max_ma", "partner_pd", "partner_sink_ma")}
             for p in typec_ports if p in snap["typec"]}
    return {
        "typec_ports": typec_ports,
        "usb_root_ports": sorted(root_ports, key=dg.natural_key),
        "controllers": controllers,
        "max_speed_mbit": max_speed or None,
        "devices": devices,
        "usb_ids": sorted({dev["id"] for dev in usb_new.values()}),
        "usb_transient": transient,
        "power": power,
        "charging": {p: snap.get("psy", {}).get(p) for p in typec_ports if p in snap.get("psy", {})},
        "laptop_power": snap.get("power"),
        "tb_changed": d["tb_changed"],
    }


def dp_altmode(snap: dict, ports: list[str]) -> bool | None:
    if not ports:
        return None
    return any(am["svid"] == DP_SVID
               for p in ports for am in snap["typec"].get(p, {}).get("partner_altmodes", []))


def ctrl_short(typ: str | None) -> str:
    if not typ:
        return "?"
    if "Tunnel" in typ:
        return "Tunnel"
    return "USB4" if "USB4/Thunderbolt-Router" in typ else "xHCI"


def print_result(card: str, info: dict, dp: bool | None, verbose: bool) -> None:
    tp = ", ".join(info["typec_ports"]) or red("kein Type-C-Port")
    parts = [bold(tp)]
    if info["usb_root_ports"]:
        parts.append("/".join(info["usb_root_ports"]))
    if info["controllers"]:
        parts.append(ctrl_short(next(iter(info["controllers"].values()))))
    if info["max_speed_mbit"]:
        parts.append(f"{info['max_speed_mbit']} Mbit/s")
    for p in info["power"].values():
        if p["source_max_ma"]:
            parts.append(f"{p['source_max_ma']} mA")
    if card in POWER_CARDS:
        for p, pw in info["power"].items():
            if "[sink]" in (pw["power_role"] or ""):
                ch = info["charging"].get(p) or {}
                try:
                    v, a = int(ch.get("voltage_now") or 0) / 1e6, int(ch.get("current_max") or 0) / 1e6
                except ValueError:
                    v = a = 0
                parts.append(green(f"Laptop lädt: {v:.0f} V / {a:.1f} A ({v * a:.0f} W)") if v
                             else yellow("Laptop ist Senke, aber kein Ladevertrag sichtbar"))
            elif pw["partner_sink_ma"]:
                parts.append(f"Gerät möchte {pw['partner_sink_ma']} mA")
    print(f"   {green('✔')} " + " · ".join(parts))
    if verbose:
        for dev in info["devices"]:
            print(dim(f"     {dev}"))
        for p, pw in info["power"].items():
            print(dim(f"     {p}: {pw}"))
    if len(info["typec_ports"]) > 1:
        print(yellow("     ! Mehrere Type-C-Ports geändert – wurde noch etwas umgesteckt?"))
    if not info["devices"] and card in ("usb-c", "sd", "ethernet"):
        print(yellow("     ! Kein USB-Gerät erschienen."))
    if not info["devices"] and card == "usb-a" and info["typec_ports"]:
        print(dim("     USB-A-Karte belegt den Type-C-Port auch ohne Gerät (VBUS an)."))


def build_model_draft(results: list[dict], base: dict | None, product: str | None,
                      outdir: Path) -> tuple[dict, list[str]]:
    """Messergebnisse zu einem Modellprofil-Entwurf (Format von extension/models/*.json)."""
    warnings = []
    slots: dict[int, dict] = {}
    for r in results:
        s = slots.setdefault(r["slot"], {"typec_ports": set(), "usb_root_ports": set(),
                                         "controllers": {}, "max_speed_mbit": 0,
                                         "displayport": None, "cards": []})
        s["typec_ports"].update(r["info"]["typec_ports"])
        s["usb_root_ports"].update(r["info"]["usb_root_ports"])
        s["controllers"].update(r["info"]["controllers"])
        s["max_speed_mbit"] = max(s["max_speed_mbit"], r["info"]["max_speed_mbit"] or 0)
        s["cards"].append(r["card"])
        if r["card"] == "hdmi" and r["dp"] is not None:
            s["displayport"] = r["dp"]

    typec_map = {}
    for slot in sorted(slots):
        s = slots[slot]
        if len(s["typec_ports"]) != 1:
            warnings.append(f"Slot {slot}: Type-C-Port nicht eindeutig: {sorted(s['typec_ports']) or 'keiner'}")
        if len(s["controllers"]) > 1:
            warnings.append(f"Slot {slot}: mehrere Controller gesehen: {sorted(s['controllers'])}")
        for p in s["typec_ports"]:
            if p in typec_map and typec_map[p] != slot:
                warnings.append(f"{p} wurde Slot {typec_map[p]} und Slot {slot} zugeordnet")
            typec_map[p] = slot

    draft = json.loads(json.dumps(base)) if base else {
        "id": "TODO-modell-id",
        "name": f"Framework {product}" if product else "TODO",
        "match": [product] if product else ["TODO"],
        "source": {"title": "TODO: Frameworks KB-Artikel „Erweiterungskartenfunktionalität“", "url": "TODO", "date": "TODO"},
        "sides": {"left": "TODO", "right": "TODO"},
        "current": {"defaultMa": 1500, "highMa": 3000, "highPowerPorts": 1},
        "chargerMinW": 45,
        "slots": {},
    }
    draft["measured"] = str(outdir.relative_to(dg.REPO_ROOT)) if outdir.is_relative_to(dg.REPO_ROOT) else str(outdir)
    for slot in sorted(slots):
        s = slots[slot]
        entry = draft["slots"].setdefault(str(slot), {
            "label": SLOTS.get(slot, f"Slot {slot}"),
            "charging": True, "display": None, "usb": None, "usbAHighPower": None,
        })
        entry["typecPort"] = next(iter(s["typec_ports"])) if len(s["typec_ports"]) == 1 else None
        entry["usbRootPorts"] = sorted(s["usb_root_ports"], key=dg.natural_key)
        # Hinweise aus der Messung (nicht Teil des Profils, nur zum Ausfüllen der Matrix)
        draft.setdefault("_messung", {})[str(slot)] = {
            "controller": ctrl_short(next(iter(s["controllers"].values()), None)),
            "maxMbit": s["max_speed_mbit"] or None,
            "displayAltMode": s["displayport"],
            "karten": s["cards"],
        }
    return draft, warnings


# --------------------------------------------------------------------------
# Ablauf
# --------------------------------------------------------------------------

def choose_cards() -> list[str]:
    print(bold("Welche Karten testen? (Reihenfolge = Reihenfolge der Runden)"))
    keys = list(CARDS)
    for i, k in enumerate(keys, 1):
        name, note = CARDS[k]
        print(f"  {i}) {name:<15} {dim(note)}")
    default = ",".join(str(keys.index(k) + 1) for k in DEFAULT_CARDS)
    raw = prompt(f"Nummern, kommagetrennt [{default}]: ") or default
    chosen = []
    for tok in re.split(r"[,\s]+", raw):
        if tok.isdigit() and 1 <= int(tok) <= len(keys):
            chosen.append(keys[int(tok) - 1])
        elif tok in CARDS:
            chosen.append(tok)
    return chosen or DEFAULT_CARDS


def run(cards: list[str], slots: list[int], outdir: Path, verbose: bool) -> int:
    results: list[dict] = []
    log: list[str] = []
    total = len(cards) * len(slots)
    step = 0

    try:
        base = wait_all_empty(slots)
        (outdir / "00_leer.txt").write_text(full_report("alle slots leer"))
        print(dim(f"{total} Schritte. Einstecken/Herausziehen wird automatisch erkannt.\n"))

        for card in cards:
            cname = CARDS[card][0]
            print(bold(f"── {cname} ──"))
            if card == "usb-c":
                print(yellow("   An die USB-C-Karte muss ein Gerät angeschlossen sein."))
            for slot in slots:
                step += 1
                where = f"Slot {slot} ({SLOTS[slot]})"
                print(f"[{step}/{total}] {cyan('→')} {bold(cname)} in {bold(where)} stecken")
                status, snap, base = wait_insert(base, "Einstecken")
                if status != "ok":
                    msg = "übersprungen" if status == "skip" else "nichts erkannt (Timeout)"
                    print(yellow(f"   – {msg}"))
                    log.append(f"{card} slot{slot}: {msg}")
                    continue

                d = diff(base, snap)
                info = describe(d, snap)
                dp = dp_altmode(snap, info["typec_ports"])
                (outdir / f"{step:02d}_slot{slot}_{card}.txt").write_text(
                    full_report(f"slot{slot}={card}"))
                print_result(card, info, dp, verbose)
                results.append({"card": card, "slot": slot, "info": info, "dp": dp})
                log.append(f"{card} slot{slot}: typec={info['typec_ports']} usb={info['usb_root_ports']} "
                           f"ctrl={list(info['controllers'])} ids={info['usb_ids']} power={info['power']}"
                           f"{' dp=' + str(dp) if card == 'hdmi' else ''}")

                print(f"        {cyan('←')} wieder rausziehen")
                if wait_remove(base, "Herausziehen") == "timeout":
                    print(yellow("   Herausziehen nicht erkannt – weiter."))
            print()
    except (Quit, KeyboardInterrupt, EOFError):
        clear_status()
        print("\n" + yellow("Abgebrochen – speichere bisherige Ergebnisse."))

    return finish(results, log, outdir, slots, cards)


def finish(results: list[dict], log: list[str], outdir: Path,
           slots: list[int] | None = None, cards: list[str] | None = None) -> int:
    print(bold("=== Zusammenfassung ==="))
    if not results:
        print("Keine Ergebnisse.")
        (outdir / "log.txt").write_text("\n".join(log) + "\n")
        return 1
    draft, warnings = build_model_draft(results, MODEL, PRODUCT, outdir)
    for s in slots or []:
        if not any(r["slot"] == s for r in results):
            warnings.append(f"Slot {s} ({SLOTS.get(s, '?')}): mit keiner Karte etwas erkannt – Slot prüfen!")
    for c in cards or []:
        if not any(r["card"] == c for r in results):
            warnings.append(f"{CARDS[c][0]}: in keinem Slot erkannt – Karte prüfen!")

    print(f"{'Slot':<17}{'Type-C':<8}{'USB-Ports':<25}{'Ctrl':<7}{'max Mbit/s':<11}{'DP':<5}")
    for slot, m in draft["_messung"].items():
        s = draft["slots"][slot]
        dp = {True: "ja", False: "nein", None: "?"}[m["displayAltMode"]]
        print(f"{slot + ' ' + s['label']:<17}{s['typecPort'] or '?':<8}"
              f"{', '.join(s['usbRootPorts']) or '-':<25}{m['controller']:<7}"
              f"{m['maxMbit'] or '-'!s:<11}{dp:<5}")
    for w in warnings:
        print(yellow(f"! {w}"))

    (outdir / "modell-entwurf.json").write_text(json.dumps(draft, indent=2, ensure_ascii=False) + "\n")
    (outdir / "ergebnisse.json").write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")
    (outdir / "log.txt").write_text("\n".join(log + [""] + [f"WARNUNG: {w}" for w in warnings]) + "\n")
    rel = outdir.relative_to(dg.REPO_ROOT) if outdir.is_relative_to(dg.REPO_ROOT) else outdir
    print(f"\nGespeichert in {rel}/")
    if MODEL:
        print(dim(f"Profil „{MODEL['name']}“ als Grundlage – modell-entwurf.json enthält die gemessenen Ports."))
    else:
        print(yellow("Neues Modell: In modell-entwurf.json die TODO-/null-Felder aus Frameworks Knowledge Base "
                     "ergänzen, „_messung“ entfernen und nach ~/.config/framework-port-advisor/models/ kopieren."))
    return 0 if not warnings else 2


MODEL: dict | None = None
PRODUCT: str | None = None


def main() -> int:
    global SETTLE, MODEL, PRODUCT
    PRODUCT = dg.read(dg.SYS_DMI / "product_name")
    MODEL = find_model(PRODUCT)
    if MODEL:
        SLOTS.update({int(k): v["label"] for k, v in MODEL["slots"].items()})
    default_slots = ",".join(str(k) for k in sorted(SLOTS)) or "1,2,3,4"
    ap = argparse.ArgumentParser(description="Interaktiver Slot-Test: führt automatisch durchs Umstecken.")
    ap.add_argument("cards", nargs="*", help=f"Testkarten in Reihenfolge: {', '.join(CARDS)}")
    ap.add_argument("--slots", default=default_slots,
                    help=f"zu testende Slots (Standard: {default_slots}; bei neuen Modellen z. B. 1,2,3,4,5,6)")
    ap.add_argument("--settle", type=float, default=SETTLE,
                    help=f"Sekunden Ruhe nach dem Einstecken (Standard: {SETTLE})")
    ap.add_argument("-v", "--verbose", action="store_true", help="Geräte und Stromdaten je Schritt zeigen")
    args = ap.parse_args()

    bad = [x for x in args.cards if x not in CARDS]
    if bad:
        ap.error(f"unbekannte Karte(n): {', '.join(bad)} – erlaubt: {', '.join(CARDS)}")
    try:
        slots = [int(s) for s in args.slots.split(",") if s.strip()]
        if not slots or any(not 1 <= s <= 12 for s in slots) or (MODEL and any(s not in SLOTS for s in slots)):
            raise ValueError
    except ValueError:
        ap.error("--slots erwartet z. B. 1,2,3,4")
    SETTLE = args.settle
    for s in slots:
        SLOTS.setdefault(s, f"Slot {s}")

    print(bold("framework-port-advisor – interaktiver Slot-Test"))
    print(dim(f"  Modell: {MODEL['name'] if MODEL else f'{PRODUCT or "unbekannt"} (noch kein Profil)'}"))
    print(dim("  " + " · ".join(f"{n} = {label}" for n, label in SLOTS.items())) + "\n")
    try:
        cards = args.cards or choose_cards()
    except (KeyboardInterrupt, Quit):
        return 130

    outroot = Path(os.environ.get("PROBE_OUTDIR", dg.DIAG_DIR))
    outdir = outroot / f"probe-{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}"
    outdir.mkdir(parents=True, exist_ok=True)
    return run(cards, slots, outdir, args.verbose)


if __name__ == "__main__":
    sys.exit(main())
