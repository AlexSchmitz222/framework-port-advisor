// SPDX-License-Identifier: GPL-2.0-or-later
//
// GNOME Shell entry points into the UI: the panel item and the Quick Settings tile.
// Both only render results from core/advisor.js.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {_} from '../core/i18n.js';
import {SEVERITY} from '../core/rules.js';
import {summary, worstSeverity} from '../core/present.js';
import {ContentRenderer, buildPanelPorts} from './ui.js';
import {addMenuHeader, addToQuickMenuHeader, headerRow, settingsButton} from './settingsButton.js';

export const Indicator = GObject.registerClass(
class FpaIndicator extends PanelMenu.Button {
    constructor(ext, name) {
        super(0.5, name);   // menu centred below the panel item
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
        addMenuHeader(this.menu, headerRow('fpa', 'Framework Port Advisor', () => {
            this.menu.close();
            this._ext.openPreferences();
        }));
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

        this._renderer.fill(this._content, this._result);
    }
});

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

        this.menu.setHeader(ext.gicon('fpa-laptop'), 'Framework Port Advisor', '');
        addToQuickMenuHeader(this.menu, settingsButton('fpa', () => {
            Main.panel.closeQuickSettings();
            this._ext.openPreferences();
        }));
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
        this.checked = Boolean(this._result.hasProblems);
        this.menu.setHeader(this._ext.gicon('fpa-laptop'), 'Framework Port Advisor', text);
        this._renderer.fill(this._content, this._result);
    }
});

/** Quick Settings tile (in addition to the panel item). */
export const QuickIndicator = GObject.registerClass(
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
