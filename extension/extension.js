// SPDX-License-Identifier: GPL-2.0-or-later
//
// Framework Port Advisor – GNOME Shell extension.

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

import {_, format, ngettext, setTranslator} from './i18n.js';
import {applyLanguage} from './language.js';
import {SEVERITY, evaluate, suggestLayout} from './rules.js';
import {detect} from './detect.js';
import {matchModel, slotIds} from './model.js';
import {loadModels} from './models.js';
import {readAttr, readBattery, readSnapshot} from './sysfs.js';
import {latest, measurement} from './standby.js';
import * as store from './store.js';
import {ContentRenderer, buildPanelPorts, summary, worstSeverity} from './ui.js';

const NAME = 'Framework Port Advisor';
const PREFS_APP_ID = 'org.gnome.Shell.Extensions';   // the service that shows extension preferences

/** Slot recommendations read "Better: Slot 1 · 3"; action hints ("replug") stand on their own. */
function notificationHint(finding) {
    if (finding.suggestSlots)
        return format(_('Better: %s'), finding.hint);
    return finding.hint.charAt(0).toUpperCase() + finding.hint.slice(1);
}
const POLL_SECONDS = 2;
const SAVE_POINT_SECONDS = 300;     // persist the standby measuring point regularly
const UDEV_SUBSYSTEMS = ['typec', 'usb', 'power_supply', 'thunderbolt'];

// ---------------------------------------------------------------------------
// Panel indicator
// ---------------------------------------------------------------------------

const Indicator = GObject.registerClass(
class FpaIndicator extends PanelMenu.Button {
    constructor(ext) {
        super(0.5, NAME);   // menu centred below the panel item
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

        // Disconnected automatically when this actor is destroyed.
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
// Quick Settings tile (in addition to the panel item)
// ---------------------------------------------------------------------------

const QuickToggle = GObject.registerClass(
class FpaQuickToggle extends QuickMenuToggle {
    constructor(ext) {
        super({
            title: _('Ports'),
            subtitle: '',
            gicon: ext.gicon('fpa-laptop'),
            toggleMode: false,
        });
        this._ext = ext;
        this._settings = ext.getSettings();
        this._renderer = new ContentRenderer(ext, this._settings);
        this._result = null;

        // Highlighted ("on") while there is a problem; clicking opens the menu.
        this.connect('clicked', () => this.menu.open());

        this.menu.setHeader(ext.gicon('fpa-laptop'), _('Expansion cards'), '');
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
        const text = this._result.unsupported ? _('Model not supported') : summary(this._result.findings);
        this.title = _('Ports');
        this.subtitle = text;
        this.checked = this._result.findings.some(f => f.severity !== SEVERITY.INFO);
        this.menu.setHeader(this._ext.gicon('fpa-laptop'), _('Expansion cards'), text);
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
    constructor(ext) {
        super();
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
        applyLanguage(this, this._settings.get_string('language'));
        this._models = loadModels(this.path);
        this._model = null;
        // Development hook: read a fake sysfs tree instead of /sys (tools/preview.sh).
        this._sysfsRoot = GLib.getenv('FPA_SYSFS_ROOT') || '/sys';
        this._bootId = readAttr('/proc/sys/kernel/random/boot_id');
        this._memory = {};
        this._lastSignature = null;
        this._notified = null;          // null = first run, no notifications yet
        this._prevKinds = null;
        this._lastResult = null;
        this._point = this._loadPoint();
        this._standby = latest(store.load(store.STANDBY));
        this._source = null;
        this._quick = null;

        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._settings.connectObject(
            'changed::quick-settings', () => this._syncQuickSettings(),
            'changed::check-port-stuck', () => this.refresh(true),
            'changed::language', () => {
                applyLanguage(this, this._settings.get_string('language'));
                this.refresh(true);     // all texts are produced per refresh, so this re-translates
            },
            this);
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
        this._udevClient = null;
        this._udevId = 0;
        this._setupUdev();
        this.refresh(true);

        // Development hook: open the menu or Quick Settings for screenshots (tools/preview.sh).
        const debug = GLib.getenv('FPA_DEBUG_OPEN_MENU');
        if (debug === 'qs' && this._quick) {
            Main.panel.statusArea.quickSettings.menu.open();
            this._quick.toggle.menu.open();
        } else if (debug) {
            this._indicator.menu.open();
        }
    }

    disable() {
        // The extension is disabled when the screen locks – keep the last measuring point
        // so the standby measurement can continue after unlocking.
        this._savePoint();
        GLib.source_remove(this._pollId);
        GLib.source_remove(this._saveId);
        for (const id of this._followUpIds)
            GLib.source_remove(id);
        this._pollId = this._saveId = 0;
        this._followUpIds = [];
        if (this._udevClient) {
            this._udevClient.disconnect(this._udevId);
            this._udevClient = null;
            this._udevId = 0;
        }
        this._settings.disconnectObject(this);
        this._source?.destroy();
        this._source = null;
        this._quick?.destroy();
        this._quick = null;
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
        this._models = null;
        this._model = null;
        this._memory = null;
        this._notified = null;
        this._prevKinds = null;
        this._lastResult = null;
        this._point = null;
        this._standby = null;
        this._gicons = null;
        setTranslator();
    }

    /**
     * Opens the preferences – or raises them if they are already open. GNOME only asks the
     * preferences service via D-Bus, which may not raise its own window (focus-stealing
     * prevention); the shell may.
     */
    openPreferences() {
        const open = global.display.list_all_windows()
            .find(w => w.get_wm_class() === PREFS_APP_ID && w.get_title() === this.metadata.name);
        if (open)
            Main.activateWindow(open);
        else
            super.openPreferences();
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

    // GUdev is optional (typelib often not installed); without it polling alone is used.
    _setupUdev() {
        import('gi://GUdev?version=1.0').then(({default: GUdev}) => {
            if (!this._indicator)
                return;     // disabled in the meantime
            this._udevClient = new GUdev.Client({subsystems: UDEV_SUBSYSTEMS});
            this._udevId = this._udevClient.connect('uevent', () => this._scheduleFollowUps());
        }).catch(() => {});
    }

    // Look again shortly after a hotplug event: the HDMI USB device and PD negotiation appear late.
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
        let result, snapshot, allFindings;
        // Runs from a timeout: an uncaught exception would end the GLib source and thus
        // stop all further updates, so unexpected errors are logged and the tick skipped.
        try {
            snapshot = readSnapshot(this._sysfsRoot);
            this._model = matchModel(this._models, snapshot.product);
            if (!this._model) {
                // Without a profile no advice – the slot matrix differs per model.
                this._show({
                    unsupported: snapshot.product ?? _('unknown'),
                    slots: {}, findings: [], layout: {moves: [], improves: false},
                    standby: null, sides: {left: [], right: []},
                }, force);
                return;
            }
            const detected = detect(snapshot, this._model, this._memory);
            this._memory = detected.memory;
            allFindings = evaluate(detected.state, this._model);
            result = {
                slots: detected.slots,
                findings: allFindings.filter(f => this._isVisible(f)),
                layout: suggestLayout(detected.state, this._model),
                standby: this._standby,
                sides: this._model.sides,
            };
        } catch (e) {
            console.error(`[${this.uuid}] update failed: ${e}\n${e.stack}`);
            return;
        }

        this._trackStandby(snapshot, result);
        this._logChanges(result);
        this._show(result, force);
        this._report(allFindings, result.slots);
    }

    /** Findings the user turned off stay out of menu and notifications (but go to the history). */
    _isVisible(finding) {
        return finding.id !== 'port-stuck' || this._settings.get_boolean('check-port-stuck');
    }

    /** Shows the result if it changed; returns true if it was redrawn. */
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

    // --- Standby measurement -------------------------------------------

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

    /** If there was a standby between the previous and this point, it is recorded. */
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
            store.save(store.LAST_POINT, [this._point]);
    }

    _loadPoint() {
        const [point] = store.load(store.LAST_POINT);
        return point?.boot === this._bootId ? point : null;
    }

    // --- History ---------------------------------------------------------

    _logChanges(result) {
        const ids = slotIds(this._model);
        const kinds = Object.fromEntries(ids.map(s => [s, result.slots[s].kind]));
        if (this._prevKinds) {
            for (const s of ids) {
                const from = this._prevKinds[s], to = kinds[s];
                if (from && from !== to)
                    store.append(store.EVENTS, {time: Date.now(), slot: s, type: 'change', from, to});
            }
        }
        this._prevKinds = kinds;
    }

    // --- Notifications ---------------------------------------------------

    /** Logs new problems to the history and notifies about the visible ones. */
    _report(findings, slots) {
        const current = new Map(findings
            .filter(f => f.severity !== SEVERITY.INFO)
            .map(f => [`${f.id}@${f.slot}`, f]));
        const previous = this._notified;
        this._notified = new Set(current.keys());
        if (previous === null)
            return;
        const fresh = [...current].filter(([key]) => !previous.has(key)).map(([, f]) => f);
        for (const f of fresh)
            store.append(store.EVENTS, {time: Date.now(), slot: f.slot, type: f.severity, text: f.short});
        const notify = fresh.filter(f => this._isVisible(f));
        if (notify.length === 0 || !this._settings.get_boolean('notifications'))
            return;
        // New problems of one update are bundled into a single notification (most severe first).
        const [first] = notify;
        const recommend = this._settings.get_boolean('recommendations');
        const more = notify.length > 1
            ? ` ${format(ngettext('(+%d more)', '(+%d more)', notify.length - 1), notify.length - 1)}` : '';
        const source = this._getSource();
        source.addNotification(new MessageTray.Notification({
            source,
            title: `${first.short}${more}`,
            body: recommend && first.hint ? notificationHint(first) : null,
            // Icon of the affected card; without a slot (current budget) the laptop icon.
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
