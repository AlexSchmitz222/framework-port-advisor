// Tests für extension/rules.js – ausführen mit:  node --test tests/
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {evaluate as evaluateFor, suggestLayout as suggestLayoutFor} from '../extension/rules.js';

const M = JSON.parse(readFileSync(new URL('../extension/models/laptop13-amd7040.json', import.meta.url)));
const evaluate = st => evaluateFor(st, M);
const suggestLayout = st => suggestLayoutFor(st, M);

const state = slots => ({slots});
const ids = findings => findings.map(f => `${f.id}@${f.slot}`);

test('leere Slots ergeben keine Befunde', () => {
    assert.deepEqual(evaluate(state({})), []);
});

test('HDMI in Slot 2 ist ein Fehler, Vorschlag bevorzugt freie Display-Slots', () => {
    const f = evaluate(state({2: {card: 'hdmi'}, 1: {card: 'usb-c'}}));
    assert.deepEqual(ids(f), ['display-unsupported@2']);
    assert.equal(f[0].severity, 'error');
    assert.deepEqual(f[0].suggestSlots, [3, 4, 1]);
});

test('DisplayPort in Slot 1, 3, 4 ist ok', () => {
    for (const s of [1, 3, 4])
        assert.deepEqual(evaluate(state({[s]: {card: 'displayport'}})), []);
});

test('USB-C-Monitor (DP-Alt-Mode) in Slot 2 ist ein Fehler', () => {
    const f = evaluate(state({2: {card: 'usb-c', device: {displayAltMode: true}}}));
    assert.deepEqual(ids(f), ['display-unsupported@2']);
});

test('USB-A in Slot 1 und 3 warnt wegen Standby-Verbrauch, in 2 und 4 nicht', () => {
    assert.deepEqual(ids(evaluate(state({1: {card: 'usb-a'}, 3: {card: 'usb-a'}}))),
        ['usb-a-power@1', 'usb-a-power@3']);
    assert.deepEqual(evaluate(state({2: {card: 'usb-a'}, 4: {card: 'usb-a'}})), []);
});

test('USB4-Gerät in Slot 2/4 warnt, in 1/3 nicht', () => {
    assert.deepEqual(ids(evaluate(state({4: {card: 'usb-c', device: {usb4: true}}}))), ['usb4-limited@4']);
    assert.deepEqual(evaluate(state({3: {card: 'usb-c', device: {usb4: true}}})), []);
});

test('zwei Geräte mit > 1,5 A: Warnung zum 3-A-Budget + Hinweis für den begrenzten Port', () => {
    const f = evaluate(state({
        1: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 3000}},
        4: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 1500}},
    }));
    assert.deepEqual(ids(f), ['current-budget@null', 'current-budget-limited@4']);
    assert.match(f[0].message, /Aktuell hat Slot 1 die 3 A/);
});

test('ein Gerät mit 3 A allein ist ok', () => {
    assert.deepEqual(evaluate(state({
        1: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 3000}},
    })), []);
});

test('suggestLayout: HDMI aus Slot 2 und USB-A aus Slot 1 werden getauscht', () => {
    const r = suggestLayout(state({1: {card: 'usb-a'}, 2: {card: 'hdmi'}, 3: {card: 'usb-c'}, 4: {card: 'ethernet'}}));
    assert.equal(r.improves, true);
    assert.deepEqual(r.findings, []);
    assert.deepEqual(r.moves.sort((a, b) => a.to - b.to), [
        {card: 'hdmi', from: 2, to: 1},
        {card: 'usb-a', from: 1, to: 2},
    ]);
});

test('suggestLayout: bereits optimale Belegung bleibt unverändert', () => {
    const r = suggestLayout(state({1: {card: 'hdmi'}, 2: {card: 'usb-a'}, 3: {card: 'usb-c'}, 4: {card: 'usb-a'}}));
    assert.equal(r.improves, false);
    assert.deepEqual(r.moves, []);
});

test('suggestLayout: zwei Display-Karten + zwei USB-A → Displays nach 1/3 oder 4, USB-A nach 2/4', () => {
    const r = suggestLayout(state({1: {card: 'usb-a'}, 2: {card: 'hdmi'}, 3: {card: 'usb-a'}, 4: {card: 'displayport'}}));
    assert.ok(r.findings.every(f => f.severity !== 'error'));
    assert.equal(r.slots[2].card, 'usb-a');
});

test('hängender Port: 1,5 A ohne Grund → Warnung; mit 3-A-Gerät woanders → keine', () => {
    const stuck = evaluate(state({4: {card: null, device: {offeredMa: 1500}}, 1: {card: null, device: {offeredMa: 3000}}}));
    assert.deepEqual(ids(stuck), ['port-stuck@4']);
    assert.equal(stuck[0].short, 'Slot 4 bietet nur 1,5 A');
    const busy = evaluate(state({
        1: {card: 'usb-c', device: {laptopIsSource: true, requestedMa: 3000, offeredMa: 3000}},
        4: {card: null, device: {offeredMa: 1500}},
    }));
    assert.deepEqual(ids(busy), []);
});

test('hängender Port: Netzteil-Slot zählt nicht', () => {
    assert.deepEqual(evaluate(state({3: {card: 'usb-c', device: {laptopIsSink: true, offeredMa: 1500, chargeW: 65}}})), []);
});

test('schwaches Netzteil (15 W) → Warnung, 65 W → ok', () => {
    assert.deepEqual(ids(evaluate(state({3: {card: 'usb-c', device: {laptopIsSink: true, chargeW: 15}}}))), ['charger-weak@3']);
    assert.deepEqual(evaluate(state({3: {card: 'usb-c', device: {laptopIsSink: true, chargeW: 65}}})), []);
});

test('USB-3-Gerät mit 480 Mbit/s → Warnung; USB-2-Gerät (HDMI-Karte) nicht', () => {
    const f = evaluate(state({2: {card: 'ethernet', device: {usbDevices: [{name: 'Ethernet', version: 3.2, speed: 480}]}}}));
    assert.deepEqual(ids(f), ['usb-slow@2']);
    assert.equal(f[0].short, 'Ethernet in Slot 2: nur USB 2');
    assert.deepEqual(evaluate(state({1: {card: 'hdmi', device: {usbDevices: [{name: 'HDMI', version: 2.01, speed: 12}]}}})), []);
    assert.deepEqual(evaluate(state({2: {card: 'ethernet', device: {usbDevices: [{name: 'Ethernet', version: 3.2, speed: 5000}]}}})), []);
});

test('Empfehlung trennt Slots mit Mittelpunkt', () => {
    const [f] = evaluate(state({2: {card: 'hdmi'}}));
    assert.equal(f.hint, 'Slot 1 · 3 · 4');
});
