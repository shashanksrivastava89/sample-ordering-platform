/**
 * Route mounting.
 *
 * `requireUser` guards everything except /health (mounted in server.js before this) —
 * there is no anonymous surface in this app beyond the health probe.
 */

import { meRoutes } from './me.js';
import { configRoutes } from './config.js';
import { requestRoutes } from './requests.js';
import { masterRoutes } from './master.js';
import { syncRoutes } from './sync.js';
import { reportRoutes } from './reports.js';
import { adminRoutes } from './admin.js';
import { matrixRoutes } from './matrix.js';
import { peopleRoutes } from './people.js';
import { actionRoutes } from './actions.js';
import { devRoutes } from './dev.js';
import { accessGate } from './context.js';

/*
  Routes that parse their own request body, and must not meet the general parser first.

  Express runs middleware in order, so a 12 MB general parser mounted app-wide refuses an
  oversized body before the route's own parser is ever reached — which is how a 20 MB
  attachment upload came back as "request entity too large" from a route configured to accept
  67 MB. Declared here rather than in server.js so the app and the tests cannot disagree
  about it, which is the other way this breaks.

  Two of them, both carrying files: a snapshot import moves the whole product and customer
  master, and an attachment upload moves up to 50 MB of one file.
*/
const SELF_PARSING = [
  /^\/api\/snapshot\/import$/,
  /^\/api\/sync\/upload$/,
  /^\/api\/requests\/[^/]+\/attachments$/,
];

export function parsesOwnBody(path) {
  return SELF_PARSING.some((pattern) => pattern.test(path));
}

export function mountRoutes(app, deps) {
  // First, so that no router can be reached by somebody signed in but not set up.
  app.use('/api', accessGate(deps));
  app.use('/api', meRoutes(deps));
  app.use('/api', configRoutes(deps));
  app.use('/api', requestRoutes(deps));
  app.use('/api', masterRoutes(deps));
  app.use('/api', syncRoutes(deps));
  app.use('/api', reportRoutes(deps));
  app.use('/api', adminRoutes(deps));
  // Mounted after adminRoutes so its /admin/:section stager does not swallow the matrix
  // paths — Express matches in mount order.
  app.use('/api', matrixRoutes(deps));
  // Same reason: /admin/people must not be read as a section name by the stager above.
  app.use('/api', peopleRoutes(deps));

  // Email action links are not under /api: they are pages an approver opens directly.
  app.use(actionRoutes(deps));

  // Dev-only, and 404 outside development.
  app.use(devRoutes(deps));
}
