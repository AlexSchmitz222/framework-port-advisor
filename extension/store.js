// Kleine JSON-Ablage unter $XDG_STATE_HOME/framework-port-advisor/ (Standby-Messungen, Verlauf).
// Wird von der Extension geschrieben und vom Einstellungsfenster gelesen.

import GLib from 'gi://GLib';

export const STANDBY = 'standby.json';
export const EVENTS = 'events.json';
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
        return [];
    }
}

export function save(name, items) {
    try {
        GLib.mkdir_with_parents(dir(), 0o700);
        GLib.file_set_contents(GLib.build_filenamev([dir(), name]), JSON.stringify(items));
    } catch (e) {
        console.error(`[framework-port-advisor] ${name} nicht speicherbar: ${e}`);
    }
}

/** Eintrag anhängen, älteste Einträge über dem Limit verwerfen. */
export function append(name, item) {
    const items = load(name);
    items.push(item);
    save(name, items.slice(-(LIMITS[name] ?? 200)));
}

export function clear(name) {
    save(name, []);
}
