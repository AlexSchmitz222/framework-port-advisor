// SPDX-License-Identifier: GPL-2.0-or-later
//
// Preferences window content (libadwaita): General · Standby · History.
// Kept apart from prefs.js so tests can build it without GNOME Shell's resources.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {N_, _, format, ngettext} from '../core/i18n.js';
import {STORE} from '../core/advisor.js';
import {kindName} from '../core/detect.js';
import {ORIGIN_USER, matchModel} from '../core/model.js';
import {formatHours, formatRate, layoutLabel, reasonText, summarize} from '../core/standby.js';
import {LANGUAGE_NAMES, applyLanguage, availableLanguages} from './language.js';
import {loadModels, userModelDir} from './models.js';
import {fs, store} from './platform.js';

const LAYOUTS = [
    ['tiles', N_('Tiles')],
    ['laptop', N_('Laptop sketch')],
    ['list', N_('Compact list')],
];
const PANEL_STYLES = [
    ['plain', N_('Plain')],
    ['dots', N_('Status dots')],
    ['pill', N_('Pill')],
];
const EVENT_ICON = {
    change: 'view-refresh-symbolic',
    error: 'dialog-error-symbolic',
    warning: 'dialog-warning-symbolic',
};

function formatTime(ms) {
    // Translators: date/time format for history and standby entries, see GLib.DateTime.format()
    return GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000)).format(_('%b %d, %H:%M'));
}

/** Text of a history entry; older entries stored a ready-made text. */
function eventText(e) {
    if (e.type !== 'change')
        return e.text;
    if (e.text)
        return format(_('Slot %d: %s'), e.slot, e.text);
    if (e.to === 'empty')
        return format(_('Slot %d: %s removed'), e.slot, kindName(e.from));
    if (e.from === 'empty')
        return format(_('Slot %d: %s plugged in'), e.slot, kindName(e.to));
    return format(_('Slot %d: %s → %s'), e.slot, kindName(e.from), kindName(e.to));
}

class PrefsBuilder {
    /**
     * @param {object} ext  the ExtensionPreferences, or a stand-in with path, metadata,
     *                      gettext and ngettext (tests)
     */
    constructor(ext) {
        this._ext = ext;
    }

    fill(window, settings) {
        applyLanguage(this._ext, settings.get_string('language'));
        window.set_default_size(560, 640);
        const pages = {general: this._generalPage(settings), standby: this._standbyPage(), history: this._historyPage()};
        Object.values(pages).forEach(p => window.add(p));
        // Development hook: preselect a page for screenshots (tools/preview.sh).
        const start = GLib.getenv('FPA_PREFS_PAGE');
        if (pages[start])
            window.set_visible_page(pages[start]);
    }

    // --- General ---------------------------------------------------------

    _generalPage(settings) {
        const page = new Adw.PreferencesPage({title: _('General'), icon_name: 'preferences-system-symbolic'});
        page.add(this._deviceGroup());

        const look = new Adw.PreferencesGroup({title: _('Appearance')});
        const languages = [['', N_('System language')],
            ...availableLanguages(this._ext).map(code => [code, LANGUAGE_NAMES[code] ?? code])];
        look.add(this._combo(settings, 'language', languages, _('Language'),
            _('Applies to the menu immediately and to this window when reopened')));
        look.add(this._combo(settings, 'popup-layout', LAYOUTS, _('Layout'), _('Arrangement of the slots in the menu')));
        look.add(this._switch(settings, 'panel-ports', _('Slots in the top bar'),
            _('Card icons of all slots instead of the laptop icon')));
        const style = this._combo(settings, 'panel-style', PANEL_STYLES, _('Top bar style'),
            _('How the slots look in the top bar'));
        settings.bind('panel-ports', style, 'sensitive', Gio.SettingsBindFlags.GET);
        look.add(style);
        look.add(this._switch(settings, 'quick-settings', _('Quick Settings tile'),
            _('Additional "Ports" tile next to Wi-Fi and Bluetooth, highlighted when there is a problem')));
        page.add(look);

        const hints = new Adw.PreferencesGroup({title: _('Hints')});
        hints.add(this._switch(settings, 'recommendations', _('Recommendations'),
            _('Suggest a better slot, e.g. "→ Slot 1 · 3 · 4"')));
        const swap = this._switch(settings, 'swap-suggestion', _('Suggest rearranging'),
            _('Best arrangement as a whole, e.g. "Swap: slot 2 ↔ 1"'));
        settings.bind('recommendations', swap, 'sensitive', Gio.SettingsBindFlags.GET);
        hints.add(swap);
        hints.add(this._switch(settings, 'check-port-stuck', _('Report stuck ports'),
            _('Warn when a slot offers less current without reason – usually fixed by disconnecting the battery in the BIOS. Always kept in the history.')));
        hints.add(this._switch(settings, 'notifications', _('Notifications'),
            _('Notify when plugging in causes a new problem')));
        page.add(hints);
        return page;
    }

    _deviceGroup() {
        // Development hook: fake sysfs tree (tools/preview.sh).
        const root = GLib.getenv('FPA_SYSFS_ROOT') || '/sys';
        const product = fs.read(`${root}/class/dmi/id/product_name`) ?? _('unknown');
        const model = matchModel(loadModels(this._ext.path), product);
        const group = new Adw.PreferencesGroup({title: _('Device')});
        if (!model) {
            group.set_description(_('There is no profile for this model yet, so the extension gives no advice.'));
            group.add(new Adw.ActionRow({title: _('Not supported'), subtitle: product, subtitle_selectable: true}));
            group.add(new Adw.ActionRow({
                title: _('Own profile'),
                subtitle: format(_('Create it with tools/probe.py and place it in %s (see the README).'), userModelDir()),
                subtitle_selectable: true,
            }));
            return group;
        }
        const slots = Object.keys(model.slots).length;
        group.add(new Adw.ActionRow({
            title: model.name,
            subtitle: `${model.origin === ORIGIN_USER ? _('Own profile') : _('Bundled profile')} · ${
                format(ngettext('%d slot', '%d slots', slots), slots)}`,
        }));
        if (model.source?.url) {
            const row = new Adw.ActionRow({
                title: _('Framework\'s port matrix'),
                subtitle: model.source.date ? format(_('As of %s'), model.source.date) : '',
            });
            row.add_suffix(new Gtk.LinkButton({uri: model.source.url, label: _('Open'), valign: Gtk.Align.CENTER}));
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
        const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(options.map(([, l]) => _(l)))});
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

    _clearButton(tooltip, file) {
        const button = new Gtk.Button({
            icon_name: 'user-trash-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: tooltip,
            css_classes: ['flat'],
        });
        button.connect('clicked', () => {
            store.save(file, []);
            button.sensitive = false;
        });
        return button;
    }

    // --- Standby ---------------------------------------------------------

    _standbyPage() {
        const page = new Adw.PreferencesPage({title: _('Standby'), icon_name: 'night-light-symbolic'});
        const records = store.load(STORE.STANDBY);

        const avg = new Adw.PreferencesGroup({
            title: _('Drain per arrangement'),
            description: _('Measured automatically during every standby on battery (at least 15 minutes).'),
        });
        const groups = summarize(records);
        if (groups.length === 0) {
            avg.add(new Adw.ActionRow({
                title: _('No measurements yet'),
                subtitle: _('Just suspend the laptop as usual.'),
            }));
        }
        for (const g of groups) {
            const row = new Adw.ActionRow({
                title: g.label,
                subtitle: `${format(ngettext('%d measurement', '%d measurements', g.count), g.count)} · ${formatHours(g.hours)}`,
            });
            row.add_suffix(new Gtk.Label({label: formatRate(g.rate), css_classes: ['heading']}));
            avg.add(row);
        }
        page.add(avg);

        const recent = new Adw.PreferencesGroup({title: _('Latest measurements')});
        recent.set_header_suffix(this._clearButton(_('Delete measurements'), STORE.STANDBY));
        const list = [...records].reverse().slice(0, 20);
        if (list.length === 0)
            recent.add(new Adw.ActionRow({title: '—'}));
        for (const r of list) {
            const row = new Adw.ActionRow({
                title: `${formatTime(r.start)} – ${formatTime(r.end)} · ${formatHours(r.hours)}`,
                subtitle: r.valid ? layoutLabel(r.layout)
                    : `${layoutLabel(r.layout)} · ${format(_('not counted: %s'), reasonText(r.reason))}`,
            });
            row.add_suffix(new Gtk.Label({label: r.valid ? formatRate(r.rate) : '—', css_classes: r.valid ? [] : ['dim-label']}));
            recent.add(row);
        }
        page.add(recent);
        return page;
    }

    // --- History ---------------------------------------------------------

    _historyPage() {
        const page = new Adw.PreferencesPage({title: _('History'), icon_name: 'document-open-recent-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: _('Plugging and problems'),
            description: _('Useful e.g. to show a stuck slot to support.'),
        });
        group.set_header_suffix(this._clearButton(_('Delete history'), STORE.EVENTS));
        const events = [...store.load(STORE.EVENTS)].reverse().slice(0, 100);
        if (events.length === 0)
            group.add(new Adw.ActionRow({title: _('No entries yet')}));
        for (const e of events) {
            const row = new Adw.ActionRow({title: eventText(e), subtitle: formatTime(e.time)});
            row.add_prefix(new Gtk.Image({icon_name: EVENT_ICON[e.type] ?? 'dialog-information-symbolic'}));
            group.add(row);
        }
        page.add(group);
        return page;
    }
}

/** Fills a preferences window for `ext` with the given settings. */
export function buildPreferences(window, settings, ext) {
    new PrefsBuilder(ext).fill(window, settings);
}
