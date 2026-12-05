# Framework Port Advisor – notes for Claude Code

The general rules for extensions (layout, build script, releases, language, shared files) are
in the user's global CLAUDE.md; this file only adds what is specific to this project.
This project is the template for the shared files (`tools/build.sh`, `tools/i18n.py`,
`tools/check_conventions.py`, `eslint.config.js`, `.gitignore`, `tests/gnome/prefs_smoke.js`,
`extension/gnome/icons.js`, `extension/gnome/prefsCommon.js`).

## Project-specific notes

- Actions for other extensions (since 0.5.0): `advisorActions()` in `core/present.js` lists
  them (only `open-menu`: show the advisor in Quick Settings or the panel, wherever it is);
  `gnome/actions.js` exports `io.github.alexschmitz222.Actions1` as provider
  `FrameworkPortAdvisor` on `/io/github/alexschmitz222/Actions/FrameworkPortAdvisor`
  (contract: quick-actions' `HACKING.md` "Actions1"). `gnome/actions.js` is the same generic
  file in all of the author's extensions, but not one of the synced shared files. No direct
  JS coupling to Quick Actions.
- Header row (name left, gear right) and the logo follow the global CLAUDE.md ("Kopfzeile mit
  Einstellungen-Knopf", "Logo"): `gnome/settingsButton.js` is the same file in all of the
  author's extensions (only the SPDX line differs) but not a synced shared file – change it
  in all of them at once. Logo source: `docs/logo.svg` (Material Design Icons, Apache-2.0).
- The icons in `extension/icons/` are Material Design Icons (Pictogrammers, Apache-2.0) or
  drawn in their style; generated with an SVG header naming the source – keep it that way.
- All own icons, including former GNOME theme symbols, are bundled MDI files
  (`extension/icons/<prefix>-<name>-symbolic.svg`), resolved by `gnome/icons.js`; the
  preferences use the shared frame `gnome/prefsCommon.js` (header with logo, name and
  version; "General" first; language last). Both are shared files – see the global
  CLAUDE.md "Einstellungsfenster". Since 0.7.0.
