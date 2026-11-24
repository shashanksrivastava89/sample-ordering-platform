/**
 * A list of people, each with the reason they are on it.
 *
 * Used where an action tells somebody, and the point of the dialog is that you can see who
 * before you commit. Names rather than a count: "5 people will be told" invites a shrug,
 * "Jairaj Ware (requester), Feargal Butala (approver)…" invites a second look, and the second
 * look is the whole reason the dialog exists.
 *
 * The names come from the server's own recipient list, never assembled here — the list shown
 * and the list mailed have to be the same list or the dialog is a guess.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';

const ROLE_KEY = {
  REQUESTER: 'role.requester',
  CREATOR: 'role.raisedBy',
  REVIEWER: 'role.reviewer',
  APPROVER: 'role.approver',
  CS_REP: 'role.csRep',
  CS_ADMIN: 'role.csRep',
};

/** @param {Array<{name:string, email:string, role:string}>} people */
export function peopleList(people = []) {
  if (!people.length) return null;
  return h('ul', { class: 'people-list' },
    ...people.map((person) => h('li', {},
      h('span', { class: 'people-list__name' }, person.name),
      h('span', { class: 'people-list__role' }, t(ROLE_KEY[person.role] || 'role.requester')))));
}
