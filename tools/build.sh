#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Builds the extension:
#   tools/build.sh          compile translations and schema in place (for a symlinked install)
#   tools/build.sh pack     additionally create build/<uuid>.shell-extension.zip for extensions.gnome.org
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
EXT="$REPO/extension"
UUID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['uuid'])" "$EXT/metadata.json")
SCHEMA=$(cd "$EXT/schemas" && ls ./*.gschema.xml | head -1)

python3 "$REPO/tools/i18n.py" compile
glib-compile-schemas --strict "$EXT/schemas"

if [ "${1:-}" = "pack" ]; then
    mkdir -p "$REPO/build"
    extra=()
    for f in "$EXT"/*.js; do
        case "$(basename "$f")" in extension.js|prefs.js) ;; *) extra+=("--extra-source=$(basename "$f")") ;; esac
    done
    for d in core gnome models icons locale; do
        extra+=("--extra-source=$d")
    done
    gnome-extensions pack "$EXT" --force --out-dir="$REPO/build" --schema="schemas/${SCHEMA#./}" "${extra[@]}"
    echo "build/$UUID.shell-extension.zip"
fi
