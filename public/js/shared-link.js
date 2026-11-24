/**
 * Tidying up after a `?devUser=` link.
 *
 * The server has already done the work by the time this runs: it read the parameter off the
 * document request, decided whether that person may be arrived at, and wrote the answer into
 * a cookie. Two things are left, and both are about the address bar rather than identity.
 *
 * The parameter comes out of the URL. If it stayed, it would win again on the next reload
 * and quietly undo any later use of the "Viewing as" switcher — somebody sent a link, then
 * switched to an approver to test the next step, then refreshed, and would be silently back
 * where they started. The cookie holds the identity now, so the parameter has done its job.
 *
 * And a refusal is handed to the caller to say out loud. The person holding the link is
 * usually not the person who wrote it, so opening as somebody else without a word is the one
 * outcome worth avoiding: they would report on the wrong account's view in good faith.
 */

const REFUSAL_COOKIE = 'nvf_viewing_as_denied';
const PARAM = 'devUser';

function readCookie(name) {
  const match = String(document.cookie || '').match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : '';
}

function forgetCookie(name) {
  document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
}

/**
 * @returns {{refusal: string|null, asked: string|null}}
 */
export function settleSharedLink() {
  const url = new URL(window.location.href);
  const asked = url.searchParams.get(PARAM);

  if (asked !== null) {
    url.searchParams.delete(PARAM);
    // The hash carries the route and must survive untouched.
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }

  const refusal = readCookie(REFUSAL_COOKIE);
  if (refusal) forgetCookie(REFUSAL_COOKIE);

  return { refusal: refusal || null, asked };
}
