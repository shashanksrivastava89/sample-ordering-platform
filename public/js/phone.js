/**
 * Phones — what the rest of the app needs to know about being on one.
 *
 * Three things a phone does that a desk never does, each measured on 24 Sep against an
 * iPhone 14 in Chrome, where the form was unusable:
 *
 * 1. The keyboard takes half the screen, and the browser puts its own bar of password, card
 *    and address buttons on top of it. What is left is the only place the form can be. So
 *    while somebody is typing, the app's own pinned bars step aside: `html.kb-open`.
 *
 * 2. The part of the page that is actually visible shrinks when the keyboard opens, but a
 *    fixed element is laid out against the page, not against what is visible. A dialog
 *    pinned to the bottom of the page ends up under the keyboard with its buttons out of
 *    reach — which is how the item dialog came to have no way out. `--vvh` and `--vvt` are
 *    the visible area's height and offset, so a sheet can be sized to the part that shows.
 *
 * 3. The back gesture is how everybody on a phone says "not this". A dialog or a picker that
 *    ignores it leaves the swipe to take them off the page entirely, with their work behind
 *    them. `holdBack` gives an overlay a history entry of its own, so back closes it.
 *
 * Nothing here is used above the phone breakpoint: the classes it sets are only read inside
 * the phone media query, and `holdBack` does nothing on a desk.
 */

const PHONE = '(max-width: 760px)';
const COARSE = '(pointer: coarse)';

/** Laid out as a phone: the same breakpoint as the stylesheet. */
export function isPhone() {
  return Boolean(window.matchMedia?.(PHONE).matches);
}

/** Pointed at with a finger, so a focused box means an on-screen keyboard. */
export function isTouch() {
  return Boolean(window.matchMedia?.(COARSE).matches);
}

// ------------------------------------------------------------ the visible area

/** The tallest the visible area has been at this width: the height with no keyboard. */
let tallest = 0;
let measuredWidth = 0;
let keyboardUp = false;

function syncViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  const height = vv ? vv.height : window.innerHeight;
  const width = vv ? vv.width : window.innerWidth;
  root.style.setProperty('--vvh', `${Math.round(height)}px`);
  root.style.setProperty('--vvt', `${Math.round(vv ? vv.offsetTop : 0)}px`);

  // Pinched in, the visible area shrinks for a reason that is not a keyboard.
  if (vv && vv.scale > 1.05) return;
  // Turned sideways: a different screen, so a different full height.
  if (Math.abs(width - measuredWidth) > 40) {
    measuredWidth = width;
    tallest = 0;
    keyboardUp = false;
  }
  tallest = Math.max(tallest, height);

  /*
    A keyboard hidden without leaving the box — Android's back key does this — leaves focus
    where it was, and focus alone would keep the bars hidden with no keyboard in sight. So
    once the visible area has shrunk and grown back, the keyboard is gone whatever has focus.
    Only after it has shrunk: while it is still sliding in, the area is full height and the
    bars must stay hidden.
  */
  if (height < tallest * 0.75) {
    keyboardUp = true;
    if (isTouch() && isTextEntry(document.activeElement)) root.classList.add('kb-open');
  } else if (keyboardUp && height > tallest * 0.85) {
    keyboardUp = false;
    root.classList.remove('kb-open');
  }
}

let frame = 0;
function scheduleSync() {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; syncViewport(); });
}

// ------------------------------------------------------------ typing

/** Does focusing this bring up the keyboard (or, for a select, a picker in its place)? */
export function isTextEntry(el) {
  if (!el || !el.tagName || el.tagName === 'BODY') return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
  // A select opens a picker wheel where the keyboard would be, with the same effect.
  if (el.tagName === 'SELECT') return !el.disabled;
  if (el.tagName !== 'INPUT') return false;
  if (el.readOnly || el.disabled) return false;
  if (el.getAttribute('inputmode') === 'none') return false;
  return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color', 'image', 'hidden']
    .includes(el.type);
}

function onFocusIn(event) {
  if (!isTouch()) return;
  if (isTextEntry(event.target)) document.documentElement.classList.add('kb-open');
}

function onFocusOut() {
  if (!isTouch()) return;
  // Moving from one box to the next is a focusout then a focusin; wait for the second
  // before deciding the keyboard is going, or the bars flash up between two fields.
  setTimeout(() => {
    if (!isTextEntry(document.activeElement)) document.documentElement.classList.remove('kb-open');
  }, 80);
}

// ------------------------------------------------------------ the back gesture

/**
 * Is somebody doing this, rather than a timer or a network reply?
 *
 * Chrome skips history entries that a page adds without a user action — its defence against
 * pages that trap the back button — and that includes entries skipped by the page's own
 * `history.back()`. An entry added from a timer would then be stepped over, and closing a
 * dialog could take the reader off the page entirely. So entries are only added while the
 * browser says a tap is in progress; otherwise the address is changed in place. Where the
 * browser cannot say, it is assumed to be a tap, which is what every caller here is.
 */
export function inUserAction() {
  return navigator.userActivation ? navigator.userActivation.isActive : true;
}

/** Open overlays, innermost last. */
const overlays = [];
let overlaySeq = 0;
let skipPop = 0;

/*
  Where in this tab's history the page is.

  The history API never says whether a move was back or forward, and one case needs to know:
  an entry left behind by an overlay that closed some other way has to be stepped over in
  the direction the person was going, or Forward can never get past it. So every entry gets
  a position in its state, `nvfAt`, when it is first reached — the entry it was made from,
  plus one — and a move is forward when it lands on a higher number.
*/
let here = 0;

function stamp() {
  const at = history.state?.nvfAt;
  if (typeof at === 'number') { here = at; return; }
  here += 1; // a new entry, made from the one the page was on
  history.replaceState({ ...(history.state || {}), nvfAt: here }, '');
}

/**
 * Let the back gesture close an overlay.
 *
 * Pushes a history entry for the same address, and hands back `release`, which the overlay
 * calls however it closes. Closed by back: the entry is already gone. Closed by its own
 * button: `release` steps back over the entry, so the next back does what the person
 * expects rather than nothing. If something navigated in the meantime — a dialog button
 * that opens another screen — the entry is left behind and skipped when it is reached.
 *
 * Not held when nobody is tapping (see inUserAction): the overlay still closes by its own ✕.
 *
 * @param {() => void} onBack called when back is pressed while this is the innermost overlay
 * @returns {() => void} release
 */
export function holdBack(onBack) {
  if (!isPhone() || !inUserAction()) return () => {};
  const id = `overlay-${++overlaySeq}`;
  here += 1;
  history.pushState({ ...(history.state || {}), nvfOverlay: id, nvfAt: here }, '');
  overlays.push({ id, onBack });

  let released = false;
  return function release() {
    if (released) return;
    released = true;
    const index = overlays.findIndex((entry) => entry.id === id);
    if (index !== -1) overlays.splice(index, 1);
    const here = window.location.href;
    // After the click that closed it has finished, so a navigation it started is visible.
    setTimeout(() => {
      if (window.location.href === here && history.state?.nvfOverlay === id) {
        skipPop += 1;
        history.back();
      }
    }, 0);
  };
}

function onPopState(event) {
  const at = event.state?.nvfAt;
  const forward = typeof at === 'number' && at > here;
  if (typeof at === 'number') here = at;
  if (skipPop > 0) { skipPop -= 1; return; }

  const marker = event.state?.nvfOverlay;
  // Back, with an overlay open above the entry it landed on: that overlay is what back meant.
  const top = overlays[overlays.length - 1];
  if (!forward && top && marker !== top.id) {
    overlays.pop();
    top.onBack();
    return;
  }
  // An entry left behind by an overlay that is no longer open: step over it, the same way.
  if (marker && !overlays.some((entry) => entry.id === marker)) {
    if (forward) history.forward();
    else history.back();
  }
}

// ------------------------------------------------------------ start

let started = false;

/** Once, at boot. */
export function initPhone() {
  if (started) return;
  started = true;
  syncViewport();
  window.visualViewport?.addEventListener('resize', scheduleSync);
  window.visualViewport?.addEventListener('scroll', scheduleSync);
  window.addEventListener('resize', scheduleSync);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  window.addEventListener('popstate', onPopState);
  // A new entry made by following a link is stamped on arrival; a return to a known one
  // only reads its position. Coming back from the page cache, the same.
  window.addEventListener('hashchange', stamp);
  window.addEventListener('pageshow', stamp);
  here = typeof history.state?.nvfAt === 'number' ? history.state.nvfAt : 0;
  history.replaceState({ ...(history.state || {}), nvfAt: here }, '');
}
