/**
 * Notice when the server is running a newer build than this tab is.
 *
 * This frontend has no bundler and no content hashes in its filenames — `public/js/**` is
 * served as written, which is a deliberate choice and a good one. The cost is that a tab
 * opened before a deploy has no way to discover it is stale. It keeps running the old
 * modules against the new API, and to the person looking at it that is indistinguishable
 * from a deploy that silently did not happen. It happened after the August deploy, and the
 * only remedy anyone could offer was "try a hard refresh", which is not a remedy.
 *
 * So the server publishes a build stamp and this asks for it. Two rules keep it quiet:
 *
 *   - It only asks when the tab is in front. A background tab polling every minute for
 *     days is a cost with no reader.
 *   - It offers a reload rather than taking one. Reloading under somebody who is halfway
 *     through typing a request is a worse failure than the stale code was.
 */

import { toast } from './components/toast.js';
import { t } from '/shared/copy.js';

const EVERY = 60_000;

let known = null;
let told = false;

async function currentBuild() {
  const res = await fetch('/version', { cache: 'no-store' });
  if (!res.ok) throw new Error(`/version returned ${res.status}`);
  const body = await res.json();
  return body.build;
}

async function check() {
  if (document.visibilityState !== 'visible' || told) return;
  let build;
  try {
    build = await currentBuild();
  } catch {
    // Offline, or mid-deploy. Neither is worth saying anything about — the next check will
    // find out, and a toast about a failed background poll helps nobody.
    return;
  }

  if (known === null) {
    known = build;
    return;
  }
  if (build === known) return;

  told = true;
  toast(t('app.newBuild'), {
    tone: 'info',
    timeout: 0,
    action: {
      label: t('app.newBuildReload'),
      // Reload from the server rather than the cache, since what is stale is the cache.
      onClick: () => window.location.reload(),
    },
  });
}

export function watchForNewBuild() {
  void check();
  setInterval(check, EVERY);
  // A tab someone has come back to is the moment worth checking: it is the most likely
  // to have been sitting through a deploy.
  document.addEventListener('visibilitychange', () => { void check(); });
}
