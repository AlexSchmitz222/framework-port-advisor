// SPDX-License-Identifier: GPL-2.0-or-later
//
// Builds the preferences window without showing it and checks its pages.
// Run via tools/build.sh test, or:
//   GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/gnome/prefs_smoke.js
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {buildPreferences} from '../../extension/gnome/prefsUi.js';

const path = GLib.build_filenamev([GLib.get_current_dir(), 'extension']);
const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([path, 'metadata.json']));
const metadata = JSON.parse(new TextDecoder().decode(bytes));
// Stand-in for ExtensionPreferences: no translator, so the English source strings show
const ext = {path, metadata, gettext: s => s, ngettext: (s, p, n) => n === 1 ? s : p};

Adw.init();
const settings = new Gio.Settings({schema_id: metadata['settings-schema']});

function pageTitles(window) {
    const pages = [];
    const walk = w => {
        for (let c = w.get_first_child(); c; c = c.get_next_sibling()) {
            if (c instanceof Adw.PreferencesPage)
                pages.push(c);
            else
                walk(c);
        }
    };
    walk(window);
    // libadwaita adds an untitled search page internally
    return pages.map(p => p.title).filter(Boolean).join(',');
}

function build(language) {
    settings.set_string('language', language);
    const window = new Adw.PreferencesWindow();
    buildPreferences(window, settings, ext);
    return pageTitles(window);
}

const english = build('');
if (english !== 'General,Standby,History')
    throw new Error(`unexpected pages: ${english}`);
// German needs the compiled catalog in extension/locale/ (tools/build.sh compiles it)
const german = build('de');
if (german === english)
    throw new Error('German catalog not applied');
print(`OK: ${english} / ${german}`);
