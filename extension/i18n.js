// SPDX-License-Identifier: GPL-2.0-or-later
//
// Translation helpers shared by the pure modules (rules.js, detect.js, standby.js).
//
// Those modules must stay free of GNOME imports so they can be tested with node.
// extension.js and prefs.js install the extension's gettext functions here on
// enable/fillPreferencesWindow and reset them on disable. Without a translator
// the English source strings are returned.

const identity = s => s;
const plural = (singular, pluralForm, n) => (n === 1 ? singular : pluralForm);

let translate = identity;
let translatePlural = plural;
let numberLocale;       // undefined = locale of the environment

/** Installs gettext functions; called without arguments it resets to English. */
export function setTranslator(gettextFunc = identity, ngettextFunc = plural, locale = undefined) {
    translate = gettextFunc;
    translatePlural = ngettextFunc;
    numberLocale = locale;
}

export function _(msgid) {
    return translate(msgid);
}

export function ngettext(singular, pluralForm, n) {
    return translatePlural(singular, pluralForm, n);
}

/** Marks a string for extraction without translating it (translated later with _()). */
export function N_(msgid) {
    return msgid;
}

/**
 * Fills %s / %d placeholders in order; %1$s, %2$d … select an argument explicitly,
 * so translations may reorder them.
 */
export function format(str, ...args) {
    let next = 0;
    return str.replace(/%(?:(\d+)\$)?[sd]/g, (_m, pos) => String(args[pos ? Number(pos) - 1 : next++]));
}

/** Number in the current locale with up to `digits` decimals, e.g. 0.5 → '0.5' (en) / '0,5' (de). */
export function number(n, digits = 0, minDigits = 0) {
    return n.toLocaleString(numberLocale, {minimumFractionDigits: minDigits, maximumFractionDigits: digits});
}

// ---------------------------------------------------------------------------
// Language override
//
// gettext follows the language of the whole GNOME Shell process, which an extension
// must not change. For an overridden language the extension therefore reads its own
// compiled catalog (.mo) and translates from that.
// ---------------------------------------------------------------------------

/**
 * Parses a GNU gettext .mo file into a Map: msgid → [translation, plural translations…].
 * Plural entries are stored under their singular msgid.
 */
export function parseMo(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    const little = magic === 0x950412de;
    if (!little && view.getUint32(0, false) !== 0x950412de)
        throw new Error('not a .mo file');
    const u32 = off => view.getUint32(off, little);
    const count = u32(8), keysAt = u32(12), valuesAt = u32(16);
    const decoder = new TextDecoder();
    const str = (table, i) => {
        const len = u32(table + i * 8), off = u32(table + i * 8 + 4);
        return decoder.decode(bytes.subarray(off, off + len));
    };
    const catalog = new Map();
    for (let i = 0; i < count; i++) {
        const key = str(keysAt, i);
        if (key !== '')     // '' is the header
            catalog.set(key.split('\0')[0], str(valuesAt, i).split('\0'));
    }
    return catalog;
}

/**
 * gettext/ngettext functions for a parsed catalog. Plural selection uses the
 * Germanic rule (n != 1), which fits the bundled languages; other rules would
 * need a Plural-Forms evaluator.
 */
export function catalogTranslator(catalog) {
    return [
        s => catalog.get(s)?.[0] || s,
        (s, p, n) => {
            const t = catalog.get(s);
            const i = n === 1 ? 0 : 1;
            return t?.[i] || (n === 1 ? s : p);
        },
    ];
}
