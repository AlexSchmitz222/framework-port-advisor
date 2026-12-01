// SPDX-License-Identifier: GPL-2.0-or-later
// Test helper: installs the German translation from po/de.po, so the tests check the
// texts users actually see – and that every string has a translation.
import {readFileSync} from 'node:fs';
import {setTranslator} from '../extension/core/i18n.js';

function unquote(s) {
    return JSON.parse(s);
}

export function loadPo(path) {
    const map = new Map();
    let msgid = null, plural = null, strs = [], field = null;
    const flush = () => {
        if (msgid)
            map.set(plural === null ? msgid : `${msgid}\u0000${plural}`, strs);
        msgid = plural = null;
        strs = [];
    };
    for (const line of readFileSync(path, 'utf8').split('\n')) {
        let m;
        if ((m = line.match(/^msgid (".*")$/))) {
            flush();
            msgid = unquote(m[1]);
            field = 'id';
        } else if ((m = line.match(/^msgid_plural (".*")$/))) {
            plural = unquote(m[1]);
            field = 'plural';
        } else if ((m = line.match(/^msgstr(?:\[(\d)\])? (".*")$/))) {
            field = Number(m[1] ?? 0);
            strs[field] = unquote(m[2]);
        } else if ((m = line.match(/^(".*")$/)) && field !== null) {
            if (field === 'id')
                msgid += unquote(m[1]);
            else if (field === 'plural')
                plural += unquote(m[1]);
            else
                strs[field] += unquote(m[1]);
        }
    }
    flush();
    return map;
}

const de = loadPo(new URL('../po/de.po', import.meta.url));

export function useGerman() {
    setTranslator(
        s => de.get(s)?.[0] || s,
        (s, p, n) => de.get(`${s}\u0000${p}`)?.[n === 1 ? 0 : 1] || (n === 1 ? s : p),
        'de-DE');
}
