// SPDX-License-Identifier: GPL-2.0-or-later
//
// Loads model profiles (GJS): bundled ones from <extension>/models/, user profiles from
// ~/.config/framework-port-advisor/models/ – user profiles override bundled ones by id.

import GLib from 'gi://GLib';

import {listDir, readAttr} from './sysfs.js';
import {validateModel} from './model.js';

export const ORIGIN_BUNDLED = 'bundled';
export const ORIGIN_USER = 'user';

export function userModelDir() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'framework-port-advisor', 'models']);
}

function loadDir(dir, origin) {
    const models = [];
    for (const name of listDir(dir).filter(n => n.endsWith('.json')).sort()) {
        const path = GLib.build_filenamev([dir, name]);
        try {
            const model = JSON.parse(readAttr(path));
            const errors = validateModel(model);
            if (errors.length)
                console.warn(`[framework-port-advisor] ${path} ignored: ${errors.join('; ')}`);
            else
                models.push({...model, origin});
        } catch (e) {
            console.warn(`[framework-port-advisor] ${path} unreadable: ${e}`);
        }
    }
    return models;
}

export function loadModels(extensionPath) {
    const byId = new Map();
    for (const m of loadDir(GLib.build_filenamev([extensionPath, 'models']), ORIGIN_BUNDLED))
        byId.set(m.id, m);
    for (const m of loadDir(userModelDir(), ORIGIN_USER))
        byId.set(m.id, m);
    return [...byId.values()];
}
