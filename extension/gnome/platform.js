// SPDX-License-Identifier: GPL-2.0-or-later
//
// GLib implementations of the adapters the core expects (see core/advisor.js):
// file access (fs), persistent JSON lists (store) and clocks.
//
// File reads are synchronous on purpose: a sysfs snapshot reads a few dozen small kernel
// attributes generated in memory and takes about 1–2 ms.

import GLib from 'gi://GLib';

const decoder = new TextDecoder();

export const fs = {
    read(path) {
        try {
            const [ok, bytes] = GLib.file_get_contents(path);
            return ok ? decoder.decode(bytes).trim() : null;
        } catch {
            return null;    // missing or unreadable (normal for absent devices)
        }
    },

    list(path) {
        let dir;
        try {
            dir = GLib.Dir.open(path, 0);
        } catch {
            return [];      // directory missing (e.g. no Type-C class on this machine)
        }
        const names = [];
        let name;
        while ((name = dir.read_name()) !== null)
            names.push(name);
        dir.close();
        return names;
    },

    exists(path) {
        return GLib.file_test(path, GLib.FileTest.EXISTS);
    },
};

/** JSON lists in $XDG_STATE_HOME/framework-port-advisor/. */
export const store = {
    dir() {
        return GLib.build_filenamev([GLib.get_user_state_dir(), 'framework-port-advisor']);
    },

    load(name) {
        try {
            const [ok, bytes] = GLib.file_get_contents(GLib.build_filenamev([this.dir(), name]));
            const data = ok ? JSON.parse(decoder.decode(bytes)) : [];
            return Array.isArray(data) ? data : [];
        } catch {
            return [];      // not written yet or damaged – start empty
        }
    },

    save(name, items) {
        try {
            GLib.mkdir_with_parents(this.dir(), 0o700);
            GLib.file_set_contents(GLib.build_filenamev([this.dir(), name]), JSON.stringify(items));
        } catch (e) {
            console.error(`[framework-port-advisor] cannot write ${name}: ${e}`);
        }
    },
};

export const clock = {
    now: () => Date.now(),
    monotonic: () => GLib.get_monotonic_time() / 1000,
};

export function bootId() {
    return fs.read('/proc/sys/kernel/random/boot_id');
}
