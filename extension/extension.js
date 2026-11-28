// Framework Port Advisor – GNOME-Shell-Extension (GNOME 50)

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {SEVERITY, evaluate, suggestLayout} from './rules.js';
import {detect} from './detect.js';
import {matchModel, slotIds} from './model.js';
import {loadModels} from './models.js';
import {readAttr, readBattery, readSnapshot} from './sysfs.js';
import {latest, measurement} from './standby.js';
import * as store from './store.js';
import {ContentRenderer, buildPanelPorts, summary, worstSeverity} from './ui.js';

const NAME = 'Framework Port Advisor';
const POLL_SECONDS = 2;
const SAVE_POINT_SECONDS = 300;     // Messpunkt für die Standby-Messung regelmäßig sichern
const UDEV_SUBSYSTEMS = ['typec', 'usb', 'power_supply', 'thunderbolt'];
const LAST_POINT = 'last-point.json';

// ---------------------------------------------------------------------------
// Panel-Indikator
// ---------------------------------------------------------------------------

const Indicator = GObject.registerClass(
class FpaIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, NAME);   // Menü mittig unter dem Panel-Element
        this._ext = ext;
        this._settings = ext.getSettings();
        this._renderer = new ContentRenderer(ext, this._settings);
        this._result = null;

        this._box = new St.BoxLayout({style_class: 'panel-status-indicators-box fpa-panel', y_align: Clutter.ActorAlign.CENTER});
        this._icon = new St.Icon({gicon: ext.gicon('fpa-laptop'), style_class: 'system-status-icon'});
        this._ports = new St.BoxLayout({style_class: 'fpa-panel-ports'});
        this._box.add_child(this._icon);
        this._box.add_child(this._ports);
        this.add_child(this._box);

        this.menu.box.add_style_class_name('fpa-menu');
        this._content = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._content);

        this._settings.connectObject(
            'changed::panel-ports', () => this._render(),
            'changed::panel-style', () => this._render(),
            'changed::popup-layout', () => this._render(),
            'changed::recommendations', () => this._render(),
            'changed::swap-suggestion', () => this._render(),
            this);
    }

    update(result) {
        this._result = result;
        this._render();
    }

    _render() {
        if (!this._result)
            return;
        const {slots, findings, sides, unsupported} = this._result;
        const portsMode = this._settings.get_boolean('panel-ports') && !unsupported;
        const worst = worstSeverity(findings.filter(f => f.severity !== SEVERITY.INFO));

        this._icon.visible = !portsMode;
        this._ports.visible = portsMode;
        this._icon.style_class = `system-status-icon${worst ? ` fpa-${worst}` : ''}${unsupported ? ' fpa-dim' : ''}`;
        if (portsMode)
            buildPanelPorts(this._ext, this._ports, slots, findings, this._settings.get_string('panel-style'), sides);

        this._renderer.fill(this._content, this._result, {
            onSettings: () => {
                this.menu.close();
                this._ext.openPreferences();
            },
        });
    }
});

// ---------------------------------------------------------------------------
// Kachel in den Schnelleinstellungen (zusätzlich zum Panel-Element)
// ---------------------------------------------------------------------------

const QuickToggle = GObject.registerClass(
class FpaQuickToggle extends QuickMenuToggle {
    _init(ext) {
        super._init({
            title: 'Ports',
            subtitle: '',
            gicon: ext.gicon('fpa-laptop'),
            toggleMode: false,
        });
        this._ext = ext;
        this._settings = ext.getSettings();
        this._renderer = new ContentRenderer(ext, this._settings);
        this._result = null;

        // Hervorgehoben („an“), solange es ein Problem gibt; ein Klick öffnet das Menü.
        this.connect('clicked', () => this.menu.open());

        this.menu.setHeader(ext.gicon('fpa-laptop'), 'Erweiterungskarten', '');
        this._content = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._content);

        this._settings.connectObject(
            'changed::popup-layout', () => this._render(),
            'changed::recommendations', () => this._render(),
            'changed::swap-suggestion', () => this._render(),
            this);
    }

    update(result) {
        this._result = result;
        this._render();
    }

    _render() {
        if (!this._result)
            return;
        const text = this._result.unsupported ? 'Modell nicht unterstützt' : summary(this._result.findings);
        this.subtitle = text;
        this.checked = this._result.findings.some(f => f.severity !== SEVERITY.INFO);
        this.menu.setHeader(this._ext.gicon('fpa-laptop'), 'Erweiterungskarten', text);
        this._renderer.fill(this._content, this._result, {
            onSettings: () => {
                Main.panel.closeQuickSettings();
                this._ext.openPreferences();
            },
        });
    }
});

const QuickIndicator = GObject.registerClass(
class FpaQuickIndicator extends SystemIndicator {
    _init(ext) {
        super._init();
        this.toggle = new QuickToggle(ext);
        this.quickSettingsItems.push(this.toggle);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        super.destroy();
    }
});

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default class FrameworkPortAdvisor extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._models = loadModels(this.path);
        this._model = null;
        this._sysfsRoot = GLib.getenv('FPA_SYSFS_ROOT') || '/sys';   // Entwicklung: nachgebauter sysfs-Baum
        this._bootId = readAttr('/proc/sys/kernel/random/boot_id');
        this._memory = {};
        this._lastSignature = null;
        this._notified = null;          // null = erster Durchlauf, keine Benachrichtigungen
        this._prevKinds = null;
        this._lastResult = null;
        this._point = this._loadPoint();
        this._standby = latest(store.load(store.STANDBY));

        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._settings.connectObject('changed::quick-settings', () => this._syncQuickSettings(), this);
        this._syncQuickSettings();

        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._saveId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SAVE_POINT_SECONDS, () => {
            this._savePoint();
            return GLib.SOURCE_CONTINUE;
        });
        this._followUpIds = [];
        this._setupUdev();
        this.refresh(true);

        // Entwicklung: Menü bzw. Schnelleinstellungen für Screenshots öffnen
        const debug = GLib.getenv('FPA_DEBUG_OPEN_MENU');
        if (debug === 'qs' && this._quick) {
            Main.panel.statusArea.quickSettings.menu.open();
            this._quick.toggle.menu.open();
        } else if (debug) {
            this._indicator.menu.open();
        }
    }

    disable() {
        // Beim Sperren wird die Extension deaktiviert – letzten Messpunkt für die Standby-Messung sichern.
        this._savePoint();
        for (const id of [this._pollId, this._saveId, ...(this._followUpIds ?? [])])
            if (id)
                GLib.source_remove(id);
        this._pollId = this._saveId = 0;
        this._followUpIds = [];
        if (this._udevClient && this._udevId)
            this._udevClient.disconnect(this._udevId);
        this._udevClient = null;
        this._udevId = 0;
        this._settings?.disconnectObject(this);
        this._source?.destroy();
        this._source = null;
        this._quick?.destroy();
        this._quick = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
        this._models = null;
        this._model = null;
        this._memory = null;
        this._notified = null;
        this._prevKinds = null;
        this._lastResult = null;
        this._point = null;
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

    _syncQuickSettings() {
        const want = this._settings.get_boolean('quick-settings');
        if (want && !this._quick) {
            this._quick = new QuickIndicator(this);
            Main.panel.statusArea.quickSettings.addExternalIndicator(this._quick);
            if (this._lastResult)
                this._quick.toggle.update(this._lastResult);
        } else if (!want && this._quick) {
            this._quick.destroy();
            this._quick = null;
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
        let result, snapshot;
        try {
            snapshot = readSnapshot(this._sysfsRoot);
            this._model = matchModel(this._models, snapshot.product);
            if (!this._model) {
                // Ohne Profil keine Ratschläge – die Slot-Matrix ist je Modell verschieden.
                this._show({
                    unsupported: snapshot.product ?? 'unbekannt',
                    slots: {}, findings: [], layout: {moves: [], improves: false},
                    warnings: [], standby: null, sides: {left: [], right: []},
                }, force);
                return;
            }
            const detected = detect(snapshot, this._model, this._memory);
            this._memory = detected.memory;
            result = {
                slots: detected.slots,
                findings: evaluate(detected.state, this._model),
                layout: suggestLayout(detected.state, this._model),
                warnings: [],
                standby: this._standby,
                sides: this._model.sides,
            };
        } catch (e) {
            console.error(`[${this.uuid}] Aktualisierung fehlgeschlagen: ${e}\n${e.stack}`);
            return;
        }

        this._trackStandby(snapshot, result);
        this._logChanges(result);
        if (this._show(result, force))
            this._notify(result.findings, result.slots);
    }

    /** Ergebnis anzeigen, falls es sich geändert hat; gibt true zurück, wenn neu gezeichnet wurde. */
    _show(result, force) {
        const signature = JSON.stringify(result);
        if (!force && signature === this._lastSignature)
            return false;
        this._lastSignature = signature;
        this._lastResult = result;
        this._indicator.update(result);
        this._quick?.toggle.update(result);
        return true;
    }

    // --- Standby-Messung ------------------------------------------------

    _currentPoint(snapshot, result) {
        const battery = readBattery(this._sysfsRoot);
        if (!battery || !Number.isFinite(battery.percent))
            return null;
        return {
            wall: Date.now(),
            mono: GLib.get_monotonic_time() / 1000,
            boot: this._bootId,
            percent: battery.percent,
            ac: snapshot.acOnline || battery.status === 'Charging',
            kinds: Object.fromEntries(slotIds(this._model).map(s => [s, result.slots[s].kind])),
        };
    }

    /** Lag zwischen dem letzten und diesem Messpunkt ein Standby, wird er ausgewertet. */
    _trackStandby(snapshot, result) {
        const now = this._currentPoint(snapshot, result);
        if (!now)
            return;
        const record = measurement(this._point, now);
        if (record) {
            store.append(store.STANDBY, record);
            if (record.valid) {
                this._standby = record;
                result.standby = record;
            }
        }
        this._point = now;
    }

    _savePoint() {
        if (this._point)
            store.save(LAST_POINT, [this._point]);
    }

    _loadPoint() {
        const [point] = store.load(LAST_POINT);
        return point?.boot === this._bootId ? point : null;
    }

    // --- Verlauf --------------------------------------------------------

    _logChanges(result) {
        const ids = slotIds(this._model);
        const kinds = Object.fromEntries(ids.map(s => [s, {kind: result.slots[s].kind, name: result.slots[s].name}]));
        if (this._prevKinds) {
            for (const s of ids) {
                const before = this._prevKinds[s], after = kinds[s];
                if (!before || before.kind === after.kind)
                    continue;
                const text = after.kind === 'empty' ? `${before.name} entfernt`
                    : before.kind === 'empty' ? `${after.name} eingesteckt`
                        : `${before.name} → ${after.name}`;
                store.append(store.EVENTS, {time: Date.now(), slot: s, type: 'change', text});
            }
        }
        this._prevKinds = kinds;
    }

    // --- Benachrichtigungen -------------------------------------------

    _notify(findings, slots) {
        const current = new Map(findings
            .filter(f => f.severity !== SEVERITY.INFO)
            .map(f => [`${f.id}@${f.slot}`, f]));
        const previous = this._notified;
        this._notified = new Set(current.keys());
        if (previous === null)
            return;
        const fresh = [...current].filter(([key]) => !previous.has(key)).map(([, f]) => f);
        for (const f of fresh)
            store.append(store.EVENTS, {time: Date.now(), slot: f.slot, type: f.severity, text: f.short ?? f.message});
        if (fresh.length === 0 || !this._settings.get_boolean('notifications'))
            return;
        // Neue Probleme eines Durchlaufs zu einer einzigen Benachrichtigung bündeln (schwerstes zuerst).
        const [first] = fresh;
        const recommend = this._settings.get_boolean('recommendations');
        const body = recommend && first.hint ? `Besser: ${first.hint}` : null;
        const more = fresh.length > 1 ? ` (+${fresh.length - 1} weitere${fresh.length > 2 ? '' : 's'})` : '';
        const source = this._getSource();
        source.addNotification(new MessageTray.Notification({
            source,
            title: `${first.short ?? first.message}${more}`,
            body,
            // Symbol der betroffenen Karte; ohne Slot (Strombudget) das Laptop-Icon
            gicon: this.gicon(first.slot ? slots[first.slot].icon : 'fpa-laptop'),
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
