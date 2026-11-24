/**
 * Banner — the page-level "here is where this stands and what to do about it".
 *
 * There were six of these built by hand across the tracker, the decision page and the
 * editor, each a slightly different arrangement of a bold line and a paragraph inside a
 * `.flagbox`. They drifted: two had the glyph, one put the reason in a blockquote, one
 * coloured the body text amber and failed contrast at small sizes. This is the one shape.
 *
 * `.flagbox` stays for the small notes inside a card. A banner is the thing at the top of a
 * page that answers "why am I looking at this", so it is wider, carries actions, and is
 * allowed to be several lines long.
 *
 * The body text is `--ink`, never the tone colour. A tinted background plus tone-coloured
 * body at 14px does not clear 4.5:1 for wait or ok, and a paragraph is the part people
 * actually have to read. Glyph and title carry the tone; the prose stays legible.
 */

import { h } from '../dom.js';

/**
 * @param {object} options
 *   tone     'ok' | 'wait' | 'bad' | 'info' | 'muted'
 *   glyph    the shape that carries the meaning without colour
 *   title    short — one line
 *   body     string or Node; nodes are allowed so a live countdown can sit in the sentence
 *   meta     small line under the title (who, when)
 *   quote    somebody's own words, rendered as a quote rather than paraphrased
 *   hint     the smaller "what to do next" line
 *   actions  array of Nodes
 *   id       for aria-describedby from elsewhere on the page
 */
export function banner({
  tone = 'info', glyph, title, body, meta, quote, hint, actions = [], id,
} = {}) {
  const children = [];
  if (title) children.push(h('strong', { class: 'banner__title' }, title));
  if (meta) children.push(h('div', { class: 'banner__meta' }, meta));
  if (body) children.push(h('p', { class: 'banner__text' }, body));
  if (quote) children.push(h('blockquote', { class: 'quote' }, quote));
  if (hint) children.push(h('p', { class: 'help' }, hint));

  const live = actions.filter(Boolean);

  return h('section', { class: ['banner', `banner--${tone}`], id },
    glyph && h('span', { class: 'banner__glyph', 'aria-hidden': 'true' }, glyph),
    h('div', { class: 'banner__body' }, ...children),
    live.length ? h('div', { class: 'banner__actions' }, ...live) : null);
}
