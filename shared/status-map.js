/**
 * status-map.js — the ONE place scenarios are defined.
 *
 * Imported by the browser SPA *and* by the server-side mail renderer, so that a status
 * never drifts between what a requester sees in the app and what an approver sees in
 * their inbox.
 *
 * Rule: never colour-only. A status is always {glyph, tone, label} and all three travel
 * together. Glyph gives shape, tone gives colour, label gives words — a colour-blind
 * user, a greyscale print and a screen reader all get the same information.
 *
 * Isomorphic module: no Node built-ins, no DOM.
 */

/** Semantic tones. These map to CSS custom properties in tokens.css. */
export const TONES = ['ok', 'wait', 'bad', 'info', 'muted', 'ai'];

/**
 * Literal hex per tone for the *light* theme.
 *
 * Email clients cannot be trusted with CSS custom properties, so the mail renderer
 * resolves tones through this table instead. Values mirror the `--chip-*-fg` / `--chip-*-bg`
 * pairs in tokens.css — the contrast-tuned foregrounds, not the raw accents, because mail
 * uses these as text on the tinted background and has to clear 4.5:1 the same way the
 * screen does.
 */
export const MAIL_PALETTE = {
  ok: { fg: '#007A33', bg: '#E3F1E8' },
  wait: { fg: '#8A6206', bg: '#FBF3DC' },
  bad: { fg: '#B3271D', bg: '#FBE7E4' },
  info: { fg: '#2B6CB0', bg: '#E6EEF7' },
  muted: { fg: '#5A615C', bg: '#F0F3F1' },
  ai: { fg: '#6B4FA1', bg: '#EFEAF7' },
  ink: { fg: '#1A1D1B', bg: '#FFFFFF' },
  line: { fg: '#DCE2DE', bg: '#DCE2DE' },
  brand: { fg: '#007A33', bg: '#E3F1E8' },
};

/**
 * Request statuses. `label` is the static form; `describe()` produces the contextual
 * form ("Waiting on Feargal Butala · 2d") when the caller has a request to hand.
 */
export const REQUEST_STATUS = {
  DRAFT: { glyph: '○', tone: 'muted', label: 'Draft', order: 10 },
  SUBMITTED: { glyph: '◑', tone: 'wait', label: 'Submitted', order: 20 },
  // The detailed first pass. Separated from IN_APPROVAL because the question being asked
  // is different — "is this right?" rather than "do you agree?" — and because time spent
  // in review is a different number to report on than time spent waiting on approvers.
  IN_REVIEW: { glyph: '◔', tone: 'wait', label: 'In review', order: 25 },
  // Sent back for edits. Not a rejection: the request is alive and the ball is with the
  // requester, which is why it reads as an action rather than an outcome.
  RETURNED: { glyph: '↰', tone: 'wait', label: 'Sent back for edits', order: 27 },
  IN_APPROVAL: { glyph: '◐', tone: 'wait', label: 'In approval', order: 30 },
  APPROVED: { glyph: '✓', tone: 'ok', label: 'Approved', order: 40 },
  REJECTED: { glyph: '✕', tone: 'bad', label: 'Rejected', order: 50 },
  RECALLED: { glyph: '↩', tone: 'muted', label: 'Recalled', order: 60 },
  /*
    Customer service has looked at a fully approved request and is punching it in SAP.

    The end of the story in this app, and deliberately not called "closed" or "punched":
    the order lives in SAP from here and this app never learns what became of it, so a
    status implying it knows would be a claim it cannot back. A filled circle rather than
    the tick — approved is a decision, this is the finish.
  */
  CS_ACCEPTED: { glyph: '●', tone: 'ok', label: 'Accepted by customer service', order: 70 },
};

/** Statuses of a single approval step within a chain. */
export const STEP_STATUS = {
  PENDING: { glyph: '○', tone: 'muted', label: 'Pending' },
  CURRENT: { glyph: '◐', tone: 'wait', label: 'Waiting' },
  APPROVED: { glyph: '✓', tone: 'ok', label: 'Approved' },
  REJECTED: { glyph: '✕', tone: 'bad', label: 'Rejected' },
  RETURNED: { glyph: '↰', tone: 'wait', label: 'Sent back' },
  SKIPPED: { glyph: '–', tone: 'muted', label: 'Skipped' },
};

/**
 * Non-status badges that use the same visual grammar.
 * AI purple is reserved *exclusively* for AI-origin content so that "the system said so"
 * and "a model suggested this" are never confusable.
 */
export const BADGE = {
  AI_SUGGESTION: { glyph: '✨', tone: 'ai', label: 'Suggested — review' },
  MASTER_VERIFIED: { glyph: '✓', tone: 'ok', label: '✓ master' },
  STALE_DATA: { glyph: '⚠', tone: 'wait', label: 'Sync overdue' },
  USER_PRICE: { glyph: '✎', tone: 'wait', label: 'Typed price' },
  SEAM_OFF: { glyph: '⊘', tone: 'muted', label: 'Not connected' },
  PENDING_CONFIG: { glyph: '⚠', tone: 'wait', label: 'Pending confirmation' },
};

/** Sync-run outcomes, reused by the reconciliation report and the staging grid. */
export const SYNC_OUTCOME = {
  ADDED: { glyph: '+', tone: 'ok', label: 'Added' },
  UPDATED: { glyph: '±', tone: 'info', label: 'Updated' },
  UNCHANGED: { glyph: '=', tone: 'muted', label: 'Unchanged' },
  DEACTIVATED: { glyph: '⊘', tone: 'wait', label: 'Deactivated' },
  REJECTED: { glyph: '✕', tone: 'bad', label: 'Rejected' },
};

const FALLBACK = { glyph: '·', tone: 'muted', label: 'Unknown' };

/*
  Statuses this app no longer has, and what to call them when one turns up anyway.

  The 3 Sep rework removed the fulfilment tail, and UAT kept five requests in the statuses it
  removed — a deploy replaces the code and not the rows. They rendered as "· CLOSED", which
  reads as a bug rather than as history, and on 8 Sep nobody could tell at a glance which of
  the odd-looking rows were odd for a reason.

  Naming them costs three lines and means the next retirement explains itself. Deliberately
  not added to the status filter: these rows go when the environment is reset, and three dead
  options in everyone's dropdown for ever is a worse trade than a row that has to be found
  under "All".
*/
const RETIRED_STATUS = {
  CLOSED: { glyph: '·', tone: 'muted', label: 'Closed — before the case rework', retired: true },
  CS_PROCESSED: { glyph: '·', tone: 'muted', label: 'Processed in SAP — before the case rework', retired: true },
  CS_REJECTED: { glyph: '·', tone: 'muted', label: 'Rejected by customer service — before the case rework', retired: true },
  SUPPLIED: { glyph: '·', tone: 'muted', label: 'Supplied — before the case rework', retired: true },
  READY_TO_CLOSE: { glyph: '·', tone: 'muted', label: 'Ready to close — before the case rework', retired: true },
};

/** Look up a request status, never throwing on an unexpected value. */
export function requestStatus(code) {
  return REQUEST_STATUS[code]
    || RETIRED_STATUS[code]
    || { ...FALLBACK, label: String(code || 'Unknown') };
}

export function stepStatus(code) {
  return STEP_STATUS[code] || { ...FALLBACK, label: String(code || 'Unknown') };
}

export function syncOutcome(code) {
  return SYNC_OUTCOME[code] || { ...FALLBACK, label: String(code || 'Unknown') };
}

/**
 * Named sets of statuses — the one place a question like "is this still open?" is answered.
 *
 * These used to be spelled out separately in fourteen places: the state machine, the request
 * service, four routes, the scheduler, and half a dozen screens. Every status added or
 * removed meant finding all fourteen, and the CS queue and the CS count disagreed for a week
 * because somebody found thirteen. One definition, imported by Node and the browser alike.
 *
 * Membership is a *question*, not a synonym for a status. RECALLABLE and OPEN overlap
 * heavily and still say different things — a returned request is open but is not waiting on
 * anybody.
 */
export const STATUS_GROUPS = {
  /** The requester holds it and may change it. */
  EDITABLE: ['DRAFT', 'RETURNED'],
  /** Sitting with somebody for a decision. */
  AWAITING: ['IN_REVIEW', 'IN_APPROVAL'],
  /** The requester can still pull it back. */
  RECALLABLE: ['IN_REVIEW', 'IN_APPROVAL', 'RETURNED'],
  /** Still moving — not yet an outcome. */
  OPEN: ['SUBMITTED', 'IN_REVIEW', 'IN_APPROVAL', 'RETURNED'],
  /** What customer service works from. */
  CS_QUEUE: ['APPROVED'],
  /** Approved and beyond — counts as a yes for reporting. */
  DONE: ['APPROVED', 'CS_ACCEPTED'],
  /** No outgoing transitions at all. */
  TERMINAL: ['REJECTED', 'RECALLED', 'CS_ACCEPTED'],
  /** A record rather than a workflow: its approvals may no longer be moved. */
  FINISHED: ['APPROVED', 'REJECTED', 'RECALLED', 'CS_ACCEPTED'],
};

/**
 * How one field changed between two rounds. Same grammar as every other badge: a glyph
 * carries the meaning, the tone reinforces it, the label is what a screen reader reads.
 */
export const DIFF_KIND = {
  CHANGED: { glyph: '±', tone: 'info', label: 'Changed' },
  ADDED: { glyph: '+', tone: 'ok', label: 'Added' },
  REMOVED: { glyph: '−', tone: 'bad', label: 'Removed' },
};

export function diffKind(code) {
  return DIFF_KIND[code] || { ...FALLBACK, label: String(code || 'Unknown') };
}

/**
 * Contextual label for a request — the version a human actually wants to read.
 *
 * @param {object} request
 * @param {object} [ctx] - {waitingOn, waitingDays, rejectReason, returnedBy, acceptedAt}
 * @returns {{glyph:string, tone:string, label:string, code:string}}
 */
export function describeRequest(request, ctx = {}) {
  const code = request?.status || 'DRAFT';
  const base = requestStatus(code);
  let label = base.label;

  if (code === 'IN_APPROVAL' || code === 'SUBMITTED') {
    const who = ctx.waitingOn || request?.waiting_on_name;
    const days = ctx.waitingDays ?? request?.waiting_days;
    if (who) label = `Waiting on ${who}`;
    if (who && typeof days === 'number') label = `Waiting on ${who} · ${days}d`;
  }
  if (code === 'IN_REVIEW') {
    const who = ctx.waitingOn || request?.waiting_on_name;
    const days = ctx.waitingDays ?? request?.waiting_days;
    if (who) label = typeof days === 'number' ? `In review with ${who} · ${days}d` : `In review with ${who}`;
  }
  // Who sent it back, not why. The reason is a paragraph and belongs in the banner; a chip
  // that grows to hold one stops being a chip. It rides along in the chip's `title`.
  if (code === 'RETURNED') {
    const who = ctx.returnedBy || request?.returned_by_name;
    if (who) label = `Sent back by ${who}`;
  }
  if (code === 'REJECTED') {
    const reason = ctx.rejectReason || request?.reject_reason;
    if (reason) label = `Rejected — ${reason}`;
  }
  if (code === 'CS_ACCEPTED') {
    const at = ctx.acceptedAt || request?.accepted_at;
    if (at) label = `Accepted by customer service · ${shortDate(at)}`;
  }
  return { ...base, label, code };
}

/* A local formatter. shared/format.js imports nothing from here, and this module is imported
   by the mail renderer as well as the browser, so it stays dependency-free in both
   directions. */
function shortDate(value) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return String(value);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${at.getDate()} ${months[at.getMonth()]}`;
}

/**
 * Freshness badge for master-backed values.
 * @param {string|Date|null} syncedAt
 * @param {number} staleAfterDays
 */
export function describeFreshness(syncedAt, staleAfterDays = 14) {
  if (!syncedAt) return { ...BADGE.SEAM_OFF, label: 'No sync yet' };
  const at = new Date(syncedAt);
  const ageDays = Math.floor((Date.now() - at.getTime()) / 86400000);
  if (ageDays > staleAfterDays) {
    return { ...BADGE.STALE_DATA, label: `Sync overdue · ${ageDays}d`, ageDays };
  }
  return { ...BADGE.MASTER_VERIFIED, label: '✓ master', ageDays };
}

/** Tone → CSS custom property names, so components never hardcode a colour. */
export function toneVars(tone) {
  const t = TONES.includes(tone) ? tone : 'muted';
  const fg = t === 'muted' ? 'var(--ink-2)' : `var(--${t})`;
  const bg = t === 'muted' ? 'var(--surface-2)' : `var(--chip-${t}-bg, var(--surface-2))`;
  return { fg, bg };
}
