# Framework Port Advisor – notes for Claude Code

The general rules for extensions (layout, build script, releases, language, shared files) are
in the user's global CLAUDE.md; this file only adds what is specific to this project.
This project is the template for the shared files (`tools/build.sh`, `tools/i18n.py`,
`tools/check_conventions.py`, `eslint.config.js`, `.gitignore`, `tests/gnome/prefs_smoke.js`).

## Project-specific notes

- Actions for other extensions (since 0.5.0): `advisorActions()` in `core/present.js` lists
  them (only `open-menu`: show the advisor in Quick Settings or the panel, wherever it is);
  `gnome/actions.js` exports `io.github.alexschmitz222.Actions1` as provider
  `FrameworkPortAdvisor` on `/io/github/alexschmitz222/Actions/FrameworkPortAdvisor`
  (contract: quick-actions' `HACKING.md` "Actions1"). `gnome/actions.js` is the same generic
  file in all of the author's extensions, but not one of the synced shared files. No direct
  JS coupling to Quick Actions.
