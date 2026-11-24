/**
 * Chip — the single rendering of a status anywhere in the UI.
 *
 * Always glyph + colour + label, from shared/status-map.js. Screens pass a status code,
 * never a colour, so a status can never be styled differently on two screens.
 */

import { h } from '../dom.js';
import {
  describeRequest, requestStatus, stepStatus, syncOutcome, describeFreshness, BADGE,
} from '/shared/status-map.js';

/** @param {{glyph:string, tone:string, label:string}} meta */
export function chip(meta, { size, plain, title } = {}) {
  return h('span', {
    class: ['chip', `chip--${meta.tone}`, size === 'sm' && 'chip--sm', plain && 'chip--plain'],
    title: title || meta.label,
  },
  h('span', { class: 'chip__glyph', 'aria-hidden': 'true' }, meta.glyph),
  h('span', {}, meta.label));
}

/**
 * Status of a whole request. `ctx` supplies the contextual wording — who it is waiting on
 * and for how long, the rejection reason, the SAP order number.
 */
export function statusChip(request, ctx = {}, options = {}) {
  return chip(describeRequest(request, ctx), options);
}

export function statusChipFor(code, options = {}) {
  return chip(requestStatus(code), options);
}

export function stepChip(code, options = {}) {
  return chip(stepStatus(code), options);
}

export function syncChip(outcome, options = {}) {
  return chip(syncOutcome(outcome), options);
}

/** Freshness of master-backed data: "✓ master" or "⚠ Sync overdue · 21d". */
export function freshnessChip(syncedAt, staleAfterDays, options = {}) {
  return chip(describeFreshness(syncedAt, staleAfterDays), { size: 'sm', ...options });
}

export function badgeChip(name, overrides = {}, options = {}) {
  const base = BADGE[name];
  if (!base) return null;
  return chip({ ...base, ...overrides }, { size: 'sm', ...options });
}

/**
 * AI-origin marker. Purple is reserved exclusively for this, so a suggestion can never be
 * mistaken for something the deterministic core decided.
 */
export function aiChip(label) {
  return chip({ ...BADGE.AI_SUGGESTION, label: label || BADGE.AI_SUGGESTION.label }, { size: 'sm' });
}
