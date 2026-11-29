// SPDX-License-Identifier: GPL-2.0-or-later
//
// Presentation shared by the panel menu and the Quick Settings tile.

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {_, format, ngettext} from './i18n.js';
import {SEVERITY, cardLabel} from './rules.js';
import {formatHours, formatRate} from './standby.js';

const VERTICAL = Clutter.Orientation.VERTICAL;

export const STATUS_ICON = {
    error: 'dialog-error-symbolic',
    warning: 'dialog-warning-symbolic',
    info: 'dialog-information-symbolic',
    ok: 'object-select-symbolic',
};

export function label(text, styleClass, {wrap = false, expand = false} = {}) {
    const l = new St.Label({text, style_class: styleClass, x_expand: expand, y_align: Clutter.ActorAlign.CENTER});
    if (wrap)
        l.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
    return l;
}

export function worstSeverity(findings) {
    for (const sev of [SEVERITY.ERROR, SEVERITY.WARNING, SEVERITY.INFO]) {
        if (findings.some(f => f.severity === sev))
            return sev;
    }
    return null;
}

/** Status of a slot: error | warning | info | ok | empty */
export function slotStatus(slot, findings) {
    return worstSeverity(findings) ?? (slot.card ? 'ok' : 'empty');
}

export function staticItem(child, styleClass = null) {
    const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: styleClass});
    item.add_child(child);
    return item;
}

/** Position of a slot as an arrow: left/right side, top (first entry) / bottom (last) / middle. */
function positionGlyph(s, sides) {
    const left = sides.left.includes(s);
    const col = left ? sides.left : sides.right;
    const i = col.indexOf(s);
    if (i === 0)
        return left ? '↖' : '↗';
    if (i === col.length - 1)
        return left ? '↙' : '↘';
    return left ? '←' : '→';
}

/** Short status for subtitles (Quick Settings): 'All good', '1 problem' … */
export function summary(findings) {
    const problems = findings.filter(f => f.severity !== SEVERITY.INFO).length;
    if (problems === 0)
        return _('All good');
    return format(ngettext('%d problem', '%d problems', problems), problems);
}

/** Rearrangement as a one-liner: swap of two slots or single moves. */
function describeMoves(moves) {
    if (moves.length === 2 && moves[0].from === moves[1].to && moves[0].to === moves[1].from)
        return format(_('Swap: slot %d ↔ %d'), moves[0].from, moves[0].to);
    return moves.map(m => `${cardLabel(m.card)} ${m.from}→${m.to}`).join(' · ');
}

/**
 * Builds the menu content (slots, findings, standby line) into a PopupMenuSection.
 * onSettings: callback for the gear button; without it no gear is shown.
 */
export class ContentRenderer {
    constructor(ext, settings) {
        this._ext = ext;
        this._settings = settings;
    }

    fill(section, result, {onSettings = null} = {}) {
        const {slots, findings, layout, standby, sides} = result;
        section.removeAll();

        if (result.unsupported) {
            const box = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-unsupported'});
            box.add_child(label(_('This model is not supported yet'), 'fpa-unsupported-title', {wrap: true}));
            box.add_child(label(result.unsupported, 'fpa-note', {wrap: true}));
            box.add_child(label(_('A profile can be created with tools/probe.py – see the README.'), 'fpa-note', {wrap: true}));
            section.addMenuItem(staticItem(this._card(box, onSettings), 'fpa-card-item'));
            return;
        }

        const style = this._settings.get_string('popup-layout');
        let view;
        if (style === 'list')
            view = this._list(slots, findings, sides);
        else if (style === 'laptop')
            view = this._laptop(slots, findings, sides);
        else
            view = this._tiles(slots, findings, sides);
        view.x_expand = true;
        section.addMenuItem(staticItem(this._card(view, onSettings), 'fpa-card-item'));

        const recommend = this._settings.get_boolean('recommendations');
        // The list layout already shows slot findings in their row.
        const listed = style === 'list' ? findings.filter(f => f.slot === null) : findings;
        const box = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-findings'});
        for (const f of listed)
            box.add_child(this._row(STATUS_ICON[f.severity], `fpa-${f.severity}`, f.short, recommend && f.hint ? `→ ${f.hint}` : null));
        if (recommend && this._settings.get_boolean('swap-suggestion') && layout.improves && layout.moves.length > 0)
            box.add_child(this._row('view-refresh-symbolic', 'fpa-move', describeMoves(layout.moves), null));
        if (findings.length === 0)
            box.add_child(this._row(STATUS_ICON.ok, 'fpa-ok', _('Everything is in the right place'), null));
        if (standby) {
            box.add_child(this._row('night-light-symbolic', 'fpa-standby',
                format(_('Last standby: %s'), formatRate(standby.rate)), formatHours(standby.hours)));
        }
        if (box.get_n_children() > 0)
            section.addMenuItem(staticItem(box, 'fpa-card-item'));
    }

    /** Content row with the gear as last element, aligned to the top (like mpris-label). */
    _card(content, onSettings) {
        const card = new St.BoxLayout({style_class: 'fpa-card', x_expand: true});
        card.add_child(content);
        if (onSettings)
            card.add_child(this._settingsButton(onSettings));
        return card;
    }

    _row(iconName, styleClass, text, hint) {
        const row = new St.BoxLayout({style_class: `fpa-row ${styleClass}`, x_expand: true});
        row.add_child(new St.Icon({icon_name: iconName, style_class: 'fpa-row-icon'}));
        row.add_child(label(text, 'fpa-row-text', {wrap: true}));
        if (hint)
            row.add_child(label(hint, 'fpa-row-hint'));
        return row;
    }

    /** Second line of a slot: detail (e.g. '65 W') and offered current ('max 1.5 A' in yellow). */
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

    _settingsButton(onSettings) {
        const button = new St.Button({
            style_class: 'fpa-settings-button',
            child: new St.Icon({icon_name: 'emblem-system-symbolic'}),
            y_align: Clutter.ActorAlign.START,
            can_focus: true,
            accessible_name: _('Settings'),
        });
        button.connect('clicked', onSettings);
        return button;
    }

    _cardIcon(slot, status) {
        return new St.Icon({gicon: this._ext.gicon(slot.icon), style_class: `fpa-card-icon fpa-${status}`});
    }

    _name(slot) {
        return `${slot.name}${slot.guess ? '?' : ''}`;
    }

    // Layout: laptop sketch – slots sit at their real position.
    _laptop(slots, findings, sides) {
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
        body.add_child(new St.Widget({
            style_class: 'fpa-laptop-touchpad',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            y_expand: true,
        }));
        row.add_child(side(sides.left, true));
        row.add_child(body);
        row.add_child(side(sides.right, false));
        return row;
    }

    // Layout: compact list – one row per slot, findings in the row.
    _list(slots, findings, sides) {
        const list = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-list'});
        for (const s of [...sides.left, ...sides.right]) {
            const slot = slots[s];
            const own = findings.filter(f => f.slot === s);
            const status = slotStatus(slot, own);
            const row = new St.BoxLayout({style_class: 'fpa-list-row', x_expand: true});
            row.add_child(label(`${s} ${positionGlyph(s, sides)}`, 'fpa-list-pos'));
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
            if (slot.card) {
                right.add_child(new St.Icon({
                    icon_name: STATUS_ICON[worst ?? 'ok'],
                    style_class: `fpa-status-icon fpa-${worst ?? 'ok'}`,
                }));
            }
            row.add_child(right);
            list.add_child(row);
        }
        return list;
    }

    // Layout: flat tiles, left and right side as columns.
    _tiles(slots, findings, sides) {
        const grid = new St.BoxLayout({style_class: 'fpa-tiles', x_expand: true});
        for (const column of [sides.left, sides.right]) {
            const col = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-tiles-col'});
            for (const s of column) {
                const slot = slots[s];
                const status = slotStatus(slot, findings.filter(f => f.slot === s));
                const tile = new St.BoxLayout({style_class: `fpa-tile fpa-tile-${status}`, x_expand: true});
                tile.add_child(label(String(s), 'fpa-tile-num'));
                const icon = this._cardIcon(slot, status);
                icon.y_align = Clutter.ActorAlign.CENTER;
                tile.add_child(icon);
                // Vertically centred: a lone name sits in the middle, with a second line it moves up.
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
        return grid;
    }
}

/**
 * Slots for the top bar: one card icon per slot, left and right side separated.
 * Styles: plain (no frame), pill (frame), dots (neutral icons, status dot below).
 */
export function buildPanelPorts(ext, box, slots, findings, style, sides) {
    box.destroy_all_children();
    box.style_class = `fpa-panel-ports fpa-panel-${style}`;
    for (const group of [sides.left, sides.right]) {
        if (group === sides.right)
            box.add_child(new St.Widget({style_class: 'fpa-panel-divider', y_align: Clutter.ActorAlign.CENTER}));
        const g = new St.BoxLayout({style_class: 'fpa-panel-group'});
        for (const s of group) {
            const status = slotStatus(slots[s], findings.filter(f => f.slot === s));
            const colored = style !== 'dots' || status === 'empty';
            const icon = new St.Icon({
                gicon: ext.gicon(slots[s].icon),
                style_class: `system-status-icon fpa-panel-port${colored ? ` fpa-${status}` : ''}`,
            });
            if (style === 'dots' && (status === 'error' || status === 'warning')) {
                // Only slots with a problem get the dot – and thus shift up; all others stay centred.
                const cell = new St.BoxLayout({orientation: VERTICAL, style_class: 'fpa-panel-cell', y_align: Clutter.ActorAlign.CENTER});
                cell.add_child(icon);
                cell.add_child(new St.Widget({style_class: `fpa-panel-dot fpa-dot-${status}`, x_align: Clutter.ActorAlign.CENTER}));
                g.add_child(cell);
            } else {
                g.add_child(icon);
            }
        }
        box.add_child(g);
    }
}
