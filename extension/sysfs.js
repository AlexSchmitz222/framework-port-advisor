// SPDX-License-Identifier: GPL-2.0-or-later
//
// Reads sysfs (GJS) and returns a snapshot for detect.js.
//
// Synchronous on purpose: a snapshot reads a few dozen small kernel attributes and takes
// about 1–2 ms. sysfs attributes are generated in memory, so there is no disk I/O.

import GLib from 'gi://GLib';

const decoder = new TextDecoder();

export function readAttr(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes).trim() : null;
    } catch {
        return null;    // attribute missing or not readable (normal for absent devices)
    }
}

export function listDir(path) {
    let dir;
    try {
        dir = GLib.Dir.open(path, 0);
    } catch {
        return [];      // directory missing (e.g. no Type-C class on this machine)
    }
    const names = [];
    let name;
    while ((name = dir.read_name()) !== null)
        names.push(name);
    dir.close();
    return names;
}

const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

/** '[source] sink' → 'source' */
function selected(value) {
    const m = value?.match(/\[([^\]]+)\]/);
    return m ? m[1] : value ?? null;
}

/** Largest mA value of usb_power_delivery/<caps>/<entry>/<attr> (e.g. '3000mA'). */
function maxMa(capsDir, attr) {
    let max = null;
    for (const entry of listDir(capsDir)) {
        const m = readAttr(`${capsDir}/${entry}/${attr}`)?.match(/^(\d+)mA$/);
        if (m)
            max = Math.max(max ?? 0, Number(m[1]));
    }
    return max;
}

function readTypec(root) {
    const base = `${root}/class/typec`;
    const typec = {};
    for (const name of listDir(base)) {
        if (!/^port\d+$/.test(name))
            continue;
        const port = `${base}/${name}`;
        const partnerPath = `${base}/${name}-partner`;
        const partner = exists(partnerPath);
        typec[name] = {
            partner,
            powerRole: selected(readAttr(`${port}/power_role`)),
            dataRole: selected(readAttr(`${port}/data_role`)),
            offeredMa: maxMa(`${port}/usb_power_delivery/source-capabilities`, 'maximum_current'),
            partnerPd: partner ? readAttr(`${partnerPath}/supports_usb_power_delivery`) === 'yes' : null,
            partnerSinkMa: partner
                ? maxMa(`${partnerPath}/usb_power_delivery/sink-capabilities`, 'operational_current')
                : null,
            altmodes: partner
                ? listDir(partnerPath)
                    .filter(n => n.startsWith(`${name}-partner.`))
                    .map(n => (readAttr(`${partnerPath}/${n}/svid`) ?? '').toLowerCase().replace(/^0x/, ''))
                : [],
        };
    }
    return typec;
}

function readUsb(root) {
    const base = `${root}/bus/usb/devices`;
    const devices = [];
    for (const name of listDir(base)) {
        const m = name.match(/^(\d+)-(\d+)(?:\.[\d.]+)?$/);
        if (!m)
            continue;
        const dir = `${base}/${name}`;
        devices.push({
            name,
            id: `${readAttr(`${dir}/idVendor`)}:${readAttr(`${dir}/idProduct`)}`,
            product: readAttr(`${dir}/product`),
            speed: readAttr(`${dir}/speed`),
            version: readAttr(`${dir}/version`),       // supported USB version (bcdUSB), e.g. '3.20'
            topLevel: !name.includes('.'),             // directly on the root port, not behind a hub
            rootPort: `usb${m[1]}-port${m[2]}`,
        });
    }
    return devices;
}

function readPowerSupplies(root) {
    const base = `${root}/class/power_supply`;
    const psy = {};
    let acOnline = false;
    for (const name of listDir(base)) {
        const dir = `${base}/${name}`;
        if (readAttr(`${dir}/type`) === 'Mains' && readAttr(`${dir}/online`) === '1')
            acOnline = true;
        const m = name.match(/^ucsi-source-psy-.*?(\d+)$/);
        if (!m)
            continue;
        psy[`port${Number(m[1]) - 1}`] = {       // USBC000:001 → port0
            online: readAttr(`${dir}/online`) === '1',
            voltageUv: Number(readAttr(`${dir}/voltage_now`)) || 0,
            currentMaxUa: Number(readAttr(`${dir}/current_max`)) || 0,
        };
    }
    return {psy, acOnline};
}

/** Battery level from charge_now/charge_full (µAh) or energy_* (µWh), else capacity (%). */
export function readBattery(root = '/sys') {
    const base = `${root}/class/power_supply`;
    for (const name of listDir(base)) {
        const dir = `${base}/${name}`;
        if (readAttr(`${dir}/type`) !== 'Battery')
            continue;
        const now = Number(readAttr(`${dir}/charge_now`) ?? readAttr(`${dir}/energy_now`));
        const full = Number(readAttr(`${dir}/charge_full`) ?? readAttr(`${dir}/energy_full`));
        const percent = now > 0 && full > 0 ? now / full * 100 : Number(readAttr(`${dir}/capacity`));
        return {percent, status: readAttr(`${dir}/status`)};
    }
    return null;
}

export function readSnapshot(root = '/sys') {
    const {psy, acOnline} = readPowerSupplies(root);
    return {
        typec: readTypec(root),
        usb: readUsb(root),
        psy,
        acOnline,
        product: readAttr(`${root}/class/dmi/id/product_name`),
    };
}
