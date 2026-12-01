#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Builds the extension:
#   tools/build.sh          compile translations and schema in place (for a symlinked install)
#   tools/build.sh pack     additionally create build/<uuid>.shell-extension.zip
#   tools/build.sh release  pack and copy the zip to releases/<uuid>-v<version>.shell-extension.zip
#                           (version-name from metadata.json; refuses to overwrite an existing release)
set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
EXT="$REPO/extension"
UUID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['uuid'])" "$EXT/metadata.json")
VERSION=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['version-name'])" "$EXT/metadata.json")
MODE="${1:-}"
RELEASE="$REPO/releases/$UUID-v$VERSION.shell-extension.zip"

if [ "$MODE" = "release" ] && [ -e "$RELEASE" ]; then
    echo "releases/$(basename "$RELEASE") already exists – raise version-name in extension/metadata.json first." >&2
    exit 1
fi
SCHEMA=$(cd "$EXT/schemas" && ls ./*.gschema.xml | head -1)

python3 "$REPO/tools/i18n.py" compile
glib-compile-schemas --strict "$EXT/schemas"

if [ "$MODE" = "pack" ] || [ "$MODE" = "release" ]; then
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

if [ "$MODE" = "release" ]; then
    mkdir -p "$REPO/releases"
    cp "$REPO/build/$UUID.shell-extension.zip" "$RELEASE"
    echo "releases/$(basename "$RELEASE")"
fi
