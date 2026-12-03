// SPDX-License-Identifier: GPL-2.0-or-later
//
// Card detection: sysfs snapshot + model profile → state for rules.js and the UI.
//
// Pure ES module without GNOME imports (testable with node).
//
// Card signatures, measured on a Laptop 13 (AMD Ryzen 7040) with tools/probe.py
// (diagnostics/probe-20261128-221915). The cards themselves are the same on all models:
//   HDMI      32ac:0002 – the USB device is only visible for ~2 s after plugging in;
//             afterwards only a Type-C partner remains that requests 680 mA
//   SD        32ac:0009 – only visible while a memory card/adapter is inserted
//   Ethernet  0bda:8156 (Realtek RTL8156)
//   USB-A     Type-C partner without a PD request and without a USB device
//   USB-C     invisible without an attached device
//   The firmware does not report DP alt mode, so display cards are detected by type.

import {N_, _, number} from './i18n.js';
import {cardLabel} from './rules.js';
import {slotIds} from './model.js';

export const KNOWN_USB = Object.freeze({
    '32ac:0002': {card: 'hdmi'},
    '32ac:0003': {card: 'displayport', unverified: true},   // not measured
    '32ac:0009': {card: 'sd'},
    '0bda:8156': {card: 'ethernet'},
});

/** Short name and icon per detected kind (panel and compact layouts). Names are translated when used. */
export const KINDS = Object.freeze({
    'empty':       {name: '—',               icon: 'fpa-empty'},
    'hdmi':        {name: 'HDMI',            icon: 'fpa-hdmi'},
    'displayport': {name: 'DP',              icon: 'fpa-displayport'},
    'sd':          {name: 'SD',              icon: 'fpa-sd'},
    'microsd':     {name: 'microSD',         icon: 'fpa-sd'},
    'ethernet':    {name: 'Ethernet',        icon: 'fpa-ethernet'},
    'usb-a':       {name: 'USB-A',           icon: 'fpa-usb-a'},
    'usb-c':       {name: 'USB-C',           icon: 'fpa-usb-c'},
    'charger':     {name: N_('Charger'),     icon: 'fpa-power'},
    'device':      {name: N_('Device'),      icon: 'fpa-device'},
    'usb-device':  {name: N_('USB device'),  icon: 'fpa-usb-c'},
    'unknown':     {name: '?',               icon: 'fpa-unknown'},
});

export function kindName(kind) {
    return KINDS[kind] ? _(KINDS[kind].name) : kind;
}

/** Below this request (mA) a partner without a USB device counts as a display card (HDMI: 680 mA). */
const DISPLAY_CARD_MAX_MA = 1000;

/**
 * Snapshot format (see sysfs.js):
 * {
 *   typec: {port0: {partner, powerRole: 'source'|'sink', offeredMa, partnerPd, partnerSinkMa, altmodes: [svid]}},
 *   usb:   [{name: '5-1', id: '32ac:0002', product, speed, version, topLevel, rootPort: 'usb5-port1'}],
 *   psy:   {port0: {online, voltageUv, currentMaxUa}},
 *   product: 'Laptop 13 (AMD Ryzen 7040Series)',   // DMI, selects the model profile
 * }
 *
 * memory: {slot: {card, sig}} – remembers e.g. the HDMI card after its USB device disappeared.
 *         sig = power signature of the Type-C partner; when it changes, the memory expires.
 *
 * Per slot the view contains: card (for the rules), kind/name/icon, guess (true if only
 * inferred from power behaviour), detail (e.g. '65 W') and current ({text, level} or null).
 */
export function detect(snapshot, model, memory = {}) {
    const newMemory = {...memory};
    const stateSlots = {};
    const view = {};
    const C = model.current;

    for (const s of slotIds(model)) {
        const map = model.slots[s];
        const t = snapshot.typec?.[map.typecPort] ?? null;
        const rootPorts = new Set(map.usbRootPorts);
        const devs = (snapshot.usb ?? []).filter(d => rootPorts.has(d.rootPort));
        const psy = snapshot.psy?.[map.typecPort] ?? null;

        const partner = Boolean(t?.partner);
        const sig = partner ? `${t.powerRole}|${t.partnerPd}|${t.partnerSinkMa}` : null;
        if (newMemory[s] && newMemory[s].sig !== sig)
            delete newMemory[s];
        const device = {
            laptopIsSource: partner && t.powerRole === 'source',
            laptopIsSink: partner && t.powerRole === 'sink',
            requestedMa: t?.partnerSinkMa ?? null,
            offeredMa: t?.offeredMa ?? null,
            displayAltMode: (t?.altmodes ?? []).includes('ff01'),
            usb4: false,   // USB4 router → slot mapping not measured yet
            chargeW: partner && t.powerRole === 'sink' && psy?.online
                ? Math.round(psy.voltageUv * psy.currentMaxUa / 1e12) : null,
            usbDevices: devs.filter(d => d.topLevel !== false).map(d => ({
                id: d.id,
                name: KNOWN_USB[d.id] ? cardLabel(KNOWN_USB[d.id].card) : d.product ?? d.id,
                version: Number.parseFloat(d.version) || null,
                speed: Number(d.speed) || null,
            })),
        };

        let card = null, kind, guess = false, name = null;
        const known = devs.map(d => KNOWN_USB[d.id]).find(Boolean);

        if (!partner && devs.length === 0) {
            delete newMemory[s];
            kind = 'empty';
        } else if (known) {
            card = kind = known.card;
            guess = Boolean(known.unverified);
            newMemory[s] = {card, sig};
        } else if (newMemory[s] && partner) {
            card = kind = newMemory[s].card;
        } else if (device.laptopIsSink) {
            card = 'usb-c';
            kind = 'charger';
        } else if (devs.length > 0) {
            card = 'unknown';
            kind = 'usb-device';
            name = devs[0].product;         // e.g. 'Ultra' – more telling than 'USB device'
            // Not a guess: the device reported its own name over USB.
        } else if (device.requestedMa && device.requestedMa < DISPLAY_CARD_MAX_MA) {
            card = kind = 'hdmi';
            guess = true;
        } else if (device.requestedMa) {
            card = 'usb-c';
            kind = 'device';
            guess = true;
        } else if (device.laptopIsSource) {
            card = kind = 'usb-a';
            guess = true;
        } else {
            card = kind = 'unknown';
            guess = true;
        }

        // One short detail: charging power or (for charged devices) the current.
        let detail = null;
        if (device.chargeW !== null)
            detail = `${number(device.chargeW)} W`;
        else if (kind === 'device')
            detail = `${number(Math.min(device.requestedMa, device.offeredMa ?? Infinity) / 1000, 1)} A`;

        // Offered current: 'max 1.5 A' if the port offers less than the high current,
        // '3 A' if a device gets more than the default here (holds the budget).
        let current = null;
        if (!device.laptopIsSink && device.offeredMa !== null && device.offeredMa < C.highMa)
            current = {text: `max ${number(device.offeredMa / 1000, 1)} A`, level: 'limited'};
        else if (device.laptopIsSource && (device.requestedMa ?? 0) > C.defaultMa)
            current = {text: `${number(C.highMa / 1000, 1)} A`, level: 'high'};
        if (current?.level === 'high' && kind === 'device')
            detail = null;      // otherwise '3.0 A · 3 A'

        stateSlots[s] = {card, device};
        view[s] = {card, kind, name: name ?? kindName(kind), icon: KINDS[kind].icon, guess, detail, current};
    }

    return {state: {slots: stateSlots}, memory: newMemory, slots: view};
}
