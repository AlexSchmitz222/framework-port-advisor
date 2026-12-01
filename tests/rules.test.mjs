// SPDX-License-Identifier: GPL-2.0-or-later
// Tests for extension/rules.js – run with: npm test
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {evaluate as evaluateFor, suggestLayout as suggestLayoutFor} from '../extension/core/rules.js';
import {useGerman} from './german.mjs';

useGerman();

const M = JSON.parse(readFileSync(new URL('../extension/models/laptop13-amd7040.json', import.meta.url)));
const evaluate = st => evaluateFor(st, M);
const suggestLayout = st => suggestLayoutFor(st, M);

const state = slots => ({slots});
const ids = findings => findings.map(f => `${f.id}@${f.slot}`);

test('empty slots give no findings', () => {
    assert.deepEqual(evaluate(state({})), []);
});

test('HDMI in slot 2 is an error, suggestion prefers free display slots', () => {
    const f = evaluate(state({2: {card: 'hdmi'}, 1: {card: 'usb-c'}}));
    assert.deepEqual(ids(f), ['display-unsupported@2']);
    assert.equal(f[0].severity, 'error');
    assert.deepEqual(f[0].suggestSlots, [3, 4, 1]);
});

test('DisplayPort in slot 1, 3, 4 is fine', () => {
    for (const s of [1, 3, 4])
        assert.deepEqual(evaluate(state({[s]: {card: 'displayport'}})), []);
});

test('USB-C monitor (DP alt mode) in slot 2 is an error', () => {
    const f = evaluate(state({2: {card: 'usb-c', device: {displayAltMode: true}}}));
    assert.deepEqual(ids(f), ['display-unsupported@2']);
});

test('USB-A in slot 1 and 3 warns about standby drain, in 2 and 4 not', () => {
    assert.deepEqual(ids(evaluate(state({1: {card: 'usb-a'}, 3: {card: 'usb-a'}}))),
        ['usb-a-power@1', 'usb-a-power@3']);
    assert.deepEqual(evaluate(state({2: {card: 'usb-a'}, 4: {card: 'usb-a'}})), []);
});

test('USB4 device in slot 2/4 warns, in 1/3 not', () => {
    assert.deepEqual(ids(evaluate(state({4: {card: 'usb-c', device: {usb4: true}}}))), ['usb4-limited@4']);
    assert.deepEqual(evaluate(state({3: {card: 'usb-c', device: {usb4: true}}})), []);
});

test('two devices wanting > 1.5 A: budget warning + hint for the limited port', () => {
    const f = evaluate(state({
        1: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 3000}},
        4: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 1500}},
    }));
    assert.deepEqual(ids(f), ['current-budget@null', 'current-budget-limited@4']);
    assert.equal(f[0].short, 'Slot 1 · 4 wollen 3 A – nur einer bekommt sie');
    assert.equal(f[0].hint, 'hat: Slot 1');
});

test('a single 3 A device is fine', () => {
    assert.deepEqual(evaluate(state({
        1: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 3000}},
    })), []);
});

test('suggestLayout: swaps HDMI from slot 2 and USB-A from slot 1', () => {
    const r = suggestLayout(state({1: {card: 'usb-a'}, 2: {card: 'hdmi'}, 3: {card: 'usb-c'}, 4: {card: 'ethernet'}}));
    assert.equal(r.improves, true);
    assert.deepEqual(r.findings, []);
    assert.deepEqual(r.moves.sort((a, b) => a.to - b.to), [
        {card: 'hdmi', from: 2, to: 1},
        {card: 'usb-a', from: 1, to: 2},
    ]);
});

test('suggestLayout: an optimal arrangement stays unchanged', () => {
    const r = suggestLayout(state({1: {card: 'hdmi'}, 2: {card: 'usb-a'}, 3: {card: 'usb-c'}, 4: {card: 'usb-a'}}));
    assert.equal(r.improves, false);
    assert.deepEqual(r.moves, []);
});

test('suggestLayout: two display cards + two USB-A → displays to 1/3 or 4, USB-A to 2/4', () => {
    const r = suggestLayout(state({1: {card: 'usb-a'}, 2: {card: 'hdmi'}, 3: {card: 'usb-a'}, 4: {card: 'displayport'}}));
    assert.ok(r.findings.every(f => f.severity !== 'error'));
    assert.equal(r.slots[2].card, 'usb-a');
});

test('stuck port: 1.5 A without reason → warning; with a 3 A device elsewhere → none', () => {
    const stuck = evaluate(state({4: {card: null, device: {offeredMa: 1500}}, 1: {card: null, device: {offeredMa: 3000}}}));
    assert.deepEqual(ids(stuck), ['port-stuck@4']);
    assert.equal(stuck[0].short, 'Slot 4 bietet nur 1,5 A');
    const busy = evaluate(state({
        1: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 3000}},
        4: {card: null, device: {offeredMa: 1500}},
    }));
    assert.deepEqual(ids(busy), []);
});

test('stuck port: charger slot does not count', () => {
    assert.deepEqual(evaluate(state({3: {card: 'usb-c', device: {laptopIsSink: true, offeredMa: 1500, chargeW: 65}}})), []);
});

test('weak charger (15 W) → warning, 65 W → fine', () => {
    assert.deepEqual(ids(evaluate(state({3: {card: 'usb-c', device: {laptopIsSink: true, chargeW: 15}}}))), ['charger-weak@3']);
    assert.deepEqual(evaluate(state({3: {card: 'usb-c', device: {laptopIsSink: true, chargeW: 65}}})), []);
});

test('USB 3 device at 480 Mbit/s → warning; USB 2 device (HDMI card) not', () => {
    const f = evaluate(state({2: {card: 'ethernet', device: {usbDevices: [{name: 'Ethernet', version: 3.2, speed: 480}]}}}));
    assert.deepEqual(ids(f), ['usb-slow@2']);
    assert.equal(f[0].short, 'Ethernet in Slot 2: nur USB 2');
    assert.deepEqual(evaluate(state({1: {card: 'hdmi', device: {usbDevices: [{name: 'HDMI', version: 2.01, speed: 12}]}}})), []);
    assert.deepEqual(evaluate(state({2: {card: 'ethernet', device: {usbDevices: [{name: 'Ethernet', version: 3.2, speed: 5000}]}}})), []);
});

test('recommendation separates slots with a middle dot', () => {
    const [f] = evaluate(state({2: {card: 'hdmi'}}));
    assert.equal(f.hint, 'Slot 1 · 3 · 4');
});

test('stuck port: BIOS advice only where the profile confirms it, battery unplug always as fallback', () => {
    const st = state({4: {card: null, device: {offeredMa: 1500}}});
    const [withBios] = evaluate(st);
    assert.equal(withBios.hint, 'Akku im BIOS trennen');
    assert.match(withBios.suggestion, /BIOS-Setup.*Akku kurz abklemmen/);
    const generic = {...M, biosBatteryDisconnect: undefined};
    const [without] = evaluateFor(st, generic);
    assert.equal(without.hint, 'Mainboard-Reset');
    assert.doesNotMatch(without.suggestion, /BIOS/);
    assert.match(without.suggestion, /Akku kurz abklemmen/);
});
