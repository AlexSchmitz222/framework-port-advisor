#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Screenshot of the extension without replugging anything and without touching your
# own session: starts an invisible GNOME Shell (headless, own session bus, own
# settings and state) with a fake sysfs tree.
#
#   tools/preview.sh OUT.png "1=usb-a 2=hdmi 3=charger 4=empty" [tiles|laptop|list] [true|false] ["AFTER"]
#
# 4th argument: show the slots in the top bar. 5th argument (optional): arrangement to
# switch to after start-up – the screenshot then shows the notification instead of the menu.
# Environment variables:
#   PREFS=1             screenshot of the preferences window (PREFS_PAGE=general|standby|history)
#   QS=1                open Quick Settings with the tile menu instead of the panel menu
#   PANEL_STYLE=dots    top bar style (plain|pill|dots)
#   SEED_STATE=DIR      preload state (standby.json, events.json)
#   MODEL=unknown       simulate a device without a profile (else a model id from extension/models/)
#   UI_LANG=de_DE.UTF-8 system language of the session (default: English)
#   LANGUAGE_OVERRIDE=de  extension's language setting (default: system language)
set -euo pipefail

UI_LANG=${UI_LANG:-C.UTF-8}
OUT=$(realpath -m "$1"); SCENARIO=$2; LAYOUT=${3:-tiles}; PANEL=${4:-false}; AFTER=${5:-}
REPO=$(cd "$(dirname "$0")/.." && pwd)
UUID=framework-port-advisor@alexschmitz222.github.io
WORK=$(mktemp -d)
RT=$HOME/.cache/fpa-rt.$$          # short path: Wayland socket paths are limited to 108 bytes
trap 'rm -rf "$WORK" "$RT"' EXIT
mkdir -p "$WORK/data/gnome-shell/extensions" "$WORK/config/glib-2.0/settings" "$WORK/cache" "$WORK/state/framework-port-advisor" "$RT"
[ -n "${SEED_STATE:-}" ] && cp "$SEED_STATE"/*.json "$WORK/state/framework-port-advisor/"
chmod 700 "$RT"
ln -s "$REPO/extension" "$WORK/data/gnome-shell/extensions/$UUID"
"$REPO/tools/build.sh" >/dev/null
python3 "$REPO/tools/fake_sysfs.py" "$WORK/sys" "$SCENARIO" ${MODEL:-}
printf "[org/gnome/shell]\nenabled-extensions=['%s']\ndisable-user-extensions=false\n[org/gnome/shell/extensions/framework-port-advisor]\npopup-layout='%s'\npanel-ports=%s\npanel-style='%s'\nlanguage='%s'\n" \
    "$UUID" "$LAYOUT" "$PANEL" "${PANEL_STYLE:-plain}" "${LANGUAGE_OVERRIDE:-}" > "$WORK/config/glib-2.0/settings/keyfile"

cat > "$WORK/shot.js" <<'EOF'
// Own an allowed sender name (MediaKeys) on the private bus and request a screenshot.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
const [file] = ARGV;
const loop = GLib.MainLoop.new(null, false);
const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
Gio.bus_own_name_on_connection(bus, 'org.gnome.SettingsDaemon.MediaKeys', 0, () => {
    bus.call('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot', 'org.gnome.Shell.Screenshot',
        'Screenshot', new GLib.Variant('(bbs)', [false, false, file]), null, 0, 5000, null, (c, res) => {
            try { c.call_finish(res); } catch (e) { printerr(e.message); }
            loop.quit();
        });
}, () => loop.quit());
loop.run();
EOF

cat > "$WORK/run.sh" <<'EOF'
gnome-shell --headless --no-x11 --virtual-monitor 1280x800 > "$WORK/shell.log" 2>&1 &
PID=$!
for _ in $(seq 1 30); do
    sleep 1
    gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell >/dev/null 2>&1 && break
done
sleep 4
if [ -n "$PREFS" ]; then
    WAYLAND_DISPLAY=wayland-0 gnome-extensions prefs framework-port-advisor@alexschmitz222.github.io &
    sleep 5
fi
if [ -n "$AFTER" ]; then
    rm -rf "$WORK/sys"; python3 "$REPO/tools/fake_sysfs.py" "$WORK/sys" "$AFTER" ${MODEL:-}; sleep 3
fi
gjs -m "$WORK/shot.js" "$OUT"
kill $PID; wait $PID 2>/dev/null || true
EOF

OPEN=1; [ -n "${QS:-}" ] && OPEN=qs; { [ -n "$AFTER" ] || [ -n "${PREFS:-}" ]; } && OPEN=
env -i HOME="$HOME" PATH="$PATH" USER="$USER" LANG="$UI_LANG" LANGUAGE="${UI_LANG%%_*}" WORK="$WORK" REPO="$REPO" OUT="$OUT" AFTER="$AFTER" MODEL="${MODEL:-}" \
    PREFS="${PREFS:-}" FPA_PREFS_PAGE="${PREFS_PAGE:-}" \
    FPA_SYSFS_ROOT="$WORK/sys" FPA_DEBUG_OPEN_MENU="$OPEN" \
    XDG_DATA_HOME="$WORK/data" XDG_CONFIG_HOME="$WORK/config" XDG_CACHE_HOME="$WORK/cache" XDG_STATE_HOME="$WORK/state" \
    XDG_RUNTIME_DIR="$RT" GSETTINGS_BACKEND=keyfile \
    timeout 70 dbus-run-session -- bash "$WORK/run.sh" >/dev/null 2>&1 || true

if grep -qE "JS ERROR|$UUID" "$WORK/shell.log"; then
    grep -E "JS ERROR|$UUID" -A3 "$WORK/shell.log" >&2
fi
[ -f "$OUT" ] && echo "Screenshot: $OUT" || { echo "No screenshot created" >&2; exit 1; }
