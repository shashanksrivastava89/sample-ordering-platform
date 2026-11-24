/**
 * Email action tokens.
 *
 * An approver who never opens the app still has to be able to decide safely. These
 * tokens make the link in their inbox a real, scoped credential:
 *
 *   - scoped to one step of one request, so a forwarded link cannot approve anything else
 *   - hashed at rest, so the store never holds a usable secret
 *   - cleared once the step is acted on
 *   - expiring after ACTION_TOKEN_TTL_DAYS
 *   - bound to a content hash, so a link stops working if the request changed after the
 *     mail was sent — the approver is shown the new version instead of silently
 *     approving something they never read
 *
 * A step holds a *list* of live tokens rather than one. A reminder needs to be actionable
 * without killing the link in the original email, and the raw token cannot be recovered
 * from its hash to be reused, so each mail issues its own and all of them stay valid
 * until the step is decided.
 *
 * The link only reaches the confirm page. Easy Auth still authenticates the person, and
 * the confirm page still checks that the signed-in user is the assignee. The token
 * carries context; it does not replace identity.
 */

import { createHash } from 'node:crypto';
import { newToken } from './ids.js';
import { ACTION_TOKEN_TTL_DAYS } from './env.js';

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Content hash of everything an approver's decision depends on. Header notes, lines,
 * totals and the chain — but not timestamps, which change without changing meaning.
 *
 * The change note is in it. On a resubmission it is the first thing the reviewer and every
 * approver read, and editing it after they were mailed would change what they were told
 * without invalidating the link that told them.
 */
export function draftHash(request) {
  const material = {
    purpose: request.purpose,
    header: request.header,
    change_note: request.change_note || null,
    lines: (request.lines || []).map((l) => ({
      product_code: l.product_code,
      description: l.description,
      qty: l.qty,
      unit_price_inr: l.unit_price_inr,
      line_attrs: l.line_attrs || null,
    })),
    totals: { inr: request.totals?.inr ?? null },
    steps: (request.steps || []).map((s) => ({ seq: s.seq, assignee_email: s.assignee_email })),
    attachments: (request.attachments || []).map((a) => a.filename),
  };
  return createHash('sha256').update(stableStringify(material)).digest('hex').slice(0, 32);
}

/**
 * JSON with the keys in a fixed order.
 *
 * `JSON.stringify` writes keys in insertion order, which makes this hash depend on how an
 * object happened to be built. That is fine in memory and wrong the moment a request
 * round-trips through PostgreSQL: jsonb stores keys in its own canonical order, so the
 * header read back after a restart serialises differently from the one that was hashed when
 * the mail went out — and every action link in every approver's inbox reported the request
 * as changed. Nothing had changed; the database had merely tidied the keys.
 *
 * Found on the demo box after a deploy, which is exactly where it would have been found in
 * anger. Sorting makes the hash a function of the content, which is what it always claimed
 * to be.
 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * Issue a token for one step and record its hash on the step.
 * @returns {string} the raw token — belongs in the mail link and nowhere else.
 */
export function attachToken(request, step) {
  const token = newToken();
  const entry = {
    hash: hashToken(token),
    issued_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + ACTION_TOKEN_TTL_DAYS * 86400000).toISOString(),
    content_hash: draftHash(request),
  };
  step.action_tokens = [...(step.action_tokens || []), entry];
  return token;
}

/** Drop every live token for a step — called the moment the step is decided. */
/**
 * Mark a decided step's links as used, rather than forgetting them.
 *
 * A step is offered to everyone who may take it, each with a link of their own, and when one
 * of them acts the others' links have to stop working — and have to say why. Forgetting them
 * managed the first and not the second: on 23 Sep Hritik's copy of the mail, opened after
 * Gogan had OK'd the request, said "This approval link has expired", which reads as a fault in
 * the app rather than as "Gogan has already done this". A retired link still resolves — to
 * ACTED, never to OK — and the page names who acted and when.
 *
 * `clearTokens` stays for the cases that should forget: a reassignment, a recall, a forced
 * completion. Those are about the link no longer belonging to anyone, not about it being done.
 */
export function retireTokens(step, now = new Date().toISOString()) {
  step.action_tokens = (step.action_tokens || []).map((entry) => (
    entry.retired_at ? entry : { ...entry, retired_at: now }
  ));
}

export function clearTokens(step) {
  step.action_tokens = [];
}

/**
 * A token for customer service, who have no step.
 *
 * Nikita's team handle almost everything from Outlook and will seldom open the app, so the
 * hand-off mail has to carry their two answers — fine to process, or send it back — the same
 * way an approver's mail carries theirs. There is no step to hang it on, so it hangs on the
 * request, one per recipient, and dies the moment either answer is given.
 *
 * Not bound to a content hash. An approved request cannot change except for customer
 * service replacing the invoice PDF with the copy out of SAP, and a link that died because
 * its own owner attached the right document would be a link that punished doing the job.
 */
export function attachCsToken(request, to) {
  const token = newToken();
  request.cs_tokens = [...(request.cs_tokens || []), {
    hash: hashToken(token),
    to: String(to || '').toLowerCase(),
    issued_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + ACTION_TOKEN_TTL_DAYS * 86400000).toISOString(),
  }];
  return token;
}

/**
 * Retire, not delete.
 *
 * A retired token stays in the list so that the link in somebody's inbox still resolves to
 * this request and can say *why* it no longer works — "already handled", or "this went round
 * again since that mail" — instead of the "unknown link" a deleted one would earn. Deleting
 * would also drop it from the index, which is the same thing said less helpfully.
 */
export function retireCsTokens(request, now = new Date().toISOString()) {
  request.cs_tokens = (request.cs_tokens || []).map((entry) => (
    entry.retired_at ? entry : { ...entry, retired_at: now }
  ));
}

export function tokenHashes(step) {
  return (step.action_tokens || []).map((entry) => entry.hash);
}

export const TOKEN_STATE = {
  OK: 'ok',
  UNKNOWN: 'unknown',
  EXPIRED: 'expired',
  ACTED: 'acted',
  CHANGED: 'changed',
};

/**
 * Resolve a raw token from a link.
 * @returns {{state: string, request?: object, step?: object}}
 */
export function resolveActionToken(store, token) {
  if (!token) return { state: TOKEN_STATE.UNKNOWN };
  const hash = hashToken(token);
  const found = store.findByActionToken(hash);
  if (!found) return { state: TOKEN_STATE.UNKNOWN };

  const { request, step } = found;

  // A customer-service token: the request itself is the thing acted on.
  if (found.cs) {
    const entry = (request.cs_tokens || []).find((e) => e.hash === hash);
    if (!entry) return { state: TOKEN_STATE.UNKNOWN };
    if (request.status !== 'APPROVED') return { state: TOKEN_STATE.ACTED, request, step: null, cs: true };
    // Approved again after a send-back: this link belongs to a version that no longer exists.
    if (entry.retired_at) return { state: TOKEN_STATE.CHANGED, request, step: null, cs: true };
    if (entry.expires_at && new Date(entry.expires_at) < new Date()) {
      return { state: TOKEN_STATE.EXPIRED, request, step: null, cs: true };
    }
    return { state: TOKEN_STATE.OK, request, step: null, cs: true, recipient: entry.to };
  }

  const entry = (step.action_tokens || []).find((e) => e.hash === hash);
  if (!entry) return { state: TOKEN_STATE.UNKNOWN };

  if (step.status !== 'CURRENT') return { state: TOKEN_STATE.ACTED, request, step };
  // Retired by a decision, on a step that is somehow live again: never a way back in. Reopening
  // clears a step's links outright, so this is the belt to that pair of braces.
  if (entry.retired_at) return { state: TOKEN_STATE.CHANGED, request, step };
  if (entry.expires_at && new Date(entry.expires_at) < new Date()) {
    return { state: TOKEN_STATE.EXPIRED, request, step };
  }
  if (entry.content_hash && entry.content_hash !== draftHash(request)) {
    return { state: TOKEN_STATE.CHANGED, request, step };
  }
  return { state: TOKEN_STATE.OK, request, step };
}
