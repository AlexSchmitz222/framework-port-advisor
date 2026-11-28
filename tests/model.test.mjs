// Tests für Modellprofile (extension/model.js) und modellunabhängige Regeln/Erkennung.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {matchModel, slotIds, validateModel} from '../extension/model.js';
import {evaluate, suggestLayout} from '../extension/rules.js';
import {detect} from '../extension/detect.js';

const dir = new URL('../extension/models/', import.meta.url);
const models = readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(new URL(f, dir))));

test('alle mitgelieferten Profile sind gültig und haben eindeutige ids', () => {
    assert.ok(models.length > 0);
    for (const m of models)
        assert.deepEqual(validateModel(m), [], m.id);
    assert.equal(new Set(models.map(m => m.id)).size, models.length);
});

test('Profilwahl über den DMI-Produktnamen', () => {
    assert.equal(matchModel(models, 'Laptop 13 (AMD Ryzen 7040Series)').id, 'laptop13-amd7040');
    assert.equal(matchModel(models, 'Laptop 16 (AMD Ryzen 7040 Series)'), null);
    assert.equal(matchModel(models, null), null);
});

test('validateModel findet typische Fehler', () => {
    const base = models[0];
    assert.match(validateModel({...base, sides: {left: [1], right: [3, 4]}}).join(), /sides/);
    const dup = structuredClone(base);
    dup.slots[2].typecPort = dup.slots[1].typecPort;
    assert.match(validateModel(dup).join(), /doppelt/);
    const badUsb = structuredClone(base);
    badUsb.slots[1].usb = 'usb5';
    assert.match(validateModel(badUsb).join(), /usb muss/);
    assert.match(validateModel({}).join(), /id fehlt/);
});

// Ausgedachtes Modell mit 6 Slots (nur zum Testen, keine echten Daten):
// prüft, dass Regeln, Layout-Vorschlag und Erkennung nicht von 4 Slots ausgehen.
const six = {
    id: 'test-6', name: 'Testmodell', match: ['Test 6'],
    sides: {left: [1, 2, 3], right: [4, 5, 6]},
    current: {defaultMa: 1500, highMa: 3000, highPowerPorts: 1},
    slots: Object.fromEntries([1, 2, 3, 4, 5, 6].map(s => [s, {
        label: `Slot ${s}`, charging: true, display: s !== 3, usb: s % 2 ? 'usb4' : 'usb3.2',
        usbAHighPower: false, typecPort: `port${s - 1}`, usbRootPorts: [`usb1-port${s}`, `usb2-port${s}`],
    }])),
};

test('6-Slot-Modell: gültig, Regeln und Layout-Vorschlag funktionieren', () => {
    assert.deepEqual(validateModel(six), []);
    assert.deepEqual(slotIds(six), [1, 2, 3, 4, 5, 6]);
    const state = {slots: {3: {card: 'hdmi'}, 5: {card: 'usb-a'}}};
    const f = evaluate(state, six);
    assert.deepEqual(f.map(x => `${x.id}@${x.slot}`), ['display-unsupported@3']);
    assert.equal(f[0].hint, 'Slot 1 · 2 · 4 · 5 · 6');
    const layout = suggestLayout(state, six);
    assert.equal(layout.improves, true);
    assert.deepEqual(layout.findings, []);
});

test('6-Slot-Modell: Erkennung über typecPort/usbRootPorts', () => {
    const port = (partner = false) => ({partner, powerRole: partner ? 'source' : 'sink', offeredMa: 3000,
        partnerPd: partner ? false : null, partnerSinkMa: null, altmodes: []});
    const typec = Object.fromEntries([0, 1, 2, 3, 4, 5].map(n => [`port${n}`, port(n === 5)]));
    const r = detect({typec, usb: [{name: '2-6', id: '0bda:8156', speed: '5000', rootPort: 'usb2-port6'}], psy: {}}, six);
    assert.equal(r.slots[6].card, 'ethernet');
    assert.equal(r.slots[1].card, null);
});
