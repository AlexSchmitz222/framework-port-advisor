// SPDX-License-Identifier: GPL-2.0-or-later
//
// Entry point for the preferences window; the content lives in gnome/prefsUi.js.

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {buildPreferences} from './gnome/prefsUi.js';

export default class FrameworkPortAdvisorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        buildPreferences(window, this.getSettings(), this);
    }
}
