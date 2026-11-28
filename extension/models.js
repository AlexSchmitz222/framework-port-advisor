// Modellprofile laden (GJS): mitgelieferte aus <extension>/models/, eigene aus
// ~/.config/framework-port-advisor/models/ – eigene überschreiben gleiche id.

import GLib from 'gi://GLib';

import {listDir, readAttr} from './sysfs.js';
import {validateModel} from './model.js';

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
                console.warn(`[framework-port-advisor] ${path} ignoriert: ${errors.join('; ')}`);
            else
                models.push({...model, origin});
        } catch (e) {
            console.warn(`[framework-port-advisor] ${path} nicht lesbar: ${e}`);
        }
    }
    return models;
}

export function loadModels(extensionPath) {
    const byId = new Map();
    for (const m of loadDir(GLib.build_filenamev([extensionPath, 'models']), 'mitgeliefert'))
        byId.set(m.id, m);
    for (const m of loadDir(userModelDir(), 'eigenes Profil'))
        byId.set(m.id, m);
    return [...byId.values()];
}
