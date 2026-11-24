/**
 * Icons — thin-line SVG at the design system's weight.
 *
 * The Acme design system is explicit that emoji and unicode glyphs are not icons, so the
 * controls that a phone reduces to a symbol — back, close, next, add, remove — are drawn
 * here at 24×24 with a 1.6px stroke, the same as the rail's destination icons in zones.js.
 *
 * An icon is never the only thing a control says. Every button that shows one alone also
 * carries an aria-label from copy.js, so a screen reader hears "Close", not "button".
 */

import { h } from '../dom.js';

/** Path data, one array per icon. Kept as data so a new one is a line, not a component. */
export const ICONS = {
  back: ['M15 18l-6-6 6-6'],
  next: ['M9 18l6-6-6-6'],
  close: ['M18 6 6 18', 'M6 6l12 12'],
  check: ['M20 6 9 17l-5-5'],
  plus: ['M12 5v14', 'M5 12h14'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'],
  clip: ['M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5'],
  camera: [
    'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z',
    'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  ],
  search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.3-4.3'],
  edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  up: ['M12 19V5', 'M5 12l7-7 7 7'],
  alert: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 8v4', 'M12 16h.01'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  print: ['M6 9V2h12v7', 'M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2', 'M6 14h12v8H6z'],
  copy: [
    'M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2z',
    'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  ],
  returned: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  reject: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M15 9l-6 6', 'M9 9l6 6'],

  // The steps of a request, one per section of the form.
  person: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  building: [
    'M3 21h18', 'M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16',
    'M9 7h2', 'M13 7h2', 'M9 11h2', 'M13 11h2', 'M9 15h2', 'M13 15h2',
  ],
  truck: [
    'M1 4h14v12H1z', 'M15 9h4l3 3v4h-7V9z',
    'M5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z', 'M18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  ],
  note: [
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6',
    'M16 13H8', 'M16 17H8', 'M10 9H8',
  ],
  box: [
    'M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z',
    'm3.3 7 8.7 5 8.7-5', 'M12 22V12',
  ],
  review: [
    'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2',
    'M9 3h6v4H9z', 'm9 14 2 2 4-4',
  ],
};

/**
 * One icon, by name or by path data.
 * @param {string|string[]} name  a key of ICONS, or path data
 */
export function icon(name, { size = 16, stroke = 'currentColor', width = 1.6, className = 'icon' } = {}) {
  const paths = typeof name === 'string' ? (ICONS[name] || []) : name;
  const svg = h('svg', {
    viewBox: '0 0 24 24', width: String(size), height: String(size),
    fill: 'none', stroke, 'stroke-width': String(width),
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', class: className,
  });
  for (const d of [].concat(paths || [])) svg.append(h('path', { d }));
  return svg;
}

/**
 * A button that is an icon, with its words for anyone who cannot see it.
 * `label` is shown beside the icon when `showLabel` is set, and is always the aria-label.
 */
export function iconButton(name, { label, onClick, className = '', showLabel = false, size = 20, ...rest } = {}) {
  return h('button', {
    type: 'button',
    class: ['btn-icon', className].filter(Boolean).join(' '),
    'aria-label': showLabel ? null : label,
    title: showLabel ? null : label,
    onClick,
    ...rest,
  }, icon(name, { size }), showLabel && h('span', { class: 'btn-icon__label' }, label));
}
