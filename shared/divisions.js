/**
 * Divisions — LSG and CDG.
 *
 * Everything the platform does today encodes one division's rules. CDG has a different
 * approval hierarchy, purpose-conditional forms backed by extra master data, and lot/batch
 * numbers as the norm rather than the exception. Those rules do not exist yet, so this
 * module does not pretend to know them. What it does is make the *dimension* first class,
 * so that when they arrive they are configuration rather than a rewrite:
 *
 *   - a request stores the division it was raised under
 *   - purposes, the approval matrix and the form template are looked up *by* division
 *   - a division with no configuration says so instead of silently borrowing LSG's
 *
 * The last point is the important one. A CDG request routed through LSG's approval chain
 * would look like it worked, and would be wrong in a way nobody notices until an approver
 * asks why they are being sent a diagnostics order.
 *
 * Isomorphic: imported by Node and fetched by the browser. No Node built-ins, no DOM.
 */

/** A division whose rules are complete enough to route a request. */
export const CONFIGURED = 'CONFIGURED';
/** Declared, shaped for, but not yet configured. Requests cannot be raised against it. */
export const PENDING = 'PENDING';

/**
 * How often lines in this division carry a lot/batch number.
 *
 * Advisory only — whether a *particular* line needs one is decided by the master data, not
 * by the division. This sets the reader's expectation, nothing more.
 */
export const LOT_TRACKING = {
  USUAL: 'USUAL',
  OCCASIONAL: 'OCCASIONAL',
  NONE: 'NONE',
};

/** Is this division ready to take requests? */
export function isRoutable(division) {
  return Boolean(division) && division.status === CONFIGURED;
}

/**
 * Why a division cannot take requests, in a form the UI can render.
 * @returns {{code: string, message: string, fix: string}|null}
 */
export function blockedReason(division) {
  if (!division) {
    return {
      code: 'UNKNOWN_DIVISION',
      message: 'That division is not set up in this region.',
      fix: 'A platform admin adds divisions in Admin.',
    };
  }
  if (isRoutable(division)) return null;
  return {
    code: 'DIVISION_PENDING',
    message: `Requests cannot be raised for ${division.name} yet — its approval hierarchy and `
      + 'purpose list have not been set up, so there is nobody to route this to.',
    fix: division.pending_checkpoint
      ? `A platform admin sets those up in Admin (checkpoint ${division.pending_checkpoint}). `
        + 'Until then, raise this under a division that is configured.'
      : 'A platform admin sets those up in Admin. Until then, raise this under a division '
        + 'that is configured.',
  };
}

/**
 * Does this purpose belong to this division?
 *
 * A purpose declares `divisions: ['LSG', 'CDG']` — a list, because the same ten NVF purposes
 * serve both. A single owner would have meant duplicating all ten under a second name, and
 * two rows that are meant to be identical drift.
 *
 * The LSG fallback is for records written before the field existed; a purpose that names no
 * division at all is LSG's, which is what every one of them was.
 *
 * Isomorphic — the new-request screen and the policy engine both call this, and they must
 * agree about which purposes a division may raise.
 */
export function purposeInDivision(purpose, divisionCode) {
  if (!divisionCode) return true;
  const wanted = String(divisionCode).toUpperCase();
  const declared = purpose?.divisions
    || (purpose?.division ? [purpose.division] : ['LSG']);
  return declared.map((code) => String(code).toUpperCase()).includes(wanted);
}

/** Short label for chips and headings. */
export function divisionLabel(division) {
  if (!division) return '—';
  return division.short || division.code || division.name;
}
