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
