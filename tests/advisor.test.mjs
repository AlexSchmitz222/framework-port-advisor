// SPDX-License-Identifier: GPL-2.0-or-later
//
// End-to-end tests of the desktop-independent core: fake sysfs trees (tools/fake_sysfs.py)
// → Advisor (extension/core/advisor.js) with node adapters instead of GLib.
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Advisor, STORE} from '../extension/core/advisor.js';
import {ORIGIN_BUNDLED, parseModels} from '../extension/core/model.js';
import {fakeClock, fs, memoryStore} from './node-platform.mjs';
import {useGerman} from './german.mjs';

useGerman();

const FAKE = fileURLToPath(new URL('../tools/fake_sysfs.py', import.meta.url));
const MODELS = new URL('../extension/models/', import.meta.url);
const {models} = parseModels(readdirSync(MODELS).filter(f => f.endsWith('.json'))
    .map(f => ({path: f, origin: ORIGIN_BUNDLED, text: readFileSync(new URL(f, MODELS), 'utf8')})));

/** Writes a fake sysfs tree for the arrangement into `root` (replacing what was there). */
function arrange(root, scenario, model = null) {
    rmSync(root, {recursive: true, force: true});
    execFileSync('python3', [FAKE, root, scenario, ...(model ? [model] : [])]);
}

function setup(scenario, model) {
    const root = mkdtempSync(join(tmpdir(), 'fpa-sys-'));
    arrange(root, scenario, model);
    const store = memoryStore();
    const clock = fakeClock();
    const advisor = new Advisor({fs, root, models, store, clock, bootId: 'boot-1'});
    return {root, store, clock, advisor};
}

const ids = findings => findings.map(f => `${f.id}@${f.slot}`);

test('advisor: detects cards and findings from a sysfs tree; unchanged result is reported as such', () => {
    const {advisor} = setup('1=usb-a 2=hdmi 3=charger 4=ethernet');
    const first = advisor.update();
    assert.equal(first.changed, true);
    assert.deepEqual(first.fresh, []);                 // nothing is "new" right after start
    assert.equal(first.result.slots[2].kind, 'hdmi');
    assert.equal(first.result.slots[3].detail, '65 W');
    assert.deepEqual(ids(first.result.findings), ['display-unsupported@2', 'usb-a-power@1']);
    assert.equal(first.result.hasProblems, true);
    assert.equal(advisor.update().changed, false);
});

test('advisor: new problems are returned once and written to the history with plug events', () => {
    const {root, store, advisor} = setup('1=hdmi 2=usb-a 3=charger 4=ethernet');
    advisor.update();
    arrange(root, '1=usb-a 2=hdmi 3=charger 4=ethernet');
    const {fresh} = advisor.update();
    assert.deepEqual(ids(fresh), ['display-unsupported@2', 'usb-a-power@1']);
    assert.deepEqual(advisor.update().fresh, []);      // reported only once
    const events = store.load(STORE.EVENTS);
    assert.deepEqual(events.filter(e => e.type === 'change').map(e => `${e.slot}:${e.from}→${e.to}`),
        ['1:hdmi→usb-a', '2:usb-a→hdmi']);
    assert.ok(events.some(e => e.type === 'error' && e.text === 'HDMI in Slot 2: kein Bild'));
});

test('advisor: hidden findings stay out of result and notifications but go to the history', () => {
    const {root, store, advisor} = setup('1=empty 2=empty 3=empty 4=empty');
    const hideStuck = f => f.id !== 'port-stuck';
    advisor.update({isVisible: hideStuck});
    // slot 4 (port1) suddenly only offers 1.5 A without any device holding the budget
    writeFileSync(join(root, 'class/typec/port1/usb_power_delivery/source-capabilities/1:fixed_supply/maximum_current'), '1500mA\n');
    const {result, fresh} = advisor.update({isVisible: hideStuck});
    assert.deepEqual(ids(result.findings), []);
    assert.deepEqual(fresh, []);
    assert.ok(store.load(STORE.EVENTS).some(e => e.type === 'warning' && e.slot === 4));
    assert.deepEqual(ids(advisor.update().result.findings), ['port-stuck@4']);   // visible when not hidden
});

test('advisor: a standby between two updates is measured and shown', () => {
    const {root, store, clock, advisor} = setup('1=usb-a 2=empty 3=empty 4=empty');
    advisor.update();
    // 8 h asleep (monotonic clock stood still), battery 75.1 % → 67.1 %
    clock.advance(8 * 3600000, 1000);
    writeFileSync(join(root, 'class/power_supply/BAT1/charge_now'), `${Math.round(3741000 * 0.6712)}\n`);
    const {result} = advisor.update();
    const [record] = store.load(STORE.STANDBY);
    assert.equal(record.valid, true);
    assert.equal(record.hours, 8);
    assert.equal(record.rate, 1);
    assert.equal(record.layout, '1:usb-a 2:empty 3:empty 4:empty');
    assert.equal(result.standby.rate, 1);
});

test('advisor: the measuring point survives a restart of the frontend (same boot only)', () => {
    const {store, advisor, root} = setup('1=empty');
    advisor.update();
    advisor.savePoint();
    const again = new Advisor({fs, root, models, store, clock: fakeClock(), bootId: 'boot-1'});
    assert.ok(again._point);
    const otherBoot = new Advisor({fs, root, models, store, clock: fakeClock(), bootId: 'boot-2'});
    assert.equal(otherBoot._point, null);
});

test('advisor: a device without a profile gets no advice', () => {
    const {advisor} = setup('1=hdmi', 'unknown');
    const {result, fresh} = advisor.update();
    assert.equal(result.unsupported, 'Laptop 99 (test model)');
    assert.deepEqual(result.findings, []);
    assert.deepEqual(fresh, []);
});
