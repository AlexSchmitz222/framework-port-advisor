// Einstellungsfenster (libadwaita)

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const LAYOUTS = [
    ['tiles', 'Kacheln'],
    ['laptop', 'Laptop-Skizze'],
    ['list', 'Kompakte Liste'],
];

export default class FrameworkPortAdvisorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(500, 440);

        const page = new Adw.PreferencesPage({title: 'Allgemein', icon_name: 'preferences-system-symbolic'});

        // --- Darstellung --------------------------------------------------
        const look = new Adw.PreferencesGroup({title: 'Darstellung'});

        const layout = new Adw.ComboRow({
            title: 'Layout',
            subtitle: 'Anordnung der Slots im Menü',
            model: Gtk.StringList.new(LAYOUTS.map(([, label]) => label)),
        });
        const syncLayout = () => {
            const i = LAYOUTS.findIndex(([id]) => id === settings.get_string('popup-layout'));
            if (i >= 0 && layout.selected !== i)
                layout.selected = i;
        };
        syncLayout();
        layout.connect('notify::selected', () =>
            settings.set_string('popup-layout', LAYOUTS[layout.selected][0]));
        settings.connect('changed::popup-layout', syncLayout);
        look.add(layout);

        look.add(this._switch(settings, 'panel-ports', 'Slots in der Leiste',
            'Kartensymbole aller vier Slots statt des Laptop-Icons in der Top-Bar'));
        page.add(look);

        // --- Hinweise -----------------------------------------------------
        const hints = new Adw.PreferencesGroup({title: 'Hinweise'});
        hints.add(this._switch(settings, 'recommendations', 'Empfehlungen',
            'Besseren Slot und Umstecken vorschlagen'));
        hints.add(this._switch(settings, 'notifications', 'Benachrichtigungen',
            'Melden, wenn beim Einstecken ein neues Problem entsteht'));
        page.add(hints);

        window.add(page);
    }

    _switch(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
