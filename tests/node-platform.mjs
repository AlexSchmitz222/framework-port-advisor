// SPDX-License-Identifier: GPL-2.0-or-later
//
// node implementations of the core's adapters (compare extension/gnome/platform.js) –
// shows that the core runs outside GNOME and lets the tests drive the whole pipeline.
import {existsSync, readFileSync, readdirSync} from 'node:fs';

export const fs = {
    read(path) {
        try {
            return readFileSync(path, 'utf8').trim();
        } catch {
            return null;
        }
    },
    list(path) {
        try {
            return readdirSync(path);
        } catch {
            return [];
        }
    },
    exists: path => existsSync(path),
};

/** In-memory store with the same interface as the GLib one. */
export function memoryStore() {
    const data = new Map();
    return {
        load: name => structuredClone(data.get(name) ?? []),
        save: (name, items) => data.set(name, structuredClone(items)),
    };
}

/** Controllable clock: advance(wallMs, monoMs) simulates time, e.g. a standby. */
export function fakeClock() {
    let wall = Date.parse('2026-12-01T22:00:00'), mono = 1000;
    return {
        now: () => wall,
        monotonic: () => mono,
        advance(wallMs, monoMs = wallMs) {
            wall += wallMs;
            mono += monoMs;
        },
    };
}
