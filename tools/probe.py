#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Guided slot test for framework-port-advisor.

Empty all slots, press Enter once – the tool then walks you through every step
("card X into slot N" → "remove it" → …). Plugging and unplugging are detected by
polling sysfs.

For every physical slot it determines:
  - the Type-C port (/sys/class/typec/portN),
  - the xHCI root ports (USB 2 + USB 3, e.g. usb5-port1 / usb6-port1),
  - the controller (USB4 router xHCI or plain xHCI),
  - DisplayPort alt mode (with the HDMI card),
  - angebotener Strom (Source-Capabilities, 1500 mA / 3000 mA).

Result: summary + model profile draft (model-draft.json) in
diagnostics/probe-<timestamp>/. For a known model (extension/models/,
~/.config/framework-port-advisor/models/) slot names and numbers come from its
profile; for a new model the matrix fields (display, usb, usbAHighPower) are null
and have to be filled in from Framework's knowledge base.

Standard library only, no root.

    ./tools/probe.py                       # choose cards from a menu
    ./tools/probe.py ethernet hdmi usb-a   # use these cards
    ./tools/probe.py --slots 2,4 sd        # only some slots
    ./tools/probe.py --slots 1,2,3,4,5,6   # new model with 6 slots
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

# Slot number → label; filled from the matching model profile in main().
SLOTS: dict[int, str] = {}
MODEL_DIRS = [dg.REPO_ROOT / "extension" / "models",
              Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "framework-port-advisor" / "models"]


def find_model(product: str | None) -> dict | None:
    """Model profile for a DMI product name (user profiles override bundled ones)."""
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
    "ethernet":  ("Ethernet card", "USB 3 – shows the SuperSpeed port"),
    "hdmi":      ("HDMI card", "shows DisplayPort alt mode (USB 2 only)"),
    "sd":        ("SD card", "USB 3 – only visible with a memory card/adapter inserted"),
    "usb-a":     ("USB-A card", "without a stick: shows whether the card alone enables VBUS"),
    "usb-c":     ("USB-C card", "only with an attached device (the card is passive)"),
    "charger":   ("USB-C charger", "power test: does the laptop charge through this slot? (directly or via USB-C card)"),
    "pd-device": ("USB-C device to charge", "power test: e.g. a phone – how many mA does the slot offer?"),
}
POWER_CARDS = {"charger", "pd-device"}
DEFAULT_CARDS = ["ethernet", "hdmi", "sd", "usb-a"]

DP_SVID = "ff01"
POLL = 0.25         # s zwischen zwei Abfragen
SETTLE = 1.2        # s without further change before "plugged in" counts as stable
MIN_AFTER_DETECT = 3.5  # s to wait at least after the first detection (HDMI: the USB device appears
                        # late and vanishes after ~2 s again; PD negotiation also takes time)
TIMEOUT = 120.0     # s without detection → skip the step

# --------------------------------------------------------------------------
# Output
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
# Structured snapshot
# --------------------------------------------------------------------------

def _altmodes(d: Path, prefix: str) -> list[dict]:
    res = []
    for am in dg.subdirs(d, rf"{re.escape(prefix)}\.\d+"):
        svid = (dg.read(am / "svid") or "").lower().removeprefix("0x")
        res.append({"svid": svid, "active": dg.read(am / "active"), "mode": dg.read(am / "mode")})
    return res


def _pd_currents(pd: Path, caps: str, attr: str) -> list[int]:
    """mA values of usb_power_delivery/<caps>/*/<attr> (e.g. '3000mA')."""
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
    """'5-1.3' -> 'usb5-port1' (root port the device tree hangs off)."""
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
    """What is new, gone or different in `after` compared to `before`?"""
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
# Waiting / input
# --------------------------------------------------------------------------

class Quit(Exception):
    pass


_inbuf = b""


def stdin_line(timeout: float | None) -> str | None:
    """One line from stdin if available within `timeout` s (None = blocking).

    Reads unbuffered via os.read so select() and Python's line buffer cannot disagree.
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
    """Waits until something is added compared to `base` and stays stable for SETTLE s.

    If something disappears instead (another card is pulled), the reference is
    updated silently. Returns (status, snapshot, new base).
    """
    start = time.monotonic()
    last = base
    changed_at = start
    detected_at = None
    seen_usb: dict = {}          # keep short-lived devices too (HDMI billboard)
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
            base = cur                                    # follow the reference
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
        state = "detected, waiting until stable" if something_added(d) else "waiting"
        status_line(dim(f"   {spin[i % len(spin)]} {label}: {state} … {int(now - start)}s"
                        "   [s+Enter skip, q+Enter quit]"))
        i += 1


def wait_remove(base: dict, label: str) -> str:
    """Waits until nothing beyond `base` is plugged in any more."""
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
    """Enter once, then check whether Type-C partners are still present."""
    print(bold(f"Remove all cards from slots {', '.join(map(str, slots))} "
               f"(the charger too – the laptop runs on battery for a moment)."))
    if prompt(dim("Press Enter when everything is empty … ")).startswith("q"):
        raise Quit
    while True:
        snap = snapshot()
        occupied = [p for p, t in snap["typec"].items() if t["partner"]]
        if not occupied:
            print(green("✔ All Type-C ports empty."))
            return snap
        print(yellow(f"! Still occupied: {', '.join(occupied)} – remove the card(s)."))
        print(dim("  Enter = start anyway (these ports then count as the baseline)"))
        while True:
            line = stdin_line(POLL)
            if line is not None:
                if line.startswith("q"):
                    raise Quit
                return snapshot()
            if not any(t["partner"] for t in snapshot()["typec"].values()):
                break


# --------------------------------------------------------------------------
# Evaluation
# --------------------------------------------------------------------------

def describe(d: dict, snap: dict) -> dict:
    """Derives the facts relevant for the slot from a diff."""
    typec_ports = d["typec_new_partner"] or d["typec_changed"] or d["psy_online"]
    usb_new = {**snap.get("_seen_usb", {}), **d["usb_new"]}
    transient = sorted(set(usb_new) - set(d["usb_new"]))
    root_ports, controllers, devices = set(), {}, []
    max_speed = 0
    for name, dev in sorted(usb_new.items(), key=lambda kv: dg.natural_key(kv[0])):
        devices.append(f"{name} {dev['id']} {dev['product'] or '?'} ({dev['speed']} Mbit/s)"
                       + (" [only briefly visible]" if name in transient else ""))
        if dev["root_port"]:
            root_ports.add(dev["root_port"])
        if dev["controller"]:
            controllers[dev["controller"]] = dev["controller_type"]
        try:
            max_speed = max(max_speed, int(float(dev["speed"] or 0)))
        except ValueError:
            pass
    for rp in list(root_ports):           # add the peer: usb5-port1 → + usb6-port1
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
    if "tunnel" in typ:
        return "Tunnel"
    return "USB4" if "router" in typ else "xHCI"


def print_result(card: str, info: dict, dp: bool | None, verbose: bool) -> None:
    tp = ", ".join(info["typec_ports"]) or red("no Type-C port")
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
                parts.append(green(f"laptop charging: {v:.0f} V / {a:.1f} A ({v * a:.0f} W)") if v
                             else yellow("laptop is sink, but no charging contract visible"))
            elif pw["partner_sink_ma"]:
                parts.append(f"device wants {pw['partner_sink_ma']} mA")
    print(f"   {green('✔')} " + " · ".join(parts))
    if verbose:
        for dev in info["devices"]:
            print(dim(f"     {dev}"))
        for p, pw in info["power"].items():
            print(dim(f"     {p}: {pw}"))
    if len(info["typec_ports"]) > 1:
        print(yellow("     ! Several Type-C ports changed – was something else replugged?"))
    if not info["devices"] and card in ("usb-c", "sd", "ethernet"):
        print(yellow("     ! No USB device appeared."))
    if not info["devices"] and card == "usb-a" and info["typec_ports"]:
        print(dim("     The USB-A card occupies the Type-C port even without a device (VBUS on)."))


def build_model_draft(results: list[dict], base: dict | None, product: str | None,
                      outdir: Path) -> tuple[dict, list[str]]:
    """Turns measurements into a model profile draft (format of extension/models/*.json)."""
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
            warnings.append(f"slot {slot}: Type-C port ambiguous: {sorted(s['typec_ports']) or 'none'}")
        if len(s["controllers"]) > 1:
            warnings.append(f"slot {slot}: several controllers seen: {sorted(s['controllers'])}")
        for p in s["typec_ports"]:
            if p in typec_map and typec_map[p] != slot:
                warnings.append(f"{p} was mapped to slot {typec_map[p]} and slot {slot}")
            typec_map[p] = slot

    draft = json.loads(json.dumps(base)) if base else {
        "id": "TODO-modell-id",
        "name": f"Framework {product}" if product else "TODO",
        "match": [product] if product else ["TODO"],
        "source": {"title": "TODO: Framework KB article \"Expansion Card Functionality\"", "url": "TODO", "date": "TODO"},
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
        # Hints from the measurement (not part of the profile, only to help filling in the matrix)
        draft.setdefault("_measurement", {})[str(slot)] = {
            "controller": ctrl_short(next(iter(s["controllers"].values()), None)),
            "maxMbit": s["max_speed_mbit"] or None,
            "displayAltMode": s["displayport"],
            "cards": s["cards"],
        }
    return draft, warnings


# --------------------------------------------------------------------------
# Flow
# --------------------------------------------------------------------------

def choose_cards() -> list[str]:
    print(bold("Which cards do you want to test? (order = order of the rounds)"))
    keys = list(CARDS)
    for i, k in enumerate(keys, 1):
        name, note = CARDS[k]
        print(f"  {i}) {name:<15} {dim(note)}")
    default = ",".join(str(keys.index(k) + 1) for k in DEFAULT_CARDS)
    raw = prompt(f"Numbers, comma-separated [{default}]: ") or default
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
        (outdir / "00_empty.txt").write_text(full_report("all slots empty"))
        print(dim(f"{total} steps. Plugging and unplugging are detected automatically.\n"))

        for card in cards:
            cname = CARDS[card][0]
            print(bold(f"── {cname} ──"))
            if card == "usb-c":
                print(yellow("   A device must be attached to the USB-C card."))
            for slot in slots:
                step += 1
                where = f"Slot {slot} ({SLOTS[slot]})"
                print(f"[{step}/{total}] {cyan('→')} plug the {bold(cname)} into {bold(where)}")
                status, snap, base = wait_insert(base, "plugging in")
                if status != "ok":
                    msg = "skipped" if status == "skip" else "nothing detected (timeout)"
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

                print(f"        {cyan('←')} remove it again")
                if wait_remove(base, "removing") == "timeout":
                    print(yellow("   Removal not detected – continuing."))
            print()
    except (Quit, KeyboardInterrupt, EOFError):
        clear_status()
        print("\n" + yellow("Aborted – saving the results so far."))

    return finish(results, log, outdir, slots, cards)


def finish(results: list[dict], log: list[str], outdir: Path,
           slots: list[int] | None = None, cards: list[str] | None = None) -> int:
    print(bold("=== Summary ==="))
    if not results:
        print("No results.")
        (outdir / "log.txt").write_text("\n".join(log) + "\n")
        return 1
    draft, warnings = build_model_draft(results, MODEL, PRODUCT, outdir)
    for s in slots or []:
        if not any(r["slot"] == s for r in results):
            warnings.append(f"slot {s} ({SLOTS.get(s, '?')}): nothing detected with any card – check the slot!")
    for c in cards or []:
        if not any(r["card"] == c for r in results):
            warnings.append(f"{CARDS[c][0]}: not detected in any slot – check the card!")

    print(f"{'Slot':<17}{'Type-C':<8}{'USB-Ports':<25}{'Ctrl':<7}{'max Mbit/s':<11}{'DP':<5}")
    for slot, m in draft["_measurement"].items():
        s = draft["slots"][slot]
        dp = {True: "ja", False: "nein", None: "?"}[m["displayAltMode"]]
        print(f"{slot + ' ' + s['label']:<17}{s['typecPort'] or '?':<8}"
              f"{', '.join(s['usbRootPorts']) or '-':<25}{m['controller']:<7}"
              f"{m['maxMbit'] or '-'!s:<11}{dp:<5}")
    for w in warnings:
        print(yellow(f"! {w}"))

    (outdir / "model-draft.json").write_text(json.dumps(draft, indent=2, ensure_ascii=False) + "\n")
    (outdir / "ergebnisse.json").write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")
    (outdir / "log.txt").write_text("\n".join(log + [""] + [f"WARNUNG: {w}" for w in warnings]) + "\n")
    rel = outdir.relative_to(dg.REPO_ROOT) if outdir.is_relative_to(dg.REPO_ROOT) else outdir
    print(f"\nSaved in {rel}/")
    if MODEL:
        print(dim(f"Based on the profile \"{MODEL['name']}\" – model-draft.json contains the measured ports."))
    else:
        print(yellow("New model: fill in the TODO/null fields of model-draft.json from Framework's knowledge base, "
                     "remove \"_measurement\" and copy it to ~/.config/framework-port-advisor/models/."))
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
    ap = argparse.ArgumentParser(description="Guided slot test: walks you through plugging cards into every slot.")
    ap.add_argument("cards", nargs="*", help=f"Testkarten in Reihenfolge: {', '.join(CARDS)}")
    ap.add_argument("--slots", default=default_slots,
                    help=f"slots to test (default: {default_slots}; for new models e.g. 1,2,3,4,5,6)")
    ap.add_argument("--settle", type=float, default=SETTLE,
                    help=f"seconds without change after plugging in (default: {SETTLE})")
    ap.add_argument("-v", "--verbose", action="store_true", help="show devices and power data for every step")
    args = ap.parse_args()

    bad = [x for x in args.cards if x not in CARDS]
    if bad:
        ap.error(f"unknown card(s): {', '.join(bad)} – allowed: {', '.join(CARDS)}")
    try:
        slots = [int(s) for s in args.slots.split(",") if s.strip()]
        if not slots or any(not 1 <= s <= 12 for s in slots) or (MODEL and any(s not in SLOTS for s in slots)):
            raise ValueError
    except ValueError:
        ap.error("--slots erwartet z. B. 1,2,3,4")
    SETTLE = args.settle
    for s in slots:
        SLOTS.setdefault(s, f"Slot {s}")

    print(bold("framework-port-advisor – guided slot test"))
    print(dim(f"  Model: {MODEL['name'] if MODEL else f'{PRODUCT or "unknown"} (no profile yet)'}"))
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
