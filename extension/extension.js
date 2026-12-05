// SPDX-License-Identifier: GPL-2.0-or-later
//
// Framework Port Advisor – GNOME Shell frontend.
//
// All logic lives in core/ (desktop-independent, see core/advisor.js). This file only wires
// the GNOME adapters (gnome/platform.js) to the advisor, schedules updates, renders results
// and shows notifications.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {setTranslator} from './core/i18n.js';
import {Advisor} from './core/advisor.js';
import {ACTIONS_PROVIDER, advisorActions, notificationContent} from './core/present.js';
import {ActionsService} from './gnome/actions.js';
import {applyLanguage} from './gnome/language.js';
import {loadModels} from './gnome/models.js';
import {bootId, clock, fs, store} from './gnome/platform.js';
import {Indicator, QuickIndicator} from './gnome/indicators.js';
import {setIconsDir} from './gnome/icons.js';

const NAME = 'Framework Port Advisor';
const PREFS_APP_ID = 'org.gnome.Shell.Extensions';   // the service that shows extension preferences
const POLL_SECONDS = 2;
const SAVE_POINT_SECONDS = 300;     // persist the standby measuring point regularly
const UDEV_SUBSYSTEMS = ['typec', 'usb', 'power_supply', 'thunderbolt'];

export default class FrameworkPortAdvisor extends Extension {
    enable() {
        setIconsDir(this.dir.get_child('icons'), 'fpa');
        this._settings = this.getSettings();
        applyLanguage(this, this._settings.get_string('language'));
        this._advisor = new Advisor({
            fs,
            store,
            clock,
            bootId: bootId(),
            models: loadModels(this.path),
            // Development hook: read a fake sysfs tree instead of /sys (tools/preview.sh).
            root: GLib.getenv('FPA_SYSFS_ROOT') || '/sys',
        });
        this._lastResult = null;
        this._source = null;
        this._quick = null;

        this._indicator = new Indicator(this, NAME);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._settings.connectObject(
            'changed::quick-settings', () => this._syncQuickSettings(),
            'changed::check-port-stuck', () => this.refresh(true),
            'changed::language', () => {
                applyLanguage(this, this._settings.get_string('language'));
                this.refresh(true);     // all texts are produced per update, so this re-translates
                this._actions?.changed();
            },
            this);
        this._syncQuickSettings();
        this._startActions();

        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._saveId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SAVE_POINT_SECONDS, () => {
            this._advisor.savePoint();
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
        this._advisor.savePoint();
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
        this._actions?.destroy();
        this._actions = null;
        this._source?.destroy();
        this._source = null;
        this._quick?.destroy();
        this._quick = null;
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
        this._advisor = null;
        this._lastResult = null;
        this._gicons = null;
        setTranslator();
        setIconsDir(null);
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

    /** A keyboard shortcut in Quick Actions can open the advisor (core/present.js advisorActions). */
    _startActions() {
        try {
            this._actions = new ActionsService(ACTIONS_PROVIDER, {
                list: () => advisorActions(),
                activate: id => {
                    if (id !== 'open-menu')
                        return false;
                    this._openMenu();
                    return true;
                },
            });
        } catch (e) {
            console.warn(`${NAME}: actions for other extensions are not available: ${e.message}`);
            this._actions = null;
        }
    }

    /** Opens the advisor where it is shown: its Quick Settings menu or the panel menu. */
    _openMenu() {
        if (this._quick) {
            Main.panel.statusArea.quickSettings.menu.open();
            this._quick.toggle.menu.open();
        } else {
            this._indicator.menu.toggle();
        }
    }

    gicon(name) {
        this._gicons ??= new Map();
        if (!this._gicons.has(name)) {
            const file = Gio.File.new_for_path(GLib.build_filenamev([this.path, 'icons', `${name}-symbolic.svg`]));
            this._gicons.set(name, new Gio.FileIcon({file}));
        }
        return this._gicons.get(name);
    }

    refresh(force = false) {
        // Runs from a timeout: an uncaught exception would end the GLib source and thus
        // stop all further updates, so unexpected errors are logged and the tick skipped.
        let update;
        try {
            update = this._advisor.update({
                isVisible: f => f.id !== 'port-stuck' || this._settings.get_boolean('check-port-stuck'),
            });
        } catch (e) {
            console.error(`[${this.uuid}] update failed: ${e}\n${e.stack}`);
            return;
        }
        const {result, changed, fresh} = update;
        if (changed || force) {
            this._lastResult = result;
            this._indicator.update(result);
            this._quick?.toggle.update(result);
        }
        if (fresh.length > 0 && this._settings.get_boolean('notifications'))
            this._notify(fresh, result.slots);
    }

    _notify(problems, slots) {
        const {title, body, slot} = notificationContent(problems, {
            recommend: this._settings.get_boolean('recommendations'),
        });
        const source = this._getSource();
        source.addNotification(new MessageTray.Notification({
            source,
            title,
            body,
            // Icon of the affected card; without a slot (current budget) the laptop icon.
            gicon: this.gicon(slot ? slots[slot].icon : 'fpa-laptop'),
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
}
