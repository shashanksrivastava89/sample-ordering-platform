/**
 * router.js — hash routing.
 *
 * Hash rather than history API on purpose: the app is served by Express with a catch-all
 * that returns index.html, and hash routes keep approval links, print links and the dev
 * outbox's deep links working without any server-side route table to keep in sync.
 */

import { clear } from './dom.js';

const routes = [];
let outlet = null;
let currentCleanup = null;
let notFoundHandler = null;
/** The path on screen, and the screen's own answer to a change of query, if it has one. */
let renderedPath = null;
let queryHandler = null;
/** Which render is the latest: a screen that redirects while rendering starts another. */
let renderSeq = 0;

/**
 * @param {string} pattern e.g. '/requests/:id'
 * @param {(ctx: {params: object, query: URLSearchParams, path: string}) => (Node|Promise<Node>)} handler
 */
export function route(pattern, handler, meta = {}) {
  const names = [];
  const regex = new RegExp(`^${pattern
    .replace(/\/:([^/]+)/g, (_, name) => { names.push(name); return '/([^/]+)'; })
    .replace(/\*/g, '.*')}$`);
  routes.push({ pattern, regex, names, handler, meta });
}

export function setNotFound(handler) { notFoundHandler = handler; }

export function currentPath() {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  return raw.split('?')[0] || '/';
}

export function currentQuery() {
  const raw = window.location.hash.replace(/^#/, '');
  const index = raw.indexOf('?');
  return new URLSearchParams(index === -1 ? '' : raw.slice(index + 1));
}

export function navigate(path, { replace: doReplace = false } = {}) {
  const target = `#${path}`;
  if (doReplace) {
    // In place, keeping the entry's state: it holds the entry's position in the tab's
    // history (phone.js), and a replaced entry stands where the old one stood.
    history.replaceState(history.state, '', target);
    void render();
  } else {
    window.location.hash = path;
  }
}

function match(path) {
  for (const entry of routes) {
    const found = entry.regex.exec(path);
    if (!found) continue;
    const params = {};
    entry.names.forEach((name, index) => { params[name] = decodeURIComponent(found[index + 1]); });
    return { entry, params };
  }
  return null;
}

async function render({ force = false } = {}) {
  if (!outlet) return;

  /*
    Same screen, different query.

    A screen that keeps some of its own state in the address — the step a phone is on in the
    request form — says so with `__onQuery`, and a change to the query alone is handed to it
    instead of rebuilding the screen. That is what lets the back gesture move between steps:
    each step is a history entry, and going back to one must not throw away the form.
  */
  if (!force && currentPath() === renderedPath && typeof queryHandler === 'function') {
    queryHandler(currentQuery());
    for (const listener of changeListeners) listener(renderedPath);
    return;
  }
  queryHandler = null;

  // Screens return an optional cleanup function via node.__cleanup — timers and document
  // listeners have to be released or every navigation leaks another one.
  if (typeof currentCleanup === 'function') {
    try { currentCleanup(); } catch { /* a failing cleanup must not block navigation */ }
    currentCleanup = null;
  }

  const path = currentPath();
  const found = match(path);
  const ctx = { params: found?.params || {}, query: currentQuery(), path };
  const seq = ++renderSeq;

  clear(outlet);
  outlet.setAttribute('aria-busy', 'true');

  try {
    const node = found
      ? await found.entry.handler(ctx)
      : (notFoundHandler ? await notFoundHandler(ctx) : document.createTextNode('Not found'));
    // Overtaken — the screen sent the reader elsewhere while it was being drawn. The later
    // render owns the page; this one is dropped, and let go of whatever it had set up.
    if (seq !== renderSeq) {
      try { node?.__cleanup?.(); } catch { /* it was never shown */ }
      return;
    }
    clear(outlet);
    if (node) outlet.append(node);
    currentCleanup = node?.__cleanup || null;
    queryHandler = node?.__onQuery || null;
    renderedPath = path;
    document.title = found?.entry.meta.title
      ? `${found.entry.meta.title} · Sample Ordering`
      : 'Sample Ordering';
  } catch (err) {
    if (seq !== renderSeq) return;
    clear(outlet);
    outlet.append(renderRouteError(err));
    renderedPath = null;
  } finally {
    if (seq === renderSeq) outlet.removeAttribute('aria-busy');
  }

  // A route change is a new page as far as the reader is concerned: reset scroll and put
  // focus at the top of the new content so a screen reader announces it.
  window.scrollTo({ top: 0 });
  outlet.focus?.({ preventScroll: true });
  for (const listener of changeListeners) listener(path);
}

let renderRouteError = (err) => {
  const pre = document.createElement('div');
  pre.className = 'empty';
  pre.textContent = err?.message || 'This screen could not be shown.';
  return pre;
};

export function setErrorRenderer(fn) { renderRouteError = fn; }

const changeListeners = new Set();
export function onRouteChange(listener) {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function start(outletEl) {
  outlet = outletEl;
  window.addEventListener('hashchange', () => render());
  if (!window.location.hash) window.location.replace('#/');
  else render();
}

export function refresh() { return render({ force: true }); }

/**
 * Rewrite the query of the address on screen without a new history entry or a render — for
 * a screen recording where it has landed, so that coming back to this entry lands there too.
 */
export function replaceQuery(params) {
  const search = new URLSearchParams(params).toString();
  const target = `#${currentPath()}${search ? `?${search}` : ''}`;
  if (window.location.hash !== target) history.replaceState(history.state, '', target);
}
