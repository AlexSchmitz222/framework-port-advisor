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
tools/fake_sysfs.py nachgebautes sysfs für Tests/Vorschau
tools/preview.sh    Screenshot der Extension in einer unsichtbaren GNOME Shell
diagnostics/        gesammelte Ausgaben beim Umstecken der Karten
extension/          die GNOME-Shell-Extension
  metadata.json
  extension.js      Panel-Menü, Polling/udev, Benachrichtigungen
  sysfs.js          liest Type-C, USB und Stromversorgung aus /sys
  detect.js         erkennt Karten pro Slot (testbar mit node)
  rules.js          Regeltabelle aus Frameworks Port-Matrix
  slotmap.json      port0–3 → physischer Slot 1–4 (gemessen)
  stylesheet.css
tests/              node --test tests/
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

## Extension installieren und testen

UUID: `framework-port-advisor@alexschmitz222.github.io` · GNOME Shell 50

```sh
ln -s "$PWD/extension" ~/.local/share/gnome-shell/extensions/framework-port-advisor@alexschmitz222.github.io
```

Unter Wayland lädt GNOME neue Extensions erst nach einem Ab- und Anmelden. Danach:

```sh
gnome-extensions enable framework-port-advisor@alexschmitz222.github.io
journalctl -f -o cat /usr/bin/gnome-shell     # Log der Shell beobachten
```

Ohne Abmelden lässt sich die Extension in einem eigenen Fenster testen:
`dbus-run-session gnome-shell --devkit`

Nach Änderungen an den `.js`-Dateien ist unter Wayland ebenfalls ein Ab- und
Anmelden nötig.

Einmalig (und nach Änderungen am Schema) die Einstellungen kompilieren:

```sh
glib-compile-schemas extension/schemas
```

### Bedienung

Das Menü öffnet sich mittig unter dem Panel-Element; das Zahnrad oben rechts öffnet die
Einstellungen (alternativ `gnome-extensions prefs framework-port-advisor@alexschmitz222.github.io`).

**Allgemein**

- **Layout**: Kacheln (Standard), Laptop-Skizze oder Kompakte Liste
- **Slots in der Leiste** + **Stil**: vier Kartensymbole statt des Laptop-Icons –
  Schlicht (Standard), Statuspunkte oder Pille; bei Problemen gelb/rot
- **Kachel in den Schnelleinstellungen**: zusätzliche Kachel „Ports“ mit Status und
  demselben Inhalt; hervorgehoben, solange es ein Problem gibt
- **Empfehlungen**: besseren Slot vorschlagen („→ Slot 1 · 3 · 4“)
- **Umstecken vorschlagen** (standardmäßig aus): optimale Belegung als Ganzes,
  z. B. „Tauschen: Slot 2 ↔ 1“
- **Benachrichtigungen**: Hinweis, wenn beim Einstecken ein neues Problem entsteht

**Standby**: Akkuverbrauch pro Stunde je Slot-Belegung, automatisch gemessen bei jedem
Standby im Akkubetrieb (≥ 15 min). Die Messung vergleicht Wanduhr und monotone Uhr
(steht im Standby still) und funktioniert daher auch, wenn die Extension beim Sperren
deaktiviert wird. Die letzte Messung steht auch im Menü.

**Verlauf**: Ein-/Ausstecken und Probleme mit Zeitstempel (z. B. als Beleg für den Support).
Daten liegen unter `~/.local/state/framework-port-advisor/`.

Ein `?` hinter dem Kartennamen heißt: nur anhand des Stromverhaltens vermutet.
Gelb „max 1,5 A“: Der Slot bietet gerade nur 1,5 A an. „3 A“: Hier bekommt ein Gerät
gerade mehr als 1,5 A.

### Prüfungen

| Befund | Bedeutung |
|---|---|
| HDMI/DP in Slot 2: kein Bild | Slot 2 hat keine Display-Ausgabe |
| USB-A in Slot 1/3: mehr Standby-Verbrauch | Retimer, laut Framework |
| USB4 in Slot 2/4: nur USB 3.2 | (noch inaktiv, s. u.) |
| Slot N wollen 3 A | nur ein Slot bekommt 3 A |
| Slot N bietet nur 1,5 A | ohne dass ein anderer Slot die 3 A belegt – Port-Controller hängt vermutlich (Mainboard-Reset/Akku abklemmen) |
| Netzteil: nur N W | unter 45 W |
| Gerät: nur USB 2 | USB-3-Gerät läuft mit ≤ 480 Mbit/s |

### Vorschau ohne Umstecken

```sh
tools/preview.sh vorschau.png "1=usb-a 2=hdmi 3=netzteil 4=leer" laptop false
tools/preview.sh notify.png "1=hdmi 2=usb-a" laptop false "1=usb-a 2=hdmi"   # Benachrichtigung
PREFS=1 PREFS_PAGE=standby tools/preview.sh prefs.png "1=leer"                  # Einstellungen
QS=1 PANEL_STYLE=dots tools/preview.sh qs.png "1=hdmi 2=usb-a" tiles true         # Schnelleinstellungen
```

Startet eine unsichtbare GNOME Shell mit eigenem Session-Bus, eigenen Einstellungen
und nachgebautem sysfs (`tools/fake_sysfs.py`) und speichert einen Screenshot. Die
eigene Sitzung bleibt unberührt.

### Was die Extension erkennt

| Karte | Erkennung |
|---|---|
| HDMI | USB-ID `32ac:0002` (nur ~2 s nach dem Einstecken sichtbar, wird gemerkt); ohne das: Type-C-Partner mit 680 mA → „vermutet“ |
| SD | `32ac:0009`, nur mit eingesteckter Speicherkarte |
| Ethernet | `0bda:8156` |
| USB-A | Type-C-Partner ohne PD-Anforderung und ohne USB-Gerät → „vermutet“ |
| Netzteil | Laptop ist Senke; zeigt V / A / W |
| USB-C-Karte, leere SD-Karte | unsichtbar → „leer oder nicht erkennbar“ |

Noch nicht umgesetzt: Erkennung von USB4-Geräten pro Slot (Zuordnung USB4-Router →
Slot ist noch nicht gemessen).
