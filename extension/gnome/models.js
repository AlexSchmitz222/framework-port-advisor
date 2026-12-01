// SPDX-License-Identifier: GPL-2.0-or-later
//
// Reads model profiles (GJS): bundled ones from <extension>/models/, user profiles from
// ~/.config/framework-port-advisor/models/. Parsing and validation live in core/model.js.

import GLib from 'gi://GLib';

import {ORIGIN_BUNDLED, ORIGIN_USER, parseModels} from '../core/model.js';
import {fs} from './platform.js';

export function userModelDir() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'framework-port-advisor', 'models']);
}

function entries(dir, origin) {
    return fs.list(dir)
        .filter(n => n.endsWith('.json'))
        .sort()
        .map(n => {
            const path = GLib.build_filenamev([dir, n]);
            return {path, origin, text: fs.read(path) ?? ''};
        });
}

export function loadModels(extensionPath) {
    const {models, problems} = parseModels([
        ...entries(GLib.build_filenamev([extensionPath, 'models']), ORIGIN_BUNDLED),
        ...entries(userModelDir(), ORIGIN_USER),
    ]);
    for (const {path, reason} of problems)
        console.warn(`[framework-port-advisor] ${path} ignored: ${reason}`);
    return models;
}
