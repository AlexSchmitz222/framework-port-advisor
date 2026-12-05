#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Checks that this extension follows the shared conventions (see the README, "Development").

    tools/check_conventions.py                 run by tools/build.sh test; exits 1 on any problem
    tools/check_conventions.py <dir>           check another extension's repository
    tools/check_conventions.py --sync [<dir>]  copy the shared files from the template into
                                               the project, then check it

--sync only ever copies from the template into the project. It keeps what may differ per
project: the hook block of tools/build.sh, the EXPECTED line of tests/gnome/prefs_smoke.js
and the project's license (SPDX line; from the project's file, else package.json). To
improve a shared file, change it in the template first, then run --sync in every project.

Checks:
  shared    the shared files equal the template project's (framework-port-advisor):
            tools/build.sh (without its hook block), tools/i18n.py, this script,
            eslint.config.js, .gitignore, tests/gnome/prefs_smoke.js (without EXPECTED),
            extension/gnome/icons.js and extension/gnome/prefsCommon.js;
            license lines are ignored, so a GPL-3.0 fork can share them
  layout    required files and folders, no install.sh / uninstall.sh
  logo      docs/logo.svg exists, extension/icons/logo.svg is a copy, the README starts with it
  icons     every '…-symbolic' icon named in the code is bundled in extension/icons/
            (Pictogrammers), each SVG there names its license
  prefs     the preferences window uses the shared frame (gnome/prefsCommon.js)
  metadata  uuid, settings-schema, gettext-domain, url, version-name (SemVer), no "version"
  spdx      every source file names its license in the first three lines
  core      extension/core/ imports nothing from GNOME (gi://, resource://)
  changelog CHANGELOG.md has a section for the current version
  i18n      a language setting, po/<uuid>.pot and at least one translation
  git       the branch is called main

The template is found via $EXTENSION_TEMPLATE, a sibling folder framework-port-advisor, or
~/Documents/Projects/Shell Extensions/framework-port-advisor; without it "shared" is skipped.

A project may skip a check for a reason, in package.json:
    "conventions": {"skip": {"i18n": "not bilingual yet, see CLAUDE.md"}}
Skipped checks are listed on every run, so the exception stays visible.
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

SYNC = "--sync" in sys.argv[1:]
_ARGS = [a for a in sys.argv[1:] if a != "--sync"]
ROOT = Path(_ARGS[0] if _ARGS else Path(__file__).parent.parent).resolve()
EXT = ROOT / "extension"
OWNER = "AlexSchmitz222"
UUID_DOMAIN = "alexschmitz222.github.io"
TEMPLATE_NAME = "framework-port-advisor"

SHARED = ["tools/build.sh", "tools/i18n.py", "tools/check_conventions.py",
          "eslint.config.js", ".gitignore", "tests/gnome/prefs_smoke.js",
          "extension/gnome/icons.js", "extension/gnome/prefsCommon.js"]
REQUIRED = ["extension/extension.js", "extension/prefs.js", "extension/metadata.json",
            "extension/core", "extension/gnome", "extension/gnome/prefsUi.js",
            "tools/build.sh", "tools/i18n.py", "tests/gnome/prefs_smoke.js",
            "package.json", "eslint.config.js", ".gitignore",
            "CHANGELOG.md", "README.md", "LICENSE"]
FORBIDDEN = ["install.sh", "uninstall.sh", "build.sh", "build"]
SPDX_SUFFIXES = {".js", ".mjs", ".py", ".sh", ".css", ".xml"}
HOOKS = re.compile(r"# ---- project-specific hooks.*?\n# -{20,}\n", re.S)
EXPECTED = re.compile(r"^const EXPECTED = .*$", re.M)
# The license line of the file header: a comment within the first three lines
SPDX = re.compile(r"^((?:#|//|/\*|<!--)\s*SPDX-License-Identifier: )(\S+)", re.M)


def header_license(text: str) -> str | None:
    m = SPDX.search("".join(text.splitlines(True)[:3]))
    return m.group(2) if m else None


def with_license(text: str, license_: str) -> str:
    """`text` with the license of its header line replaced; the rest is left alone."""
    lines = text.splitlines(True)
    head = SPDX.sub(lambda m: m.group(1) + license_, "".join(lines[:3]), count=1)
    return head + "".join(lines[3:])
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


def normalized(path: Path, name: str) -> str:
    """Contents without the parts that may differ per project."""
    text = path.read_text()
    if name == "tools/build.sh":
        text = HOOKS.sub("", text)
    if name == "tests/gnome/prefs_smoke.js":
        text = EXPECTED.sub("", text)
    return with_license(text, "…")


def find_template() -> Path | None:
    candidates = [os.environ.get("EXTENSION_TEMPLATE"), ROOT.parent / TEMPLATE_NAME,
                  Path.home() / "Documents/Projects/Shell Extensions" / TEMPLATE_NAME]
    for c in candidates:
        if c and (Path(c) / "tools/check_conventions.py").is_file():
            return Path(c).resolve()
    return None


def project_name() -> str:
    """Repository name from the origin URL, else the folder name."""
    try:
        url = subprocess.run(["git", "-C", str(ROOT), "remote", "get-url", "origin"],
                             capture_output=True, text=True, check=True).stdout.strip()
        return re.sub(r"\.git$", "", url.rstrip("/").rsplit("/", 1)[-1])
    except (subprocess.CalledProcessError, FileNotFoundError):
        return ROOT.name


def tracked_files() -> list[Path]:
    try:
        out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-co", "--exclude-standard"],
                             capture_output=True, text=True, check=True).stdout
        return [ROOT / f for f in out.splitlines()]
    except (subprocess.CalledProcessError, FileNotFoundError):
        return [p for p in ROOT.rglob("*") if p.is_file() and "node_modules" not in p.parts]


# ---- checks: each returns a list of problems ------------------------------------------------

def check_shared() -> list[str]:
    template = find_template()
    if template is None:
        print("  note: template project not found, shared files not compared")
        return []
    if template == ROOT:
        return []
    problems = []
    for name in SHARED:
        mine, theirs = ROOT / name, template / name
        if not mine.is_file():
            problems.append(f"{name} is missing (copy it from {template})")
        elif normalized(mine, name) != normalized(theirs, name):
            problems.append(f"{name} differs from {template / name}: copy it over; if this one is "
                            "the improvement, put it into the template and update every project")
    return problems


def check_layout() -> list[str]:
    problems = [f"{p} is missing" for p in REQUIRED if not (ROOT / p).exists()]
    problems += [f"{p} should not exist (use tools/build.sh, packages go to dist/)"
                 for p in FORBIDDEN if (ROOT / p).exists()]
    scripts = json.loads((ROOT / "package.json").read_text()).get("scripts", {}) \
        if (ROOT / "package.json").is_file() else {}
    if scripts.get("test") != "node --test tests/":
        problems.append('package.json: scripts.test should be "node --test tests/"')
    if scripts.get("lint") != "eslint .":
        problems.append('package.json: scripts.lint should be "eslint ."')
    return problems


LOGO_LINE = '<img src="docs/logo.svg" alt="" width="96" align="right">'


def check_logo() -> list[str]:
    problems = []
    logo = ROOT / "docs" / "logo.svg"
    if not logo.is_file():
        problems.append("docs/logo.svg is missing (Pictogrammers icon on a rounded tile)")
    elif "<svg" not in logo.read_text():
        problems.append("docs/logo.svg is not an SVG")
    else:
        copy = EXT / "icons" / "logo.svg"
        if not copy.is_file() or copy.read_bytes() != logo.read_bytes():
            problems.append("extension/icons/logo.svg should be a copy of docs/logo.svg (preferences header)")
    readme = ROOT / "README.md"
    if readme.is_file() and readme.read_text().split("\n", 1)[0] != LOGO_LINE:
        problems.append(f"README.md should start with {LOGO_LINE}")
    return problems


SYMBOLIC = re.compile(r"['\"`]([a-z0-9][a-z0-9-]*-symbolic)['\"`]")


def check_icons() -> list[str]:
    problems = []
    icons = EXT / "icons"
    bundled = {p.stem for p in icons.glob("*.svg")} if icons.is_dir() else set()
    named = set()
    for js in EXT.rglob("*.js"):
        named.update(SYMBOLIC.findall(js.read_text()))
    for name in sorted(named):
        if name not in bundled and not any(b.endswith(f"-{name}") for b in bundled):
            problems.append(f"icon {name} is not bundled in extension/icons/ (Pictogrammers)")
    for svg in sorted(icons.glob("*.svg")) if icons.is_dir() else []:
        if "SPDX-License-Identifier" not in svg.read_text():
            problems.append(f"{svg.relative_to(ROOT)} has no SPDX-License-Identifier")
    return problems


PREFS_CALLS = ["preparePreferences(", "addPage(", "addLanguageGroup("]


def check_prefs() -> list[str]:
    prefs = EXT / "gnome" / "prefsUi.js"
    if not prefs.is_file():
        return []
    text = prefs.read_text()
    problems = [f"gnome/prefsUi.js does not call {c[:-1]} (gnome/prefsCommon.js)"
                for c in PREFS_CALLS if c not in text]
    if "new Adw.PreferencesPage(" in text:
        problems.append("gnome/prefsUi.js creates pages itself; use addPage() for the shared header")
    return problems


def check_metadata(meta: dict, name: str) -> list[str]:
    uuid = f"{name}@{UUID_DOMAIN}"
    want = {
        "uuid": uuid,
        "settings-schema": f"org.gnome.shell.extensions.{name}",
        "gettext-domain": uuid,
        "url": f"https://github.com/{OWNER}/{name}",
    }
    problems = [f"metadata.json: {k} is {meta.get(k)!r}, expected {v!r}"
                for k, v in want.items() if meta.get(k) != v]
    if not SEMVER.match(str(meta.get("version-name", ""))):
        problems.append(f"metadata.json: version-name {meta.get('version-name')!r} is not SemVer (x.y.z)")
    if "version" in meta:
        problems.append('metadata.json: remove the integer "version" (only extensions.gnome.org sets it)')
    if not meta.get("shell-version"):
        problems.append("metadata.json: shell-version is missing")
    schema = EXT / "schemas" / f"org.gnome.shell.extensions.{name}.gschema.xml"
    if not schema.is_file():
        problems.append(f"{schema.relative_to(ROOT)} is missing")
    return problems


def check_spdx() -> list[str]:
    problems = []
    for f in tracked_files():
        rel = f.relative_to(ROOT)
        if f.suffix not in SPDX_SUFFIXES or rel.parts[0] in ("releases", "node_modules", "dist"):
            continue
        if f.is_file() and "SPDX-License-Identifier" not in "".join(f.read_text().splitlines(True)[:3]):
            problems.append(f"{rel}: no SPDX-License-Identifier in the first three lines")
    return problems


def check_core() -> list[str]:
    problems = []
    for f in sorted((EXT / "core").rglob("*.js")):
        for n, line in enumerate(f.read_text().splitlines(), 1):
            if re.search(r"""(from|import\()\s*['"](gi|resource)://""", line):
                problems.append(f"{f.relative_to(ROOT)}:{n}: core imports from GNOME ({line.strip()})")
    return problems


def check_changelog(meta: dict) -> list[str]:
    path = ROOT / "CHANGELOG.md"
    version = meta.get("version-name")
    if not path.is_file() or not version:
        return []
    if not re.search(rf"^## \[{re.escape(version)}\]", path.read_text(), re.M):
        return [f"CHANGELOG.md has no section \"## [{version}]\""]
    return []


def check_i18n(meta: dict) -> list[str]:
    problems = []
    schemas = list((EXT / "schemas").glob("*.gschema.xml"))
    if not any('name="language"' in s.read_text() for s in schemas):
        problems.append('no "language" key in the settings schema (language must be selectable)')
    uuid = meta.get("uuid", "")
    if not (ROOT / "po" / f"{uuid}.pot").is_file():
        problems.append(f"po/{uuid}.pot is missing (tools/i18n.py extract)")
    if not list((ROOT / "po").glob("*.po")):
        problems.append("no translation in po/")
    return problems


def check_git() -> list[str]:
    try:
        branch = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--abbrev-ref", "HEAD"],
                                capture_output=True, text=True, check=True).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        return []
    # On another branch (e.g. a feature branch) only check that main exists
    has_main = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--verify", "-q", "main"],
                              capture_output=True).returncode == 0
    return [] if branch == "main" or has_main else [f"branch is {branch!r}, the default branch is main"]


def sync() -> int:
    """Copies the shared files from the template, keeping the per-project parts."""
    template = find_template()
    if template is None:
        print("template project not found – set $EXTENSION_TEMPLATE", file=sys.stderr)
        return 1
    if template == ROOT:
        print("this is the template; nothing to sync")
        return 0
    package = ROOT / "package.json"
    default_license = json.loads(package.read_text()).get("license") if package.is_file() else None
    for name in SHARED:
        source, target = template / name, ROOT / name
        text = source.read_text()
        old = target.read_text() if target.is_file() else None
        kept_expected = False
        if old is not None:
            if name == "tools/build.sh" and (hook := HOOKS.search(old)):
                text = HOOKS.sub(lambda _: hook.group(0), text, count=1)
            if name == "tests/gnome/prefs_smoke.js" and (line := EXPECTED.search(old)):
                text = EXPECTED.sub(lambda _: line.group(0), text, count=1)
                kept_expected = True
        license_ = (header_license(old) if old else None) or default_license
        if license_:
            text = with_license(text, license_)
        if text == old:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        target.chmod(source.stat().st_mode & 0o777)
        print(f"  updated {name}" if old is not None else f"  added {name}")
        if name == "tests/gnome/prefs_smoke.js" and not kept_expected:
            print("    set its EXPECTED line to this project's page and group titles")
    return 0


def main() -> int:
    if SYNC and sync() != 0:
        return 1
    meta = json.loads((EXT / "metadata.json").read_text()) if (EXT / "metadata.json").is_file() else {}
    package = json.loads((ROOT / "package.json").read_text()) if (ROOT / "package.json").is_file() else {}
    skip = package.get("conventions", {}).get("skip", {})
    name = project_name()
    checks = {
        "shared": check_shared,
        "layout": check_layout,
        "logo": check_logo,
        "icons": check_icons,
        "prefs": check_prefs,
        "metadata": lambda: check_metadata(meta, name),
        "spdx": check_spdx,
        "core": check_core,
        "changelog": lambda: check_changelog(meta),
        "i18n": lambda: check_i18n(meta),
        "git": check_git,
    }
    for unknown in sorted(set(skip) - set(checks)):
        print(f"  note: package.json skips unknown check {unknown!r}")
    problems = []
    for check, run in checks.items():
        if check in skip:
            print(f"  skipped {check}: {skip[check]}")
            continue
        problems += [f"[{check}] {p}" for p in run()]
    for p in problems:
        print(f"  ✗ {p}", file=sys.stderr)
    if problems:
        print(f"{len(problems)} convention problem(s)", file=sys.stderr)
        return 1
    print("  conventions OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
