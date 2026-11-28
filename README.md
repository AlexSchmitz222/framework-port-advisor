# Framework Port Advisor

GNOME-Shell-Extension für Framework Laptops: zeigt, welche Erweiterungskarte in welchem
Slot steckt, ob sie dort richtig ist – und wo sie besser aufgehoben wäre.

Grundlage ist Frameworks offizielle Port-Matrix (welcher Slot kann Display, USB4, Laden,
wo kosten USB-A-Karten mehr Standby-Strom) plus eine pro Gerät gemessene Zuordnung der
Type-C-Ports zu den physischen Slots.

![Menü mit Kachelansicht](docs/menu.png)

## Funktionen

- **Slot-Übersicht** im Panel-Menü – als Kacheln, Laptop-Skizze oder kompakte Liste;
  optional direkt als vier Kartensymbole in der Top-Bar und als Kachel in den
  Schnelleinstellungen
- **Prüfungen und Empfehlungen** nach Frameworks Port-Matrix, z. B. „HDMI in Slot 2:
  kein Bild → Slot 1 · 3 · 4“
- **Benachrichtigung**, sobald beim Einstecken ein neues Problem entsteht
- **Strom**: Ladeleistung des Netzteils, „max 1,5 A“ bei Slots mit reduziertem Angebot,
  Erkennung eines hängenden Port-Controllers
- **Standby-Messung**: Akkuverbrauch pro Stunde je Slot-Belegung – zeigt z. B., was eine
  USB-A-Karte im falschen Slot tatsächlich kostet
- **Verlauf** aller Ein-/Aussteckvorgänge und Probleme (hilfreich gegenüber dem Support)

![Benachrichtigung](docs/notification.png)

## Unterstützte Modelle

| Modell | Profil | Port-Matrix |
|---|---|---|
| Framework Laptop 13 (AMD Ryzen 7040) | [`laptop13-amd7040`](extension/models/laptop13-amd7040.json), gemessen | [Framework KB](https://knowledgebase.frame.work/de/erweiterungskartenfunktionalitat-auf-dem-framework-laptop-13-(amd-ryzentm-7040-serie)-SkrVx7gAh), Stand 2026-01-21 |

Auf anderen Modellen zeigt die Extension „Dieses Modell wird noch nicht unterstützt“ und
gibt bewusst keine Ratschläge – die Port-Matrix unterscheidet sich je Modell (Laptop 13
Intel/AMD-Generationen, Laptop 12, Laptop 16 mit sechs Slots). Wie ein Profil entsteht,
steht unter [Neues Modell hinzufügen](#neues-modell-hinzufügen).

## Installation

Voraussetzungen: GNOME Shell 50, `glib-compile-schemas` (Paket `libglib2.0-bin` o. ä.).

```sh
git clone <repo-url> framework-port-advisor
cd framework-port-advisor
glib-compile-schemas extension/schemas
ln -s "$PWD/extension" ~/.local/share/gnome-shell/extensions/framework-port-advisor@alexschmitz222.github.io
```

Unter Wayland erkennt GNOME neue Extensions erst nach einem Ab- und Anmelden. Danach:

```sh
gnome-extensions enable framework-port-advisor@alexschmitz222.github.io
```

Nach Updates (`git pull`) ebenfalls ab- und wieder anmelden; ändert sich das Schema,
vorher erneut `glib-compile-schemas extension/schemas`.

## Bedienung

Das Laptop-Symbol in der Top-Bar öffnet das Menü. Ein `?` hinter einem Kartennamen heißt:
nur anhand des Stromverhaltens vermutet (siehe [Kartenerkennung](#kartenerkennung)).
Gelb „max 1,5 A“: Der Slot bietet gerade nur 1,5 A an; „3 A“: Hier bekommt ein Gerät
gerade mehr als 1,5 A.

Das Zahnrad im Menü öffnet die Einstellungen
(oder `gnome-extensions prefs framework-port-advisor@alexschmitz222.github.io`):

**Allgemein**

| Einstellung | Standard | |
|---|---|---|
| Layout | Kacheln | Kacheln, Laptop-Skizze oder kompakte Liste |
| Slots in der Leiste | aus | Kartensymbole aller Slots statt des Laptop-Symbols |
| Stil in der Leiste | Schlicht | Schlicht, Statuspunkte oder Pille |
| Kachel in den Schnelleinstellungen | an | Kachel „Ports“, hervorgehoben solange es ein Problem gibt |
| Empfehlungen | an | besseren Slot vorschlagen („→ Slot 1 · 3 · 4“) |
| Umstecken vorschlagen | aus | optimale Belegung als Ganzes („Tauschen: Slot 2 ↔ 1“) |
| Benachrichtigungen | an | Hinweis bei neuen Problemen |

Außerdem: erkanntes Modell und Link zur Port-Matrix.

**Standby** – Verbrauch je Belegung und die letzten Messungen.
**Verlauf** – Ein-/Ausstecken und Probleme mit Zeitstempel.

![Standby-Auswertung](docs/standby.png)

### Prüfungen

| Befund | Bedeutung |
|---|---|
| HDMI/DP in Slot N: kein Bild | Slot hat laut Port-Matrix keine Display-Ausgabe |
| USB-A in Slot N: mehr Standby-Verbrauch | Retimer in diesem Slot verbrauchen mehr Strom (laut Framework) |
| USB4 in Slot N: nur USB 3.2 | noch inaktiv, siehe [Grenzen](#bekannte-grenzen) |
| Slot N · M wollen 3 A | nur ein Slot bekommt gleichzeitig 3 A (first come, first served) |
| Slot N bietet nur 1,5 A | ohne dass ein anderer Slot die 3 A belegt – der Port-Controller hängt vermutlich; hilft meist ein Mainboard-Reset bzw. kurzes Abklemmen des Akkus |
| Netzteil in Slot N: nur X W | unter der Mindestleistung des Modells (Standard 45 W) |
| Gerät in Slot N: nur USB 2 | USB-3-Gerät läuft mit ≤ 480 Mbit/s – neu einstecken, anderes Kabel |

### Standby-Messung

Bei jedem Standby im Akkubetrieb (mindestens 15 Minuten) wird der Akkustand vorher und
nachher festgehalten und als „% pro Stunde“ der damaligen Slot-Belegung zugeordnet.
Die geschlafene Zeit ergibt sich aus Wanduhr minus monotoner Uhr (die im Standby
stillsteht) – das funktioniert auch, wenn GNOME die Extension beim Sperren deaktiviert.
Nicht gewertet werden Messungen mit Netzteil, mit langer Wachphase dazwischen oder über
einen Neustart hinweg.

### Kartenerkennung

Die Erkennung liest nur `/sys` (kein Root, keine Hintergrunddienste) und fragt alle 2 s ab.

| Karte | Erkennung |
|---|---|
| HDMI | USB-ID `32ac:0002` – nur ~2 s nach dem Einstecken sichtbar, wird gemerkt; sonst Type-C-Partner mit 680 mA → vermutet |
| DisplayPort | USB-ID `32ac:0003` (nicht selbst gemessen) |
| SD | `32ac:0009` – nur mit eingesteckter Speicherkarte |
| Ethernet | `0bda:8156` |
| USB-A | Type-C-Partner ohne PD-Anforderung und ohne USB-Gerät → vermutet |
| Netzteil | Laptop bezieht Strom; Anzeige der Leistung |
| USB-C-Karte ohne Gerät, SD-Karte ohne Speicherkarte | unsichtbar → „leer oder nicht erkennbar“ |

DisplayPort-Alt-Mode meldet die Firmware nicht; Display-Karten werden daher am Typ erkannt.

## Daten und Datenschutz

Alles bleibt lokal. Die Extension liest `/sys`, schreibt nur unter
`~/.local/state/framework-port-advisor/` (Standby-Messungen, Verlauf, letzter Messpunkt)
und sendet nichts.

## Bekannte Grenzen

- **Ein Modell**: bisher nur Laptop 13 (AMD Ryzen 7040) – Profile für weitere Modelle
  sind willkommen.
- **USB4-Geräte** werden noch keinem Slot zugeordnet (dafür fehlt eine Messung mit einem
  echten USB4-/Thunderbolt-Gerät), daher ist die USB4-Prüfung inaktiv.
- **3-A-Budget**: Dass die übrigen Ports auf 1,5 A fallen, sobald ein Gerät 3 A belegt,
  ist noch nicht mit zwei Geräten gleichzeitig gemessen; angezeigt wird, was die Ports
  selbst melden.
- **Komplett tote Slots** (keinerlei Type-C-Ereignis) sind für die Extension unsichtbar;
  `tools/probe.py` deckt sie auf.
- **Sprache**: Oberfläche nur auf Deutsch.

## Neues Modell hinzufügen

Ein Modellprofil (`extension/models/<id>.json`) enthält:

```jsonc
{
  "id": "laptop13-amd7040",
  "name": "Framework Laptop 13 (AMD Ryzen 7040)",
  "match": ["Laptop 13 (AMD Ryzen 7040Series)"],      // /sys/class/dmi/id/product_name
  "source": {"title": "…", "url": "…", "date": "2026-01-21"},  // KB-Artikel zur Port-Matrix
  "measured": "diagnostics/probe-…",                  // Messung, aus der die Ports stammen
  "sides": {"left": [1, 2], "right": [3, 4]},         // Lage der Slots, je Seite von oben nach unten wie in Frameworks Abbildung
  "current": {"defaultMa": 1500, "highMa": 3000, "highPowerPorts": 1},
  "chargerMinW": 45,
  "slots": {
    "1": {
      "label": "oben links",
      "charging": true, "display": true, "usb": "usb4", "usbAHighPower": true,   // aus der Port-Matrix
      "typecPort": "port3", "usbRootPorts": ["usb7-port1", "usb8-port1"]         // gemessen
    }
  }
}
```

So entsteht es:

1. **Port-Matrix**: Frameworks Knowledge-Base-Artikel „Erweiterungskartenfunktionalität“
   bzw. „Expansion Card Functionality“ für das Modell suchen.
2. **Messen**: alle Slots leeren und `./tools/probe.py ethernet hdmi usb-a netzteil`
   (bei sechs Slots `--slots 1,2,3,4,5,6`) – das Tool führt Schritt für Schritt durchs
   Umstecken und schreibt `diagnostics/probe-<zeit>/modell-entwurf.json`.
3. **Ausfüllen**: im Entwurf die `TODO`/`null`-Felder aus der Port-Matrix ergänzen,
   `_messung` entfernen.
4. **Testen**: Datei nach `~/.config/framework-port-advisor/models/` kopieren (eigene
   Profile überschreiben mitgelieferte mit gleicher `id`), ab- und anmelden. Fehlerhafte
   Profile werden mit Begründung im Shell-Log gemeldet
   (`journalctl -b -o cat /usr/bin/gnome-shell | grep framework-port-advisor`).
5. **Beitragen**: Profil nach `extension/models/` und Messung nach `diagnostics/` –
   `node --test tests/` prüft alle mitgelieferten Profile.

## Entwicklung

```
extension/
  extension.js   Panel-Element, Schnelleinstellungen, Polling, Standby-Messung, Verlauf
  ui.js          Darstellung (Layouts, Top-Bar-Symbole)
  prefs.js       Einstellungsfenster (libadwaita)
  sysfs.js       liest Type-C, USB, Stromversorgung, Akku aus /sys
  detect.js      erkennt Karten je Slot                    ┐
  rules.js       Prüfungen und Layout-Vorschlag            │ reine ES-Module,
  model.js       Modellprofile: Auswahl, Validierung       │ mit node testbar
  standby.js     Standby-Auswertung                        ┘
  models.js      lädt Modellprofile (mitgeliefert + ~/.config)
  store.js       JSON-Ablage unter ~/.local/state
  models/        Modellprofile
  schemas/       GSettings-Schema
  icons/         symbolische Icons
tests/           node --test tests/
tools/
  diagnose.py    Schnappschuss von Type-C, USB4, USB-Controllern und -Geräten
  probe.py       geführter Slot-Test → Modellprofil-Entwurf
  fake_sysfs.py  nachgebautes /sys für Tests und Vorschau
  preview.sh     Screenshot der Extension in einer unsichtbaren GNOME Shell
diagnostics/     Messungen (Laptop 13 AMD 7040)
docs/            Screenshots für dieses README
```

Python-Tools: nur Standardbibliothek, kein Root. Seriennummern und USB4-IDs lassen sie
standardmäßig weg (`diagnose.py --serial` nimmt sie auf).

**Tests**

```sh
node --test tests/
```

**Vorschau ohne Umstecken** – startet eine unsichtbare GNOME Shell mit eigenem
Session-Bus, eigenen Einstellungen, eigenem Zustandsordner und nachgebautem `/sys`;
die eigene Sitzung bleibt unberührt:

```sh
tools/preview.sh menu.png "1=usb-a 2=hdmi 3=netzteil 4=ethernet" tiles false
tools/preview.sh notify.png "1=hdmi 2=usb-a" tiles false "1=usb-a 2=hdmi"   # Benachrichtigung
QS=1 tools/preview.sh qs.png "1=hdmi 2=usb-a" tiles true                     # Schnelleinstellungen
PREFS=1 PREFS_PAGE=standby tools/preview.sh prefs.png "1=leer"              # Einstellungen
MODEL=unbekannt tools/preview.sh unsupported.png "1=hdmi" tiles false        # Gerät ohne Profil
```

Karten für Szenarien: `leer`, `hdmi`, `hdmi-alt` (ohne USB-Gerät), `usb-a`, `ethernet`,
`sd`, `netzteil`, `geraet`. Weitere Optionen stehen im Kopf von `tools/preview.sh`.

**Shell-Log**: `journalctl -f -o cat /usr/bin/gnome-shell`

## Quellen

- Framework Knowledge Base: [Erweiterungskartenfunktionalität auf dem Framework Laptop 13 (AMD Ryzen 7040 Serie)](https://knowledgebase.frame.work/de/erweiterungskartenfunktionalitat-auf-dem-framework-laptop-13-(amd-ryzentm-7040-serie)-SkrVx7gAh)
- Messungen: [`diagnostics/`](diagnostics/)
