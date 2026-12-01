// SPDX-License-Identifier: GPL-2.0-or-later
//
// Language selection (GJS): system language via GNOME's gettext, or an override that
// reads the extension's own compiled catalog (see core/i18n.js for why).

import GLib from 'gi://GLib';

import {catalogTranslator, parseMo, setTranslator} from '../core/i18n.js';
import {fs} from './platform.js';

/** Source language of all strings. */
export const SOURCE_LANGUAGE = 'en';

/** Native language names for the selection; unknown codes are shown as code. */
export const LANGUAGE_NAMES = {en: 'English', de: 'Deutsch'};

function catalogPath(ext, lang) {
    return GLib.build_filenamev([ext.path, 'locale', lang, 'LC_MESSAGES', `${ext.metadata['gettext-domain']}.mo`]);
}

/** Languages that can be selected: the source language plus every compiled translation. */
export function availableLanguages(ext) {
    const translated = fs.list(GLib.build_filenamev([ext.path, 'locale']))
        .filter(lang => lang !== SOURCE_LANGUAGE && GLib.file_test(catalogPath(ext, lang), GLib.FileTest.EXISTS))
        .sort();
    return [SOURCE_LANGUAGE, ...translated];
}

/** Installs the translator for `lang` ('' = system language). */
export function applyLanguage(ext, lang) {
    if (!lang) {
        setTranslator(ext.gettext.bind(ext), ext.ngettext.bind(ext));
        return;
    }
    if (lang === SOURCE_LANGUAGE) {
        setTranslator(undefined, undefined, lang);
        return;
    }
    try {
        const [, bytes] = GLib.file_get_contents(catalogPath(ext, lang));
        const [gettext, ngettext] = catalogTranslator(parseMo(bytes));
        setTranslator(gettext, ngettext, lang);
    } catch (e) {
        console.warn(`[framework-port-advisor] translation "${lang}" unavailable, using the system language: ${e}`);
        setTranslator(ext.gettext.bind(ext), ext.ngettext.bind(ext));
    }
}
