// SPDX-License-Identifier: GPL-2.0-or-later
//
// Builds a snapshot of Type-C ports, USB devices, power supplies and battery from sysfs.
//
// Pure ES module: file access goes through an injected `fs` adapter, so the same code runs
// in GNOME Shell (GLib), in node (tests) or in another desktop's frontend:
//
//   fs = {
//       read(path)   → trimmed file content or null if missing/unreadable,
//       list(path)   → array of entry names ([] if missing),
//       exists(path) → boolean,
//   }

/** '[source] sink' → 'source' */
function selected(value) {
    const m = value?.match(/\[([^\]]+)\]/);
    return m ? m[1] : value ?? null;
}

/** Largest mA value of usb_power_delivery/<caps>/<entry>/<attr> (e.g. '3000mA'). */
function maxMa(fs, capsDir, attr) {
    let max = null;
    for (const entry of fs.list(capsDir)) {
        const m = fs.read(`${capsDir}/${entry}/${attr}`)?.match(/^(\d+)mA$/);
        if (m)
            max = Math.max(max ?? 0, Number(m[1]));
    }
    return max;
}

function readTypec(fs, root) {
    const base = `${root}/class/typec`;
    const typec = {};
    for (const name of fs.list(base)) {
        if (!/^port\d+$/.test(name))
            continue;
        const port = `${base}/${name}`;
        const partnerPath = `${base}/${name}-partner`;
        const partner = fs.exists(partnerPath);
        typec[name] = {
            partner,
            powerRole: selected(fs.read(`${port}/power_role`)),
            dataRole: selected(fs.read(`${port}/data_role`)),
            offeredMa: maxMa(fs, `${port}/usb_power_delivery/source-capabilities`, 'maximum_current'),
            partnerPd: partner ? fs.read(`${partnerPath}/supports_usb_power_delivery`) === 'yes' : null,
            partnerSinkMa: partner
                ? maxMa(fs, `${partnerPath}/usb_power_delivery/sink-capabilities`, 'operational_current')
                : null,
            altmodes: partner
                ? fs.list(partnerPath)
                    .filter(n => n.startsWith(`${name}-partner.`))
                    .map(n => (fs.read(`${partnerPath}/${n}/svid`) ?? '').toLowerCase().replace(/^0x/, ''))
                : [],
        };
    }
    return typec;
}

function readUsb(fs, root) {
    const base = `${root}/bus/usb/devices`;
    const devices = [];
    for (const name of fs.list(base)) {
        const m = name.match(/^(\d+)-(\d+)(?:\.[\d.]+)?$/);
        if (!m)
            continue;
        const dir = `${base}/${name}`;
        devices.push({
            name,
            id: `${fs.read(`${dir}/idVendor`)}:${fs.read(`${dir}/idProduct`)}`,
            product: fs.read(`${dir}/product`),
            speed: fs.read(`${dir}/speed`),
            version: fs.read(`${dir}/version`),       // supported USB version (bcdUSB), e.g. '3.20'
            topLevel: !name.includes('.'),            // directly on the root port, not behind a hub
            rootPort: `usb${m[1]}-port${m[2]}`,
        });
    }
    return devices;
}

function readPowerSupplies(fs, root) {
    const base = `${root}/class/power_supply`;
    const psy = {};
    let acOnline = false;
    for (const name of fs.list(base)) {
        const dir = `${base}/${name}`;
        if (fs.read(`${dir}/type`) === 'Mains' && fs.read(`${dir}/online`) === '1')
            acOnline = true;
        const m = name.match(/^ucsi-source-psy-.*?(\d+)$/);
        if (!m)
            continue;
        psy[`port${Number(m[1]) - 1}`] = {       // USBC000:001 → port0
            online: fs.read(`${dir}/online`) === '1',
            voltageUv: Number(fs.read(`${dir}/voltage_now`)) || 0,
            currentMaxUa: Number(fs.read(`${dir}/current_max`)) || 0,
        };
    }
    return {psy, acOnline};
}

/** Battery level from charge_now/charge_full (µAh) or energy_* (µWh), else capacity (%). */
export function readBattery(fs, root = '/sys') {
    const base = `${root}/class/power_supply`;
    for (const name of fs.list(base)) {
        const dir = `${base}/${name}`;
        if (fs.read(`${dir}/type`) !== 'Battery')
            continue;
        const now = Number(fs.read(`${dir}/charge_now`) ?? fs.read(`${dir}/energy_now`));
        const full = Number(fs.read(`${dir}/charge_full`) ?? fs.read(`${dir}/energy_full`));
        const percent = now > 0 && full > 0 ? now / full * 100 : Number(fs.read(`${dir}/capacity`));
        return {percent, status: fs.read(`${dir}/status`)};
    }
    return null;
}

export function readSnapshot(fs, root = '/sys') {
    const {psy, acOnline} = readPowerSupplies(fs, root);
    return {
        typec: readTypec(fs, root),
        usb: readUsb(fs, root),
        psy,
        acOnline,
        product: fs.read(`${root}/class/dmi/id/product_name`),
    };
}
