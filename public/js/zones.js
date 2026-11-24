/**
 * Destinations and zones — ported from "Sample Ordering v6.dc.html".
 *
 * v6 scopes a hue per functional area (`[data-area]` → `--page-hue` + `--page-wash`) so
 * the surroundings tell you which part of the product you are in before you read a
 * heading. Six areas, and this file is the one place that maps a route onto one.
 *
 * Icons are thin-line SVG paths, not unicode. The Acme design system is explicit that
 * "emoji and unicode glyphs are not used as icons" — they are drawn at 24×24 with a
 * ~1.6px stroke to sit with the icon library.
 */

/** Area ids match the `[data-area]` blocks in tokens.css and in v6. */
export const AREAS = ['create', 'track', 'decide', 'csq', 'stew', 'audit'];

/**
 * Area id → hue token suffix. They are not the same word: v6 names the *areas* after the
 * work ("csq", "stew") and the *hues* after the idea ("order", "data"). Mapping them here
 * keeps that quirk in one place instead of leaking `var(--hue-csq)` into a stylesheet
 * where it would silently resolve to nothing.
 */
const AREA_HUE = {
  create: 'create', track: 'track', decide: 'decide',
  csq: 'order', stew: 'data', audit: 'audit',
};

/** @returns {string} e.g. "var(--hue-order)" for the CS queue. */
export function hueVar(area, suffix = '') {
  const hue = AREA_HUE[area] || 'create';
  return `var(--hue-${hue}${suffix})`;
}

/**
 * The one place route knowledge lives: which destination a path belongs to, what it looks
 * like, and which area it sits in. The rail, the page wash and the page icon all read
 * this, so they cannot disagree about where you are.
 *
 * Order matters — the first match wins, so `/requests/:id/decide` resolves to the inbox
 * rather than to the request list.
 */
export const DESTINATIONS = [
  {
    key: 'home',
    href: '/',
    area: 'track',
    match: /^\/$/,
    icon: ['M3 10.6 12 3l9 7.6', 'M5.6 9.4V21h12.8V9.4'],
  },
  {
    key: 'new',
    href: '/new',
    area: 'create',
    // Editing and reviewing a draft are still "raising one", so the item stays lit.
    match: /^\/(new|requests\/[^/]+\/(edit|review))$/,
    icon: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M12 11v6', 'M9 14h6'],
  },
  {
    key: 'requests',
    href: '/requests',
    area: 'track',
    // The list and the tracker, but not the sub-screens that belong to other areas.
    match: /^\/requests(\/[^/]+)?$/,
    icon: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3.5 6h.01', 'M3.5 12h.01', 'M3.5 18h.01'],
  },
  {
    key: 'inbox',
    href: '/inbox',
    area: 'decide',
    match: /^\/(inbox|requests\/[^/]+\/decide)$/,
    icon: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z'],
  },
  {
    key: 'cs',
    href: '/cs',
    area: 'csq',
    match: /^\/cs/,
    icon: ['M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z', 'm3.3 7 8.7 5 8.7-5', 'M12 22V12'],
  },
  {
    key: 'master',
    href: '/master',
    area: 'stew',
    match: /^\/master/,
    icon: ['M3 5c0-1.7 4-3 9-3s9 1.3 9 3-4 3-9 3-9-1.3-9-3z', 'M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5', 'M3 12c0 1.7 4 3 9 3s9-1.3 9-3'],
  },
  {
    key: 'admin',
    href: '/admin',
    area: 'audit',
    match: /^\/admin/,
    icon: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1.5 14h5', 'M9.5 8h5', 'M17.5 16h5'],
  },
  {
    key: 'reports',
    href: '/reports',
    area: 'audit',
    match: /^\/reports/,
    icon: ['M3 3v18h18', 'M7.5 16v-5', 'M12 16V8', 'M16.5 16v-3'],
  },
  {
    key: 'outbox',
    href: '/outbox',
    area: 'audit',
    match: /^\/outbox/,
    icon: ['M22 2 11 13', 'm22 2-7 20-4-9-9-4z'],
  },
];

const BY_KEY = Object.fromEntries(DESTINATIONS.map((d) => [d.key, d]));

export function destinationFor(path) {
  return DESTINATIONS.find((d) => d.match.test(path)) || null;
}

export function destination(key) {
  return BY_KEY[key] || null;
}

/** @returns {string|null} area id, or null when a route sits outside the six. */
export function areaForPath(path) {
  return destinationFor(path)?.area ?? null;
}

export function iconForPath(path) {
  return destinationFor(path)?.icon ?? null;
}

/**
 * Apply the area to the document so CSS can pick it up. Set on the root element rather
 * than a wrapper so the page wash reaches `body`.
 */
export function applyArea(path) {
  const area = areaForPath(path);
  if (area) document.documentElement.setAttribute('data-area', area);
  else document.documentElement.removeAttribute('data-area');
  return area;
}
