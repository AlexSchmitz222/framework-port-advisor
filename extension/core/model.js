// SPDX-License-Identifier: GPL-2.0-or-later
//
// Model profiles: slot matrix, current limits and measured port mapping per Framework model.
//
// Pure ES module without GNOME imports (testable with node). Profiles are JSON files in
// extension/models/ (bundled) or ~/.config/framework-port-advisor/models/ (user profiles,
// which override bundled ones with the same id). Format: see README.

import {N_} from './i18n.js';

const USB_KINDS = ['usb4', 'usb3.2'];

/**
 * Slot labels used in profiles. Listed here so they end up in the translation template;
 * profiles may use other labels, which are then shown untranslated.
 */
export const SLOT_LABELS = [
    N_('top left'), N_('middle left'), N_('bottom left'),
    N_('top right'), N_('middle right'), N_('bottom right'),
];

/** Slot numbers of a profile, ascending. */
export function slotIds(model) {
    return Object.keys(model.slots).map(Number).sort((a, b) => a - b);
}

/** Profile for a DMI product name (/sys/class/dmi/id/product_name). */
export function matchModel(models, product) {
    if (!product)
        return null;
    return models.find(m => m.match.includes(product)) ?? null;
}

/** Checks a profile; returns a list of problems (empty = valid). Messages go to the log only. */
export function validateModel(m) {
    const errors = [];
    const need = (cond, msg) => cond || errors.push(msg);
    need(typeof m?.id === 'string' && m.id, 'id missing');
    need(typeof m?.name === 'string' && m.name, 'name missing');
    need(Array.isArray(m?.match) && m.match.length > 0, 'match (DMI product names) missing');
    need(m?.slots && Object.keys(m.slots).length > 0, 'slots missing');
    if (errors.length)
        return errors;

    const ids = slotIds(m);
    const sides = [...(m.sides?.left ?? []), ...(m.sides?.right ?? [])].sort((a, b) => a - b);
    need(JSON.stringify(sides) === JSON.stringify(ids), 'sides.left + sides.right must contain exactly all slots');
    need(m.biosBatteryDisconnect === undefined || typeof m.biosBatteryDisconnect === 'boolean',
        'biosBatteryDisconnect must be true or false');
    need(m.current?.defaultMa > 0 && m.current?.highMa > 0 && m.current?.highPowerPorts >= 0,
        'current {defaultMa, highMa, highPowerPorts} incomplete');
    const ports = new Set();
    for (const s of ids) {
        const slot = m.slots[s];
        need(typeof slot.label === 'string', `slot ${s}: label missing`);
        need(typeof slot.display === 'boolean', `slot ${s}: display (true/false) missing`);
        need(USB_KINDS.includes(slot.usb), `slot ${s}: usb must be ${USB_KINDS.join(' or ')}`);
        // Optional: only meaningful for Framework's USB-A card (retimers); missing = false.
        need(slot.usbAHighPower === undefined || typeof slot.usbAHighPower === 'boolean',
            `slot ${s}: usbAHighPower must be true or false`);
        need(/^port\d+$/.test(slot.typecPort ?? ''), `slot ${s}: typecPort (e.g. port0) missing`);
        need(Array.isArray(slot.usbRootPorts) && slot.usbRootPorts.length > 0, `slot ${s}: usbRootPorts missing`);
        need(!ports.has(slot.typecPort), `slot ${s}: typecPort ${slot.typecPort} used twice`);
        ports.add(slot.typecPort);
    }
    return errors;
}

export const ORIGIN_BUNDLED = 'bundled';
export const ORIGIN_USER = 'user';

/**
 * Turns profile files into the list of usable models. entries: [{path, text, origin}] in
 * load order – later entries (user profiles) override earlier ones with the same id.
 * Returns {models, problems: [{path, reason}]}; invalid files are skipped.
 */
export function parseModels(entries) {
    const byId = new Map();
    const problems = [];
    for (const {path, text, origin} of entries) {
        let model;
        try {
            model = JSON.parse(text);
        } catch (e) {
            problems.push({path, reason: `unreadable: ${e.message}`});
            continue;
        }
        const errors = validateModel(model);
        if (errors.length)
            problems.push({path, reason: errors.join('; ')});
        else
            byId.set(model.id, {...model, origin});
    }
    return {models: [...byId.values()], problems};
}
