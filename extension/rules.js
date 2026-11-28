// Regeltabelle für den Framework Laptop 13 (AMD Ryzen 7040).
//
// Quelle: Framework Knowledge Base, „Erweiterungskartenfunktionalität auf dem
// Framework Laptop 13 (AMD Ryzen™ 7040 Serie)“, Stand 2026-01-21:
// https://knowledgebase.frame.work/de/erweiterungskartenfunktionalitat-auf-dem-framework-laptop-13-(amd-ryzentm-7040-serie)-SkrVx7gAh
//
// Reines ES-Modul ohne GNOME-Importe: läuft in gjs (Extension) und node (Tests).

/** Fähigkeiten der Slots laut Port-Matrix. */
export const SLOTS = Object.freeze({
    1: {label: 'oben links',   charging: true, display: true,  usb: 'usb4',  usbAHighPower: true},
    2: {label: 'unten links',  charging: true, display: false, usb: 'usb3.2', usbAHighPower: false},
    3: {label: 'oben rechts',  charging: true, display: true,  usb: 'usb4',  usbAHighPower: true},
    4: {label: 'unten rechts', charging: true, display: true,  usb: 'usb3.2', usbAHighPower: false},
});

export const SLOT_IDS = Object.freeze([1, 2, 3, 4]);

/** Strom: alle Ports 1,5 A, genau einer kann per PD 3 A aushandeln (first come, first served). */
export const CURRENT = Object.freeze({defaultMa: 1500, highMa: 3000, highPowerPorts: 1});

/** Unterhalb dieser Ladeleistung (W) gilt ein Netzteil als zu schwach (Framework liefert 60 W mit). */
export const CHARGER_MIN_W = 45;

/** Kartentypen und was sie vom Slot brauchen. */
export const CARDS = Object.freeze({
    'usb-c':       {label: 'USB-C'},
    'usb-a':       {label: 'USB-A'},
    'hdmi':        {label: 'HDMI', needsDisplay: true},
    'displayport': {label: 'DisplayPort', needsDisplay: true},
    'ethernet':    {label: 'Ethernet'},
    'sd':          {label: 'SD'},
    'microsd':     {label: 'MicroSD'},
    'storage':     {label: 'Speicher'},
    'audio':       {label: 'Audio'},
    'unknown':     {label: 'unbekannt'},
});

export const SEVERITY = Object.freeze({ERROR: 'error', WARNING: 'warning', INFO: 'info'});

/*
 * Eingabe-Zustand (wird von der Extension aus sysfs gebaut):
 *
 * {
 *   slots: {
 *     1: {
 *       card: 'usb-a' | 'hdmi' | … | null,   // null = leer / nicht erkannt
 *       device: {                             // was an/über die Karte angeschlossen ist (optional)
 *         usb4: bool,               // USB4-/Thunderbolt-Gerät (usb4_portN/link != none)
 *         displayAltMode: bool,     // Partner bietet DP-Alt-Mode (SVID ff01)
 *         laptopIsSource: bool,     // Laptop versorgt das Gerät
 *         laptopIsSink: bool,       // Laptop wird geladen (Netzteil)
 *         requestedMa: number,      // vom Gerät gewünschter Strom (PD-Sink-Caps), falls bekannt
 *         offeredMa: number,        // vom Port angebotener Strom (Source-Caps / Rp)
 *       },
 *     },
 *     …
 *   }
 * }
 *
 * Ausgabe von evaluate(): [{id, severity, slot, message, suggestion?, suggestSlots?}]
 */

function freeSlots(state, exclude = []) {
    return SLOT_IDS.filter(s => !state.slots?.[s]?.card && !exclude.includes(s));
}

function slotsWhere(pred) {
    return SLOT_IDS.filter(s => pred(SLOTS[s]));
}

/** Kurzform für Einzeiler: [1, 3, 4] → '1 · 3 · 4' */
export function joinSlots(list) {
    return [...list].sort((a, b) => a - b).join(' · ');
}

function fmtSlots(list) {
    if (list.length === 0)
        return '';
    const names = list.map(s => `${s} (${SLOTS[s].label})`);
    return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} oder ${names.at(-1)}`;
}

/** Hilfsfunktion: Zielslots sortieren – freie zuerst. */
function rankTargets(state, candidates, self) {
    const free = freeSlots(state);
    return candidates
        .filter(s => s !== self)
        .sort((a, b) => Number(!free.includes(a)) - Number(!free.includes(b)) || a - b);
}

function needsDisplay(slot) {
    return Boolean(CARDS[slot.card]?.needsDisplay || slot.device?.displayAltMode);
}

/** Die einzelnen Regeln. Jede gibt 0..n Befunde zurück. */
export const RULES = [
    {
        id: 'display-unsupported',
        description: 'Slot 2 unterstützt keine Display-Ausgabe (HDMI, DisplayPort, USB-C-Monitor).',
        check(state) {
            const out = [];
            for (const s of SLOT_IDS) {
                const slot = state.slots?.[s];
                if (!slot?.card || SLOTS[s].display || !needsDisplay(slot))
                    continue;
                const targets = rankTargets(state, slotsWhere(c => c.display), s);
                const what = CARDS[slot.card]?.needsDisplay ? `Die ${CARDS[slot.card].label}-Karte` : 'Der Monitor';
                out.push({
                    id: this.id, severity: SEVERITY.ERROR, slot: s,
                    short: `${CARDS[slot.card]?.needsDisplay ? CARDS[slot.card].label : 'Monitor'} in Slot ${s}: kein Bild`,
                    hint: `Slot ${joinSlots(targets)}`,
                    message: `${what} in Slot ${s} (${SLOTS[s].label}) bekommt kein Bild – dieser Slot hat keine Display-Ausgabe.`,
                    suggestion: `In Slot ${fmtSlots(targets)} stecken.`,
                    suggestSlots: targets,
                });
            }
            return out;
        },
    },
    {
        id: 'usb4-limited',
        description: 'USB4/Thunderbolt nur in Slot 1 und 3; Slot 2 und 4 sind USB 3.2.',
        check(state) {
            const out = [];
            for (const s of SLOT_IDS) {
                const slot = state.slots?.[s];
                if (!slot?.device?.usb4 || SLOTS[s].usb === 'usb4')
                    continue;
                const targets = rankTargets(state, slotsWhere(c => c.usb === 'usb4'), s);
                out.push({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: `USB4 in Slot ${s}: nur USB 3.2`,
                    hint: `Slot ${joinSlots(targets)}`,
                    message: `USB4-/Thunderbolt-Gerät in Slot ${s} (${SLOTS[s].label}) läuft nur mit USB 3.2.`,
                    suggestion: `Für volle USB4-Geschwindigkeit in Slot ${fmtSlots(targets)} stecken.`,
                    suggestSlots: targets,
                });
            }
            return out;
        },
    },
    {
        id: 'usb-a-power',
        description: 'USB-A-Karte in Slot 1/3: Retimer verbrauchen mehr Strom → kürzeres Modern Standby.',
        check(state) {
            const out = [];
            for (const s of SLOT_IDS) {
                const slot = state.slots?.[s];
                if (slot?.card !== 'usb-a' || !SLOTS[s].usbAHighPower)
                    continue;
                const targets = rankTargets(state, slotsWhere(c => !c.usbAHighPower), s);
                out.push({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: `USB-A in Slot ${s}: mehr Standby-Verbrauch`,
                    hint: `Slot ${joinSlots(targets)}`,
                    message: `USB-A-Karte in Slot ${s} (${SLOTS[s].label}): Die Retimer verbrauchen hier mehr Strom – das verkürzt die Standby-Zeit.`,
                    suggestion: `Besser in Slot ${fmtSlots(targets)} stecken.`,
                    suggestSlots: targets,
                });
            }
            return out;
        },
    },
    {
        id: 'current-budget',
        description: 'Nur ein Port kann 3 A liefern (first come, first served); alle anderen 1,5 A.',
        check(state) {
            const out = [];
            const powered = SLOT_IDS
                .map(s => ({s, d: state.slots?.[s]?.device}))
                .filter(({d}) => d?.laptopIsSource);
            const wantsHigh = powered.filter(({d}) => (d.requestedMa ?? 0) > CURRENT.defaultMa);
            const holder = powered.find(({d}) => (d.offeredMa ?? 0) >= CURRENT.highMa && (d.requestedMa ?? 0) > CURRENT.defaultMa);

            if (wantsHigh.length > CURRENT.highPowerPorts) {
                const list = wantsHigh.map(({s}) => s);
                out.push({
                    id: this.id, severity: SEVERITY.WARNING, slot: null, slots: list,
                    short: `Slot ${joinSlots(list)} wollen 3 A – nur einer bekommt sie`,
                    hint: holder ? `hat: Slot ${holder.s}` : null,
                    message: `Geräte in Slot ${fmtSlots(list)} wollen mehr als 1,5 A – aber nur ein Port bekommt 3 A ` +
                             `(wer zuerst verhandelt). ${holder ? `Aktuell hat Slot ${holder.s} die 3 A.` : ''}`.trim(),
                    suggestion: 'Ein Gerät mit eigener Stromversorgung betreiben oder nacheinander laden.',
                });
            }
            for (const {s, d} of wantsHigh) {
                if (holder && holder.s !== s && (d.offeredMa ?? CURRENT.defaultMa) <= CURRENT.defaultMa) {
                    out.push({
                        id: `${this.id}-limited`, severity: SEVERITY.INFO, slot: s,
                        short: `Slot ${s}: nur 1,5 A`,
                        hint: `Slot ${holder.s} hat die 3 A`,
                        message: `Slot ${s} ist auf 1,5 A begrenzt, weil Slot ${holder.s} bereits die 3 A belegt ` +
                                 `(Gerät möchte ${d.requestedMa} mA).`,
                        suggestion: `Gerät in Slot ${holder.s} kurz abziehen – dann kann Slot ${s} 3 A aushandeln.`,
                    });
                }
            }
            return out;
        },
    },
    {
        id: 'port-stuck',
        description: 'Ein Slot bietet weniger als 3 A an, obwohl kein anderer Slot die 3 A belegt – ' +
                     'typisches Zeichen für einen hängenden Port-Controller (hilft: Mainboard-Reset/Akku abklemmen).',
        check(state) {
            const slots = SLOT_IDS.map(s => ({s, d: state.slots?.[s]?.device}));
            const budgetTaken = slots.some(({d}) => d?.laptopIsSource && (d.requestedMa ?? 0) > CURRENT.defaultMa);
            if (budgetTaken)
                return [];
            return slots
                .filter(({d}) => d && !d.laptopIsSink && d.offeredMa !== null && d.offeredMa !== undefined &&
                                 d.offeredMa < CURRENT.highMa)
                .map(({s, d}) => ({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: `Slot ${s} bietet nur ${(d.offeredMa / 1000).toLocaleString('de-DE')} A`,
                    hint: 'Mainboard-Reset',
                    message: `Slot ${s} (${SLOTS[s].label}) bietet nur ${d.offeredMa} mA an, obwohl kein anderer Slot ` +
                             'die 3 A belegt. Vermutlich hängt der Port-Controller.',
                    suggestion: 'Laptop ausschalten und Mainboard zurücksetzen (Frameworks Anleitung) bzw. Akku kurz abklemmen.',
                }));
        },
    },
    {
        id: 'charger-weak',
        description: `Netzteil liefert weniger als ${CHARGER_MIN_W} W.`,
        check(state) {
            return SLOT_IDS
                .map(s => ({s, d: state.slots?.[s]?.device}))
                .filter(({d}) => d?.laptopIsSink && d.chargeW !== null && d.chargeW !== undefined && d.chargeW < CHARGER_MIN_W)
                .map(({s, d}) => ({
                    id: this.id, severity: SEVERITY.WARNING, slot: s,
                    short: `Netzteil in Slot ${s}: nur ${d.chargeW} W`,
                    hint: 'Kabel/Netzteil prüfen',
                    message: `Das Netzteil in Slot ${s} liefert nur ${d.chargeW} W – der Laptop lädt langsam oder gar nicht.`,
                    suggestion: `Netzteil mit mindestens ${CHARGER_MIN_W} W bzw. ein für die Leistung geeignetes Kabel verwenden.`,
                }));
        },
    },
    {
        id: 'usb-slow',
        description: 'USB-3-Gerät läuft nur mit USB-2-Geschwindigkeit.',
        check(state) {
            const out = [];
            for (const s of SLOT_IDS) {
                for (const u of state.slots?.[s]?.device?.usbDevices ?? []) {
                    if (!(u.version >= 3 && u.speed && u.speed <= 480))
                        continue;
                    out.push({
                        id: this.id, severity: SEVERITY.WARNING, slot: s,
                        short: `${u.name} in Slot ${s}: nur USB 2`,
                        hint: 'neu einstecken',
                        message: `${u.name} in Slot ${s} unterstützt USB 3, läuft aber nur mit ${u.speed} Mbit/s.`,
                        suggestion: 'Karte bzw. Kabel neu einstecken (bei Kabeln auch gedreht), anderes Kabel probieren.',
                    });
                }
            }
            return out;
        },
    },
];

/** Alle Regeln auf einen Zustand anwenden; Ergebnis nach Schwere sortiert. */
export function evaluate(state) {
    const order = {[SEVERITY.ERROR]: 0, [SEVERITY.WARNING]: 1, [SEVERITY.INFO]: 2};
    return RULES.flatMap(r => r.check(state))
        .sort((a, b) => order[a.severity] - order[b.severity] || (a.slot ?? 0) - (b.slot ?? 0));
}

// ---------------------------------------------------------------------------
// Optimale Belegung vorschlagen
// ---------------------------------------------------------------------------

const PENALTY = {error: 1000, warning: 10, info: 1, move: 0.1};

function* permutations(arr) {
    if (arr.length <= 1) {
        yield arr.slice();
        return;
    }
    for (let i = 0; i < arr.length; i++) {
        const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
        for (const p of permutations(rest))
            yield [arr[i], ...p];
    }
}

function score(state, current) {
    let total = 0;
    for (const f of evaluate(state))
        total += PENALTY[f.severity] ?? 0;
    for (const s of SLOT_IDS) {
        const now = state.slots[s];
        const before = current.slots?.[s];
        if ((now?.card ?? null) !== (before?.card ?? null))
            total += PENALTY.move;
    }
    return total;
}

/**
 * Beste Anordnung der aktuell gesteckten Karten finden (alle 24 Permutationen).
 * Bei Gleichstand gewinnt die Anordnung mit den wenigsten Umsteck-Vorgängen.
 *
 * @returns {{slots: object, findings: Array, moves: Array<{card, from, to}>, improves: boolean}}
 */
export function suggestLayout(current) {
    const contents = SLOT_IDS.map(s => current.slots?.[s] ?? null);
    let best = null;
    for (const perm of permutations(SLOT_IDS.map((_, i) => i))) {
        const slots = {};
        SLOT_IDS.forEach((s, i) => (slots[s] = contents[perm[i]]));
        const st = {...current, slots};
        const sc = score(st, current);
        if (!best || sc < best.score)
            best = {score: sc, slots, perm};
    }
    const moves = [];
    SLOT_IDS.forEach((to, i) => {
        const from = SLOT_IDS[best.perm[i]];
        const item = contents[best.perm[i]];
        if (from !== to && item?.card)
            moves.push({card: item.card, from, to});
    });
    const currentScore = score(current, current);
    return {
        slots: best.slots,
        findings: evaluate({...current, slots: best.slots}),
        moves,
        improves: best.score < currentScore,
    };
}
