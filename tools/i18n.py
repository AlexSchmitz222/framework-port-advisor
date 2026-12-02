#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Translation workflow for the extension (gettext).

    ./tools/i18n.py extract    # extension/*.js → po/<domain>.pot
    ./tools/i18n.py update     # merge the template into po/*.po
    ./tools/i18n.py compile    # po/*.po → extension/locale/<lang>/LC_MESSAGES/<domain>.mo
    ./tools/i18n.py check      # fail if a .po file misses translations (used by the tests)

Uses xgettext/msgmerge/msgfmt when installed (package "gettext"); otherwise a small
built-in implementation that covers what this project uses: _('…'), N_('…') and
ngettext('…', '…', n) with single-quoted strings (also joined with +), plus "// Translators:" comments.
Standard library only.
"""

from __future__ import annotations

import ast
import json
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
PO_DIR = ROOT / "po"
DOMAIN = json.loads((EXT / "metadata.json").read_text())["gettext-domain"]
POT = PO_DIR / f"{DOMAIN}.pot"

# A single-quoted string, or several joined with + (split over lines, like xgettext allows)
STRING = r"('(?:[^'\\]|\\.)*'(?:\s*\+\s*'(?:[^'\\]|\\.)*')*)"
CALL = re.compile(rf"\b(?:(N_|_)\(\s*{STRING}\s*\)|ngettext\(\s*{STRING}\s*,\s*{STRING})", re.S)
PART = re.compile(r"'((?:[^'\\]|\\.)*)'")


def unescape(s: str) -> str:
    """Value of a matched STRING: the parts' contents joined."""
    return "".join(ast.literal_eval(f"'{part}'") for part in PART.findall(s))


def po_quote(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n") + '"'


# --------------------------------------------------------------------------
# Extract
# --------------------------------------------------------------------------

def extract() -> list[dict]:
    entries: dict[tuple, dict] = {}
    for path in sorted(EXT.rglob("*.js")):
        text = path.read_text()
        for m in CALL.finditer(text):
            line = text.count("\n", 0, m.start()) + 1
            if m.group(2) is not None:
                key = (unescape(m.group(2)), None)
            else:
                key = (unescape(m.group(3)), unescape(m.group(4)))
            # "// Translators:" comment directly above the call
            prev = text.rfind("\n", 0, m.start())
            before = text[:prev].splitlines()[-1].strip() if prev > 0 else ""
            comment = before[3:].strip() if before.startswith("// Translators:") else None
            e = entries.setdefault(key, {"msgid": key[0], "plural": key[1], "refs": [], "comment": comment})
            e["refs"].append(f"{path.relative_to(ROOT)}:{line}")
            if comment and not e["comment"]:
                e["comment"] = comment
    return list(entries.values())


def write_pot(entries: list[dict]) -> None:
    PO_DIR.mkdir(exist_ok=True)
    out = [
        f"# Translation template for {DOMAIN}.",
        f"# This file is distributed under the same license as the {DOMAIN.split('@')[0]} package.",
        'msgid ""', 'msgstr ""',
        '"Content-Type: text/plain; charset=UTF-8\\n"',
        '"Content-Transfer-Encoding: 8bit\\n"', "",
    ]
    for e in entries:
        if e["comment"]:
            out.append(f"#. {e['comment']}")
        out.append("#: " + " ".join(e["refs"]))
        if "%" in e["msgid"]:
            out.append("#, c-format")
        out.append(f"msgid {po_quote(e['msgid'])}")
        if e["plural"] is not None:
            out += [f"msgid_plural {po_quote(e['plural'])}", 'msgstr[0] ""', 'msgstr[1] ""']
        else:
            out.append('msgstr ""')
        out.append("")
    POT.write_text("\n".join(out))


# --------------------------------------------------------------------------
# PO parsing / writing
# --------------------------------------------------------------------------

def parse_po(path: Path) -> tuple[dict, list[dict]]:
    """Returns (header fields, entries). Entries: {msgid, plural, msgstr: [..], fuzzy}."""
    entries, cur, field = [], None, None

    def finish():
        if cur is not None and "msgid" in cur:
            entries.append(cur)

    for raw in path.read_text().splitlines() + [""]:
        line = raw.strip()
        if not line:
            finish()
            cur, field = None, None
            continue
        if cur is None:
            cur = {"msgid": None, "plural": None, "msgstr": {}, "fuzzy": False, "comments": []}
        if line.startswith("#"):
            if line.startswith("#,") and "fuzzy" in line:
                cur["fuzzy"] = True
            if line.startswith("#~"):
                cur["obsolete"] = True
            cur["comments"].append(raw)
            continue
        m = re.match(r'(msgid_plural|msgid|msgstr(?:\[(\d+)\])?)\s+(".*")$', line)
        if m:
            kind, idx, value = m.group(1), m.group(2), ast.literal_eval(m.group(3))
            if kind == "msgid":
                field = ("msgid",)
                cur["msgid"] = value
            elif kind == "msgid_plural":
                field = ("plural",)
                cur["plural"] = value
            else:
                field = ("msgstr", int(idx or 0))
                cur["msgstr"][int(idx or 0)] = value
        elif line.startswith('"') and field:
            value = ast.literal_eval(line)
            if field[0] == "msgstr":
                cur["msgstr"][field[1]] += value
            else:
                cur[field[0]] += value
    entries = [e for e in entries if not e.get("obsolete")]
    header = {}
    for e in entries:
        if e["msgid"] == "":
            for hl in e["msgstr"].get(0, "").splitlines():
                if ":" in hl:
                    k, v = hl.split(":", 1)
                    header[k.strip()] = v.strip()
    return header, [e for e in entries if e["msgid"] != ""]


def write_po(path: Path, header_text: str, entries: list[dict], template: list[dict]) -> None:
    by_key = {(e["msgid"], e["plural"]): e for e in entries}
    out = [header_text.rstrip(), ""]
    for t in template:
        old = by_key.get((t["msgid"], t["plural"]))
        if t["comment"]:
            out.append(f"#. {t['comment']}")
        out.append("#: " + " ".join(t["refs"]))
        flags = (["c-format"] if "%" in t["msgid"] else []) + (["fuzzy"] if old and old["fuzzy"] else [])
        if flags:
            out.append("#, " + ", ".join(flags))
        out.append(f"msgid {po_quote(t['msgid'])}")
        if t["plural"] is not None:
            out.append(f"msgid_plural {po_quote(t['plural'])}")
            for i in range(2):
                out.append(f"msgstr[{i}] {po_quote(old['msgstr'].get(i, '') if old else '')}")
        else:
            out.append(f"msgstr {po_quote(old['msgstr'].get(0, '') if old else '')}")
        out.append("")
    path.write_text("\n".join(out))


def po_header_text(path: Path) -> str:
    """Everything up to and including the header entry."""
    lines, out, in_header = path.read_text().splitlines(), [], False
    for line in lines:
        out.append(line)
        if line.startswith('msgid ""'):
            in_header = True
        elif in_header and not line.strip():
            break
    return "\n".join(out)


# --------------------------------------------------------------------------
# MO writing (GNU gettext binary format)
# --------------------------------------------------------------------------

def write_mo(path: Path, header: str, entries: list[dict]) -> None:
    pairs = [(b"", header.encode())]
    for e in entries:
        if e["fuzzy"] or not all(e["msgstr"].get(i) for i in range(2 if e["plural"] is not None else 1)):
            continue    # untranslated or fuzzy: fall back to English
        if e["plural"] is not None:
            key = (e["msgid"] + "\0" + e["plural"]).encode()
            val = "\0".join(e["msgstr"][i] for i in sorted(e["msgstr"])).encode()
        else:
            key, val = e["msgid"].encode(), e["msgstr"][0].encode()
        pairs.append((key, val))
    pairs.sort()
    n = len(pairs)
    keys_off, vals_off = 7 * 4, 7 * 4 + n * 8
    data_off = vals_off + n * 8
    keys_tab, vals_tab, blob = [], [], b""
    for k, _v in pairs:
        keys_tab.append((len(k), data_off + len(blob)))
        blob += k + b"\0"
    for _k, v in pairs:
        vals_tab.append((len(v), data_off + len(blob)))
        blob += v + b"\0"
    out = struct.pack("<7I", 0x950412DE, 0, n, keys_off, vals_off, 0, 0)
    out += b"".join(struct.pack("<2I", *t) for t in keys_tab)
    out += b"".join(struct.pack("<2I", *t) for t in vals_tab)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(out + blob)


# --------------------------------------------------------------------------
# Commands
# --------------------------------------------------------------------------

def cmd_extract() -> int:
    entries = extract()
    write_pot(entries)
    print(f"{POT.relative_to(ROOT)}: {len(entries)} strings")
    return 0


def cmd_update() -> int:
    cmd_extract()
    template = extract()
    for po in sorted(PO_DIR.glob("*.po")):
        if shutil.which("msgmerge"):
            subprocess.run(["msgmerge", "--quiet", "--update", "--backup=none", str(po), str(POT)], check=True)
        else:
            _header, entries = parse_po(po)
            write_po(po, po_header_text(po), entries, template)
        print(f"updated {po.relative_to(ROOT)}")
    return 0


def cmd_compile() -> int:
    for po in sorted(PO_DIR.glob("*.po")):
        mo = EXT / "locale" / po.stem / "LC_MESSAGES" / f"{DOMAIN}.mo"
        mo.parent.mkdir(parents=True, exist_ok=True)
        if shutil.which("msgfmt"):
            subprocess.run(["msgfmt", "--check", "-o", str(mo), str(po)], check=True)
        else:
            text = po.read_text()
            header_entry = re.search(r'msgid ""\nmsgstr ""\n((?:".*"\n)*)', text)
            header = "".join(ast.literal_eval(l) for l in header_entry.group(1).splitlines()) if header_entry else ""
            write_mo(mo, header, parse_po(po)[1])
        print(f"{mo.relative_to(ROOT)}")
    return 0


def cmd_check() -> int:
    template = {(e["msgid"], e["plural"]) for e in extract()}
    ok = True
    for po in sorted(PO_DIR.glob("*.po")):
        _h, entries = parse_po(po)
        have = {(e["msgid"], e["plural"]): e for e in entries}
        missing = [k for k in template if k not in have or not all(have[k]["msgstr"].values()) or have[k]["fuzzy"]]
        for k in sorted(missing, key=str):
            print(f"{po.name}: missing/fuzzy: {k[0]!r}")
        ok &= not missing
    return 0 if ok else 1


def main() -> int:
    commands = {"extract": cmd_extract, "update": cmd_update, "compile": cmd_compile, "check": cmd_check}
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        print(__doc__)
        return 2
    return commands[sys.argv[1]]()


if __name__ == "__main__":
    sys.exit(main())
