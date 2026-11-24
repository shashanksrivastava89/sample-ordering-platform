/**
 * Seam notes — honest statements about what is and is not connected.
 *
 * The rule from the handoff: no fake affordances. If SAP is not connected, the CS screen
 * says so and explains what happens instead. These are muted and factual, not warnings —
 * nothing here is broken, it is just not built yet.
 */

import { h } from '../dom.js';
import { t } from '/shared/copy.js';
import { seams } from '../store.js';

/** @param {{copyKey?:string, bodyKey?:string, state?:string}} seam */
export function seamNote(seam, { showBody = true } = {}) {
  if (!seam || !seam.copyKey) return null;
  return h('div', { class: 'seam-note' },
    h('span', { 'aria-hidden': 'true' }, seam.state === 'stub' ? '◌' : '⊘'),
    h('div', {},
      h('strong', {}, t(seam.copyKey)),
      showBody && seam.bodyKey && h('div', {}, t(seam.bodyKey))));
}

/**
 * The seam bar shown on screens whose behaviour is shaped by an unconnected adapter.
 * @param {string[]} names which seams matter on this screen
 */
export function seamBar(names = []) {
  const all = seams();
  const notes = names
    .map((name) => all[name])
    .filter((seam) => seam && seam.state !== 'configured')
    .map((seam) => seamNote(seam, { showBody: false }))
    .filter(Boolean);
  if (!notes.length) return null;
  return h('div', { class: 'seambar' }, ...notes);
}

/** Full-width explanation, for when a seam is the reason a whole screen looks empty. */
export function seamPanel(name) {
  const seam = seams()[name];
  if (!seam || seam.state === 'configured') return null;
  return h('div', { class: 'flagbox flagbox--info' },
    h('strong', {}, t(seam.copyKey || 'seam.aiOff')),
    seam.bodyKey && h('p', {}, t(seam.bodyKey)),
    seam.reason && h('p', { class: 'small' }, seam.reason));
}

/**
 * Pending-configuration marker for anything blocked on a human checkpoint, e.g. an
 * approver role nobody has named yet.
 */
export function pendingNote(checkpoint, message) {
  return h('div', { class: 'seam-note' },
    h('span', { 'aria-hidden': 'true' }, '⚠'),
    h('div', {},
      h('strong', {}, message),
      checkpoint && h('div', {}, t('seam.pendingCheckpoint', { id: checkpoint }))));
}
