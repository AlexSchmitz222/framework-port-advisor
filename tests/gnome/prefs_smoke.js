// SPDX-License-Identifier: GPL-2.0-or-later
//
// Builds the preferences window without showing it, in English and (if the extension has a
// language setting) in German, and checks the titles of its pages and groups. Run via tools/build.sh test, or:
//   GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/gnome/prefs_smoke.js
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {buildPreferences} from '../../extension/gnome/prefsUi.js';

// The only project-specific line: titles of pages and groups, in English
const EXPECTED = 'General|Device|Appearance|Hints|Language|Standby|Drain per arrangement|Latest measurements|History|Plugging and problems';

const path = GLib.build_filenamev([GLib.get_current_dir(), 'extension']);
const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([path, 'metadata.json']));
const metadata = JSON.parse(new TextDecoder().decode(bytes));
// Stand-in for ExtensionPreferences: no translator, so the English source strings show
const ext = {path, metadata, gettext: s => s, ngettext: (s, p, n) => n === 1 ? s : p};

Adw.init();
const settings = new Gio.Settings({schema_id: metadata['settings-schema']});
const hasLanguage = settings.settings_schema.has_key('language');

function titles(language) {
    if (hasLanguage)
        settings.set_string('language', language);
    const window = new Adw.PreferencesWindow();
    buildPreferences(window, settings, ext);
    const found = [];
    const walk = w => {
        for (let c = w.get_first_child(); c; c = c.get_next_sibling()) {
            // libadwaita adds an untitled search page internally
            if ((c instanceof Adw.PreferencesPage || c instanceof Adw.PreferencesGroup) && c.title)
                found.push(c.title.replace(/&amp;/g, '&')); // some titles are markup-escaped
            walk(c);
        }
    };
    walk(window);
    return found.join('|');
}

const english = titles('');
if (english !== EXPECTED)
    throw new Error(`unexpected titles: ${english}`);
if (hasLanguage) {
    // German needs the compiled catalog in extension/locale/ (tools/build.sh compiles it)
    const german = titles('de');
    if (german === english)
        throw new Error('German catalog not applied');
    print(`OK: ${english}\n    ${german}`);
} else {
    print(`OK: ${english} (no language setting)`);
}
