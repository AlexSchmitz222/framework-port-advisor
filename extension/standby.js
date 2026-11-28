// Standby-Messung: Akkuverbrauch pro Stunde je Slot-Belegung.
//
// Reines ES-Modul ohne GNOME-Importe (testbar mit node). Die Extension hält vor
// dem Standby einen Punkt fest (Zeit, Akku-%, Netzteil, Belegung) und nach dem
// Aufwachen einen zweiten; measurement() macht daraus einen Datensatz.

import {KINDS} from './detect.js';

/** Kürzere Standbys sind zu ungenau (Akku-Auflösung, Aufwachphase). */
export const MIN_HOURS = 0.25;

/** Wachzeit zwischen den Messpunkten (gesperrt, aber nicht im Standby), die noch toleriert wird. */
export const MAX_AWAKE_HOURS = 1 / 6;

/** Belegung als Schlüssel, z. B. '1:usb-a 2:empty 3:hdmi 4:empty' (kinds: {slot: kind} aller Slots). */
export function layoutKey(kinds) {
    return Object.keys(kinds).map(Number).sort((a, b) => a - b)
        .map(s => `${s}:${kinds[s] ?? 'empty'}`).join(' ');
}

/** Lesbare Belegung, z. B. 'USB-A in 1 · HDMI in 3' (leere Slots weggelassen). */
export function layoutLabel(key) {
    const parts = key.split(' ')
        .filter(Boolean)
        .map(p => p.split(':'))
        .filter(([, kind]) => kind !== 'empty')
        .map(([slot, kind]) => `${KINDS[kind]?.name ?? kind} in ${slot}`);
    return parts.length ? parts.join(' · ') : 'alle Slots leer';
}

/**
 * Datensatz aus zwei Messpunkten {wall (ms, Wanduhr), mono (ms, monotone Uhr), boot (Boot-ID),
 * percent, ac (bool), kinds: {slot: kind}}.
 *
 * Die monotone Uhr steht während des Standbys still, die Wanduhr nicht – die Differenz
 * ist die geschlafene Zeit. Gibt null zurück, wenn dazwischen kein Standby lag.
 */
export function measurement(before, after) {
    if (!before || !after || before.boot !== after.boot)
        return null;
    const awakeMs = after.mono - before.mono;
    const sleptMs = (after.wall - before.wall) - awakeMs;
    const hours = sleptMs / 3600000;
    if (hours < MIN_HOURS)
        return null;
    const awakeHours = awakeMs / 3600000;
    const drop = before.percent - after.percent;
    let reason = null;
    if (before.ac || after.ac)
        reason = 'Netzteil angeschlossen';
    else if (awakeHours > Math.max(MAX_AWAKE_HOURS, hours * 0.1))
        reason = 'zu lange wach dazwischen';
    else if (!(drop >= 0))
        reason = 'Akku nicht gesunken';
    return {
        start: before.wall,
        end: after.wall,
        hours: round(hours, 2),
        drop: round(drop, 2),
        rate: round(drop / hours, 2),   // %/h
        layout: layoutKey(before.kinds ?? {}),
        valid: reason === null,
        reason,
    };
}

/** Gültige Messungen je Belegung zusammenfassen, zeitgewichteter Mittelwert. */
export function summarize(records) {
    const groups = new Map();
    for (const r of records.filter(x => x.valid)) {
        const g = groups.get(r.layout) ?? {layout: r.layout, label: layoutLabel(r.layout), count: 0, hours: 0, drop: 0, last: 0};
        g.count++;
        g.hours += r.hours;
        g.drop += r.drop;
        g.last = Math.max(g.last, r.end);
        groups.set(r.layout, g);
    }
    return [...groups.values()]
        .map(g => ({...g, hours: round(g.hours, 2), rate: round(g.drop / g.hours, 2)}))
        .sort((a, b) => b.last - a.last);
}

/** Letzte gültige Messung, für die Zeile im Menü. */
export function latest(records) {
    return records.filter(r => r.valid).sort((a, b) => b.end - a.end)[0] ?? null;
}

export function formatRate(rate) {
    return `${rate.toLocaleString('de-DE', {minimumFractionDigits: 1, maximumFractionDigits: 1})} %/h`;
}

function round(n, digits) {
    const f = 10 ** digits;
    return Math.round(n * f) / f;
}
