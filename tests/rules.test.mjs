// Tests für extension/rules.js – ausführen mit:  node --test tests/
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluate, suggestLayout} from '../extension/rules.js';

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
