/**
 * theme.js — System → Light → Dark.
 *
 * The design review found the v6 reference defaulting to light with no system detection.
 * The rule here: on boot, an explicit stored choice wins; otherwise follow the operating
 * system. While the preference is "system" the app keeps listening, so a machine that
 * switches to dark at sunset takes the app with it without a reload.
 *
 * The choice is persisted twice — localStorage for instant application on the next paint
 * (including the server-rendered approval pages, which read the same key), and the user
 * profile so it follows someone to another device.
 */

import { api } from './api.js';

const STORAGE_KEY = 'nvf.theme';
export const MODES = ['system', 'light', 'dark'];

const query = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set();

function stored() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return MODES.includes(value) ? value : null;
  } catch {
    return null; // private browsing — fall back to the system preference
  }
}

function persist(mode) {
  try {
    if (mode === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, mode);
  } catch { /* nothing we can do; the in-memory choice still applies this session */ }
}

let mode = stored() || 'system';

export function resolved(currentMode = mode) {
  if (currentMode === 'dark') return 'dark';
  if (currentMode === 'light') return 'light';
  return query.matches ? 'dark' : 'light';
}

function apply() {
  document.documentElement.setAttribute('data-theme', resolved());
  for (const listener of listeners) listener(mode, resolved());
}

/** @param {'system'|'light'|'dark'} next */
export function setMode(next, { persistToProfile = true } = {}) {
  if (!MODES.includes(next)) return;
  mode = next;
  persist(next);
  apply();
  if (persistToProfile) {
    api.setTheme(next).catch(() => { /* preference is local-first; the server copy is a nicety */ });
  }
}

export function getMode() { return mode; }

/** Header toggle: System → Light → Dark → System. */
export function cycle() {
  setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
  return mode;
}

export function onChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * @param {string|null} profilePref preference stored on the user's profile
 */
export function initTheme(profilePref) {
  // A local choice is the more recent signal — someone just clicked the toggle on this
  // machine. Only fall back to the profile when nothing is stored locally.
  if (!stored() && profilePref && MODES.includes(profilePref)) {
    mode = profilePref;
    persist(profilePref);
  }
  apply();

  const onSystemChange = () => { if (mode === 'system') apply(); };
  if (typeof query.addEventListener === 'function') query.addEventListener('change', onSystemChange);
  else query.addListener(onSystemChange);
}

export const GLYPHS = { system: '◐', light: '☀', dark: '☾' };
