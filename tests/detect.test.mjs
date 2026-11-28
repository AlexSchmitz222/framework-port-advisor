// Tests für extension/detect.js – Testdaten nach diagnostics/probe-20261128-221915.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {detect, slotmapMatches} from '../extension/detect.js';
import {evaluate, suggestLayout} from '../extension/rules.js';

const slotmap = JSON.parse(readFileSync(new URL('../extension/slotmap.json', import.meta.url)));

const emptyPort = {partner: false, powerRole: 'sink', offeredMa: 3000, partnerPd: null, partnerSinkMa: null, altmodes: []};
const ports = over => ({port0: emptyPort, port1: emptyPort, port2: emptyPort, port3: emptyPort, ...over});
const source = (extra = {}) => ({...emptyPort, partner: true, powerRole: 'source', partnerPd: false, ...extra});
const snap = (typec = {}, usb = [], psy = {}) => ({typec: ports(typec), usb, psy, product: 'Laptop 13 (AMD Ryzen 7040Series)'});

test('alles leer', () => {
    const r = detect(snap(), slotmap);
    for (const s of [1, 2, 3, 4]) {
        assert.equal(r.slots[s].card, null);
        assert.equal(r.slots[s].label, 'leer oder nicht erkennbar');
    }
    assert.deepEqual(evaluate(r.state), []);
});

test('Ethernet in Slot 2 (port2, usb2-port2)', () => {
    const r = detect(snap({port2: source()}, [{name: '2-2', id: '0bda:8156', product: 'USB 10/100/1G/2.5G LAN', speed: '5000', rootPort: 'usb2-port2'}]), slotmap);
    assert.equal(r.slots[2].card, 'ethernet');
    assert.equal(r.slots[2].label, 'Ethernet-Karte');
    assert.ok(r.slots[2].details.includes('USB 5 Gbit/s'));
});

test('SD-Karte in Slot 1 (port3, usb8-port1)', () => {
    const r = detect(snap({port3: source()}, [{name: '8-1', id: '32ac:0009', speed: '5000', rootPort: 'usb8-port1'}]), slotmap);
    assert.equal(r.slots[1].card, 'sd');
});

test('HDMI: erst per USB-ID erkannt, danach über das Gedächtnis', () => {
    const typec = {port2: source({partnerPd: true, partnerSinkMa: 680})};
    const r1 = detect(snap(typec, [{name: '1-2', id: '32ac:0002', speed: '12', rootPort: 'usb1-port2'}]), slotmap);
    assert.equal(r1.slots[2].card, 'hdmi');
    assert.equal(r1.memory[2].card, 'hdmi');

    const r2 = detect(snap(typec), slotmap, r1.memory);           // USB-Gerät wieder weg
    assert.equal(r2.slots[2].card, 'hdmi');
    assert.equal(r2.slots[2].confidence, 'sicher');
    assert.deepEqual(evaluate(r2.state).map(f => f.id), ['display-unsupported']);

    const r3 = detect(snap(), slotmap, r2.memory);                // Karte gezogen
    assert.equal(r3.slots[2].card, null);
    assert.equal(r3.memory[2], undefined);
});

test('HDMI ohne Gedächtnis (Extension nach dem Einstecken gestartet): vermutet über 680 mA', () => {
    const r = detect(snap({port1: source({partnerPd: true, partnerSinkMa: 680})}), slotmap);
    assert.equal(r.slots[4].card, 'hdmi');
    assert.equal(r.slots[4].confidence, 'vermutet');
    assert.match(r.slots[4].label, /HDMI\/DP-Karte \(vermutet\)/);
});

test('USB-A-Karte ohne Gerät in Slot 3 → Standby-Warnung', () => {
    const r = detect(snap({port0: source()}), slotmap);
    assert.equal(r.slots[3].card, 'usb-a');
    assert.deepEqual(evaluate(r.state).map(f => `${f.id}@${f.slot}`), ['usb-a-power@3']);
});

test('Netzteil in Slot 4 → lädt mit 65 W', () => {
    const r = detect(snap({port1: {...emptyPort, partner: true, powerRole: 'sink', partnerPd: true}}, [],
        {port1: {online: true, voltageUv: 20000000, currentMaxUa: 3250000}}), slotmap);
    assert.equal(r.slots[4].label, 'Netzteil');
    assert.equal(r.slots[4].details[0], 'lädt mit 20 V / 3,25 A (65 W)');
});

test('Gerät mit 3 A in Slot 1 → kein Befund, Strom in den Details', () => {
    const r = detect(snap({port3: source({partnerSinkMa: 3000})}), slotmap);
    assert.equal(r.slots[1].card, 'usb-c');
    assert.ok(r.slots[1].details.includes('Gerät möchte 3000 mA, Slot bietet 3000 mA'));
    assert.deepEqual(evaluate(r.state), []);
});

test('unbekanntes USB-Gerät hinter einer Karte', () => {
    const r = detect(snap({port1: source()}, [{name: '1-1', id: '0781:5581', product: 'Ultra', speed: '480', rootPort: 'usb1-port1'}]), slotmap);
    assert.equal(r.slots[4].card, 'unknown');
    assert.equal(r.slots[4].label, 'USB-Gerät: Ultra (vermutet)');
});

test('Gesamtbild: HDMI in 2, USB-A in 1 → Vorschlag tauschen', () => {
    const r = detect(snap({port2: source({partnerSinkMa: 680}), port3: source()}), slotmap);
    const layout = suggestLayout(r.state);
    assert.equal(layout.improves, true);
    assert.deepEqual(layout.findings, []);
});

test('Gedächtnis verfällt, wenn sich der Partner ändert (Tausch ohne Pause)', () => {
    const hdmi = {port3: source({partnerPd: true, partnerSinkMa: 680})};
    const r1 = detect(snap(hdmi, [{name: '7-1', id: '32ac:0002', speed: '12', rootPort: 'usb7-port1'}]), slotmap);
    assert.equal(r1.slots[1].card, 'hdmi');
    const r2 = detect(snap({port3: source()}), slotmap, r1.memory);   // jetzt USB-A-Karte
    assert.equal(r2.slots[1].card, 'usb-a');
});

test('Strom: Slot mit 3-A-Gerät zeigt „3 A“, Slot mit 1,5-A-Angebot „max 1,5 A“', () => {
    const r = detect(snap({
        port3: source({partnerSinkMa: 3000, offeredMa: 3000}),     // Slot 1: Gerät belegt 3 A
        port1: {...emptyPort, offeredMa: 1500},                     // Slot 4: leer, nur 1,5 A
    }), slotmap);
    assert.deepEqual(r.slots[1].current, {text: '3 A', level: 'high'});
    assert.deepEqual(r.slots[4].current, {text: 'max 1,5 A', level: 'limited'});
    assert.equal(r.slots[2].current, null);
});

test('slotmap-Modellprüfung', () => {
    assert.equal(slotmapMatches(snap(), slotmap), true);
    assert.equal(slotmapMatches({...snap(), product: 'Laptop 16'}, slotmap), false);
});
