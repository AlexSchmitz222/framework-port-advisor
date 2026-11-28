// Modellprofile: Slot-Matrix, Stromwerte und gemessene Port-Zuordnung je Framework-Modell.
//
// Reines ES-Modul ohne GNOME-Importe (testbar mit node). Die Profile liegen als JSON
// unter extension/models/ (mitgeliefert) bzw. ~/.config/framework-port-advisor/models/
// (eigene, überschreiben mitgelieferte mit gleicher id). Aufbau: siehe README.

const USB_KINDS = ['usb4', 'usb3.2'];

/** Slot-Nummern eines Profils, aufsteigend. */
export function slotIds(model) {
    return Object.keys(model.slots).map(Number).sort((a, b) => a - b);
}

/** Profil zum DMI-Produktnamen (/sys/class/dmi/id/product_name) finden. */
export function matchModel(models, product) {
    if (!product)
        return null;
    return models.find(m => m.match.some(p => p === product)) ?? null;
}

/** Profil auf Vollständigkeit prüfen; gibt eine Liste von Fehlern zurück (leer = gültig). */
export function validateModel(m) {
    const errors = [];
    const need = (cond, msg) => cond || errors.push(msg);
    need(typeof m?.id === 'string' && m.id, 'id fehlt');
    need(typeof m?.name === 'string' && m.name, 'name fehlt');
    need(Array.isArray(m?.match) && m.match.length > 0, 'match (DMI-Produktnamen) fehlt');
    need(m?.slots && Object.keys(m.slots).length > 0, 'slots fehlen');
    if (errors.length)
        return errors;

    const ids = slotIds(m);
    const sides = [...(m.sides?.left ?? []), ...(m.sides?.right ?? [])].sort((a, b) => a - b);
    need(JSON.stringify(sides) === JSON.stringify(ids), 'sides.left + sides.right müssen genau alle Slots enthalten');
    need(m.current?.defaultMa > 0 && m.current?.highMa > 0 && m.current?.highPowerPorts >= 0,
        'current {defaultMa, highMa, highPowerPorts} unvollständig');
    const ports = new Set();
    for (const s of ids) {
        const slot = m.slots[s];
        need(typeof slot.label === 'string', `Slot ${s}: label fehlt`);
        need(typeof slot.display === 'boolean', `Slot ${s}: display (true/false) fehlt`);
        need(USB_KINDS.includes(slot.usb), `Slot ${s}: usb muss ${USB_KINDS.join(' oder ')} sein`);
        need(typeof slot.usbAHighPower === 'boolean', `Slot ${s}: usbAHighPower (true/false) fehlt`);
        need(/^port\d+$/.test(slot.typecPort ?? ''), `Slot ${s}: typecPort (z. B. port0) fehlt`);
        need(Array.isArray(slot.usbRootPorts) && slot.usbRootPorts.length > 0, `Slot ${s}: usbRootPorts fehlen`);
        need(!ports.has(slot.typecPort), `Slot ${s}: typecPort ${slot.typecPort} doppelt vergeben`);
        ports.add(slot.typecPort);
    }
    return errors;
}
