// SPDX-License-Identifier: GPL-2.0-or-later
// Tests for extension/detect.js – test data follows diagnostics/probe-20261128-221915.
// Expected strings are German: the tests run with po/de.po (see german.mjs).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {detect as detectFor} from '../extension/core/detect.js';
import {evaluate as evaluateFor, suggestLayout as suggestLayoutFor} from '../extension/core/rules.js';
import {useGerman} from './german.mjs';

useGerman();

const M = JSON.parse(readFileSync(new URL('../extension/models/laptop13-amd7040.json', import.meta.url)));
const detect = (snapshot, memory) => detectFor(snapshot, M, memory);
const evaluate = st => evaluateFor(st, M);
const suggestLayout = st => suggestLayoutFor(st, M);

const emptyPort = {partner: false, powerRole: 'sink', offeredMa: 3000, partnerPd: null, partnerSinkMa: null, altmodes: []};
const ports = over => ({port0: emptyPort, port1: emptyPort, port2: emptyPort, port3: emptyPort, ...over});
const source = (extra = {}) => ({...emptyPort, partner: true, powerRole: 'source', partnerPd: false, ...extra});
const snap = (typec = {}, usb = [], psy = {}) => ({typec: ports(typec), usb, psy, product: 'Laptop 13 (AMD Ryzen 7040Series)'});

test('everything empty', () => {
    const r = detect(snap());
    for (const s of [1, 2, 3, 4]) {
        assert.equal(r.slots[s].card, null);
        assert.equal(r.slots[s].kind, 'empty');
        assert.equal(r.slots[s].name, '—');
    }
    assert.deepEqual(evaluate(r.state), []);
});

test('Ethernet in slot 2 (port2, usb2-port2)', () => {
    const r = detect(snap({port2: source()}, [{name: '2-2', id: '0bda:8156', product: 'USB 10/100/1G/2.5G LAN', speed: '5000', rootPort: 'usb2-port2'}]));
    assert.equal(r.slots[2].card, 'ethernet');
    assert.equal(r.slots[2].name, 'Ethernet');
    assert.equal(r.slots[2].guess, false);
});

test('SD card in slot 1 (port3, usb8-port1)', () => {
    const r = detect(snap({port3: source()}, [{name: '8-1', id: '32ac:0009', speed: '5000', rootPort: 'usb8-port1'}]));
    assert.equal(r.slots[1].card, 'sd');
});

test('HDMI: first detected by USB id, then from memory', () => {
    const typec = {port2: source({partnerPd: true, partnerSinkMa: 680})};
    const r1 = detect(snap(typec, [{name: '1-2', id: '32ac:0002', speed: '12', rootPort: 'usb1-port2'}]));
    assert.equal(r1.slots[2].card, 'hdmi');
    assert.equal(r1.memory[2].card, 'hdmi');

    const r2 = detect(snap(typec), r1.memory);           // USB device gone again
    assert.equal(r2.slots[2].card, 'hdmi');
    assert.equal(r2.slots[2].guess, false);
    assert.deepEqual(evaluate(r2.state).map(f => f.id), ['display-unsupported']);

    const r3 = detect(snap(), r2.memory);                // card removed
    assert.equal(r3.slots[2].card, null);
    assert.equal(r3.memory[2], undefined);
});

test('HDMI without memory (extension started after plugging in): guessed from 680 mA', () => {
    const r = detect(snap({port1: source({partnerPd: true, partnerSinkMa: 680})}));
    assert.equal(r.slots[4].card, 'hdmi');
    assert.equal(r.slots[4].guess, true);
    assert.equal(r.slots[4].name, 'HDMI');
});

test('USB-A card without device in slot 3 → standby warning', () => {
    const r = detect(snap({port0: source()}));
    assert.equal(r.slots[3].card, 'usb-a');
    assert.deepEqual(evaluate(r.state).map(f => `${f.id}@${f.slot}`), ['usb-a-power@3']);
});

test('charger in slot 4 → charging at 65 W', () => {
    const r = detect(snap({port1: {...emptyPort, partner: true, powerRole: 'sink', partnerPd: true}}, [],
        {port1: {online: true, voltageUv: 20000000, currentMaxUa: 3250000}}));
    assert.equal(r.slots[4].name, 'Netzteil');
    assert.equal(r.slots[4].detail, '65 W');
    assert.equal(r.state.slots[4].device.chargeW, 65);
});

test('3 A device in slot 1 → no finding, current shown', () => {
    const r = detect(snap({port3: source({partnerSinkMa: 3000})}));
    assert.equal(r.slots[1].card, 'usb-c');
    assert.equal(r.slots[1].name, 'Gerät');
    assert.deepEqual(r.slots[1].current, {text: '3 A', level: 'high'});
    assert.equal(r.slots[1].detail, null);
    assert.deepEqual(evaluate(r.state), []);
});

test('unknown USB device behind a card', () => {
    const r = detect(snap({port1: source()}, [{name: '1-1', id: '0781:5581', product: 'Ultra', speed: '480', rootPort: 'usb1-port1'}]));
    assert.equal(r.slots[4].card, 'unknown');
    assert.equal(r.slots[4].name, 'Ultra');
    assert.equal(r.slots[4].guess, false);   // named by the device itself, no '?'
});

test('overall: HDMI in 2, USB-A in 1 → suggest swapping', () => {
    const r = detect(snap({port2: source({partnerSinkMa: 680}), port3: source()}));
    const layout = suggestLayout(r.state);
    assert.equal(layout.improves, true);
    assert.deepEqual(layout.findings, []);
});

test('memory expires when the partner changes (swap without pause)', () => {
    const hdmi = {port3: source({partnerPd: true, partnerSinkMa: 680})};
    const r1 = detect(snap(hdmi, [{name: '7-1', id: '32ac:0002', speed: '12', rootPort: 'usb7-port1'}]));
    assert.equal(r1.slots[1].card, 'hdmi');
    const r2 = detect(snap({port3: source()}), r1.memory);   // now a USB-A card
    assert.equal(r2.slots[1].card, 'usb-a');
});

test('current: slot with 3 A device shows "3 A", slot offering 1.5 A shows "max 1.5 A"', () => {
    const r = detect(snap({
        port3: source({partnerSinkMa: 3000, offeredMa: 3000}),     // slot 1: device holds 3 A
        port1: {...emptyPort, offeredMa: 1500},                     // slot 4: empty, only 1.5 A
    }));
    assert.deepEqual(r.slots[1].current, {text: '3 A', level: 'high'});
    assert.deepEqual(r.slots[4].current, {text: 'max 1,5 A', level: 'limited'});
    assert.equal(r.slots[2].current, null);
});

