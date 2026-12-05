// SPDX-License-Identifier: GPL-2.0-or-later
//
// The frame of the preferences window – the same file in all of the author's extensions:
// icons from the extension's icons/ folder, the window size, the header at the top of every
// page (logo, name and version) and the language group, the last group of the first page
// ("General"). The extension's own groups go in between.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {_} from '../core/i18n.js';
import {iconName, setIconsDir} from './icons.js';
import {LANGUAGE_NAMES, availableLanguages} from './language.js';

export const WINDOW_WIDTH = 640;
export const WINDOW_HEIGHT = 760;

/** First call in buildPreferences: bundled icons for GTK, window size. */
export function preparePreferences(window, ext, prefix) {
    const dir = Gio.File.new_for_path(ext.path).get_child('icons');
    setIconsDir(dir, prefix);
    const display = Gdk.Display.get_default();
    if (display)
        Gtk.IconTheme.get_for_display(display).add_search_path(dir.get_path());
    window.set_default_size(WINDOW_WIDTH, WINDOW_HEIGHT);
}

/** Header: the logo on the left, name and version next to it. */
function headerGroup(ext) {
    const box = new Gtk.Box({spacing: 16, halign: Gtk.Align.START});
    const logo = Gio.File.new_for_path(ext.path).get_child('icons').get_child('logo.svg');
    box.append(new Gtk.Image({gicon: new Gio.FileIcon({file: logo}), pixel_size: 56}));
    const text = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.CENTER, spacing: 2});
    text.append(new Gtk.Label({label: ext.metadata.name, xalign: 0, css_classes: ['title-2']}));
    text.append(new Gtk.Label({
        label: _('Version %s').replace('%s', () => ext.metadata['version-name'] ?? '?'),
        xalign: 0, css_classes: ['dim-label'],
    }));
    box.append(text);
    const group = new Adw.PreferencesGroup();
    group.add(box);
    return group;
}

/**
 * Adds a page that starts with the header. The first page is "General"
 * (icon preferences-system-symbolic); icon: a GNOME icon name, drawn from icons/.
 */
export function addPage(window, ext, title, icon) {
    const page = new Adw.PreferencesPage({title, icon_name: iconName(icon)});
    page.add(headerGroup(ext));
    window.add(page);
    return page;
}

/**
 * The language group, last group of the first page: system language or a bundled one.
 * description: optional note about the extension's languages.
 */
export function addLanguageGroup(page, settings, ext, description = '') {
    const choices = [
        {value: '', label: _('System language')},
        ...availableLanguages(ext).map(code => ({value: code, label: LANGUAGE_NAMES[code] ?? code})),
    ];
    const row = new Adw.ComboRow({
        title: _('Language'),
        subtitle: _('Applies to the extension immediately and to this window when it is reopened'),
        model: Gtk.StringList.new(choices.map(c => c.label)),
    });
    const sync = () => {
        const index = choices.findIndex(c => c.value === settings.get_string('language'));
        if (row.selected !== Math.max(index, 0))
            row.selected = Math.max(index, 0);
    };
    sync();
    row.connect('notify::selected', () => {
        const value = choices[row.selected]?.value ?? '';
        if (value !== settings.get_string('language'))
            settings.set_string('language', value);
    });
    settings.connect('changed::language', sync);
    const group = new Adw.PreferencesGroup({title: _('Language'), description});
    group.add(row);
    page.add(group);
    return group;
}
