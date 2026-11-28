// Einstellungsfenster (libadwaita): Allgemein · Standby · Verlauf

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import * as store from './store.js';
import {matchModel} from './model.js';
import {loadModels, userModelDir} from './models.js';
import {readAttr} from './sysfs.js';
import {formatRate, layoutLabel, summarize} from './standby.js';

const LAYOUTS = [
    ['tiles', 'Kacheln'],
    ['laptop', 'Laptop-Skizze'],
    ['list', 'Kompakte Liste'],
];
const PANEL_STYLES = [
    ['plain', 'Schlicht'],
    ['dots', 'Statuspunkte'],
    ['pill', 'Pille'],
];
const EVENT_ICON = {
    change: 'view-refresh-symbolic',
    error: 'dialog-error-symbolic',
    warning: 'dialog-warning-symbolic',
};

function formatTime(ms) {
    return GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000)).format('%d.%m. %H:%M');
}

function hours(h) {
    return `${h.toLocaleString('de-DE', {maximumFractionDigits: 1})} h`;
}

export default class FrameworkPortAdvisorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(560, 640);
        const pages = {allgemein: this._generalPage(settings), standby: this._standbyPage(), verlauf: this._historyPage()};
        Object.values(pages).forEach(p => window.add(p));
        const start = GLib.getenv('FPA_PREFS_PAGE');   // Entwicklung: Seite für Screenshots vorwählen
        if (pages[start])
            window.set_visible_page(pages[start]);
    }

    // --- Allgemein -------------------------------------------------------

    _generalPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Allgemein', icon_name: 'preferences-system-symbolic'});
        page.add(this._deviceGroup());

        const look = new Adw.PreferencesGroup({title: 'Darstellung'});
        look.add(this._combo(settings, 'popup-layout', LAYOUTS, 'Layout', 'Anordnung der Slots im Menü'));
        look.add(this._switch(settings, 'panel-ports', 'Slots in der Leiste',
            'Kartensymbole aller vier Slots statt des Laptop-Icons in der Top-Bar'));
        const style = this._combo(settings, 'panel-style', PANEL_STYLES, 'Stil in der Leiste',
            'Wie die Slots in der Top-Bar aussehen');
        settings.bind('panel-ports', style, 'sensitive', Gio.SettingsBindFlags.GET);
        look.add(style);
        look.add(this._switch(settings, 'quick-settings', 'Kachel in den Schnelleinstellungen',
            'Zusätzlich eine Kachel „Ports“ neben WLAN und Bluetooth – hervorgehoben bei Problemen'));
        page.add(look);

        const hints = new Adw.PreferencesGroup({title: 'Hinweise'});
        hints.add(this._switch(settings, 'recommendations', 'Empfehlungen',
            'Besseren Slot vorschlagen, z. B. „→ Slot 1 · 3 · 4“'));
        const swap = this._switch(settings, 'swap-suggestion', 'Umstecken vorschlagen',
            'Optimale Belegung als Ganzes, z. B. „Tauschen: Slot 2 ↔ 1“');
        settings.bind('recommendations', swap, 'sensitive', Gio.SettingsBindFlags.GET);
        hints.add(swap);
        hints.add(this._switch(settings, 'notifications', 'Benachrichtigungen',
            'Melden, wenn beim Einstecken ein neues Problem entsteht'));
        page.add(hints);
        return page;
    }

    _deviceGroup() {
        const root = GLib.getenv('FPA_SYSFS_ROOT') || '/sys';   // Entwicklung: nachgebauter sysfs-Baum
        const product = readAttr(`${root}/class/dmi/id/product_name`) ?? 'unbekannt';
        const model = matchModel(loadModels(this.path), product);
        const group = new Adw.PreferencesGroup({title: 'Gerät'});
        if (!model) {
            group.set_description('Für dieses Modell gibt es noch kein Profil – die Extension gibt deshalb keine Ratschläge.');
            group.add(new Adw.ActionRow({title: 'Nicht unterstützt', subtitle: product, subtitle_selectable: true}));
            group.add(new Adw.ActionRow({
                title: 'Eigenes Profil',
                subtitle: `Mit tools/probe.py erstellen und unter ${userModelDir()} ablegen (siehe README).`,
                subtitle_selectable: true,
            }));
            return group;
        }
        group.add(new Adw.ActionRow({
            title: model.name,
            subtitle: `${model.origin === 'eigenes Profil' ? 'Eigenes Profil' : 'Mitgeliefertes Profil'} · ${Object.keys(model.slots).length} Slots`,
        }));
        if (model.source?.url) {
            const row = new Adw.ActionRow({
                title: 'Port-Matrix von Framework',
                subtitle: model.source.date ? `Stand ${model.source.date}` : '',
            });
            row.add_suffix(new Gtk.LinkButton({uri: model.source.url, label: 'Öffnen', valign: Gtk.Align.CENTER}));
            group.add(row);
        }
        return group;
    }

    _switch(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _combo(settings, key, options, title, subtitle) {
        const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(options.map(([, l]) => l))});
        const sync = () => {
            const i = options.findIndex(([id]) => id === settings.get_string(key));
            if (i >= 0 && row.selected !== i)
                row.selected = i;
        };
        sync();
        row.connect('notify::selected', () => settings.set_string(key, options[row.selected][0]));
        settings.connect(`changed::${key}`, sync);
        return row;
    }

    // --- Standby ---------------------------------------------------------

    _standbyPage() {
        const page = new Adw.PreferencesPage({title: 'Standby', icon_name: 'night-light-symbolic'});
        const records = store.load(store.STANDBY);
        const groups = summarize(records);

        const avg = new Adw.PreferencesGroup({
            title: 'Verbrauch je Belegung',
            description: 'Wird bei jedem Standby im Akkubetrieb automatisch gemessen (mindestens 15 Minuten).',
        });
        if (groups.length === 0)
            avg.add(new Adw.ActionRow({title: 'Noch keine Messungen', subtitle: 'Einfach den Laptop wie gewohnt in den Standby schicken.'}));
        for (const g of groups) {
            const row = new Adw.ActionRow({
                title: g.label,
                subtitle: `${g.count} ${g.count === 1 ? 'Messung' : 'Messungen'} · ${hours(g.hours)}`,
            });
            row.add_suffix(new Gtk.Label({label: formatRate(g.rate), css_classes: ['heading']}));
            avg.add(row);
        }
        page.add(avg);

        const recent = new Adw.PreferencesGroup({title: 'Letzte Messungen'});
        const clear = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Messungen löschen', css_classes: ['flat']});
        clear.connect('clicked', () => {
            store.clear(store.STANDBY);
            clear.sensitive = false;
        });
        recent.set_header_suffix(clear);
        const list = [...records].reverse().slice(0, 20);
        if (list.length === 0)
            recent.add(new Adw.ActionRow({title: '—'}));
        for (const r of list) {
            const row = new Adw.ActionRow({
                title: `${formatTime(r.start)} – ${formatTime(r.end)} · ${hours(r.hours)}`,
                subtitle: `${layoutLabel(r.layout)}${r.valid ? '' : ` · nicht gewertet: ${r.reason}`}`,
            });
            row.add_suffix(new Gtk.Label({label: r.valid ? formatRate(r.rate) : '—', css_classes: r.valid ? [] : ['dim-label']}));
            recent.add(row);
        }
        page.add(recent);
        return page;
    }

    // --- Verlauf ---------------------------------------------------------

    _historyPage() {
        const page = new Adw.PreferencesPage({title: 'Verlauf', icon_name: 'document-open-recent-symbolic'});
        const events = [...store.load(store.EVENTS)].reverse().slice(0, 100);
        const group = new Adw.PreferencesGroup({
            title: 'Ein- und Ausstecken, Probleme',
            description: 'Hilfreich, um z. B. einen hängenden Slot gegenüber dem Support zu belegen.',
        });
        const clear = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Verlauf löschen', css_classes: ['flat']});
        clear.connect('clicked', () => {
            store.clear(store.EVENTS);
            clear.sensitive = false;
        });
        group.set_header_suffix(clear);
        if (events.length === 0)
            group.add(new Adw.ActionRow({title: 'Noch keine Einträge'}));
        for (const e of events) {
            const row = new Adw.ActionRow({
                title: e.type === 'change' && e.slot ? `Slot ${e.slot}: ${e.text}` : e.text,
                subtitle: formatTime(e.time),
            });
            row.add_prefix(new Gtk.Image({icon_name: EVENT_ICON[e.type] ?? 'dialog-information-symbolic'}));
            group.add(row);
        }
        page.add(group);
        return page;
    }
}
