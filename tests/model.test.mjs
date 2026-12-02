// SPDX-License-Identifier: GPL-2.0-or-later
// Tests for model profiles (extension/model.js) and model-independent rules/detection.
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {matchModel, slotIds, validateModel} from '../extension/core/model.js';
import {evaluate, suggestLayout} from '../extension/core/rules.js';
import {detect} from '../extension/core/detect.js';
import {useGerman} from './german.mjs';

useGerman();

const dir = new URL('../extension/models/', import.meta.url);
const models = readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(new URL(f, dir))));

test('all bundled profiles are valid and have unique ids', () => {
    assert.ok(models.length > 0);
    for (const m of models)
        assert.deepEqual(validateModel(m), [], m.id);
    assert.equal(new Set(models.map(m => m.id)).size, models.length);
});

test('profile is selected by DMI product name', () => {
    assert.equal(matchModel(models, 'Laptop 13 (AMD Ryzen 7040Series)').id, 'laptop13-amd7040');
    assert.equal(matchModel(models, 'Laptop 16 (AMD Ryzen 7040 Series)'), null);
    assert.equal(matchModel(models, null), null);
});

test('validateModel finds typical mistakes', () => {
    const base = models[0];
    assert.match(validateModel({...base, sides: {left: [1], right: [3, 4]}}).join(), /sides/);
    const dup = structuredClone(base);
    dup.slots[2].typecPort = dup.slots[1].typecPort;
    assert.match(validateModel(dup).join(), /used twice/);
    const badUsb = structuredClone(base);
    badUsb.slots[1].usb = 'usb5';
    assert.match(validateModel(badUsb).join(), /usb must/);
    assert.match(validateModel({}).join(), /id missing/);
    const noUsbA = structuredClone(base);
    delete noUsbA.slots[1].usbAHighPower;      // optional, e.g. for laptops without expansion cards
    assert.deepEqual(validateModel(noUsbA), []);
});

// Made-up model with 6 slots (test only, no real data): checks that rules,
// layout suggestion and detection do not assume 4 slots.
const six = {
    id: 'test-6', name: 'Testmodell', match: ['Test 6'],
    sides: {left: [1, 2, 3], right: [4, 5, 6]},
    current: {defaultMa: 1500, highMa: 3000, highPowerPorts: 1},
    slots: Object.fromEntries([1, 2, 3, 4, 5, 6].map(s => [s, {
        label: `Slot ${s}`, charging: true, display: s !== 3, usb: s % 2 ? 'usb4' : 'usb3.2',
        usbAHighPower: false, typecPort: `port${s - 1}`, usbRootPorts: [`usb1-port${s}`, `usb2-port${s}`],
    }])),
};

test('6-slot model: valid, rules and layout suggestion work', () => {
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

test('6-slot model: detection via typecPort/usbRootPorts', () => {
    const port = (partner = false) => ({partner, powerRole: partner ? 'source' : 'sink', offeredMa: 3000,
        partnerPd: partner ? false : null, partnerSinkMa: null, altmodes: []});
    const typec = Object.fromEntries([0, 1, 2, 3, 4, 5].map(n => [`port${n}`, port(n === 5)]));
    const r = detect({typec, usb: [{name: '2-6', id: '0bda:8156', speed: '5000', rootPort: 'usb2-port6'}], psy: {}}, six);
    assert.equal(r.slots[6].card, 'ethernet');
    assert.equal(r.slots[1].card, null);
});

test('translation: German .po is complete', async () => {
    const {execFileSync} = await import('node:child_process');
    const out = execFileSync('python3', [fileURLToPath(new URL('../tools/i18n.py', import.meta.url)), 'check'], {encoding: 'utf8'});
    assert.equal(out.trim(), '');
});

test('without translation: English source strings', async () => {
    const {setTranslator} = await import('../extension/core/i18n.js');
    setTranslator();
    const [f] = evaluate({slots: {2: {card: 'hdmi'}}}, models[0]);
    assert.equal(f.short, 'HDMI in slot 2: no picture');
    assert.equal(f.hint, 'Slot 1 · 3 · 4');
    useGerman();
});

test('language override: the compiled German catalog is parsed and used', async () => {
    const {execFileSync} = await import('node:child_process');
    const {mkdtempSync} = await import('node:fs');
    const {tmpdir} = await import('node:os');
    const {join} = await import('node:path');
    const {catalogTranslator, parseMo, setTranslator} = await import('../extension/core/i18n.js');
    // compile po/de.po into a temporary .mo with the project's own tool
    const moDir = mkdtempSync(join(tmpdir(), 'fpa-mo-'));
    execFileSync('python3', ['-c', `
import sys; sys.path.insert(0, ${JSON.stringify(fileURLToPath(new URL('../tools', import.meta.url)))})
import i18n; from pathlib import Path
po = Path(${JSON.stringify(fileURLToPath(new URL('../po/de.po', import.meta.url)))})
i18n.write_mo(Path(${JSON.stringify(moDir)}) / 'de.mo', 'Plural-Forms: nplurals=2; plural=(n != 1);\\n', i18n.parse_po(po)[1])
`]);
    const catalog = parseMo(new Uint8Array(readFileSync(join(moDir, 'de.mo'))));
    const [gettext, ngettext] = catalogTranslator(catalog);
    assert.equal(gettext('Settings'), 'Einstellungen');
    assert.equal(ngettext('%d problem', '%d problems', 1), '%d Problem');
    assert.equal(ngettext('%d problem', '%d problems', 3), '%d Probleme');
    assert.equal(gettext('not in the catalog'), 'not in the catalog');
    setTranslator(gettext, ngettext, 'de');
    const [f] = evaluate({slots: {2: {card: 'hdmi'}}}, models[0]);
    assert.equal(f.short, 'HDMI in Slot 2: kein Bild');
    useGerman();
});
