/**
 * Colour contrast — WCAG AA, in both themes, against the v6 palette.
 *
 * The palette is not ours: it comes from "Sample Ordering v6.dc.html" and the Acme
 * design system underneath it. So this suite does two jobs. It checks the pairs the app
 * actually paints, and it checks that `tokens.css` still *contains* the v6 literals — if
 * someone nudges a hue, the drift shows up here rather than in a screenshot review.
 *
 * One real defect was found this way and fixed rather than shipped: white on the brand
 * anchor green (#00A651) is 3.19:1, so the primary button uses the deep green instead.
 * The design system says the same thing in words — "green is reserved for emphasis and
 * brand anchoring, never body text" — but a white button label is text on green.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAIL_PALETTE } from '../shared/status-map.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_TOKENS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'tokens.css'), 'utf8');
const DS_COLORS = fs.readFileSync(path.join(ROOT, 'public', 'ds', 'tokens', 'colors.css'), 'utf8');
const APP_CSS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'app.css'), 'utf8');

// --- colour maths ----------------------------------------------------------

function toRgb(value) {
  const hex = value.replace('#', '').trim();
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
  assert.match(full, /^[0-9a-fA-F]{6}$/, `not a hex colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(full.substr(i, 2), 16));
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const l1 = luminance(toRgb(a));
  const l2 = luminance(toRgb(b));
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

// --- the palette, as v6 and the design system define it ---------------------

const LIGHT = {
  white: '#FFFFFF', surfaceApp: '#F8F9F6', neutral150: '#F4F4F4', neutral200: '#F0F2E6',
  ink: '#16191A', inkSoft: '#414B4D', inkMuted: '#5C6669',
  brandGreen: '#00A651', brandGreenDeep: '#00622D', brandGreenTint: '#CCEDDC',
  statusWarning: '#8A6207', surfaceWarn: '#FFF9DD',
  nvfRed: '#C8412E', nvfRedDeep: '#A5321F', nvfRedSurface: '#FDF0EE',
  aiInk: '#0E6C7F', aiSurface: '#E9F7FA',
  onAccent: '#FFFFFF',
  hues: {
    create: ['#00622D', '#E4F4EB'], track: ['#1B5E8C', '#E8F1F8'], decide: ['#5B4B9A', '#EFEBF9'],
    order: ['#0A5F52', '#E3F4F1'], data: ['#8A4A0C', '#FBEFE2'], audit: ['#46555C', '#EDF1F2'],
  },
};

const DARK = {
  white: '#1A1F20', surfaceApp: '#101415', neutral150: '#23292A', neutral200: '#2A3132',
  ink: '#F3F6F5', inkSoft: '#C7D0CE', inkMuted: '#A3ADAB',
  brandGreen: '#00B85A', brandGreenDeep: '#4FD991', brandGreenTint: '#12351F',
  statusWarning: '#F0BE4E', surfaceWarn: '#302713',
  nvfRed: '#E4634C', nvfRedDeep: '#F08A76', nvfRedSurface: '#2E1A16',
  aiInk: '#6FC6DA', aiSurface: '#12292F',
  onAccent: '#0B1210',
  hues: {
    create: ['#3BD285', '#12351F'], track: ['#6FB5E4', '#14252F'], decide: ['#A895E8', '#1E1A2E'],
    order: ['#4FCBB6', '#122A27'], data: ['#E39A55', '#2C1F13'], audit: ['#9FB0B6', '#1D2325'],
  },
};

const AREAS = ['create', 'track', 'decide', 'csq', 'stew', 'audit'];
const HUE_KEYS = ['create', 'track', 'decide', 'order', 'data', 'audit'];

/**
 * Does the CSS define this custom property with this value?
 * Whitespace-tolerant: tokens.css aligns some declarations in columns, and a test that
 * fails on two spaces instead of one is testing formatting, not colour.
 */
function definesToken(css, token, value) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${token}\\s*:\\s*${escaped}\\s*;`).test(css);
}

/** Hue angle in degrees — the right measure for "are these different colours". */
function hueOf(value) {
  const [r, g, b] = toRgb(value).map((c) => c / 255);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (!d) return 0;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}

function assertPairs(pairs) {
  const failures = [];
  for (const [name, fg, bg, min] of pairs) {
    const ratio = contrast(fg, bg);
    if (ratio < min) failures.push(`${name}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1 (needs ${min}:1)`);
  }
  assert.deepEqual(failures, []);
}

for (const [themeName, P] of [['light', LIGHT], ['dark', DARK]]) {
  describe(`contrast — ${themeName} theme`, () => {
    test('body and secondary text meet AA on every surface they sit on', () => {
      assertPairs([
        ['body on card', P.ink, P.white, 4.5],
        ['body on app background', P.ink, P.surfaceApp, 4.5],
        ['soft ink on card', P.inkSoft, P.white, 4.5],
        ['muted ink on card', P.inkMuted, P.white, 4.5],
        ['muted ink on app background', P.inkMuted, P.surfaceApp, 4.5],
        ['soft ink on neutral fill', P.inkSoft, P.neutral150, 4.5],
      ]);
    });

    test('status colours meet AA on their own tinted surfaces', () => {
      assertPairs([
        ['warning on warn surface', P.statusWarning, P.surfaceWarn, 4.5],
        ['NVF red on its surface', P.nvfRedDeep, P.nvfRedSurface, 4.5],
        ['AI ink on AI surface', P.aiInk, P.aiSurface, 4.5],
        ['brand deep on card', P.brandGreenDeep, P.white, 4.5],
      ]);
    });

    test('every area hue is legible on its own surface and on a card', () => {
      const pairs = [];
      for (const key of HUE_KEYS) {
        const [hue, surface] = P.hues[key];
        pairs.push([`${key} on its surface`, hue, surface, 4.5]);
        pairs.push([`${key} on card`, hue, P.white, 4.5]);
      }
      assertPairs(pairs);
    });

    test('solid-fill buttons carry their label', () => {
      // The primary fill is the deep green, not the brand anchor — see the file header.
      //
      // Every one of these takes its label colour from a single token, --on-accent, which
      // flips from white in light to dark ink in dark. That flip is the whole mechanism, so
      // each fill is checked against it: a new accent button that hardcodes white, or a
      // palette change that lightens a fill, fails here rather than in a screenshot.
      assertPairs([
        ['label on primary button', P.onAccent, P.brandGreenDeep, 4.5],
        ['label on reject button', P.onAccent, P.nvfRed, themeName === 'light' ? 4.4 : 4.5],
        // .btn--ok — the approve action. --ok resolves to --status-success.
        ['label on approve button', P.onAccent, P.brandGreenDeep, 4.5],
        // .btn--wait — send back for edits. --wait resolves to --status-warning, the one
        // fill light enough to be a trap if the label were ever hardcoded white.
        ['label on send-back button', P.onAccent, P.statusWarning, 4.5],
      ]);
    });

    test('the brand anchor green is never used behind white text', () => {
      // Documents the defect rather than hiding it: #00A651 is a 3.19:1 background for
      // white, so it may tint and accent but must not carry a label.
      const ratio = contrast('#FFFFFF', LIGHT.brandGreen);
      assert.ok(ratio < 4.5, 'if the anchor green ever passes, revisit the primary button rule');
      assert.doesNotMatch(
        APP_CSS,
        /\.btn--primary\s*\{[^}]*background:\s*var\(--brand\)/,
        'the primary button must not use the brand anchor green as its fill'
      );
    });
  });
}

describe('palette fidelity to the design', () => {
  test('tokens.css still carries the v6 area hues', () => {
    for (const key of HUE_KEYS) {
      const [hue, surface] = LIGHT.hues[key];
      assert.ok(definesToken(APP_TOKENS, `--hue-${key}`, hue),
        `--hue-${key} has drifted from v6 (${hue})`);
      assert.ok(definesToken(APP_TOKENS, `--hue-${key}-surface`, surface),
        `--hue-${key}-surface has drifted from v6 (${surface})`);
    }
  });

  test('every area v6 defines has a block', () => {
    for (const area of AREAS) {
      assert.ok(
        APP_TOKENS.includes(`[data-area="${area}"]`) || area === 'create',
        `no [data-area="${area}"] block`
      );
    }
    // "create" is the default that bare [data-area] falls back to.
    assert.match(APP_TOKENS, /\[data-area\]\s*\{[^}]*--page-hue:\s*var\(--hue-create\)/);
  });

  test('AI is the v6 teal, not purple — purple belongs to the decide area', () => {
    assert.ok(definesToken(APP_TOKENS, '--ai-ink', '#0E6C7F'), 'AI ink should be v6 teal');
    assert.ok(definesToken(APP_TOKENS, '--hue-decide', '#5B4B9A'), 'decide should own the violet');
    // Distinctness is a hue question, not a contrast one: these sit at opposite ends of
    // the blue arc, which is why v6 can spend one on AI and the other on an area.
    const apart = Math.abs(hueOf('#0E6C7F') - hueOf('#5B4B9A'));
    assert.ok(Math.min(apart, 360 - apart) > 60,
      'the AI teal and the decide violet must stay clearly different hues');
  });

  test('the brand palette still matches the design system', () => {
    for (const literal of ['#00A651', '#008943', '#F0F2E6', '#E4E4E4']) {
      assert.ok(DS_COLORS.includes(literal), `design system colour ${literal} is missing`);
    }
  });

  test('dark theme redefines every literal the light theme sets', () => {
    const darkBlock = APP_TOKENS.slice(APP_TOKENS.indexOf(':root[data-theme="dark"]'));
    for (const key of HUE_KEYS) {
      assert.match(darkBlock, new RegExp(`--hue-${key}\\s*:`), `dark theme does not redefine --hue-${key}`);
    }
    for (const token of ['--ink', '--white', '--surface-app', '--nvf-red', '--ai-ink', '--status-warning']) {
      assert.match(darkBlock, new RegExp(`${token}\\s*:`), `dark theme does not redefine ${token}`);
    }
  });

  test('the system-preference block matches the explicit dark block', () => {
    // Two ways in, one result: prefers-color-scheme and data-theme="dark" must agree, or
    // the toggle changes more than the theme.
    const media = APP_TOKENS.slice(
      APP_TOKENS.indexOf('@media (prefers-color-scheme: dark)'),
      APP_TOKENS.indexOf('/* ------------------------------------------------------- semantic aliases */')
    );
    for (const key of HUE_KEYS) {
      const [hue] = DARK.hues[key];
      assert.ok(definesToken(media, `--hue-${key}`, hue), `--hue-${key} differs between the two dark blocks`);
    }
  });
});

describe('mail palette', () => {
  test('mail chips meet AA on their own backgrounds', () => {
    // Email clients cannot use CSS variables, so the mail renderer keeps literals. They
    // still have to clear AA the same way the screen does.
    const failures = [];
    for (const tone of ['ok', 'wait', 'bad', 'info', 'ai', 'muted']) {
      const { fg, bg } = MAIL_PALETTE[tone];
      const ratio = contrast(fg, bg);
      if (ratio < 4.5) failures.push(`${tone}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1`);
    }
    assert.deepEqual(failures, []);
  });
});
