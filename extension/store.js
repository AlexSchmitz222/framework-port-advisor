// SPDX-License-Identifier: GPL-2.0-or-later
//
// Small JSON store in $XDG_STATE_HOME/framework-port-advisor/ (standby records, history,
// last measuring point). Written by the extension, read by the preferences window.

import GLib from 'gi://GLib';

export const STANDBY = 'standby.json';
export const EVENTS = 'events.json';
export const LAST_POINT = 'last-point.json';
const LIMITS = {[STANDBY]: 200, [EVENTS]: 300};

function dir() {
    return GLib.build_filenamev([GLib.get_user_state_dir(), 'framework-port-advisor']);
}

export function load(name) {
    try {
        const [ok, bytes] = GLib.file_get_contents(GLib.build_filenamev([dir(), name]));
        const data = ok ? JSON.parse(new TextDecoder().decode(bytes)) : [];
        return Array.isArray(data) ? data : [];
    } catch {
        return [];      // not written yet or damaged – start empty
    }
}

export function save(name, items) {
    try {
        GLib.mkdir_with_parents(dir(), 0o700);
        GLib.file_set_contents(GLib.build_filenamev([dir(), name]), JSON.stringify(items));
    } catch (e) {
        console.error(`[framework-port-advisor] cannot write ${name}: ${e}`);
    }
}

/** Appends an entry and drops the oldest ones above the limit. */
export function append(name, item) {
    const items = load(name);
    items.push(item);
    save(name, items.slice(-(LIMITS[name] ?? 200)));
}

export function clear(name) {
    save(name, []);
}
