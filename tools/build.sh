#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Builds, tests, installs and releases the extension.
#
#   tools/build.sh           compile schema and translations in place (for a symlinked dev install)
#   tools/build.sh test      run all tests: core (node), lint, conventions, translations, GNOME adapter (gjs),
#                            Python tests (tests/test_*.py) if there are any
#   tools/build.sh pack      build dist/<uuid>.shell-extension.zip and check its contents
#   tools/build.sh install   test, pack and install for this user (replaces a dev symlink)
#   tools/build.sh release   test, pack and copy to releases/<uuid>-v<version>.shell-extension.zip;
#                            never overwrites an existing release
#
# Everything is read from extension/metadata.json; the same script is used by all extensions.
# Project-specific steps go into the hooks below and nowhere else.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
EXT="$REPO/extension"
cd "$REPO"

# ---- project-specific hooks ----------------------------------------------------------------
# Runs after `gnome-extensions install`; $TARGET is the installed extension directory.
post_install() { :; }
# ---------------------------------------------------------------------------------------------

# Started from a snap (e.g. VS Code)? Its schema path confuses gsettings and gjs.
unset GSETTINGS_SCHEMA_DIR

meta() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$EXT/metadata.json" "$1"; }
UUID=$(meta uuid)
VERSION=$(meta version-name)
ZIP="dist/$UUID.shell-extension.zip"
RELEASE="releases/$UUID-v$VERSION.shell-extension.zip"
TARGET="$HOME/.local/share/gnome-shell/extensions/$UUID"
MODE="${1:-}"

compile() {
    glib-compile-schemas --strict extension/schemas
    python3 tools/i18n.py compile >/dev/null
}

run_tests() {
    echo "→ Tests"
    compile
    node --test tests/
    npm run --silent lint
    python3 tools/check_conventions.py
    python3 tools/i18n.py check
    if compgen -G 'tests/test_*.py' >/dev/null; then
        python3 -m unittest discover -q -s tests
    fi
    # gjs tests that need their own session bus start it themselves (dbus-run-session)
    local t
    for t in tests/gnome/*.js; do
        [[ -e $t ]] || continue
        echo "  gjs $t"
        GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m "$t"
    done
}

pack() {
    echo "→ Pack $UUID $VERSION"
    compile
    find extension -name __pycache__ -type d -prune -exec rm -rf {} +
    mkdir -p dist
    # extension.js, prefs.js, metadata.json and stylesheet.css are packed anyway;
    # everything else in extension/ needs --extra-source. GNOME 45+ compiles schemas itself.
    local extra=() f
    for f in extension/*; do
        case "$(basename "$f")" in
        extension.js | prefs.js | metadata.json | stylesheet.css | schemas) ;;
        *) extra+=("--extra-source=$(basename "$f")") ;;
        esac
    done
    local schema
    schema=$(cd extension && ls schemas/*.gschema.xml)
    gnome-extensions pack extension --force --out-dir=dist --schema="$schema" "${extra[@]}"
    # The ZIP must hold exactly the files of extension/, without gschemas.compiled
    python3 - "$ZIP" <<'PY'
import sys, zipfile
from pathlib import Path
ext = Path("extension")
want = {p.relative_to(ext).as_posix() for p in ext.rglob("*") if p.is_file()} - {"schemas/gschemas.compiled"}
have = {n for n in zipfile.ZipFile(sys.argv[1]).namelist() if not n.endswith("/")}
for label, names in (("missing in ZIP", want - have), ("unexpected in ZIP", have - want)):
    for n in sorted(names):
        print(f"  {label}: {n}", file=sys.stderr)
sys.exit(1 if want != have else 0)
PY
    echo "  $ZIP"
}

case "$MODE" in
"")
    compile
    ;;
test)
    run_tests
    ;;
pack)
    pack
    ;;
install)
    run_tests
    pack
    if [[ -L $TARGET ]]; then
        echo "→ Remove development symlink $TARGET"
        rm "$TARGET"   # only the link, never follow it into the repository
    fi
    echo "→ Install"
    gnome-extensions install --force "$ZIP"
    post_install
    echo
    echo "Installed to $TARGET"
    echo "On Wayland, log out and back in, then:"
    echo "  gnome-extensions enable $UUID"
    ;;
release)
    if [[ -e $RELEASE ]]; then
        echo "$RELEASE already exists – raise version-name in extension/metadata.json first." >&2
        exit 1
    fi
    if ! grep -q "^## \[$VERSION\]" CHANGELOG.md; then
        echo "CHANGELOG.md has no section \"## [$VERSION]\" – add it first." >&2
        exit 1
    fi
    run_tests
    pack
    mkdir -p releases
    cp "$ZIP" "$RELEASE"
    echo "→ $RELEASE"
    echo "Next: git add -A && git commit -m \"Release $VERSION\" && git tag v$VERSION"
    ;;
*)
    echo "usage: tools/build.sh [test|pack|install|release]" >&2
    exit 2
    ;;
esac
