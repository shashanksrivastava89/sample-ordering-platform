/**
 * app.js — boot and the route table.
 *
 * Loads identity and regional configuration once, builds the shell, then hands over to
 * the hash router. Screens are imported statically: there is no bundler, so a dynamic
 * import per route would mean a network round trip on every navigation.
 */

import { h, clear } from './dom.js';
import { t } from '/shared/copy.js';
import { boot, refreshMe, me, hasAccess } from './store.js';
import { watchSession } from './sign-in.js';
import { noAccessPage } from './screens/no-access.js';
import { watchForNewBuild } from './build-watch.js';
import { initTheme } from './theme.js';
import { route, setNotFound, setErrorRenderer, start, navigate, onRouteChange } from './router.js';
import { applyArea } from './zones.js';
import { appShell } from './components/layout.js';
import { emptyState, errorState } from './components/empty-state.js';
import { toast } from './components/toast.js';
import { settleSharedLink } from './shared-link.js';
import { initPhone } from './phone.js';

import homeScreen from './screens/home.js';
import newRequestScreen from './screens/new-request.js';
import reviewScreen from './screens/review.js';
import requestsScreen from './screens/requests.js';
import trackerScreen from './screens/tracker.js';
import inboxScreen from './screens/inbox.js';
import decisionScreen from './screens/decision.js';
import csScreen from './screens/cs.js';
import stewardScreen from './screens/steward.js';
import adminScreen from './screens/admin.js';
import reportsScreen from './screens/reports.js';
import outboxScreen from './screens/outbox.js';

const root = document.getElementById('root');

function fatal(message, detail) {
  clear(root);
  root.append(h('main', { class: 'main' },
    errorState({ title: message, body: detail })));
}

async function main() {
  // Before anything is drawn: a ?devUser= link has already been acted on by the server, so
  // all that is left is to take it out of the address bar and report it if it was refused.
  const sharedLink = settleSharedLink();

  // Ready before the first call, since the first call can be the one that finds it expired.
  watchSession();
  // Access taken away while the page was open: start again, and the boot below shows the
  // page that says how to get it back.
  window.addEventListener('nvf:not-set-up', () => window.location.reload(), { once: true });

  let state;
  try {
    state = await boot();
  } catch (err) {
    if (err.status === 401) return; // api.js has already redirected to sign-in
    fatal(t('errors.serverTitle'), err.message || t('errors.serverBody'));
    return;
  }

  initTheme(state.me.user.theme_pref);

  // Signed in, not set up. No shell, no navigation, nothing of the app: one page that says
  // who they are signed in as and who can add them.
  if (!hasAccess()) {
    clear(root);
    root.append(noAccessPage(state.me));
    return;
  }
  // The visible area and the keyboard, for the phone layout (phone.js).
  initPhone();

  // After the shell exists, so the toast has somewhere to land.
  if (sharedLink.refusal) {
    // 'bad' holds until dismissed. Whoever opened the link has to see this, or they
    // will report on the wrong person's view in good faith.
    toast(sharedLink.refusal, { tone: 'bad' });
  }

  const outlet = h('main', {
    class: 'main',
    id: 'main',
    tabindex: '-1',
  });

  clear(root);
  root.append(appShell(outlet));

  route('/', homeScreen, { title: t('nav.home') });
  route('/new', newRequestScreen, { title: t('request.newTitle') });
  route('/requests', requestsScreen, { title: t('list.myRequestsTitle') });
  route('/requests/:id', trackerScreen);
  route('/requests/:id/edit', newRequestScreen);
  route('/requests/:id/review', reviewScreen, { title: t('review.title') });
  route('/requests/:id/decide', decisionScreen);
  route('/inbox', inboxScreen, { title: t('list.inboxTitle') });
  route('/cs', csScreen, { title: t('cs.title') });
  route('/master', stewardScreen, { title: t('steward.title') });
  route('/master/runs/:id', stewardScreen);
  route('/admin', adminScreen, { title: t('admin.title') });
  route('/reports', reportsScreen, { title: t('reports.title') });
  route('/outbox', outboxScreen, { title: t('mail.outboxTitle') });

  setNotFound(() => emptyState({
    glyph: '⌕',
    title: t('errors.notFoundTitle'),
    body: t('errors.notFoundBody'),
    action: { label: t('errors.notFoundCta'), onClick: () => navigate('/') },
  }));

  setErrorRenderer((err) => {
    if (err?.status === 403) {
      return emptyState({
        glyph: '⊘',
        title: t('errors.forbiddenTitle'),
        body: t('errors.forbiddenBody', { region: me()?.region || '' }),
        action: { label: t('errors.forbiddenCta'), onClick: () => navigate('/') },
      });
    }
    if (err?.status === 404) {
      return emptyState({
        glyph: '⌕',
        title: t('errors.notFoundTitle'),
        body: t('errors.notFoundBody'),
        action: { label: t('errors.notFoundCta'), onClick: () => navigate('/') },
      });
    }
    return errorState({
      title: t('errors.serverTitle'),
      body: err?.message || t('errors.serverBody'),
      onRetry: () => window.location.reload(),
    });
  });

  // Screens fire this after an action that changes a nav count, so the tabs stay honest
  // without every screen having to know how the shell is built.
  window.addEventListener('nvf:counts-changed', () => {
    refreshMe().catch(() => { /* the counts are a convenience, not correctness */ });
  });

  // The area tints the page and the rail. Applied on every route change so the cue is
  // in place as the new screen paints, not a frame later.
  onRouteChange((path) => applyArea(path));

  start(outlet);

  // Last, and deliberately after the app is up: a stale tab should still work while it
  // waits to be told it is stale.
  watchForNewBuild();
}

main();
