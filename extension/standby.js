// SPDX-License-Identifier: GPL-2.0-or-later
//
// Standby measurement: battery drain per hour for each slot arrangement.
//
// Pure ES module without GNOME imports (testable with node). The extension keeps a
// measuring point (wall clock, monotonic clock, battery %, AC, arrangement) and compares
// it with the next one; measurement() turns two points into a record.

import {N_, _, format, number} from './i18n.js';
import {kindName} from './detect.js';

/** Shorter standbys are too imprecise (battery resolution, wake-up phase). */
export const MIN_HOURS = 0.25;

/** Awake time between the two points (locked but not suspended) that is still tolerated. */
export const MAX_AWAKE_HOURS = 1 / 6;

/** Why a record was not counted. Stored as code, translated when shown. */
export const REASONS = Object.freeze({
    ac: N_('charger connected'),
    awake: N_('awake too long in between'),
    rose: N_('battery did not drop'),
});

export function reasonText(reason) {
    return REASONS[reason] ? _(REASONS[reason]) : reason;   // older records stored plain text
}

/** Arrangement as key, e.g. '1:usb-a 2:empty 3:hdmi 4:empty' (kinds: {slot: kind} of all slots). */
export function layoutKey(kinds) {
    return Object.keys(kinds).map(Number).sort((a, b) => a - b)
        .map(s => `${s}:${kinds[s] ?? 'empty'}`).join(' ');
}

/** Readable arrangement, e.g. 'USB-A in 1 · HDMI in 3' (empty slots omitted). */
export function layoutLabel(key) {
    const parts = key.split(' ')
        .filter(Boolean)
        .map(p => p.split(':'))
        .filter(([, kind]) => kind !== 'empty')
        .map(([slot, kind]) => format(_('%s in %s'), kindName(kind), slot));
    return parts.length ? parts.join(' · ') : _('all slots empty');
}

/**
 * Record from two measuring points {wall (ms), mono (ms, monotonic clock), boot (boot id),
 * percent, ac (bool), kinds: {slot: kind}}.
 *
 * The monotonic clock stands still while suspended, the wall clock does not – the
 * difference is the time spent asleep. Returns null if there was no standby in between.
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
        reason = 'ac';
    else if (awakeHours > Math.max(MAX_AWAKE_HOURS, hours * 0.1))
        reason = 'awake';
    else if (!(drop >= 0))
        reason = 'rose';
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

/** Valid records per arrangement, time-weighted average, newest first. */
export function summarize(records) {
    const groups = new Map();
    for (const r of records.filter(x => x.valid)) {
        const g = groups.get(r.layout) ?? {layout: r.layout, count: 0, hours: 0, drop: 0, last: 0};
        g.count++;
        g.hours += r.hours;
        g.drop += r.drop;
        g.last = Math.max(g.last, r.end);
        groups.set(r.layout, g);
    }
    return [...groups.values()]
        .map(g => ({...g, label: layoutLabel(g.layout), hours: round(g.hours, 2), rate: round(g.drop / g.hours, 2)}))
        .sort((a, b) => b.last - a.last);
}

/** Latest valid record, for the line in the menu. */
export function latest(records) {
    return records.filter(r => r.valid).sort((a, b) => b.end - a.end)[0] ?? null;
}

export function formatRate(rate) {
    return `${number(rate, 1, 1)} %/h`;
}

export function formatHours(hours) {
    return `${number(hours, 1)} h`;
}

function round(n, digits) {
    const f = 10 ** digits;
    return Math.round(n * f) / f;
}
