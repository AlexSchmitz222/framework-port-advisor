// Framework Port Advisor – GNOME-Shell-Extension (GNOME 50)

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CARDS, SEVERITY, SLOTS, evaluate, suggestLayout} from './rules.js';
import {detect, slotmapMatches} from './detect.js';
import {readAttr, readSnapshot} from './sysfs.js';

const POLL_SECONDS = 2;
const UDEV_SUBSYSTEMS = ['typec', 'usb', 'power_supply', 'thunderbolt'];
const ICON = 'drive-removable-media-symbolic';
const SEVERITY_ICON = {
    [SEVERITY.ERROR]: 'dialog-error-symbolic',
    [SEVERITY.WARNING]: 'dialog-warning-symbolic',
    [SEVERITY.INFO]: 'dialog-information-symbolic',
};

function wrappedLabel(text, styleClass) {
    const label = new St.Label({text, style_class: styleClass, x_expand: true});
    label.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
    return label;
}

function worstSeverity(findings) {
    for (const sev of [SEVERITY.ERROR, SEVERITY.WARNING])
        if (findings.some(f => f.severity === sev))
            return sev;
    return null;
}

const Indicator = GObject.registerClass(
class FpaIndicator extends PanelMenu.Button {
    _init(onRefresh) {
        super._init(0.0, 'Framework Port Advisor');
        this._icon = new St.Icon({icon_name: ICON, style_class: 'system-status-icon'});
        this.add_child(this._icon);
        this.menu.box.add_style_class_name('fpa-menu');
        this._onRefresh = onRefresh;
    }

    update(result) {
        const {slots, findings, layout, warnings} = result;

        this._icon.remove_style_class_name('fpa-error');
        this._icon.remove_style_class_name('fpa-warning');
        const worst = worstSeverity(findings);
        if (worst)
            this._icon.add_style_class_name(`fpa-${worst}`);

        this.menu.removeAll();

        for (const w of warnings)
            this._addText(w, 'fpa-note fpa-warning-text');

        this._addSlotGrid(slots, findings);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        if (findings.length === 0) {
            this._addText('✓ Alles optimal gesteckt.', 'fpa-ok');
        } else {
            for (const f of findings)
                this._addFinding(f);
        }

        if (layout.improves && layout.moves.length > 0) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Besser so umstecken'));
            for (const m of layout.moves)
                this._addText(`${CARDS[m.card]?.label ?? m.card}: Slot ${m.from} → Slot ${m.to} (${SLOTS[m.to].label})`, 'fpa-move');
            if (Object.values(slots).some(s => !s.card))
                this._addText('Leer angezeigte Slots können eine USB-C-Karte ohne Gerät oder eine SD-Karte ohne Speicherkarte enthalten.', 'fpa-note');
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const refresh = new PopupMenu.PopupMenuItem('Neu einlesen');
        refresh.connect('activate', () => this._onRefresh());
        this.menu.addMenuItem(refresh);
    }

    _addText(text, styleClass) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        item.add_child(wrappedLabel(text, styleClass));
        this.menu.addMenuItem(item);
    }

    _addFinding(f) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const box = new St.BoxLayout({style_class: 'fpa-finding', x_expand: true});
        box.add_child(new St.Icon({
            icon_name: SEVERITY_ICON[f.severity],
            style_class: `popup-menu-icon fpa-${f.severity}`,
        }));
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        text.add_child(wrappedLabel(f.message, 'fpa-finding-message'));
        if (f.suggestion)
            text.add_child(wrappedLabel(f.suggestion, 'fpa-finding-suggestion'));
        box.add_child(text);
        item.add_child(box);
        this.menu.addMenuItem(item);
    }

    _addSlotGrid(slots, findings) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const grid = new St.BoxLayout({style_class: 'fpa-grid', x_expand: true});
        for (const column of [[1, 2], [3, 4]]) {
            const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, style_class: 'fpa-column'});
            for (const s of column)
                col.add_child(this._slotBox(s, slots[s], findings.filter(f => f.slot === s)));
            grid.add_child(col);
        }
        item.add_child(grid);
        this.menu.addMenuItem(item);
    }

    _slotBox(s, slot, findings) {
        const worst = worstSeverity(findings);
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style_class: `fpa-slot${slot.card ? '' : ' fpa-slot-empty'}${worst ? ` fpa-slot-${worst}` : ''}`,
        });
        box.add_child(new St.Label({text: `${s} · ${SLOTS[s].label}`, style_class: 'fpa-slot-title'}));
        box.add_child(wrappedLabel(slot.label, 'fpa-slot-card'));
        for (const d of slot.details)
            box.add_child(wrappedLabel(d, 'fpa-slot-detail'));
        box.add_child(new St.Label({text: slot.capabilities, style_class: 'fpa-slot-caps'}));
        return box;
    }
});

export default class FrameworkPortAdvisor extends Extension {
    enable() {
        this._slotmap = this._loadSlotmap();
        this._memory = {};
        this._lastSignature = null;
        this._notified = null;          // null = erster Durchlauf, keine Benachrichtigungen
        this._indicator = new Indicator(() => this._refresh(true));
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._followUpIds = [];
        this._setupUdev();
        this._refresh(true);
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
        this._indicator?.destroy();
        this._indicator = null;
        this._slotmap = null;
        this._memory = null;
        this._notified = null;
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
                return;      // inzwischen deaktiviert
            this._udevClient = new GUdev.Client({subsystems: UDEV_SUBSYSTEMS});
            this._udevId = this._udevClient.connect('uevent', () => this._scheduleFollowUps());
        }).catch(() => {});
    }

    // Nach einem Hotplug-Ereignis mehrfach nachsehen: HDMI-USB-Gerät und PD-Aushandlung kommen verzögert.
    _scheduleFollowUps() {
        for (const ms of [300, 1500, 3500]) {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._followUpIds = this._followUpIds.filter(x => x !== id);
                this._refresh();
                return GLib.SOURCE_REMOVE;
            });
            this._followUpIds.push(id);
        }
    }

    _refresh(force = false) {
        if (!this._indicator)
            return;
        let result;
        try {
            const snapshot = readSnapshot();
            const detected = detect(snapshot, this._slotmap, this._memory);
            this._memory = detected.memory;
            const findings = evaluate(detected.state);
            result = {
                slots: detected.slots,
                findings,
                layout: suggestLayout(detected.state),
                warnings: slotmapMatches(snapshot, this._slotmap) ? []
                    : [`slotmap.json gilt für „${this._slotmap.model}“, dieses Gerät ist „${snapshot.product}“.`],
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
        const keys = new Map(findings
            .filter(f => f.severity !== SEVERITY.INFO)
            .map(f => [`${f.id}@${f.slot}`, f]));
        if (this._notified !== null) {
            for (const [key, f] of keys) {
                if (!this._notified.has(key))
                    Main.notify('Framework Port Advisor', [f.message, f.suggestion].filter(Boolean).join(' '));
            }
        }
        this._notified = new Set(keys.keys());
    }
}
