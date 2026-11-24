/**
 * sign-in.js — the two moments the sign-in in front of the app shows through.
 *
 * Easy Auth signs people in before the page loads, so most of the time the app never thinks
 * about it. It surfaces twice: somebody wants to sign out, or the sign-in ran out while the
 * page was open and the next call to the server came back as a redirect to Microsoft.
 */

import { t } from '/shared/copy.js';
import { modal } from './components/modal.js';

/**
 * Sign out of the app and of Microsoft, then come back to the start.
 *
 * Coming back to "/" signs in again, because nothing here is open to a stranger; that is
 * the point at which a person on a shared machine can choose a different account.
 */
export const SIGN_OUT_URL = `/.auth/logout?post_logout_redirect_uri=${encodeURIComponent('/')}`;

let offered = false;

/**
 * Offer to sign in again, once, when a call finds the session gone (api.js raises it).
 *
 * Reloading is the whole recovery: the page request meets the sign-in, and the address —
 * including the part after #, which the server never sees — is kept across it
 * (WEBSITE_AUTH_PRESERVE_URL_FRAGMENT on the App Service). The one cost is the change that
 * just failed to save, and the dialog says so rather than letting it vanish quietly.
 */
export function watchSession() {
  window.addEventListener('nvf:session-expired', () => {
    if (offered) return;
    offered = true;
    modal({
      title: t('session.expiredTitle'),
      body: t('session.expiredBody'),
      actions: [{
        label: t('session.signInAgain'),
        tone: 'primary',
        autofocus: true,
        onClick: () => window.location.reload(),
      }],
      onClose: () => { offered = false; },
    });
  });
}
