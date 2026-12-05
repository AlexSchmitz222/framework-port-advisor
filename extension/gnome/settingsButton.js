// SPDX-License-Identifier: GPL-2.0-or-later
//
// The header of a popup or menu – the same in all of the author's extensions: the
// extension's name on the left, the settings button (gear) on the right. The gear is
// Material Design Icons' cog (for GNOME's emblem-system-symbolic), 14 px, grey, with a round hover background.
// Stylesheet: .<prefix>-header, .<prefix>-header-title, .<prefix>-settings-button.

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {_} from '../core/i18n.js';
import {icon as namedIcon} from './icons.js';

/** A gear button with the style class '<prefix>-settings-button'. */
export function settingsButton(prefix, onClick) {
    const button = new St.Button({
        style_class: `${prefix}-settings-button`,
        child: new St.Icon({gicon: namedIcon('emblem-system-symbolic')}),
        y_align: Clutter.ActorAlign.START,
        can_focus: true,
        accessible_name: _('Settings'),
    });
    button.connect('clicked', onClick);
    return button;
}

/** Header row: the name (left) and the settings button (right). */
export function headerRow(prefix, name, onSettings) {
    const row = new St.BoxLayout({style_class: `${prefix}-header`, x_expand: true});
    row.add_child(new St.Label({
        text: name, style_class: `${prefix}-header-title`, x_expand: true, y_align: Clutter.ActorAlign.CENTER,
    }));
    const button = settingsButton(prefix, onSettings);
    button.y_align = Clutter.ActorAlign.CENTER;
    row.add_child(button);
    return row;
}

/**
 * Puts a header row at the top of a popup menu. It is no menu item (those are dimmed when
 * they cannot be activated) and stays when the menu's items are removed.
 */
export function addMenuHeader(menu, row) {
    menu.box.insert_child_at_index(row, 0);
}

/**
 * For Quick Settings menus, whose header already shows the name: puts the button at the right end of a Quick Settings menu header (next to its spacer,
 * over title and subtitle). The header layout is private to GNOME Shell; if it changes, the
 * button goes to the public addHeaderSuffix() place behind the title instead.
 */
export function addToQuickMenuHeader(menu, button) {
    const header = menu._header;
    const spacer = menu._headerSpacer;
    if (header?.layout_manager instanceof Clutter.GridLayout && spacer?.get_parent() === header) {
        const side = header.text_direction === Clutter.TextDirection.RTL
            ? Clutter.GridPosition.LEFT : Clutter.GridPosition.RIGHT;
        header.layout_manager.attach_next_to(button, spacer, side, 1, 2);
    } else {
        menu.addHeaderSuffix(button);
    }
}
