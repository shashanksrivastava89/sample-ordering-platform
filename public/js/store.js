/**
 * store.js — session state shared by every screen.
 *
 * Deliberately thin. The server owns all truth; this caches the two things every screen
 * needs (who you are, how your region is configured) so navigation does not re-fetch them,
 * and holds the transient UI preferences that should survive a route change.
 */

import { api } from './api.js';

const state = {
  me: null,
  config: null,
  loaded: false,
  // UI preferences that persist across navigation but not across sessions.
  density: 'comfortable',
  gridMode: 'panel',
};

const listeners = new Set();

function emit() {
  for (const listener of listeners) listener(state);
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getState() { return state; }
export const me = () => state.me;
export const config = () => state.config;
export const region = () => state.me?.region || 'IN';

export function roles() { return state.me?.roles || []; }
/** Part of the app at all, as the server decided (server/core/access.js). */
export function hasAccess() { return state.me?.access?.participant !== false; }
export function can(capability) { return (state.me?.capabilities || []).includes(capability); }
export function hasRole(role) { return roles().includes(role); }

export function setDensity(next) {
  state.density = next;
  try { localStorage.setItem('nvf.density', next); } catch { /* private mode */ }
  emit();
}
export function density() { return state.density; }

/**
 * How the items grid behaves: 'panel' opens a dialog per item, 'grid' edits cells in place.
 * Remembered because it is a working preference, not a per-request decision — someone who
 * enters ten items at a time wants the grid every time.
 */
export function setGridMode(next) {
  state.gridMode = next;
  try { localStorage.setItem('nvf.gridMode', next); } catch { /* private mode */ }
  emit();
}
export function gridMode() { return state.gridMode || 'panel'; }

/** Purpose configuration by name, with the routability flags the config route computed. */
export function purpose(name) {
  return (state.config?.purposes || []).find((p) => p.purpose === name) || null;
}

export function fxRate() { return state.config?.fx || null; }
export function template() { return state.config?.template || null; }
export function seams() { return state.me?.seams || state.config?.seams || {}; }

export function flag(key, fallback = false) {
  const found = (state.config?.flags || []).find((f) => f.key === key);
  return found ? found.value : fallback;
}

/** Load identity then regional configuration. Everything else is fetched per screen. */
export async function boot() {
  state.me = await api.me();
  // Signed in but not set up: there is no configuration to show them, and asking would only
  // be refused. app.js draws the page that says how to get access instead.
  if (!hasAccess()) {
    state.loaded = true;
    emit();
    return state;
  }
  state.config = await api.config(state.me.region);
  try {
    const saved = localStorage.getItem('nvf.density');
    if (saved) state.density = saved;
    const savedMode = localStorage.getItem('nvf.gridMode');
    if (savedMode) state.gridMode = savedMode;
  } catch { /* private mode */ }
  state.loaded = true;
  emit();
  return state;
}

/** Refresh the counts in the nav after an action changes them. */
export async function refreshMe() {
  state.me = await api.me();
  emit();
  return state.me;
}

export async function refreshConfig() {
  state.config = await api.config(region());
  emit();
  return state.config;
}
