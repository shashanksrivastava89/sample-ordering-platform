/**
 * Approval chain — who will approve, who has, and who is waiting.
 *
 * Rendered identically before submit (as a preview of what will happen) and after (as the
 * record of what did), because they are the same data from the same policy engine. That
 * is what makes "Submitting will route to…" trustworthy rather than a guess.
 *
 * A step can be offered to more than one person, and that is shown rather than hidden. Some
 * requesters have several paths through the sheet; before anybody acts, every one of them is
 * genuinely possible, and picking one to display would be exactly the guess this component
 * exists to avoid. Whoever acts settles it, and the alternatives disappear from the steps
 * after theirs — the path narrows as it travels and never widens again.
 *
 * Written on one line ("Gogan Boylan or Hritik Bowman") rather than as a branch drawing: the
 * shape is worth knowing, but not worth a third of the screen on the majority of requests
 * that have only one path.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';
import { date, daysSince, usd, inr } from '/shared/format.js';
import { chip } from './chip.js';
import { BADGE, stepStatus } from '/shared/status-map.js';

/**
 * @param {object[]} steps
 * @param {object} [options] {band, basis, showBand, compact, skipped}
 */
export function chainView(steps = [], {
  band, basis, showBand = true, totalInr, totalUsd, skipped = [],
} = {}) {
  if (!steps.length) {
    return h('p', { class: 'dim small' }, t('chain.previewEmpty'));
  }

  return h('div', {},
    showBand && band && h('div', { class: 'row', style: { marginBottom: 'var(--s-3)' } },
      chip({ glyph: '⌗', tone: 'info', label: `${t('chain.band')}: ${band.label || band.band}` }, { size: 'sm' }),
      h('span', { class: 'small dim' },
        basis || (totalUsd !== null && totalUsd !== undefined
          ? t('chain.basis', { usd: usd(totalUsd), inr: inr(totalInr) })
          : ''))),

    h('ol', { class: 'chain' }, ...steps.map((step) => stepRow(step))),
    skippedLevels(skipped));
}

/**
 * The levels the sheet declares that this request does not use, and why.
 *
 * A chain that is one step shorter than usual looks exactly like a chain that never had that
 * step. Both are legitimate — the value is under the threshold, the sheet says N/A for this
 * row, the person entering it is the named reviewer and nobody reviews their own work — but
 * "why is there no divisional head on this one" should be answerable on the screen rather
 * than by a phone call, and a missing approval that nobody can account for is the thing this
 * is guarding against.
 */
function skippedLevels(skipped) {
  if (!skipped?.length) return null;

  return h('ul', { class: 'chain-skipped' },
    ...skipped.map((level) => h('li', {},
      h('span', { 'aria-hidden': 'true' }, '– '),
      h('span', { class: 'chain-skipped__title' }, level.title),
      ' ',
      h('span', { class: 'chain-skipped__why' }, reasonFor(level)))));
}

export function reasonFor(level) {
  if (level.reason === 'BELOW_BAND') {
    return t('chain.skippedBelowBand', {
      band: level.applies_from_usd ? usd(level.applies_from_usd) : (level.band_label || ''),
    });
  }
  if (level.reason === 'RAISED_BY_REVIEWER') return t('chain.skippedOwnRequest');
  if (level.notation === 'N/A') return t('chain.skippedNotApplicable');
  return t('chain.skippedBlank');
}

/**
 * Who this step is with.
 *
 * Everyone who may act, not only the one the mail was addressed to — a step offered to two
 * people that reads as one person's name is a step the other one does not know is theirs.
 * Once somebody has acted, only they are named: the question is settled.
 */
function namesOn(step) {
  const primary = step.assignee_name || t('chain.unresolved');
  const others = (step.acted_at ? [] : step.alternates || []).map((a) => a.name);
  if (!others.length) return primary;
  return t('chain.orOneOf', { first: primary, rest: others.join(', ') });
}

function stepRow(step) {
  const meta = stepStatus(step.status);
  const skipped = step.status === 'SKIPPED';
  const waitingDays = step.status === 'CURRENT' && step.assigned_at ? daysSince(step.assigned_at) : null;

  return h('li', { class: ['chain__step', skipped && 'chain__step--skipped'] },
    // Glyph and tone from the shared map, not a local table. The local one predated the
    // RETURNED step status and never learned it, so a step somebody had sent back drew as a
    // plain pending circle — the one state on the chain that is somebody's turn to act.
    h('span', {
      class: `chain__glyph chain__glyph--${meta.tone}`,
      'aria-hidden': 'true',
    }, meta.glyph),

    h('div', { class: 'chain__body' },
      h('div', { class: 'chain__title' }, step.title),

      h('div', { class: 'chain__meta' },
        namesOn(step),
        step.status === 'CURRENT' && waitingDays !== null
          ? ` · ${t('approval.waitingSince', { when: `${waitingDays}d` })}`
          : '',
        step.acted_at ? ` · ${date(step.acted_at)}` : '',
        step.acted_via === 'email' ? ' · by email' : '',
        skipped && step.skipped_reason ? ` · ${step.skipped_reason}` : ''),

      step.comment && h('p', { class: 'chain__comment' }, `“${step.comment}”`),
      step.reminded_at && h('p', { class: 'chain__meta' },
        t('approval.reminderSent', { when: date(step.reminded_at) }))),

    h('span', { class: 'sr-only' }, t('a11y.statusLabel', { label: meta.label })));
}

/**
 * One-line consequence text for the submit button: "Submitting will route to: L1 Ranbir
 * Barrqushi → L2 Feargal Butala".
 */
export function chainConsequence(steps = []) {
  const active = steps.filter((s) => s.status !== 'SKIPPED');
  if (!active.length) return t('review.routesToNobody');
  const names = active.map((step) => {
    // Matrix steps are known by their level (L1, L2); purpose steps have no useful code,
    // so they are named by their role title instead of a raw PURPOSE_* constant.
    const prefix = step.source === 'MATRIX' ? step.level_code : step.title;
    return `${prefix} ${step.assignee_name}`;
  }).join(' → ');
  return `${t('review.routesTo')} ${names}`;
}

/** Compact "waiting on" line for list rows and cards. */
export function waitingLine(request) {
  if (!request.waiting_on_name) return null;
  const days = request.waiting_days;
  return h('span', { class: 'small dim' },
    t('approval.waitingOn', { name: request.waiting_on_name }),
    typeof days === 'number' ? ` · ${days}d` : '');
}
