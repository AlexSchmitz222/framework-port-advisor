// SPDX-License-Identifier: GPL-2.0-or-later
//
// Presentation logic that does not depend on a toolkit: status of a slot, short summary,
// rearrangement text and notification content. Used by the GNOME UI and reusable by any
// other frontend.

import {_, format, ngettext} from './i18n.js';
import {SEVERITY, cardLabel} from './rules.js';

export function worstSeverity(findings) {
    for (const sev of [SEVERITY.ERROR, SEVERITY.WARNING, SEVERITY.INFO]) {
        if (findings.some(f => f.severity === sev))
            return sev;
    }
    return null;
}

/** Status of a slot: error | warning | info | ok | empty */
export function slotStatus(slot, findings) {
    return worstSeverity(findings) ?? (slot.card ? 'ok' : 'empty');
}

/** True while there is a problem worth highlighting (errors and warnings). */
export function hasProblems(findings) {
    return findings.some(f => f.severity !== SEVERITY.INFO);
}

/** Short status for subtitles: 'All good', '1 problem' … */
export function summary(findings) {
    const problems = findings.filter(f => f.severity !== SEVERITY.INFO).length;
    if (problems === 0)
        return _('All good');
    return format(ngettext('%d problem', '%d problems', problems), problems);
}

/** Rearrangement as a one-liner: swap of two slots or single moves. */
export function describeMoves(moves) {
    if (moves.length === 2 && moves[0].from === moves[1].to && moves[0].to === moves[1].from)
        return format(_('Swap: slot %d ↔ %d'), moves[0].from, moves[0].to);
    return moves.map(m => `${cardLabel(m.card)} ${m.from}→${m.to}`).join(' · ');
}

/** Slot recommendations read "Better: Slot 1 · 3"; action hints ("replug") stand on their own. */
function hintText(finding) {
    if (finding.suggestSlots)
        return format(_('Better: %s'), finding.hint);
    return finding.hint.charAt(0).toUpperCase() + finding.hint.slice(1);
}

/**
 * Content of one notification for the new problems of an update (most severe first).
 * Returns {title, body, slot} – slot of the first problem (null for model-wide ones).
 */
export function notificationContent(problems, {recommend = true} = {}) {
    const [first] = problems;
    const more = problems.length > 1
        ? ` ${format(ngettext('(+%d more)', '(+%d more)', problems.length - 1), problems.length - 1)}` : '';
    return {
        title: `${first.short}${more}`,
        body: recommend && first.hint ? hintText(first) : null,
        slot: first.slot,
    };
}

// ---- actions for other extensions (Actions1, e.g. keyboard shortcuts in Quick Actions) ----

export const ACTIONS_PROVIDER = 'FrameworkPortAdvisor';

/** The offered actions: [[id, 'activate', label]]. Contract: Quick Actions, HACKING.md "Actions1". */
export const advisorActions = () => [['open-menu', 'activate', _('Show Framework Port Advisor')]];
