/**
 * Who a `?devUser=` link is allowed to become.
 *
 * Sign-in is not wired yet, and the whole point of a UAT round is that Gogan, Kirstin and
 * the reps open the thing themselves rather than watching somebody drive. A link that lands
 * them already as themselves is the difference between "have a look at this" and "click the
 * switcher in the bottom-left, find yourself in a list of eighty, then look at this".
 *
 * So the rule is narrow on purpose, and it is the approval matrix that draws it. The sheet
 * is the list of people this application is for: the reps who raise, the managers who
 * approve, the desks that are told. Anyone it names may be arrived at by link. Anyone it
 * does not, may not — a shared URL should not be a way to become an arbitrary address, even
 * in an environment where identity is a stub.
 *
 * Platform admins are the one addition, because the sheet has no column for them and
 * somebody has to be able to reach Admin. That is a role in the directory, not a name
 * written down here: hardcoding a person's address would make this a rule about one
 * employee rather than about a responsibility.
 *
 * And a directory account is required either way. Impersonating an address the app has
 * never heard of would produce a session with no roles, no division and no explanation,
 * which looks exactly like a bug in whatever the tester was asked to try.
 *
 * None of this is a security control and it must never be mistaken for one. DEV_MODE gates
 * the whole mechanism; in production Easy Auth sets the identity and this is unreachable.
 * The rule exists so a shared link behaves predictably, not to keep anybody out.
 */

import { matrixPeople } from './access.js';

// Who the sheet names is also what decides whether somebody signed in has any access at all,
// so it lives with that rule now. Re-exported because the link rule here is built on it.
export { matrixPeople };

/** The role that may reach the app without the sheet naming it. */
const ADMIN_ROLE = 'PLATFORM_ADMIN';

/**
 * May a shared link arrive as this person?
 *
 * @returns {{ok: true, email: string} | {ok: false, reason: 'unknown'|'not-in-matrix'}}
 */
export function resolveDevUser(store, region, requested) {
  const asked = String(requested || '').trim().toLowerCase();
  if (!asked) return { ok: false, reason: 'unknown' };

  const user = store.findUser(asked);
  if (!user) return { ok: false, reason: 'unknown' };

  const isAdmin = (user.roles || []).some(
    (r) => r.role === ADMIN_ROLE && (!r.region || r.region === region)
  );
  if (isAdmin) return { ok: true, email: user.email };

  return matrixPeople(store, region).has(String(user.email).toLowerCase())
    ? { ok: true, email: user.email }
    : { ok: false, reason: 'not-in-matrix' };
}

/**
 * Why a link was not honoured, in a sentence the person holding it can act on.
 *
 * They are usually not the author of the link, so "that is not a valid user" would leave
 * them with nothing to do. Naming the sheet says who to ask and what to ask for.
 */
export function devUserRefusal(reason, email) {
  return reason === 'not-in-matrix'
    ? `${email} is not named in the approval matrix, so the link could not open as them.`
    : `${email} is not a user of this application, so the link could not open as them.`;
}
