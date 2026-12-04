// SPDX-License-Identifier: GPL-2.0-or-later
// Tests for the actions offered to other extensions – run with: npm test
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {advisorActions} from '../extension/core/present.js';
import {useGerman} from './german.mjs';

useGerman();

test('advisorActions: the menu, with a translated label', () => {
    assert.deepEqual(advisorActions(), [['open-menu', 'activate', 'Framework Port Advisor anzeigen']]);
});
