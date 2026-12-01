// SPDX-License-Identifier: GPL-2.0-or-later
//
// The advisor: one update cycle from sysfs to result, independent of any desktop.
//
//   snapshot → model profile → card detection → rules → layout suggestion
//   + standby measurement, history of plug events and problems, detection of new problems
//
// Everything platform-specific is injected:
//   fs     – file access for sysfs (see snapshot.js)
//   store  – {load(name) → array, save(name, array)} for persistent JSON lists
//   clock  – {now() → wall clock ms, monotonic() → monotonic clock ms}
//   models – parsed model profiles (model.js parseModels)
//   bootId – identifies the current boot (standby measurements never span a reboot)
//
// A frontend calls update() regularly, renders `result` when `changed` and notifies about
// `fresh` problems. It keeps no logic of its own.

import {_} from './i18n.js';
import {evaluate, suggestLayout} from './rules.js';
import {detect} from './detect.js';
import {matchModel, slotIds} from './model.js';
import {latest, measurement} from './standby.js';
import {readBattery, readSnapshot} from './snapshot.js';
import {hasProblems} from './present.js';

/** Names of the persistent lists. */
export const STORE = Object.freeze({
    STANDBY: 'standby.json',
    EVENTS: 'events.json',
    LAST_POINT: 'last-point.json',
});
const LIMITS = {[STORE.STANDBY]: 200, [STORE.EVENTS]: 300};

/** Appends an entry and drops the oldest ones above the limit. */
export function appendLimited(store, name, item) {
    const items = store.load(name);
    items.push(item);
    store.save(name, items.slice(-(LIMITS[name] ?? 200)));
}

export class Advisor {
    constructor({fs, root = '/sys', models, store, clock, bootId}) {
        this._fs = fs;
        this._root = root;
        this._models = models;
        this._store = store;
        this._clock = clock;
        this._bootId = bootId;

        this._memory = {};          // detection memory (e.g. HDMI after its USB device vanished)
        this._prevKinds = null;     // for plug events
        this._reported = null;      // problem keys of the previous update; null = first update
        this._signature = null;     // to tell whether the result changed
        const [point] = store.load(STORE.LAST_POINT);
        this._point = point?.boot === bootId ? point : null;
        this._standby = latest(store.load(STORE.STANDBY));
    }

    /**
     * One update cycle.
     * isVisible(finding) – findings the user turned off stay out of the result and of
     *                      `fresh`, but are still written to the history.
     * Returns {result, changed, fresh}.
     */
    update({isVisible = () => true} = {}) {
        const snapshot = readSnapshot(this._fs, this._root);
        const model = matchModel(this._models, snapshot.product);
        if (!model) {
            // Without a profile no advice – the slot matrix differs per model.
            const result = {
                unsupported: snapshot.product ?? _('unknown'),
                slots: {}, findings: [], layout: {moves: [], improves: false},
                standby: null, sides: {left: [], right: []},
            };
            return {result, changed: this._changed(result), fresh: []};
        }

        const detected = detect(snapshot, model, this._memory);
        this._memory = detected.memory;
        const all = evaluate(detected.state, model);
        this._trackStandby(snapshot, model, detected.slots);
        this._logPlugEvents(model, detected.slots);
        const fresh = this._newProblems(all);

        const result = {
            slots: detected.slots,
            findings: all.filter(isVisible),
            layout: suggestLayout(detected.state, model),
            standby: this._standby,
            sides: model.sides,
            hasProblems: hasProblems(all.filter(isVisible)),
        };
        return {result, changed: this._changed(result), fresh: fresh.filter(isVisible)};
    }

    /** Persists the last measuring point (call before the frontend shuts down, e.g. on lock). */
    savePoint() {
        if (this._point)
            this._store.save(STORE.LAST_POINT, [this._point]);
    }

    _changed(result) {
        const signature = JSON.stringify(result);
        const changed = signature !== this._signature;
        this._signature = signature;
        return changed;
    }

    // --- Standby measurement -------------------------------------------

    /** If there was a standby between the previous and this point, it is recorded. */
    _trackStandby(snapshot, model, slots) {
        const battery = readBattery(this._fs, this._root);
        if (!battery || !Number.isFinite(battery.percent))
            return;
        const now = {
            wall: this._clock.now(),
            mono: this._clock.monotonic(),
            boot: this._bootId,
            percent: battery.percent,
            ac: snapshot.acOnline || battery.status === 'Charging',
            kinds: Object.fromEntries(slotIds(model).map(s => [s, slots[s].kind])),
        };
        const record = measurement(this._point, now);
        if (record) {
            appendLimited(this._store, STORE.STANDBY, record);
            if (record.valid)
                this._standby = record;
        }
        this._point = now;
    }

    // --- History ---------------------------------------------------------

    _logPlugEvents(model, slots) {
        const kinds = Object.fromEntries(slotIds(model).map(s => [s, slots[s].kind]));
        if (this._prevKinds) {
            for (const s of Object.keys(kinds)) {
                const from = this._prevKinds[s], to = kinds[s];
                if (from && from !== to)
                    appendLimited(this._store, STORE.EVENTS, {time: this._clock.now(), slot: Number(s), type: 'change', from, to});
            }
        }
        this._prevKinds = kinds;
    }

    /** Problems that were not there in the previous update; they are written to the history. */
    _newProblems(findings) {
        const current = new Map(findings
            .filter(f => hasProblems([f]))
            .map(f => [`${f.id}@${f.slot}`, f]));
        const previous = this._reported;
        this._reported = new Set(current.keys());
        if (previous === null)
            return [];      // first update after start: nothing is "new"
        const fresh = [...current].filter(([key]) => !previous.has(key)).map(([, f]) => f);
        for (const f of fresh)
            appendLimited(this._store, STORE.EVENTS, {time: this._clock.now(), slot: f.slot, type: f.severity, text: f.short});
        return fresh;
    }
}
