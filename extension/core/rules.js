// SPDX-License-Identifier: GPL-2.0-or-later
//
// Rules: which expansion card belongs in which slot?
//
// Model-independent – slot matrix, current limits etc. come from the model profile
// (extension/models/*.json, see model.js). The matrix itself is taken from Framework's
// knowledge base article "Expansion Card Functionality" for the respective model.
//
// Pure ES module without GNOME imports: runs in gjs (extension) and node (tests).

import {N_, _, format, number} from './i18n.js';
import {slotIds} from './model.js';

/** Below this charging power (W) a charger counts as too weak, unless the profile says otherwise. */
export const DEFAULT_CHARGER_MIN_W = 45;

/** Card types and what they need from a slot. Labels are translated when used. */
export const CARDS = Object.freeze({
    'usb-c':       {label: 'USB-C'},
    'usb-a':       {label: 'USB-A'},
    'hdmi':        {label: 'HDMI', needsDisplay: true},
    'displayport': {label: 'DisplayPort', needsDisplay: true},
    'ethernet':    {label: 'Ethernet'},
    'sd':          {label: 'SD'},
    'microsd':     {label: 'MicroSD'},
    'storage':     {label: N_('Storage')},
    'audio':       {label: N_('Audio')},
    'unknown':     {label: N_('unknown')},
});

export function cardLabel(card) {
    return CARDS[card] ? _(CARDS[card].label) : card;
}

export const SEVERITY = Object.freeze({ERROR: 'error', WARNING: 'warning', INFO: 'info'});

/*
 * Input state (built by detect.js from sysfs):
 *
 * {
 *   slots: {
 *     1: {
 *       card: 'usb-a' | 'hdmi' | … | null,   // null = empty / not detectable
 *       device: {                             // what is attached to/through the card
 *         usb4: bool,               // USB4/Thunderbolt device
 *         displayAltMode: bool,     // partner offers DP alt mode (SVID ff01)
 *         laptopIsSource: bool,     // laptop powers the device
 *         laptopIsSink: bool,       // laptop is being charged
 *         requestedMa: number,      // current requested by the device (PD sink caps)
 *         offeredMa: number,        // current offered by the port (source caps)
 *         chargeW: number,          // charging power when laptopIsSink
 *         usbDevices: [{name, version, speed}],
 *       },
 *     },
 *   },
 * }
 *
 * evaluate() returns [{id, severity, slot, short, hint, message, suggestion, suggestSlots?}]:
 * short/hint are one-liners for menu and notifications, message/suggestion the long form.
 */

function freeSlots(state, m) {
    return slotIds(m).filter(s => !state.slots?.[s]?.card);
}

function slotsWhere(m, pred) {
    return slotIds(m).filter(s => pred(m.slots[s]));
}

/** Compact list for one-liners: [1, 3, 4] → '1 · 3 · 4' */
export function joinSlots(list) {
    return [...list].sort((a, b) => a - b).join(' · ');
}

/** Slot list for sentences: '1 (top left), 3 (top right) or 4 (bottom right)' */
function sentenceSlots(list, m) {
    const names = list.map(s => format(_('%d (%s)'), s, _(m.slots[s].label)));
    if (names.length <= 1)
        return names.join('');
    return format(_('%s or %s'), names.slice(0, -1).join(', '), names.at(-1));
}

/** Target slots, free ones first. */
function rankTargets(state, m, candidates, self) {
    const free = freeSlots(state, m);
    return candidates
        .filter(s => s !== self)
        .sort((a, b) => Number(!free.includes(a)) - Number(!free.includes(b)) || a - b);
}

function needsDisplay(slot) {
    return Boolean(CARDS[slot.card]?.needsDisplay || slot.device?.displayAltMode);
}

/** Every rule returns 0..n findings. */
export const RULES = [
    {
        id: 'display-unsupported',
        check(state, m) {
            const out = [];
            for (const s of slotIds(m)) {
                const slot = state.slots?.[s];
                if (!slot?.card || m.slots[s].display || !needsDisplay(slot))
                    continue;
                const targets = rankTargets(state, m, slotsWhere(m, c => c.display), s);
                const what = CARDS[slot.card]?.needsDisplay ? cardLabel(slot.card) : _('Monitor');
                out.push({
                    id: this.id, severity: SEVERITY.ERROR, slot: s,
                    short: format(_('%s in slot %d: no picture'), what, s),
                    hint: format(_('Slot %s'), joinSlots(targets)),
                    message: format(_('%s in slot %d (%s) gets no picture – this slot has no display output.'),
                        what, s, _(m.slots[s].label)),
                    suggestion: format(_('Use slot %s instead.'), sentenceSlots(targets, m)),
                    suggestSlots: targets,
                });
            }
            return out;
        },
    },
    {
        id: 'usb4-limited',
        check(state, m) {
            const out = [];
            for (const s of slotIds(m)) {
                const slot = state.slots?.[s];
                if (!slot?.device?.usb4 || m.slots[s].usb === 'usb4')
                    continue;
                const targets = rankTargets(state, m, slotsWhere(m, c => c.usb === 'usb4'), s);
                out.push({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: format(_('USB4 in slot %d: USB 3.2 only'), s),
                    hint: format(_('Slot %s'), joinSlots(targets)),
                    message: format(_('The USB4/Thunderbolt device in slot %d (%s) only runs at USB 3.2.'),
                        s, _(m.slots[s].label)),
                    suggestion: format(_('For full USB4 speed use slot %s.'), sentenceSlots(targets, m)),
                    suggestSlots: targets,
                });
            }
            return out;
        },
    },
    {
        id: 'usb-a-power',
        check(state, m) {
            const out = [];
            for (const s of slotIds(m)) {
                const slot = state.slots?.[s];
                if (slot?.card !== 'usb-a' || !m.slots[s].usbAHighPower)
                    continue;
                const targets = rankTargets(state, m, slotsWhere(m, c => !c.usbAHighPower), s);
                out.push({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: format(_('USB-A in slot %d: higher standby drain'), s),
                    hint: format(_('Slot %s'), joinSlots(targets)),
                    message: format(_('USB-A card in slot %d (%s): the retimers draw more power here, which shortens standby time.'),
                        s, _(m.slots[s].label)),
                    suggestion: format(_('Better use slot %s.'), sentenceSlots(targets, m)),
                    suggestSlots: targets,
                });
            }
            return out;
        },
    },
    {
        // Only a few ports (usually one) can deliver the high current at a time – first come, first served.
        id: 'current-budget',
        check(state, m) {
            const out = [];
            const C = m.current;
            const powered = slotIds(m)
                .map(s => ({s, d: state.slots?.[s]?.device}))
                .filter(({d}) => d?.laptopIsSource);
            const wantsHigh = powered.filter(({d}) => (d.requestedMa ?? 0) > C.defaultMa);
            const holder = powered.find(({d}) => (d.offeredMa ?? 0) >= C.highMa && (d.requestedMa ?? 0) > C.defaultMa);
            const high = number(C.highMa / 1000, 1), low = number(C.defaultMa / 1000, 1);

            if (wantsHigh.length > C.highPowerPorts) {
                const list = wantsHigh.map(({s}) => s);
                out.push({
                    id: this.id, severity: SEVERITY.WARNING, slot: null, slots: list,
                    short: format(_('Slots %s want %s A – only one gets it'), joinSlots(list), high),
                    hint: holder ? format(_('slot %d has it'), holder.s) : null,
                    message: format(_('Devices in slot %s want more than %s A, but only one port gets %s A (first come, first served).'),
                        sentenceSlots(list, m), low, high),
                    suggestion: _('Power one device externally or charge them one after another.'),
                });
            }
            for (const {s, d} of wantsHigh) {
                if (holder && holder.s !== s && (d.offeredMa ?? C.defaultMa) <= C.defaultMa) {
                    out.push({
                        id: `${this.id}-limited`, severity: SEVERITY.INFO, slot: s,
                        short: format(_('Slot %d: %s A only'), s, low),
                        hint: format(_('slot %d has the %s A'), holder.s, high),
                        message: format(_('Slot %d is limited to %s A because slot %d already holds the %s A (device wants %d mA).'),
                            s, low, holder.s, high, d.requestedMa),
                        suggestion: format(_('Unplug the device in slot %d briefly – then slot %d can negotiate %s A.'),
                            holder.s, s, high),
                    });
                }
            }
            return out;
        },
    },
    {
        // A slot offers less than the high current although no other slot holds it – a typical
        // sign of a stuck port controller. Fixed by cutting the embedded controller's power: the
        // BIOS battery disconnect (only suggested where the profile confirms it via
        // biosBatteryDisconnect), a mainboard reset or briefly unplugging the battery.
        id: 'port-stuck',
        check(state, m) {
            const C = m.current;
            const slots = slotIds(m).map(s => ({s, d: state.slots?.[s]?.device}));
            const budgetTaken = slots.some(({d}) => d?.laptopIsSource && (d.requestedMa ?? 0) > C.defaultMa);
            if (budgetTaken)
                return [];
            return slots
                .filter(({d}) => d && !d.laptopIsSink && d.offeredMa !== null && d.offeredMa !== undefined &&
                                 d.offeredMa < C.highMa)
                .map(({s, d}) => ({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: format(_('Slot %d only offers %s A'), s, number(d.offeredMa / 1000, 1)),
                    hint: m.biosBatteryDisconnect ? _('disconnect battery in BIOS') : _('mainboard reset'),
                    message: format(_('Slot %d (%s) only offers %d mA although no other slot holds the high current. The port controller is probably stuck.'),
                        s, _(m.slots[s].label), d.offeredMa),
                    suggestion: m.biosBatteryDisconnect
                        ? _('Disconnect the battery in the BIOS setup – the laptop turns back on when the charger is connected. Otherwise reset the mainboard or briefly unplug the battery.')
                        : _('Reset the mainboard (see the manufacturer\'s guide) or briefly unplug the battery.'),
                }));
        },
    },
    {
        id: 'charger-weak',
        check(state, m) {
            const minW = m.chargerMinW ?? DEFAULT_CHARGER_MIN_W;
            return slotIds(m)
                .map(s => ({s, d: state.slots?.[s]?.device}))
                .filter(({d}) => d?.laptopIsSink && d.chargeW !== null && d.chargeW !== undefined && d.chargeW < minW)
                .map(({s, d}) => ({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: format(_('Charger in slot %d: only %d W'), s, d.chargeW),
                    hint: _('check cable/charger'),
                    message: format(_('The charger in slot %d only delivers %d W – the laptop charges slowly or not at all.'), s, d.chargeW),
                    suggestion: format(_('Use a charger with at least %d W and a cable rated for it.'), minW),
                }));
        },
    },
    {
        id: 'usb-slow',
        check(state, m) {
            const out = [];
            for (const s of slotIds(m)) {
                for (const u of state.slots?.[s]?.device?.usbDevices ?? []) {
                    if (!(u.version >= 3 && u.speed && u.speed <= 480))
                        continue;
                    out.push({
                        id: this.id, severity: SEVERITY.WARNING, slot: s,
                        short: format(_('%s in slot %d: USB 2 only'), u.name, s),
                        hint: _('replug'),
                        message: format(_('%s in slot %d supports USB 3 but only runs at %d Mbit/s.'), u.name, s, u.speed),
                        suggestion: _('Replug the card or cable (cables also flipped), or try another cable.'),
                    });
                }
            }
            return out;
        },
    },
];

/** Apply all rules; findings sorted by severity, then slot. */
export function evaluate(state, model) {
    const order = {[SEVERITY.ERROR]: 0, [SEVERITY.WARNING]: 1, [SEVERITY.INFO]: 2};
    return RULES.flatMap(r => r.check(state, model))
        .sort((a, b) => order[a.severity] - order[b.severity] || (a.slot ?? 0) - (b.slot ?? 0));
}

// ---------------------------------------------------------------------------
// Suggest the best arrangement
// ---------------------------------------------------------------------------

const PENALTY = {error: 1000, warning: 10, info: 1, move: 0.1};

function* permutations(arr) {
    if (arr.length <= 1) {
        yield arr.slice();
        return;
    }
    for (let i = 0; i < arr.length; i++) {
        const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
        for (const p of permutations(rest))
            yield [arr[i], ...p];
    }
}

function score(state, current, model) {
    let total = 0;
    for (const f of evaluate(state, model))
        total += PENALTY[f.severity] ?? 0;
    for (const s of slotIds(model)) {
        const now = state.slots[s];
        const before = current.slots?.[s];
        if ((now?.card ?? null) !== (before?.card ?? null))
            total += PENALTY.move;
    }
    return total;
}

/**
 * Best arrangement of the plugged cards (all permutations: 24 for 4 slots, 720 for 6).
 * On a tie the arrangement with the fewest moves wins.
 *
 * @returns {{slots: object, findings: Array, moves: Array<{card, from, to}>, improves: boolean}}
 */
export function suggestLayout(current, model) {
    const ids = slotIds(model);
    const contents = ids.map(s => current.slots?.[s] ?? null);
    let best = null;
    for (const perm of permutations(ids.map((_s, i) => i))) {
        const slots = {};
        ids.forEach((s, i) => (slots[s] = contents[perm[i]]));
        const sc = score({...current, slots}, current, model);
        if (!best || sc < best.score)
            best = {score: sc, slots, perm};
    }
    const moves = [];
    ids.forEach((to, i) => {
        const from = ids[best.perm[i]];
        const item = contents[best.perm[i]];
        if (from !== to && item?.card)
            moves.push({card: item.card, from, to});
    });
    return {
        slots: best.slots,
        findings: evaluate({...current, slots: best.slots}, model),
        moves,
        improves: best.score < score(current, current, model),
    };
}
