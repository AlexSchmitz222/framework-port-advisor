<img src="docs/logo.svg" alt="" width="96" align="right">

# Framework Port Advisor

A GNOME Shell extension for Framework Laptops: it shows which expansion card sits in which
slot, whether it is in the right place – and where it would be better off.

It is based on Framework's official port matrix (which slot supports display output,
USB4, charging, where USB-A cards cost extra standby power) plus a per-device measured
mapping of Type-C ports to physical slots.

![Menu in the tiles layout](docs/menu.png)

## Features

- **Slot overview** in the panel menu – as tiles, a laptop sketch or a compact list;
  optionally as card icons directly in the top bar and as a Quick Settings tile
- **Checks and recommendations** based on Framework's port matrix, e.g. "HDMI in slot 2:
  no picture → Slot 1 · 3 · 4"
- **Notification** as soon as plugging in causes a new problem
- **Power**: charger wattage, "max 1.5 A" for slots with a reduced offer, detection of a
  stuck port controller
- **Standby measurement**: battery drain per hour for each slot arrangement – shows what a
  USB-A card in the wrong slot actually costs
- **History** of all plug events and problems (useful when talking to support)
- **Keyboard shortcut** with [Quick Actions](https://github.com/AlexSchmitz222/quick-actions): open the advisor from the keyboard
- **Translations**: English, German – follows the system language or can be set per extension

![Notification](docs/notification.png)

## Supported models

| Model | Profile | Port matrix |
|---|---|---|
| Framework Laptop 13 (AMD Ryzen 7040) | [`laptop13-amd7040`](extension/models/laptop13-amd7040.json), measured | [Framework KB](https://knowledgebase.frame.work/expansion-card-functionality-on-framework-laptop-13-amd-ryzen-7040-series-SkrVx7gAh), as of 2026-01-21 |

On other models the extension shows "This model is not supported yet" and deliberately
gives no advice – the port matrix differs between models (Laptop 13 Intel/AMD
generations, Laptop 12, Laptop 16 with six slots). See
[Adding a model](#adding-a-model) for how to create a profile.

## Installation

Requirement: GNOME Shell 50.

### From a release package

Ready-made packages are in [`releases/`](releases/) – take the newest
`framework-port-advisor@alexschmitz222.github.io-v<version>.shell-extension.zip`:

```sh
gnome-extensions install --force releases/framework-port-advisor@alexschmitz222.github.io-v0.4.1.shell-extension.zip
```

This installs the extension for your user under
`~/.local/share/gnome-shell/extensions/`. On Wayland, GNOME only picks up new extensions
after logging out and in again. Then:

```sh
gnome-extensions enable framework-port-advisor@alexschmitz222.github.io
```

To update, install the newer package the same way and log out and in.

### From source (for development)

Additionally requires Python 3 and `glib-compile-schemas` (package `libglib2.0-bin` or
similar).

```sh
git clone https://github.com/AlexSchmitz222/framework-port-advisor.git
cd framework-port-advisor
tools/build.sh
ln -s "$PWD/extension" ~/.local/share/gnome-shell/extensions/framework-port-advisor@alexschmitz222.github.io
```

`tools/build.sh` compiles the settings schema and the translations; the symlink makes code
changes take effect at the next login. After updating (`git pull`), run `tools/build.sh`
again and log out and in.

To install the current source as a proper package instead (tests run first, a development
symlink is replaced), run `tools/build.sh install`.

## Usage

The laptop icon in the top bar opens the menu. A `?` after a card name means it was only
inferred from its power behaviour (see [Card detection](#card-detection)). Yellow
"max 1.5 A": the slot currently offers only 1.5 A; "3 A": a device currently gets more
than 1.5 A here.

The gear in the menu header opens the preferences
(or `gnome-extensions prefs framework-port-advisor@alexschmitz222.github.io`):

**General**

| Setting | Default | |
|---|---|---|
| Language | System language | system language or a fixed one (English, Deutsch, …) |
| Layout | Tiles | tiles, laptop sketch or compact list |
| Slots in the top bar | off | card icons of all slots instead of the laptop icon |
| Top bar style | Plain | plain, status dots or pill |
| Quick Settings tile | on | "Ports" tile, highlighted while there is a problem |
| Recommendations | on | suggest a better slot ("→ Slot 1 · 3 · 4") |
| Suggest rearranging | off | best arrangement as a whole ("Swap: slot 2 ↔ 1") |
| Report stuck ports | on | warn when a slot offers less current without reason (always kept in the history) |
| Notifications | on | notify about new problems |

It also shows the detected model with a link to its port matrix.

**Standby** – drain per arrangement and the latest measurements.
**History** – plug events and problems with timestamps.

![Standby page](docs/standby.png)

### Checks

| Finding | Meaning |
|---|---|
| HDMI/DP in slot N: no picture | the slot has no display output according to the port matrix |
| USB-A in slot N: higher standby drain | the retimers in this slot draw more power (according to Framework) |
| USB4 in slot N: USB 3.2 only | not active yet, see [Known limitations](#known-limitations) |
| Slots N · M want 3 A | only one slot gets 3 A at a time (first come, first served) |
| Slot N only offers 1.5 A | although no other slot holds the 3 A – the port controller is probably stuck. Fix: disconnect the battery in the BIOS setup (the laptop turns back on with the charger; suggested where the profile sets `biosBatteryDisconnect`), otherwise a mainboard reset or briefly unplugging the battery |
| Charger in slot N: only X W | below the model's minimum (default 45 W) |
| Device in slot N: USB 2 only | a USB 3 device runs at ≤ 480 Mbit/s – replug, try another cable |

### Standby measurement

During every standby on battery (at least 15 minutes) the battery level before and after
is recorded and assigned as "% per hour" to the slot arrangement at that time. The time
spent asleep is the wall clock minus the monotonic clock (which stands still during
standby) – this works even though GNOME disables the extension while the screen is
locked. Records with a charger connected, a long awake phase in between or a reboot are
not counted.

### Card detection

Detection only reads `/sys` (no root, no background services) and polls every 2 s.

| Card | Detection |
|---|---|
| HDMI | USB id `32ac:0002` – only visible for ~2 s after plugging in, then remembered; otherwise a Type-C partner requesting 680 mA → guessed |
| DisplayPort | USB id `32ac:0003` (not measured) |
| SD | `32ac:0009` – only while a memory card is inserted |
| Ethernet | `0bda:8156` |
| USB-A | Type-C partner without PD request and without USB device → guessed |
| Charger | the laptop draws power; wattage is shown |
| USB-C card without device, SD card without memory card | invisible → shown as empty |

The firmware does not report DisplayPort alt mode, so display cards are recognised by
their type.

## Data and privacy

Everything stays local. The extension reads `/sys`, writes only to
`~/.local/state/framework-port-advisor/` (standby records, history, last measuring point)
and sends nothing anywhere.

## Known limitations

- **One model** so far: Laptop 13 (AMD Ryzen 7040) – profiles for other models are welcome.
- **USB4 devices** are not mapped to a slot yet (this needs a measurement with a real
  USB4/Thunderbolt device), so the USB4 check is inactive.
- **3 A budget**: that the other ports drop to 1.5 A once a device holds 3 A has not been
  measured with two devices at the same time; the extension shows what the ports report.
- **Completely dead slots** (no Type-C event at all) are invisible to the extension;
  `tools/probe.py` reveals them.

## Adding a model

A model profile (`extension/models/<id>.json`) contains:

```jsonc
{
  "id": "laptop13-amd7040",
  "name": "Framework Laptop 13 (AMD Ryzen 7040)",
  "match": ["Laptop 13 (AMD Ryzen 7040Series)"],       // /sys/class/dmi/id/product_name
  "source": {"title": "…", "url": "…", "date": "2026-01-21"},  // KB article with the port matrix
  "measured": "diagnostics/probe-…",                   // measurement the ports come from
  "sides": {"left": [1, 2], "right": [3, 4]},          // slot positions, top to bottom as in Framework's figure
  "current": {"defaultMa": 1500, "highMa": 3000, "highPowerPorts": 1},
  "chargerMinW": 45,
  "biosBatteryDisconnect": true,                       // optional: BIOS battery disconnect fixes stuck ports
  "slots": {
    "1": {
      "label": "top left",
      "charging": true, "display": true, "usb": "usb4", "usbAHighPower": true,   // from the port matrix
      "typecPort": "port3", "usbRootPorts": ["usb7-port1", "usb8-port1"]         // measured
    }
  }
}
```

How to create one:

1. **Port matrix**: find Framework's knowledge base article "Expansion Card
   Functionality" for the model.
2. **Measure**: empty all slots and run `./tools/probe.py ethernet hdmi usb-a charger`
   (with six slots add `--slots 1,2,3,4,5,6`). The tool walks you through every step and
   writes `diagnostics/probe-<time>/model-draft.json`.
3. **Fill in**: complete the `TODO`/`null` fields of the draft from the port matrix and
   remove `_measurement`. Slot labels like "top left" are translated; other labels are
   shown as they are.
4. **Try it**: copy the file to `~/.config/framework-port-advisor/models/` (user profiles
   override bundled ones with the same `id`), then log out and in. Invalid profiles are
   reported with a reason in the shell log
   (`journalctl -b -o cat /usr/bin/gnome-shell | grep framework-port-advisor`).
5. **Contribute**: profile to `extension/models/`, measurement to `diagnostics/` –
   `npm test` validates all bundled profiles.

The profile format is not tied to expansion cards: a laptop with fixed USB-C ports can be
described the same way (one "slot" per port, `usbAHighPower` left out). Detection only
uses standard Linux interfaces (Type-C/UCSI, USB, power supplies), so such profiles work
without changes to the extension – the UI just keeps calling them slots.

## Translating

Source strings are English. Translations live in `po/`:

```sh
tools/i18n.py update            # refresh po/*.pot and merge into po/*.po
cp po/*.pot po/fr.po            # start a new language, then fill in the msgstr lines
tools/i18n.py check             # list missing translations
tools/build.sh                  # compile into extension/locale/
```

`tools/i18n.py` uses `xgettext`/`msgmerge`/`msgfmt` when installed and falls back to a
small built-in implementation otherwise. New languages automatically appear in the
language setting once compiled.

The language setting does not change GNOME's locale: for a language other than the
system one the extension reads its own compiled catalog (`extension/locale/<lang>/…mo`).
Plural forms use the "n != 1" rule, which fits English and German; languages with other
plural rules would need an extension of `catalogTranslator()` in `extension/core/i18n.js`.

## Development

```
extension/
  extension.js   GNOME frontend: wires adapters to the advisor, schedules updates, notifies
  prefs.js       preferences entry point (content in gnome/prefsUi.js)
  core/          desktop-independent logic (plain ES modules, no GNOME/GLib imports)
    advisor.js   one update cycle: snapshot → model → detection → rules → standby/history
    snapshot.js  builds the sysfs snapshot through an injected file adapter
    detect.js    detects the card in each slot
    rules.js     checks and layout suggestion
    model.js     model profiles: parsing, validation, selection
    standby.js   standby evaluation
    present.js   texts: summary, rearrangement, notification content
    i18n.js      gettext helpers and .mo parser
  gnome/         GNOME Shell specifics
    platform.js  GLib adapters: file access, JSON store, clocks
    indicators.js panel item and Quick Settings tile
    ui.js        menu widgets (layouts, top bar icons)
    models.js    reads model profiles from disk
    language.js  language setting (system or override)
    prefsUi.js   preferences window (libadwaita)
  models/        model profiles
  schemas/       GSettings schema
  icons/         symbolic icons
po/              translations
tests/           core tests for node (node adapters in tests/node-platform.mjs)
  gnome/         gjs tests (preferences smoke test)
tools/
  build.sh       compile, test, pack, install and release (see below)
  i18n.py        extract, update, compile and check translations
  diagnose.py    snapshot of Type-C, USB4, USB controllers and devices
  probe.py       guided slot test → model profile draft
  fake_sysfs.py  fake /sys for tests and previews
  preview.sh     screenshot of the extension in an invisible GNOME Shell
diagnostics/     measurements (Laptop 13 AMD 7040)
docs/            screenshots for this README
```

**Architecture.** All logic lives in `extension/core/` and depends on nothing but three
injected adapters: file access for sysfs (`read`, `list`, `exists`), a store for JSON lists
(`load`, `save`) and a clock (`now`, `monotonic`). A frontend creates an `Advisor`, calls
`update()` regularly, renders `result` when `changed` and notifies about `fresh` problems.
`extension/gnome/` provides the GLib adapters and the GNOME Shell UI; the tests drive the
same core with node adapters. Another desktop (e.g. a KDE Plasma widget) would only need
its own adapters and UI.

Python tools use the standard library only and need no root. They leave out serial
numbers and USB4 ids by default (`diagnose.py --serial` includes them).

**Build script** (`tools/build.sh`):

```sh
tools/build.sh           # compile schema and translations in place (symlinked dev install)
tools/build.sh test      # core tests (node), ESLint, translation check, gjs tests
tools/build.sh pack      # dist/<uuid>.shell-extension.zip, checked for missing or extra files
tools/build.sh install   # test + pack + install for this user
tools/build.sh release   # test + pack + releases/<uuid>-v<version>.shell-extension.zip
```

The tests need Node.js (development only): run `npm install` once. ESLint follows the
[GJS style guide](https://gjs.guide/guides/gjs/style-guide.html).

**Release**: raise `version-name` in `extension/metadata.json`, add a section to
`CHANGELOG.md`, run `tools/build.sh release` (it refuses to overwrite an existing release
and needs the CHANGELOG section), commit as `Release <version>` and tag `v<version>`.
Release packages are committed.

**Preview without replugging** – starts an invisible GNOME Shell with its own session
bus, settings, state directory and a fake `/sys`; your own session is not touched:

```sh
tools/preview.sh menu.png "1=usb-a 2=hdmi 3=charger 4=ethernet"
tools/preview.sh notify.png "1=hdmi 2=usb-a" tiles false "1=usb-a 2=hdmi"     # notification
QS=1 tools/preview.sh qs.png "1=hdmi 2=usb-a" tiles true                       # Quick Settings
PREFS=1 PREFS_PAGE=standby tools/preview.sh prefs.png "1=empty"               # preferences
MODEL=unknown tools/preview.sh unsupported.png "1=hdmi"                        # device without profile
UI_LANG=de_DE.UTF-8 tools/preview.sh menu-de.png "1=hdmi 2=usb-a"              # German UI
```

Cards for scenarios: `empty`, `hdmi`, `hdmi-alt` (no USB device), `usb-a`, `ethernet`,
`sd`, `charger`, `device`, `usb-mouse` (USB-A card with a long device name). More options are documented at the top of `tools/preview.sh`.

**Shell log**: `journalctl -f -o cat /usr/bin/gnome-shell`

## License

GPL-2.0-or-later, see [LICENSE](LICENSE).

The logo (`docs/logo.svg`) and the icons in `extension/icons/` come from [Material Design Icons](https://pictogrammers.com/library/mdi/) by Pictogrammers, Apache-2.0 (the logo uses "usb-c-port"); the DisplayPort icon is drawn in the same style, as there is none.

## Sources

- Framework knowledge base: [Expansion Card Functionality on Framework Laptop 13 (AMD Ryzen 7040 Series)](https://knowledgebase.frame.work/expansion-card-functionality-on-framework-laptop-13-amd-ryzen-7040-series-SkrVx7gAh)
- GNOME: [extension review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html), [translations](https://gjs.guide/extensions/development/translations.html)
- Measurements: [`diagnostics/`](diagnostics/)
