// Darstellung – gemeinsam genutzt vom Panel-Menü und der Kachel in den Schnelleinstellungen.

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CARDS, SEVERITY} from './rules.js';
import {formatRate} from './standby.js';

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
    for (const sev of [SEVERITY.ERROR, SEVERITY.WARNING, SEVERITY.INFO])
        if (findings.some(f => f.severity === sev))
            return sev;
    return null;
}

/** Status eines Slots: error | warning | info | ok | empty */
export function slotStatus(slot, findings) {
    return worstSeverity(findings) ?? (slot.card ? 'ok' : 'empty');
}

export function staticItem(child, styleClass = null) {
    const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: styleClass});
    item.add_child(child);
    return item;
}

/** Lage eines Slots als Pfeil: links/rechts, oben (vorderster Eintrag)/unten (letzter)/Mitte. */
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

/** Kurzfassung für Untertitel (Schnelleinstellungen): „Alles optimal“, „1 Problem“ … */
export function summary(findings) {
    const problems = findings.filter(f => f.severity !== SEVERITY.INFO).length;
    if (problems === 0)
        return 'Alles optimal';
    return problems === 1 ? '1 Problem' : `${problems} Probleme`;
}

/** Umsteck-Vorschlag als Einzeiler: Tausch zweier Slots oder einzelne Züge. */
function describeMoves(moves) {
    if (moves.length === 2 && moves[0].from === moves[1].to && moves[0].to === moves[1].from)
        return `Tauschen: Slot ${moves[0].from} ↔ ${moves[0].to}`;
    return moves.map(m => `${CARDS[m.card]?.label ?? m.card} ${m.from}→${m.to}`).join(' · ');
}

/**
 * Baut den Menüinhalt (Slots + Befunde + Standby-Zeile) in eine PopupMenuSection.
 * onSettings: Callback fürs Zahnrad; ohne Callback kein Zahnrad.
 */
export class ContentRenderer {
    constructor(ext, settings) {
        this._ext = ext;
        this._settings = settings;
    }

    fill(section, result, {onSettings = null} = {}) {
        const {slots, findings, layout, warnings, standby, sides} = result;
        section.removeAll();

        if (result.unsupported) {
            const box = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-unsupported'});
            box.add_child(label('Dieses Modell wird noch nicht unterstützt', 'fpa-unsupported-title', {wrap: true}));
            box.add_child(label(result.unsupported, 'fpa-note', {wrap: true}));
            box.add_child(label('Ein Profil lässt sich mit tools/probe.py erstellen – siehe README.', 'fpa-note', {wrap: true}));
            const card = new St.BoxLayout({style_class: 'fpa-card', x_expand: true});
            card.add_child(box);
            if (onSettings)
                card.add_child(this._settingsButton(onSettings));
            section.addMenuItem(staticItem(card, 'fpa-card-item'));
            return;
        }

        for (const w of warnings)
            section.addMenuItem(staticItem(label(w, 'fpa-note fpa-warning', {wrap: true, expand: true}), 'fpa-card-item'));

        const style = this._settings.get_string('popup-layout');
        const view = style === 'list' ? this._list(slots, findings, sides)
            : style === 'laptop' ? this._laptop(slots, findings, sides)
                : this._tiles(slots, findings, sides);
        // Wie bei mpris-label: Zahnrad als letztes Element der Inhaltszeile, oben ausgerichtet.
        const card = new St.BoxLayout({style_class: 'fpa-card', x_expand: true});
        view.x_expand = true;
        card.add_child(view);
        if (onSettings)
            card.add_child(this._settingsButton(onSettings));
        section.addMenuItem(staticItem(card, 'fpa-card-item'));

        const recommend = this._settings.get_boolean('recommendations');
        // In der Liste stehen Slot-Befunde schon in der Zeile.
        const listed = style === 'list' ? findings.filter(f => f.slot === null) : findings;
        const box = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'fpa-findings'});
        for (const f of listed)
            box.add_child(this._row(STATUS_ICON[f.severity], `fpa-${f.severity}`, f.short ?? f.message, recommend ? f.hint : null));
        if (recommend && this._settings.get_boolean('swap-suggestion') && layout.improves && layout.moves.length > 0)
            box.add_child(this._row('view-refresh-symbolic', 'fpa-move', describeMoves(layout.moves), null));
        if (findings.length === 0)
            box.add_child(this._row(STATUS_ICON.ok, 'fpa-ok', 'Alles optimal gesteckt', null));
        if (standby)
            box.add_child(this._row('night-light-symbolic', 'fpa-standby',
                `Standby zuletzt: ${formatRate(standby.rate)}`, `${standby.hours.toLocaleString('de-DE')} h`));
        if (box.get_n_children() > 0)
            section.addMenuItem(staticItem(box, 'fpa-card-item'));
    }

    _row(iconName, styleClass, text, hint) {
        const row = new St.BoxLayout({style_class: `fpa-row ${styleClass}`, x_expand: true});
        row.add_child(new St.Icon({icon_name: iconName, style_class: 'fpa-row-icon'}));
        row.add_child(label(text, 'fpa-row-text', {wrap: true}));
        if (hint)
            row.add_child(label(styleClass === 'fpa-standby' ? hint : `→ ${hint}`, 'fpa-row-hint'));
        return row;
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

    _settingsButton(onSettings) {
        const button = new St.Button({
            style_class: 'fpa-settings-button',
            child: new St.Icon({icon_name: 'emblem-system-symbolic'}),
            y_align: Clutter.ActorAlign.START,
            can_focus: true,
            accessible_name: 'Einstellungen',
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

    // Layout: Laptop-Skizze – Slots sitzen an ihrer echten Position.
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
        body.add_child(new St.Widget({style_class: 'fpa-laptop-touchpad', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END, y_expand: true}));
        row.add_child(side(sides.left, true));
        row.add_child(body);
        row.add_child(side(sides.right, false));
        return row;
    }

    // Layout: Kompakte Liste – eine Zeile pro Slot, Probleme direkt in der Zeile.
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
            if (slot.card)
                right.add_child(new St.Icon({icon_name: STATUS_ICON[worst ?? 'ok'], style_class: `fpa-status-icon fpa-${worst ?? 'ok'}`}));
            row.add_child(right);
            list.add_child(row);
        }
        return list;
    }

    // Layout: flache Kacheln 2×2 in Laptop-Anordnung.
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
        return grid;
    }
}

/**
 * Slots für die Top-Bar: ein Kartensymbol je Slot, linke und rechte Seite getrennt.
 * Stile: plain (ohne Rahmen), pill (Rahmen), dots (neutrale Symbole, Statuspunkt darunter).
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
            const icon = new St.Icon({
                gicon: ext.gicon(slots[s].icon),
                style_class: `system-status-icon fpa-panel-port ${style === 'dots' && status !== 'empty' ? '' : `fpa-${status}`}`,
            });
            if (style === 'dots') {
                const cell = new St.BoxLayout({orientation: VERTICAL, style_class: 'fpa-panel-cell', y_align: Clutter.ActorAlign.CENTER});
                cell.add_child(icon);
                cell.add_child(new St.Widget({
                    style_class: `fpa-panel-dot fpa-dot-${status === 'error' || status === 'warning' ? status : 'none'}`,
                    x_align: Clutter.ActorAlign.CENTER,
                }));
                g.add_child(cell);
            } else {
                g.add_child(icon);
            }
        }
        box.add_child(g);
    }
}
