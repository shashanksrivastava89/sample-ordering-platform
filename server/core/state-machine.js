/**
 * Request state machine.
 *
 * Every status change in the product goes through `transition()` — the UI, the email
 * action links and (later) the assistant all land here. That is what makes an approval
 * from a phone and an approval from the app provably the same operation.
 */

import { conflict, forbidden } from './errors.js';
import { REQUEST_STATUS, STATUS_GROUPS } from '../../shared/status-map.js';

/** Every status there is. Derived, so the map and the machine cannot drift apart. */
export const STATUSES = Object.keys(REQUEST_STATUS);

/**
 * Allowed transitions, with the role that may perform each.
 * `SYSTEM` means the app itself moves the request as a consequence of another action.
 */
const OWNER_ROLES = ['REQUESTER', 'DELEGATE', 'REGION_ADMIN', 'PLATFORM_ADMIN'];
const ADMIN_ROLES = ['REGION_ADMIN', 'PLATFORM_ADMIN'];
const CS_ROLES = ['CSR', ...ADMIN_ROLES];
/*
  Who may send a request back, at each stage.

  SUPER_APPROVER is on both lists and holds no step of its own. That is the override path:
  the role exists to unstick a request nobody else can move, and until now it could reassign
  a step or force the whole thing through but could not perform the smaller, safer act of
  deciding one step in place of its holder — `decideStep` let them past its own check and the
  state machine then refused them. Two ways to say yes and one to say no is not a boundary.
*/
const REVIEWER_ROLES = ['SALES_ADMIN', 'SUPER_APPROVER', ...ADMIN_ROLES];
const APPROVER_ROLES = ['APPROVER', 'DELEGATE', 'SALES_ADMIN', 'SUPER_APPROVER', ...ADMIN_ROLES];

export const TRANSITIONS = {
  DRAFT: {
    SUBMITTED: { roles: OWNER_ROLES, action: 'SUBMIT' },
  },
  SUBMITTED: {
    // Two ways out, decided by the chain: to review when the region has a reviewer, straight
    // to the approvers when it does not. A request is never left sitting here.
    IN_REVIEW: { roles: ['SYSTEM'], action: 'ROUTE_REVIEW' },
    IN_APPROVAL: { roles: ['SYSTEM'], action: 'ROUTE' },
  },
  IN_REVIEW: {
    IN_APPROVAL: { roles: ['SYSTEM'], action: 'ROUTE' },
    // A one-step chain (reviewer only) completes here.
    APPROVED: { roles: ['SYSTEM'], action: 'APPROVE_FINAL' },
    // Sent back for edits — not a rejection. The request stays alive and the requester
    // can fix and resubmit without losing its number or its history.
    RETURNED: { roles: REVIEWER_ROLES, action: 'RETURN' },
    /*
      The reviewer has two answers, not three: pass it on, or send it back.

      Rejecting is a business decision about whether the company should give this away, and
      the reviewer's pass is a question about whether the form is right. Gogan, 3 Sep: the
      first pass catches mistakes, and a mistake is something you fix. Only an override can
      reject here, for the case where a request should plainly never have been raised.
    */
    REJECTED: { roles: ['SUPER_APPROVER', ...ADMIN_ROLES], action: 'REJECT' },
    RECALLED: { roles: OWNER_ROLES, action: 'RECALL' },
  },
  RETURNED: {
    SUBMITTED: { roles: OWNER_ROLES, action: 'RESUBMIT' },
    RECALLED: { roles: OWNER_ROLES, action: 'RECALL' },
  },
  IN_APPROVAL: {
    APPROVED: { roles: ['SYSTEM'], action: 'APPROVE_FINAL' },
    REJECTED: { roles: APPROVER_ROLES, action: 'REJECT' },
    RETURNED: { roles: APPROVER_ROLES, action: 'RETURN' },
    RECALLED: { roles: OWNER_ROLES, action: 'RECALL' },
  },
  /*
    Two exits, and customer service holds both.

    Nikita Butala's two rules from 3 Sep bound this pair. Customer service never edits a
    request — everybody signed what they read, and quietly changing it afterwards would make
    the signatures worth less. And customer service never approves in the portal, because
    they approve it in SAP and doing it twice is duplicate work. So they look, and they
    either send it back with a reason or say it is fine to process.

    Sending back is no longer the expensive act it was in August: the request keeps its
    number, the requester fixes it, and it goes through the whole chain again as a new round.
  */
  APPROVED: {
    RETURNED: { roles: CS_ROLES, action: 'CS_RETURN' },
    CS_ACCEPTED: { roles: CS_ROLES, action: 'CS_ACCEPT' },
  },
  REJECTED: {},
  RECALLED: {},
  CS_ACCEPTED: {},
};

/** Statuses the requester may still edit in. */
export const EDITABLE_STATUSES = STATUS_GROUPS.EDITABLE;

/*
  There is no third list.

  A `REVIEW_EDITABLE_STATUSES = ['IN_REVIEW']` used to sit here, on the theory that a sales
  admin fixing a pack size themselves beat bouncing the request back for a day. Kirstin
  ended that on 8 Sep with the objection nobody had made: "if Kirsten is doing the changes,
  the requester will not come to know what exactly the changes is doing" — and the requester
  is the one who answers for the request. Gogan agreed and it was settled in the room.

  So the only people who edit a request are the people named in EDITABLE_STATUSES: whoever
  raised it, while it is theirs. Everyone else sends it back, which costs a round trip and
  buys a record of what was asked and what was done about it.
*/

/** Statuses that still count as "with someone for a decision". */
export const OPEN_STATUSES = STATUS_GROUPS.AWAITING;

export function isTerminal(status) {
  return Object.keys(TRANSITIONS[status] || {}).length === 0;
}

export function canTransition(from, to) {
  return Boolean(TRANSITIONS[from]?.[to]);
}

export function allowedFrom(status) {
  return Object.keys(TRANSITIONS[status] || {});
}

/**
 * Validate a status change and return the transition descriptor.
 * @throws 409 when the move is not legal, 403 when the actor's roles do not permit it.
 */
export function transition(from, to, { roles = [], system = false } = {}) {
  const move = TRANSITIONS[from]?.[to];
  if (!move) {
    const options = allowedFrom(from);
    throw conflict(
      options.length
        ? `A ${label(from)} request cannot become ${label(to)}. It can only become ${options.map(label).join(' or ')}.`
        : `A ${label(from)} request cannot change status.`
    );
  }
  if (move.roles.includes('SYSTEM') && move.roles.length === 1) {
    if (!system) throw forbidden('That change is made by the app, not by hand.');
    return move;
  }
  if (system) return move;
  if (!roles.some((r) => move.roles.includes(r))) {
    throw forbidden(`Your roles do not allow you to ${move.action.toLowerCase().replace(/_/g, ' ')} this request.`);
  }
  return move;
}

function label(status) {
  return String(status || '').toLowerCase().replace(/_/g, ' ');
}
