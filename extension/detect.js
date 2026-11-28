// Kartenerkennung: sysfs-Schnappschuss + slotmap → Zustand für rules.js.
//
// Reines ES-Modul ohne GNOME-Importe (testbar mit node).
//
// Erkennungsmerkmale, gemessen mit tools/probe.py (diagnostics/probe-20261128-221915):
//   HDMI      32ac:0002 – USB-Gerät nur ~2 s nach dem Einstecken sichtbar, danach nur noch
//             ein Type-C-Partner, der 680 mA anfordert
//   SD        32ac:0009 – nur sichtbar, wenn eine SD-Karte/ein Adapter steckt
//   Ethernet  0bda:8156 (Realtek RTL8156)
//   USB-A     Type-C-Partner ohne PD-Anforderung und ohne USB-Gerät
//   USB-C     ohne angeschlossenes Gerät unsichtbar
//   DP-Alt-Mode wird von der Firmware nicht gemeldet → Display-Karten am Typ erkennen.

import {CARDS, SLOT_IDS, SLOTS} from './rules.js';

export const KNOWN_USB = Object.freeze({
    '32ac:0002': {card: 'hdmi'},
    '32ac:0003': {card: 'displayport', unverified: true},   // nicht selbst gemessen
    '32ac:0009': {card: 'sd'},
    '0bda:8156': {card: 'ethernet'},
});

/** Unterhalb dieser Anforderung (mA) gilt ein Partner ohne USB-Gerät als Display-Karte (HDMI: 680 mA). */
const DISPLAY_CARD_MAX_MA = 1000;

/**
 * Snapshot-Format (siehe sysfs.js):
 * {
 *   typec: {port0: {partner, powerRole: 'source'|'sink', offeredMa, partnerPd, partnerSinkMa, altmodes: [svid]}},
 *   usb:   [{name: '5-1', id: '32ac:0002', product, speed, rootPort: 'usb5-port1'}],
 *   psy:   {port0: {online, voltageUv, currentMaxUa}},
 *   product: 'Laptop 13 (AMD Ryzen 7040Series)',
 * }
 *
 * memory: {slot: card} – merkt sich z. B. die HDMI-Karte, nachdem ihr USB-Gerät verschwunden ist.
 *
 * @returns {{state, memory, slots: Object<number, {card, label, confidence, details: string[]}>}}
 */
export function detect(snapshot, slotmap, memory = {}) {
    const newMemory = {...memory};
    const stateSlots = {};
    const view = {};

    for (const s of SLOT_IDS) {
        const map = slotmap.slots?.[String(s)];
        const port = map?.typec_port;
        const t = port ? snapshot.typec?.[port] : null;
        const rootPorts = new Set(map?.usb_root_ports ?? []);
        const devs = (snapshot.usb ?? []).filter(d => rootPorts.has(d.rootPort));
        const psy = port ? snapshot.psy?.[port] : null;

        const partner = Boolean(t?.partner);
        const device = {
            laptopIsSource: partner && t.powerRole === 'source',
            laptopIsSink: partner && t.powerRole === 'sink',
            requestedMa: t?.partnerSinkMa ?? null,
            offeredMa: t?.offeredMa ?? null,
            displayAltMode: (t?.altmodes ?? []).includes('ff01'),
            usb4: false,   // Zuordnung USB4-Router → Slot noch nicht gemessen
        };

        let card = null, label, confidence = 'sicher';
        const details = [];
        const known = devs.map(d => ({dev: d, ...KNOWN_USB[d.id]})).find(k => k.card);

        if (!partner && devs.length === 0) {
            delete newMemory[s];
            label = 'leer oder nicht erkennbar';
            confidence = null;
        } else if (known) {
            card = known.card;
            label = `${CARDS[card].label}-Karte`;
            if (known.unverified)
                confidence = 'vermutet';
            newMemory[s] = card;
        } else if (newMemory[s] && partner) {
            card = newMemory[s];
            label = `${CARDS[card].label}-Karte`;
        } else if (device.laptopIsSink) {
            card = 'usb-c';
            label = 'Netzteil';
        } else if (devs.length > 0) {
            card = 'unknown';
            const d = devs[0];
            label = d.product ? `USB-Gerät: ${d.product}` : `USB-Gerät ${d.id}`;
            confidence = 'vermutet';
            details.push('über USB-A- oder USB-C-Karte');
        } else if (device.requestedMa && device.requestedMa < DISPLAY_CARD_MAX_MA) {
            card = 'hdmi';
            label = 'HDMI/DP-Karte';
            confidence = 'vermutet';
        } else if (device.requestedMa) {
            card = 'usb-c';
            label = 'USB-C-Gerät (wird geladen)';
            confidence = 'vermutet';
        } else if (device.laptopIsSource) {
            card = 'usb-a';
            label = 'USB-A-Karte';
            confidence = 'vermutet';
        } else {
            card = 'unknown';
            label = 'unbekannt';
            confidence = 'vermutet';
        }

        // Detailzeilen
        if (device.laptopIsSink && psy?.online) {
            const v = psy.voltageUv / 1e6, a = psy.currentMaxUa / 1e6;
            details.push(`lädt mit ${fmt(v, 0)} V / ${fmt(a, 2)} A (${fmt(v * a, 0)} W)`);
        } else if (device.laptopIsSink) {
            details.push('Laptop ist Senke, aber lädt nicht');
        }
        if (device.laptopIsSource && device.requestedMa)
            details.push(`Gerät möchte ${device.requestedMa} mA${device.offeredMa ? `, Slot bietet ${device.offeredMa} mA` : ''}`);
        const speed = Math.max(0, ...devs.map(d => Number(d.speed) || 0));
        if (speed >= 5000)
            details.push(`USB ${fmt(speed / 1000, 0)} Gbit/s`);
        if (confidence === 'vermutet')
            label += ' (vermutet)';

        stateSlots[s] = {card, device};
        view[s] = {card, label, confidence, details, capabilities: capabilities(s)};
    }

    return {state: {slots: stateSlots}, memory: newMemory, slots: view};
}

export function capabilities(s) {
    const c = SLOTS[s];
    return [c.usb === 'usb4' ? 'USB4' : 'USB 3.2', c.display ? 'Display' : 'kein Display', 'Laden'].join(' · ');
}

function fmt(n, digits) {
    return n.toLocaleString('de-DE', {minimumFractionDigits: digits, maximumFractionDigits: digits});
}

/** Prüft, ob die slotmap zum Gerät passt. */
export function slotmapMatches(snapshot, slotmap) {
    return !slotmap.model || !snapshot.product || slotmap.model === snapshot.product;
}
