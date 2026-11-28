# framework-port-advisor

GNOME-Shell-Extension, die anzeigt, in welchen physischen Slot eines Framework
Laptops eine Expansion Card bzw. ein USB-C-Gerät am besten gesteckt werden sollte
(basierend auf Frameworks Port-Matrix).

> Status: frühes Stadium – aktuell wird die Zuordnung `typec portN` ↔ physischer
> Slot per Diagnose-Skript ermittelt.

## Struktur

```
tools/diagnose.py   Diagnose-Skript (Type-C-Ports, USB4/TB, USB-Geräte)
tools/probe.py      interaktiver Slot-Test (nutzt diagnose.py)
diagnostics/        gesammelte Ausgaben beim Umstecken der Karten
extension/          die GNOME-Shell-Extension
  metadata.json
  extension.js
  rules.js          Regeltabelle aus Frameworks Port-Matrix
  slotmap.json      port0–3 → physischer Slot 1–4
```

## Diagnose

Python 3, nur Standardbibliothek, kein Root nötig.

```sh
# nur anzeigen
./tools/diagnose.py "slot1=hdmi slot2=leer slot3=usb-a slot4=usb-c-netzteil"

# zusätzlich unter diagnostics/<zeitstempel>_<markierung>.txt speichern
./tools/diagnose.py --save "slot1=hdmi slot2=leer slot3=usb-a slot4=usb-c-netzteil"
```

Pro Umsteck-Konfiguration einen Lauf mit `--save` machen; die Dateien lassen sich
anschließend per `diff` vergleichen.

Seriennummern und die USB4-`unique_id` werden standardmäßig weggelassen, weil die
Dateien ins Repo sollen. Mit `--serial` kommen sie dazu, z. B. um zwei gleiche
Karten auseinanderzuhalten.

### Interaktiver Slot-Test

```sh
./tools/probe.py                 # Testkarten im Menü wählen (empfohlen: Ethernet, dann HDMI)
./tools/probe.py ethernet usb-a  # direkt mit diesen Karten
./tools/probe.py --slots 2,4 sd  # nur bestimmte Slots
```

Start mit allen Slots leer, einmal Enter – danach führt das Tool automatisch durch
alle Schritte (Karte in Slot N → wieder raus → nächster Slot). Einstecken und
Herausziehen werden automatisch erkannt. Ergebnis: Zuordnung Slot ↔ Type-C-Port,
USB-Root-Ports, Controller und DP-Alt-Mode sowie ein Vorschlag für `slotmap.json`
unter `diagnostics/probe-<zeitstempel>/`.

Slots: 1 = oben links, 2 = unten links, 3 = oben rechts, 4 = unten rechts.

## Regeln

`extension/rules.js` setzt Frameworks Port-Matrix für den Laptop 13 (AMD Ryzen 7040) um
(Knowledge-Base-Artikel, Stand 2026-01-21):

| Slot | Laden | Display | USB | USB-A |
|---|---|---|---|---|
| 1 oben links | ✔ | ✔ | USB4 | ⚠ höherer Standby-Verbrauch (Retimer) |
| 2 unten links | ✔ | ✘ | USB 3.2 | ✔ |
| 3 oben rechts | ✔ | ✔ | USB4 | ⚠ höherer Standby-Verbrauch (Retimer) |
| 4 unten rechts | ✔ | ✔ | USB 3.2 | ✔ |

Strom: alle Ports 1,5 A; genau ein Port kann per PD 3 A aushandeln (first come, first served).

Reines ES-Modul (läuft in gjs und node). Tests: `node --test tests/`

## Extension testen

```sh
ln -s "$PWD/extension" ~/.local/share/gnome-shell/extensions/framework-port-advisor@<namespace>
```

(UUID-Namespace noch offen.)
