import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatRate, latest, layoutKey, layoutLabel, measurement, summarize} from '../extension/standby.js';

const H = 3600000;
/** Messpunkt: wallH = Wanduhr in h, monoH = monotone Uhr in h (steht im Standby still). */
const point = (wallH, monoH, percent, {kinds = {1: 'usb-a', 3: 'hdmi'}, ac = false, boot = 'b1'} = {}) =>
    ({wall: wallH * H, mono: monoH * H, percent, ac, kinds, boot});

test('Belegungsschlüssel und lesbare Form', () => {
    const key = layoutKey({1: 'usb-a', 2: 'empty', 3: 'hdmi', 4: 'empty'});
    assert.equal(key, '1:usb-a 2:empty 3:hdmi 4:empty');
    assert.equal(layoutLabel(key), 'USB-A in 1 · HDMI in 3');
    assert.equal(layoutLabel(layoutKey({})), 'alle Slots leer');
});

test('8 h Standby (monotone Uhr steht), 80 % → 72 % = 1 %/h', () => {
    const m = measurement(point(0, 0, 80), point(8.1, 0.1, 72));
    assert.equal(m.valid, true);
    assert.equal(m.rate, 1);
    assert.equal(m.hours, 8);
});

test('nur gesperrt, kein Standby (beide Uhren laufen) → keine Messung', () => {
    assert.equal(measurement(point(0, 0, 80), point(2, 2, 78)), null);
});

test('Neustart dazwischen (andere Boot-ID) → keine Messung', () => {
    assert.equal(measurement(point(0, 0, 80), point(8, 0, 72, {boot: 'b2'})), null);
});

test('ungültig: Netzteil, zu lange wach, Akku gestiegen', () => {
    assert.equal(measurement(point(0, 0, 80, {ac: true}), point(8, 0, 80)).reason, 'Netzteil angeschlossen');
    assert.equal(measurement(point(0, 0, 80), point(5, 1, 75)).reason, 'zu lange wach dazwischen');
    assert.equal(measurement(point(0, 0, 70), point(2, 0, 75)).reason, 'Akku nicht gesunken');
});

test('Zusammenfassung zeitgewichtet je Belegung, neueste zuerst', () => {
    const a = {kinds: {1: 'usb-a'}}, b = {kinds: {2: 'usb-a'}};
    const records = [
        measurement(point(0, 0, 90, a), point(8, 0, 82, a)),          // 1 %/h, 8 h
        measurement(point(24, 1, 80, a), point(26, 1, 76, a)),        // 2 %/h, 2 h
        measurement(point(48, 2, 90, b), point(58, 2, 86, b)),        // 0,4 %/h
        measurement(point(60, 3, 90, {...b, ac: true}), point(70, 3, 90, b)), // ungültig
    ];
    const s = summarize(records);
    assert.equal(s.length, 2);
    assert.equal(s[0].label, 'USB-A in 2');
    assert.equal(s[0].rate, 0.4);
    assert.equal(s[1].label, 'USB-A in 1');
    assert.equal(s[1].count, 2);
    assert.equal(s[1].rate, 1.2);                                    // 12 % / 10 h
    assert.equal(latest(records).layout, layoutKey(b.kinds));
    assert.equal(formatRate(0.4), '0,4 %/h');
});
