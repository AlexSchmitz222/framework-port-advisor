// SPDX-License-Identifier: GPL-2.0-or-later
//
// Icons (GNOME adapter) – the same file in all of the author's extensions. Every icon comes
// from the extension's icons/ folder: Material Design Icons by Pictogrammers, named after the
// GNOME icon they replace with the extension's prefix
// (icons/<prefix>-media-playback-start-symbolic.svg); the extension's own icons keep their
// name. The code keeps using GNOME's names; they only pick the file.

import Gio from 'gi://Gio';

let iconsDir = null;
let prefix = '';
const cache = new Map();

/**
 * Called in enable() and in the preferences with the extension's icons/ folder and its
 * prefix (e.g. 'media-deck'); setIconsDir(null) in disable().
 */
export function setIconsDir(dir, iconPrefix = '') {
    iconsDir = dir;
    prefix = iconPrefix;
    cache.clear();
}

/** The bundled file for an icon name ('media-playback-start-symbolic'), or null. */
export function iconFile(name) {
    for (const candidate of [name, `${prefix}-${name}`]) {
        const file = iconsDir?.get_child(`${candidate}.svg`);
        if (file?.query_exists(null))
            return file;
    }
    return null;
}

/** Gio.Icon for an icon name: the bundled file, or the theme icon if there is none. */
export function icon(name) {
    if (!cache.has(name)) {
        const file = iconFile(name);
        cache.set(name, file ? new Gio.FileIcon({file}) : new Gio.ThemedIcon({name}));
    }
    return cache.get(name);
}

/**
 * Icon name for GTK (preferences), after the icons/ folder was added to GTK's icon theme:
 * the bundled file's name, so the theme's icon of the same name does not win.
 */
export function iconName(name) {
    return iconFile(name)?.get_basename().replace(/\.svg$/, '') ?? name;
}
