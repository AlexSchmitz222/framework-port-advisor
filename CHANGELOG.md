# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0] - 2026-12-05

### Changed

- All icons the extension shows itself – including those that came from GNOME's icon theme
  before (gear, play, volume, trash, …) – are Material Design Icons by Pictogrammers, bundled
  in `extension/icons/`, so they look the same on every desktop theme. App and file icons
  stay the theme's.
- The preferences are built like those of the author's other extensions: every page starts
  with the logo and the name and version of the extension; the first page is "General" and
  ends with the language setting.
- The language setting moved from "Appearance" into its own group at the end of "General";
  the window is a bit larger (640×760, as in the author's other extensions).

## [0.6.1] - 2026-12-04

### Changed

- The card and laptop icons come from Material Design Icons (Pictogrammers), like those of
  the author's other extensions; DisplayPort is drawn in the same style. An unknown card
  shows a question mark.

## [0.6.0] - 2026-12-04

### Changed

- The menu starts with a header: "Framework Port Advisor" on the left, the settings button
  (gear) on the right – the same in all of the author's extensions. The gear moved there
  from the card. The Quick Settings menu is titled "Framework Port Advisor" too and has the
  gear at the right of its header.

### Added

- Logo (`docs/logo.svg`) from Material Design Icons by Pictogrammers.

## [0.5.0] - 2026-12-04

### Added

- Action for other extensions over D-Bus (`io.github.alexschmitz222.Actions1`, provider
  `FrameworkPortAdvisor`), e.g. for a keyboard shortcut in Quick Actions: show the advisor
  (its Quick Settings menu or the panel menu, wherever it is shown).

## [0.4.3] - 2026-12-03

### Changed

- Tiles layout: the two slots of a row always share the same height, even when one name
  wraps onto several lines.

## [0.4.2] - 2026-12-03

### Changed

- Long names (e.g. "Logitech MX Vertical Advanced Ergonomic Mouse") wrap onto several
  lines instead of widening the menu. In the tiles and laptop layouts both sides grow
  together, so all slot fields keep the same width.

### Fixed

- USB devices behind a card no longer get a `?` – their name comes from the device itself.

## [0.4.1] - 2026-12-02

### Changed

- The preferences window content moved to `extension/gnome/prefsUi.js`, so it can be
  tested without GNOME Shell. No visible change.
- `tools/build.sh` gained the modes `test` and `install`; packages are built in `dist/`
  and checked for missing or unexpected files.

### Fixed

- Tests failed when the repository path contained spaces.

## [0.4.0] - 2026-12-01

### Added

- English source strings with a German translation; the language can be chosen in the
  preferences, independent of the system language.
- Setting to turn off the stuck-port warning; stuck ports stay in the history anyway.
- Advice to disconnect the battery in the BIOS for stuck ports, based on the model profile.
- Release packages in `releases/` (`tools/build.sh release`).

### Changed

- Desktop-independent core (`extension/core/`) separated from the GNOME frontend
  (`extension/gnome/`).
- The profile format also covers laptops without expansion cards.
- Status dots style: only slots with a dot shift up; divider in all top bar styles,
  dot for empty slots.
- Opening the preferences again raises the open window.
- License: GPL-2.0-or-later.

## [0.3.0] - 2026-11-28

### Changed

- Model profiles instead of a built-in Laptop 13 (AMD 7040).

## [0.2.0] - 2026-11-28

### Added

- New design: tiles, top bar mode, preferences, own symbolic icons.
- Standby measurement, history, more checks, Quick Settings tile.
- Optional rearrangement suggestion.

## [0.1.0] - 2026-11-28

### Added

- First GNOME Shell extension: card detection, panel menu, notifications.
- Diagnosis and probe tools, rule table.

[0.5.0]: https://github.com/AlexSchmitz222/framework-port-advisor/compare/v0.4.3...v0.5.0
[0.4.3]: https://github.com/AlexSchmitz222/framework-port-advisor/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/AlexSchmitz222/framework-port-advisor/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/AlexSchmitz222/framework-port-advisor/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/AlexSchmitz222/framework-port-advisor/releases/tag/v0.4.0
