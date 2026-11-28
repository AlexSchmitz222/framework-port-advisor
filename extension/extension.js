// Framework Port Advisor – GNOME-Shell-Extension (GNOME 50)

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CARDS, SEVERITY, SLOTS, evaluate, suggestLayout} from './rules.js';
import {detect, slotmapMatches} from './detect.js';
import {readAttr, readSnapshot} from './sysfs.js';

const NAME = 'Framework Port Advisor';
const POLL_SECONDS = 2;
const UDEV_SUBSYSTEMS = ['typec', 'usb', 'power_supply', 'thunderbolt'];
const VERTICAL = Clutter.Orientation.VERTICAL;

const POSITION_GLYPH = {1: '↖', 2: '↙', 3: '↗', 4: '↘'};
const STATUS_ICON = {
    error: 'dialog-error-symbolic',
    warning: 'dialog-warning-symbolic',
    info: 'dialog-information-symbolic',
    ok: 'object-select-symbolic',
};

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

function label(text, styleClass, {wrap = false, expand = false} = {}) {
    const l = new St.Label({text, style_class: styleClass, x_expand: expand, y_align: Clutter.ActorAlign.CENTER});
    if (wrap)
        l.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
    return l;
}

function worstSeverity(findings) {
    for (const sev of [SEVERITY.ERROR, SEVERITY.WARNING, SEVERITY.INFO])
        if (findings.some(f => f.severity === sev))
            return sev;
    return null;
}

/** Status eines Slots: error | warning | info | ok | empty */
function slotStatus(slot, findings) {
    return worstSeverity(findings) ?? (slot.card ? 'ok' : 'empty');
}

function staticItem(child, styleClass = null) {
    const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: styleClass});
    item.add_child(child);
    return item;
}

/** Umsteck-Vorschlag als Einzeiler: Tausch zweier Slots oder einzelne Züge. */
function describeMoves(moves) {
    if (moves.length === 2 && moves[0].from === moves[1].to && moves[0].to === moves[1].from)
        return `Tauschen: Slot ${moves[0].from} ↔ ${moves[0].to}`;
    return moves.map(m => `${CARDS[m.card]?.label ?? m.card} ${m.from}→${m.to}`).join(' · ');
}

// ---------------------------------------------------------------------------
// Panel-Indikator
// ---------------------------------------------------------------------------

const Indicator = GObject.registerClass(
class FpaIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, NAME);   // Menü mittig unter dem Panel-Element
        this._ext = ext;
        this._settings = ext.getSettings();
        this._result = null;

        this._box = new St.BoxLayout({style_class: 'panel-status-indicators-box fpa-panel', y_align: Clutter.ActorAlign.CENTER});
        this._icon = new St.Icon({gicon: ext.gicon('fpa-laptop'), style_class: 'system-status-icon'});
        this._ports = new St.BoxLayout({style_class: 'fpa-panel-ports'});
        this._box.add_child(this._icon);
        this._box.add_child(this._ports);
        this.add_child(this._box);

        this.menu.box.add_style_class_name('fpa-menu');
        this.menu.addMenuItem(this._header());      // Zahnrad oben rechts (wie bei mpris-label)
        this._content = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._content);

        this._settingsIds = ['panel-ports', 'popup-layout', 'recommendations'].map(key =>
            this._settings.connect(`changed::${key}`, () => this._render()));
    }

    destroy() {
        for (const id of this._settingsIds ?? [])
            this._settings.disconnect(id);
        this._settingsIds = [];
        super.destroy();
    }

    update(result) {
        this._result = result;
        this._render();
    }

    _render() {
        if (!this._result)
            return;
        this._renderPanel();
        this._renderMenu();
    }

    // --- Top-Bar --------------------------------------------------------

    _renderPanel() {
        const {slots, findings} = this._result;
        const portsMode = this._settings.get_boolean('panel-ports');
        const worst = worstSeverity(findings.filter(f => f.severity !== SEVERITY.INFO));

        this._icon.visible = !portsMode;
        this._ports.visible = portsMode;
        this._icon.style_class = `system-status-icon${worst ? ` fpa-${worst}` : ''}`;

        this._ports.destroy_all_children();
        if (!portsMode)
            return;
        for (const group of [[1, 2], [3, 4]]) {
            if (group[0] === 3)
                this._ports.add_child(new St.Widget({style_class: 'fpa-panel-divider', y_align: Clutter.ActorAlign.CENTER}));
            const box = new St.BoxLayout({style_class: 'fpa-panel-group'});
            for (const s of group) {
                const status = slotStatus(slots[s], findings.filter(f => f.slot === s));
                box.add_child(new St.Icon({
                    gicon: this._ext.gicon(slots[s].icon),
                    style_class: `system-status-icon fpa-panel-port fpa-${status}`,
                }));
            }
            this._ports.add_child(box);
        }
    }

    // --- Popup ----------------------------------------------------------

    _renderMenu() {
        const {slots, findings, layout, warnings} = this._result;
        this._content.removeAll();

        for (const w of warnings)
            this._content.addMenuItem(staticItem(label(w, 'fpa-note fpa-warning', {wrap: true, expand: true})));

        const style = this._settings.get_string('popup-layout');
        if (style === 'list')
            this._renderList(slots, findings);
        else if (style === 'tiles')
            this._renderTiles(slots, findings);
        else
            this._renderLaptop(slots, findings);

        const recommend = this._settings.get_boolean('recommendations');
        // In der Liste stehen Slot-Befunde schon in der Zeile.
        const listed = style === 'list' ? findings.filter(f => f.slot === null) : findings;
        const section = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-findings'});
        for (const f of listed)
            section.add_child(this._findingRow(f, recommend));
        if (recommend && layout.improves && layout.moves.length > 0)
            section.add_child(this._row('view-refresh-symbolic', 'fpa-move', describeMoves(layout.moves), null));
        if (findings.length === 0)
            section.add_child(this._row(STATUS_ICON.ok, 'fpa-ok', 'Alles optimal gesteckt', null));
        if (section.get_n_children() > 0)
            this._content.addMenuItem(staticItem(section));
    }

    _row(iconName, styleClass, text, hint) {
        const row = new St.BoxLayout({style_class: `fpa-row ${styleClass}`, x_expand: true});
        row.add_child(new St.Icon({icon_name: iconName, style_class: 'fpa-row-icon'}));
        row.add_child(label(text, 'fpa-row-text', {wrap: true}));
        if (hint)
            row.add_child(label(`→ ${hint}`, 'fpa-row-hint'));
        return row;
    }

    _findingRow(f, recommend) {
        return this._row(STATUS_ICON[f.severity], `fpa-${f.severity}`, f.short ?? f.message, recommend ? f.hint : null);
    }

    /** Unterzeile eines Slots: Detail (z. B. „65 W“) und angebotener Strom („max 1,5 A“ in Gelb). */
    _subline(slot, styleClass) {
        if (!slot.detail && !slot.current)
            return null;
        const box = new St.BoxLayout({style_class: 'fpa-subline'});
        if (slot.detail)
            box.add_child(label(slot.detail, styleClass));
        if (slot.current)
            box.add_child(label(slot.current.text, `${styleClass} fpa-current-${slot.current.level}`));
        return box;
    }

    _header() {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'fpa-header'});
        const button = new St.Button({
            style_class: 'fpa-settings-button',
            child: new St.Icon({icon_name: 'emblem-system-symbolic', style_class: 'popup-menu-icon'}),
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            can_focus: true,
            accessible_name: 'Einstellungen',
        });
        button.connect('clicked', () => {
            this.menu.close();
            this._ext.openPreferences();
        });
        item.add_child(button);
        return item;
    }

    _cardIcon(slot, status, extraClass = '') {
        return new St.Icon({
            gicon: this._ext.gicon(slot.icon),
            style_class: `fpa-card-icon fpa-${status} ${extraClass}`,
        });
    }

    _name(slot) {
        return `${slot.name}${slot.guess ? '?' : ''}`;
    }

    // Layout 1: Laptop-Skizze – Slots sitzen an ihrer echten Position.
    _renderLaptop(slots, findings) {
        const row = new St.BoxLayout({style_class: 'fpa-laptop', x_expand: true, x_align: Clutter.ActorAlign.CENTER});
        const side = (ids, left) => {
            const col = new St.BoxLayout({orientation: VERTICAL, style_class: 'fpa-laptop-side', x_expand: true});
            for (const s of ids) {
                const slot = slots[s];
                const status = slotStatus(slot, findings.filter(f => f.slot === s));
                const chip = new St.BoxLayout({
                    style_class: 'fpa-chip',
                    x_expand: true,
                    x_align: left ? Clutter.ActorAlign.END : Clutter.ActorAlign.START,
                });
                const text = new St.BoxLayout({orientation: VERTICAL, style_class: 'fpa-chip-text'});
                text.add_child(label(this._name(slot), `fpa-chip-name fpa-${status}`));
                const sub = this._subline(slot, 'fpa-chip-detail');
                if (sub) {
                    sub.x_align = left ? Clutter.ActorAlign.END : Clutter.ActorAlign.START;
                    text.add_child(sub);
                }
                if (left)
                    text.x_align = Clutter.ActorAlign.END;
                const parts = [text, this._cardIcon(slot, status), new St.Widget({style_class: `fpa-tab fpa-tab-${status}`})];
                for (const p of left ? parts : parts.reverse())
                    chip.add_child(p);
                col.add_child(chip);
            }
            return col;
        };
        const body = new St.BoxLayout({style_class: 'fpa-laptop-body', orientation: VERTICAL});
        body.add_child(new St.Widget({style_class: 'fpa-laptop-touchpad', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END, y_expand: true}));
        row.add_child(side([1, 2], true));
        row.add_child(body);
        row.add_child(side([3, 4], false));
        this._content.addMenuItem(staticItem(row));
    }

    // Layout 2: Kompakte Liste – eine Zeile pro Slot, Probleme direkt in der Zeile.
    _renderList(slots, findings) {
        const list = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-list'});
        for (const s of [1, 2, 3, 4]) {
            const slot = slots[s];
            const own = findings.filter(f => f.slot === s);
            const status = slotStatus(slot, own);
            const row = new St.BoxLayout({style_class: 'fpa-list-row', x_expand: true});
            row.add_child(label(`${s} ${POSITION_GLYPH[s]}`, 'fpa-list-pos'));
            row.add_child(this._cardIcon(slot, status));
            row.add_child(label(this._name(slot), `fpa-list-name${slot.card ? '' : ' fpa-dim'}`));
            const sub = this._subline(slot, 'fpa-list-detail');
            if (sub)
                row.add_child(sub);
            const worst = worstSeverity(own);
            const right = new St.BoxLayout({x_expand: true, x_align: Clutter.ActorAlign.END, style_class: 'fpa-list-right'});
            if (worst && this._settings.get_boolean('recommendations')) {
                const f = own.find(x => x.severity === worst);
                if (f.hint)
                    right.add_child(label(`→ ${f.hint}`, `fpa-list-hint fpa-${worst}`));
            }
            if (slot.card)
                right.add_child(new St.Icon({icon_name: STATUS_ICON[worst ?? 'ok'], style_class: `fpa-status-icon fpa-${worst ?? 'ok'}`}));
            row.add_child(right);
            list.add_child(row);
        }
        this._content.addMenuItem(staticItem(list));
    }

    // Layout 3: flache Kacheln 2×2 in Laptop-Anordnung.
    _renderTiles(slots, findings) {
        const grid = new St.BoxLayout({style_class: 'fpa-tiles', x_expand: true});
        for (const column of [[1, 2], [3, 4]]) {
            const col = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-tiles-col'});
            for (const s of column) {
                const slot = slots[s];
                const status = slotStatus(slot, findings.filter(f => f.slot === s));
                const tile = new St.BoxLayout({style_class: `fpa-tile fpa-tile-${status}`, x_expand: true});
                tile.add_child(label(String(s), 'fpa-tile-num'));
                const icon = this._cardIcon(slot, status);
                icon.y_align = Clutter.ActorAlign.CENTER;
                tile.add_child(icon);
                // Textblock vertikal zentriert: nur Name → mittig; mit Unterzeile → Name rückt nach oben
                const text = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
                text.add_child(label(this._name(slot), `fpa-tile-name${slot.card ? '' : ' fpa-dim'}`));
                const sub = this._subline(slot, 'fpa-tile-detail');
                if (sub)
                    text.add_child(sub);
                tile.add_child(text);
                tile.add_child(new St.Widget({style_class: `fpa-dot fpa-dot-${status}`, y_align: Clutter.ActorAlign.CENTER}));
                col.add_child(tile);
            }
            grid.add_child(col);
        }
        this._content.addMenuItem(staticItem(grid));
    }
});

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default class FrameworkPortAdvisor extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._slotmap = this._loadSlotmap();
        this._sysfsRoot = GLib.getenv('FPA_SYSFS_ROOT') || '/sys';   // Entwicklung: nachgebauter sysfs-Baum
        this._memory = {};
        this._lastSignature = null;
        this._notified = null;          // null = erster Durchlauf, keine Benachrichtigungen
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._followUpIds = [];
        this._setupUdev();
        this.refresh(true);

        if (GLib.getenv('FPA_DEBUG_OPEN_MENU'))     // Entwicklung: Menü für Screenshots öffnen
            this._indicator.menu.open();
    }

    disable() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        for (const id of this._followUpIds ?? [])
            GLib.source_remove(id);
        this._followUpIds = [];
        if (this._udevClient && this._udevId)
            this._udevClient.disconnect(this._udevId);
        this._udevClient = null;
        this._udevId = 0;
        this._source?.destroy();
        this._source = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
        this._slotmap = null;
        this._memory = null;
        this._notified = null;
        this._gicons = null;
    }

    gicon(name) {
        this._gicons ??= new Map();
        if (!this._gicons.has(name)) {
            const file = Gio.File.new_for_path(GLib.build_filenamev([this.path, 'icons', `${name}-symbolic.svg`]));
            this._gicons.set(name, new Gio.FileIcon({file}));
        }
        return this._gicons.get(name);
    }

    _loadSlotmap() {
        const text = readAttr(GLib.build_filenamev([this.path, 'slotmap.json']));
        try {
            return JSON.parse(text);
        } catch (e) {
            console.error(`[${this.uuid}] slotmap.json nicht lesbar: ${e}`);
            return {slots: {}};
        }
    }

    // GUdev ist optional: ohne Typelib bleibt es beim Polling.
    _setupUdev() {
        import('gi://GUdev?version=1.0').then(({default: GUdev}) => {
            if (!this._indicator)
                return;
            this._udevClient = new GUdev.Client({subsystems: UDEV_SUBSYSTEMS});
            this._udevId = this._udevClient.connect('uevent', () => this._scheduleFollowUps());
        }).catch(() => {});
    }

    // Nach einem Hotplug-Ereignis mehrfach nachsehen: HDMI-USB-Gerät und PD-Aushandlung kommen verzögert.
    _scheduleFollowUps() {
        for (const ms of [300, 1500, 3500]) {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._followUpIds = this._followUpIds.filter(x => x !== id);
                this.refresh();
                return GLib.SOURCE_REMOVE;
            });
            this._followUpIds.push(id);
        }
    }

    refresh(force = false) {
        if (!this._indicator)
            return;
        let result;
        try {
            const snapshot = readSnapshot(this._sysfsRoot);
            const detected = detect(snapshot, this._slotmap, this._memory);
            this._memory = detected.memory;
            result = {
                slots: detected.slots,
                findings: evaluate(detected.state),
                layout: suggestLayout(detected.state),
                warnings: slotmapMatches(snapshot, this._slotmap) ? []
                    : [`slotmap.json gilt für „${this._slotmap.model}“, nicht für „${snapshot.product}“.`],
            };
        } catch (e) {
            console.error(`[${this.uuid}] Aktualisierung fehlgeschlagen: ${e}\n${e.stack}`);
            return;
        }

        const signature = JSON.stringify(result);
        if (!force && signature === this._lastSignature)
            return;
        this._lastSignature = signature;
        this._indicator.update(result);
        this._notify(result.findings);
    }

    _notify(findings) {
        const current = new Map(findings
            .filter(f => f.severity !== SEVERITY.INFO)
            .map(f => [`${f.id}@${f.slot}`, f]));
        const previous = this._notified;
        this._notified = new Set(current.keys());
        if (previous === null || !this._settings.get_boolean('notifications'))
            return;
        // Neue Probleme eines Durchlaufs zu einer einzigen Benachrichtigung bündeln (schwerstes zuerst).
        const fresh = [...current].filter(([key]) => !previous.has(key)).map(([, f]) => f);
        if (fresh.length === 0)
            return;
        const [first] = fresh;
        const recommend = this._settings.get_boolean('recommendations');
        const body = [recommend && first.hint ? `Besser: ${first.hint}` : null, fresh.length > 1 ? `+${fresh.length - 1} weiteres` : null]
            .filter(Boolean).join(' · ');
        const source = this._getSource();
        source.addNotification(new MessageTray.Notification({
            source,
            title: first.short ?? first.message,
            body: body || null,
            gicon: this.gicon('fpa-laptop'),
            isTransient: true,
        }));
    }

    _getSource() {
        if (!this._source) {
            this._source = new MessageTray.Source({title: NAME, icon: this.gicon('fpa-laptop')});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        return this._source;
    }
}
