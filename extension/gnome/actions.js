// SPDX-License-Identifier: GPL-2.0-or-later
//
// Actions for other extensions over D-Bus (GNOME adapter), e.g. keyboard shortcuts and
// swipes in Quick Actions.
//
// Offers io.github.alexschmitz222.Actions1 under the bus name
// io.github.alexschmitz222.Actions.<Name> on the object path
// /io/github/alexschmitz222/Actions/<Name> (contract: Quick Actions, HACKING.md "Actions1").
// All extensions share GNOME Shell's bus connection, so each provider has its own path.
// The same file is used by the author's other extensions; only the handlers differ.

import Gio from 'gi://Gio';

const INTERFACE_XML = `
<node>
  <interface name="io.github.alexschmitz222.Actions1">
    <method name="ListActions">
      <arg name="actions" type="a(sss)" direction="out"/>
    </method>
    <method name="Adjust">
      <arg name="id" type="s" direction="in"/>
      <arg name="delta" type="d" direction="in"/>
      <arg name="handled" type="b" direction="out"/>
    </method>
    <method name="Activate">
      <arg name="id" type="s" direction="in"/>
      <arg name="handled" type="b" direction="out"/>
    </method>
    <signal name="ActionsChanged"/>
  </interface>
</node>`;

export class ActionsService {
    /**
     * @param {string} name  provider name (letters, digits, _), e.g. 'HomeBar'
     * @param {object} handlers
     * @param {() => Array<[string, string, string]>} handlers.list  [id, 'adjust'|'activate', label]
     * @param {(id: string, delta: number) => boolean} [handlers.adjust]  delta 0 only asks
     * @param {(id: string) => boolean} [handlers.activate]
     * Throws when the object cannot be exported; callers should go on without it.
     */
    constructor(name, handlers) {
        this._name = name;
        this._handlers = handlers;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE_XML, this);
        this._dbus.export(Gio.DBus.session, `/io/github/alexschmitz222/Actions/${name}`);
        this._nameId = Gio.bus_own_name_on_connection(Gio.DBus.session,
            `io.github.alexschmitz222.Actions.${name}`, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    _safe(what, fn, fallback) {
        try {
            return fn();
        } catch (e) {
            console.warn(`[${this._name}] Actions1 ${what}: ${e.message}`);
            return fallback;
        }
    }

    ListActions() {
        return this._safe('ListActions', () => this._handlers.list(), []);
    }

    Adjust(id, delta) {
        return Number.isFinite(delta) &&
            Boolean(this._safe(`Adjust(${id})`, () => this._handlers.adjust?.(id, delta), false));
    }

    Activate(id) {
        return Boolean(this._safe(`Activate(${id})`, () => this._handlers.activate?.(id), false));
    }

    /** Tells consumers to read the action list again (new data, language change). */
    changed() {
        this._dbus?.emit_signal('ActionsChanged', null);
    }

    destroy() {
        if (this._nameId)
            Gio.bus_unown_name(this._nameId);
        this._nameId = 0;
        this._dbus?.unexport();
        this._dbus = null;
        this._handlers = {list: () => []};
    }
}
