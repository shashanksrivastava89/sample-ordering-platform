/**
 * dom.js — a very small hyperscript.
 *
 * There is no framework here (ADC rule: no bundler, no build step), but building screens
 * by concatenating HTML strings would mean hand-escaping every customer name and product
 * description, and one missed escape is an XSS hole. `h()` returns real DOM nodes and
 * assigns text through `textContent`, so user data can never be parsed as markup.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'rect', 'line', 'g', 'polyline', 'text']);

function applyProps(el, props) {
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;

    if (key === 'class' || key === 'className') {
      el.setAttribute('class', Array.isArray(value) ? value.filter(Boolean).join(' ') : value);
    } else if (key === 'style' && typeof value === 'object') {
      for (const [prop, val] of Object.entries(value)) {
        if (val === null || val === undefined || val === false) continue;
        // Object.assign silently drops custom properties — a CSSStyleDeclaration has no
        // "--item-hue" key to assign to. They have to go through setProperty.
        if (prop.startsWith('--')) el.style.setProperty(prop, String(val));
        else el.style[prop] = val;
      }
    } else if (key === 'dataset') {
      for (const [dk, dv] of Object.entries(value)) {
        if (dv !== null && dv !== undefined) el.dataset[dk] = dv;
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'ref' && typeof value === 'function') {
      value(el);
    } else if (key === 'html') {
      // Explicit opt-in, for markup this app generated itself. Never for user data.
      el.innerHTML = value;
    } else if (key === 'value' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
      el.value = value;
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') {
      el[key] = Boolean(value);
      if (!value) el.removeAttribute(key);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
}

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/**
 * @param {string} tag
 * @param {object} [props]
 * @param {...(Node|string|number|null|undefined|false|Array)} children
 */
export function h(tag, props, ...children) {
  const el = SVG_TAGS.has(tag)
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  if (props && (props instanceof Node || typeof props !== 'object' || Array.isArray(props))) {
    children.unshift(props);
  } else {
    applyProps(el, props);
  }
  appendChildren(el, children);
  return el;
}

export function frag(...children) {
  const f = document.createDocumentFragment();
  appendChildren(f, children);
  return f;
}

/**
 * Append children with the same filtering `h()` applies.
 *
 * `Node.append()` stringifies whatever it is given, so a conditional child written as
 * `cond && h(...)` renders the literal text "false" when the condition fails — and
 * `seamPanel(...)` returning null renders "null". Screens build their trees with exactly
 * that idiom, so they must go through this rather than the raw DOM method.
 */
export function mount(parent, ...children) {
  appendChildren(parent, children);
  return parent;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function replace(el, ...children) {
  clear(el);
  appendChildren(el, children);
  return el;
}

export function $(selector, root = document) { return root.querySelector(selector); }
export function $$(selector, root = document) { return [...root.querySelectorAll(selector)]; }

/** Debounce — used by every search-as-you-type field so lookups do not thrash. */
export function debounce(fn, ms = 220) {
  let timer;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

/**
 * Trap Tab inside a container while a modal is open, and restore focus on close.
 * Without this a keyboard user tabs straight out of a dialog into the page behind it.
 *
 * `initial` is what gets focus first, when the first focusable element is the wrong answer —
 * on a phone, a text box, which would open the keyboard over the dialog before anyone has
 * seen it.
 */
export function trapFocus(container, { initial } = {}) {
  const previous = document.activeElement;
  const selector = 'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';

  function onKeydown(event) {
    if (event.key !== 'Tab') return;
    const focusable = [...container.querySelectorAll(selector)].filter((el) => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  container.addEventListener('keydown', onKeydown);
  const firstField = initial || container.querySelector(selector);
  if (firstField) firstField.focus({ preventScroll: true });

  return () => {
    container.removeEventListener('keydown', onKeydown);
    if (previous && typeof previous.focus === 'function') previous.focus();
  };
}

/**
 * Rebuild part of the page without moving the reader.
 *
 * Emptying a container and filling it again lets the page shrink in between. The browser
 * then picks a new scroll position to suit the shorter page, and whoever was reading half
 * way down is dropped somewhere near the top, with a flash of nothing on the way. So the
 * container keeps its height for as long as `rebuild` runs, synchronous or not, and a
 * synchronous rebuild puts the scroll position back as well, since nobody can have
 * scrolled in the middle of one. An asynchronous one leaves the scroll alone once it is
 * done, because the reader may well have scrolled while it loaded.
 *
 * Returns whatever `rebuild` returns.
 */
export function keepingPlace(el, rebuild) {
  if (!el?.isConnected) return rebuild();
  const top = window.scrollY;
  el.style.minHeight = `${el.offsetHeight}px`;
  const release = () => { el.style.minHeight = ''; };

  let result;
  try {
    result = rebuild();
  } catch (err) {
    release();
    throw err;
  }
  if (result && typeof result.then === 'function') return result.finally(release);

  release();
  if (window.scrollY !== top) window.scrollTo({ top });
  return result;
}

/** Scroll an element into view and focus it — the validation rail's "go to" behaviour. */
export function focusAnchor(anchor) {
  const el = document.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`)
    || document.getElementById(anchor);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const target = el.matches('input,select,textarea,button') ? el : el.querySelector('input,select,textarea,button');
  if (target) target.focus({ preventScroll: true });
  el.classList.add('is-flash');
  setTimeout(() => el.classList.remove('is-flash'), 1200);
  return true;
}

/**
 * Make a native date input behave like people expect a date picker to behave.
 *
 * `<input type="date">` already *has* a picker, but its only affordance is a small icon at
 * the right edge, which inside a styled input reads as decoration. This opens the picker
 * from a click anywhere in the field, and from the keyboard, so the whole control is the
 * target. Typing still works — the picker is an addition, not a replacement, which matters
 * for anyone entering a date they already know.
 */
export function enableDatePicker(input) {
  if (!input || input.type !== 'date') return input;
  input.classList.add('input--date');

  const open = (event) => {
    if (input.disabled || input.readOnly) return;
    // The native indicator opens the picker itself; calling again would toggle it shut.
    if (event.target !== input) return;
    try { input.showPicker?.(); } catch { /* not supported, or blocked outside a gesture */ }
  };

  input.addEventListener('click', open);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (input.value) return; // typing a date; do not steal the key
    event.preventDefault();
    try { input.showPicker?.(); } catch { /* ignore */ }
  });
  return input;
}
