/**
 * Is this person part of the app at all?
 *
 * With sign-in on, every Acme account can sign in: "Assignment required" is off on the
 * Entra registration, on purpose. A second list in Entra would be a copy of the approval
 * matrix that drifts, and the moment it drifts is the moment an approver opens their
 * approval link and meets a Microsoft error page instead of the request.
 *
 * So the app draws the line itself, and it draws it in one place. Somebody takes part if
 * the app has given them a role, if Entra has, or if the approval matrix names them in any
 * column — an approver acts on the steps the matrix routes to them, whatever the role list
 * says. Everybody else is signed in and nothing more: they see the page that says how to
 * get access, and every API answers them 403 with the code the client recognises.
 */

import { capabilitiesFor } from '../providers/directory-port.js';

/** What a refused API call says, so the client can tell it from an ordinary 403. */
export const NOT_SET_UP = 'NOT_SET_UP';

const lower = (value) => String(value || '').trim().toLowerCase();

/** Every address the approval matrix names, in any column. */
export function matrixPeople(store, region) {
  const matrix = store.getMatrix(region);
  const people = new Set();
  const add = (email) => {
    const address = lower(email);
    if (address) people.add(address);
  };

  for (const row of matrix?.rows || []) {
    add(row.requester);
    for (const level of Object.values(row.levels || {})) (level.people || []).forEach(add);
    for (const told of Object.values(row.informed || {})) (told || []).forEach(add);
  }
  return people;
}

/**
 * @param {string[]} roles every role the person holds here, from the app and from Entra
 */
export function hasAccess(store, region, email, roles = []) {
  if (roles.length) return true;
  return matrixPeople(store, region).has(lower(email));
}

/**
 * Who to ask: the people who can add somebody, with their addresses.
 *
 * Read from the directory, so it is whoever actually holds an admin role in the region
 * today. Platform admins who hold the role only through Entra are not in the directory and
 * so are not listed; the page still names everyone the app itself knows.
 */
export function accessAdmins(store, region) {
  return store.listUsers({ region })
    .filter((user) => {
      const held = (user.roles || []).filter((r) => !r.region || r.region === region).map((r) => r.role);
      return capabilitiesFor(held).includes('admin.config');
    })
    .map((user) => ({ email: user.email, display_name: user.display_name }))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
}
