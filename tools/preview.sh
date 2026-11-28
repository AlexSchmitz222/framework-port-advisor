#!/usr/bin/env bash
# Vorschau der Extension ohne Umstecken und ohne die eigene Sitzung anzufassen:
# startet eine unsichtbare GNOME Shell (headless, eigener Session-Bus, eigene
# Einstellungen) mit nachgebautem sysfs und speichert einen Screenshot.
#
#   tools/preview.sh AUSGABE.png "1=usb-a 2=hdmi 3=netzteil 4=leer" [laptop|list|tiles] [true|false] ["NACHHER"]
#
# 4. Argument: Slots in der Top-Bar anzeigen. 5. Argument (optional): Steckszenario,
# auf das nach dem Start umgestellt wird – zeigt dann die Benachrichtigung statt des Menüs.
# Mit PREFS=1 wird stattdessen das Einstellungsfenster abfotografiert (PREFS_PAGE=standby|verlauf).
# Weitere Umgebungsvariablen:
#   QS=1                Schnelleinstellungen samt Kachel-Menü öffnen statt des Panel-Menüs
#   PANEL_STYLE=dots    Stil in der Leiste (plain|pill|dots)
#   SEED_STATE=VERZ     Inhalt (standby.json, events.json) als Zustand der Extension vorladen
#   MODEL=unbekannt     Gerät ohne Profil simulieren (sonst Modell-ID aus extension/models/)
set -euo pipefail

OUT=$(realpath -m "$1"); SCENARIO=$2; LAYOUT=${3:-laptop}; PANEL=${4:-false}; AFTER=${5:-}
REPO=$(cd "$(dirname "$0")/.." && pwd)
UUID=framework-port-advisor@alexschmitz222.github.io
WORK=$(mktemp -d)
RT=$HOME/.cache/fpa-rt.$$          # kurzer Pfad: Wayland-Sockets dürfen max. 108 Zeichen lang sein
trap 'rm -rf "$WORK" "$RT"' EXIT
mkdir -p "$WORK/data/gnome-shell/extensions" "$WORK/config/glib-2.0/settings" "$WORK/cache" "$WORK/state/framework-port-advisor" "$RT"
[ -n "${SEED_STATE:-}" ] && cp "$SEED_STATE"/*.json "$WORK/state/framework-port-advisor/"
chmod 700 "$RT"
ln -s "$REPO/extension" "$WORK/data/gnome-shell/extensions/$UUID"
glib-compile-schemas "$REPO/extension/schemas"
python3 "$REPO/tools/fake_sysfs.py" "$WORK/sys" "$SCENARIO" ${MODEL:-}
printf "[org/gnome/shell]\nenabled-extensions=['%s']\ndisable-user-extensions=false\n[org/gnome/shell/extensions/framework-port-advisor]\npopup-layout='%s'\npanel-ports=%s\npanel-style='%s'\n" \
    "$UUID" "$LAYOUT" "$PANEL" "${PANEL_STYLE:-plain}" > "$WORK/config/glib-2.0/settings/keyfile"

cat > "$WORK/shot.js" <<'EOF'
// Als erlaubter Absender (MediaKeys) auf dem privaten Bus anmelden und Screenshot anfordern.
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
env -i HOME="$HOME" PATH="$PATH" USER="$USER" WORK="$WORK" REPO="$REPO" OUT="$OUT" AFTER="$AFTER" MODEL="${MODEL:-}" \
    PREFS="${PREFS:-}" FPA_PREFS_PAGE="${PREFS_PAGE:-}" \
    FPA_SYSFS_ROOT="$WORK/sys" FPA_DEBUG_OPEN_MENU="$OPEN" \
    XDG_DATA_HOME="$WORK/data" XDG_CONFIG_HOME="$WORK/config" XDG_CACHE_HOME="$WORK/cache" XDG_STATE_HOME="$WORK/state" \
    XDG_RUNTIME_DIR="$RT" GSETTINGS_BACKEND=keyfile \
    timeout 70 dbus-run-session -- bash "$WORK/run.sh" >/dev/null 2>&1 || true

if grep -qE "JS ERROR|$UUID" "$WORK/shell.log"; then
    grep -E "JS ERROR|$UUID" -A3 "$WORK/shell.log" >&2
fi
[ -f "$OUT" ] && echo "Screenshot: $OUT" || { echo "Kein Screenshot erzeugt" >&2; exit 1; }
