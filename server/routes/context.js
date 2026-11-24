/**
 * Per-request context.
 *
 * Identity comes from the Easy Auth headers via `currentUser`; this adds the app's own
 * answer to "and what may they do?" — roles from the directory port, plus the store and
 * the provider set. Routes take it as one object so no handler has to reach for globals.
 */

import { getRepo } from '../repos/index.js';
import { getProviders } from '../providers/index.js';
import { capabilitiesFor } from '../providers/directory-port.js';
import { DEFAULT_REGION } from '../core/env.js';
import { forbidden } from '../core/errors.js';
import { entraRoles, signedInByPlatform } from '../core/signed-in.js';
import { hasAccess, NOT_SET_UP } from '../core/access.js';
import { t } from '../../shared/copy.js';

export function context(req) {
  const store = getRepo();
  const providers = getProviders();
  const region = req.query.region || req.body?.region || DEFAULT_REGION;

  const profile = store.findUser(req.user.email);
  // The app's own roles, plus the one Entra grants (signed-in.js). A platform admin named
  // only in Entra has no directory entry and still needs to reach Admin.
  const roles = [...new Set([
    ...providers.directory.rolesFor(req.user.email, region),
    ...entraRoles(req.headers),
  ])];

  return {
    store,
    providers,
    region,
    roles,
    capabilities: capabilitiesFor(roles),
    /** Part of the app at all — see core/access.js. */
    participant: hasAccess(store, region, req.user.email, roles),
    /** Microsoft signed this person in, rather than the development stub. */
    platformSignIn: signedInByPlatform(req.headers),
    // `display_name` from the directory beats the Easy Auth claim: the directory is what
    // the approval matrix was authored against, and matching those names is what makes
    // routing work.
    user: {
      email: req.user.email,
      display_name: profile?.display_name || req.user.displayName || req.user.email,
      function: profile?.function || null,
      theme_pref: profile?.theme_pref || 'system',
      known: Boolean(profile),
    },
  };
}

/*
  What somebody signed in but not set up may still call: who am I, the theme they picked, and
  the note that they came by. Everything else would only tell them about requests, customers
  and people that are none of their business yet.
*/
const OPEN_TO_ANY_SIGN_IN = [/^\/me$/, /^\/me\/theme$/, /^\/me\/turned-away$/];

/**
 * The line between signed in and set up, drawn once for every /api route.
 *
 * Mounted ahead of the routers, so no route has to remember it. A caller with no identity
 * is let through to the route's own `requireUser`, which answers 401 as it always has; the
 * gate only ever refuses somebody it knows is signed in.
 */
export function accessGate({ currentUser }) {
  return (req, res, next) => {
    if (OPEN_TO_ANY_SIGN_IN.some((pattern) => pattern.test(req.path))) return next();
    const user = currentUser(req);
    if (!user) return next();
    req.user = user;
    if (context(req).participant) return next();
    return res.status(403).json({ error: t('access.gateRefusal'), code: NOT_SET_UP });
  };
}

/** Guard a route on a capability from directory-port's ROLE_CAPABILITIES. */
export function requireCapability(capability) {
  return (req, res, next) => {
    const ctx = context(req);
    if (!ctx.capabilities.includes(capability)) {
      return next(forbidden('Your roles do not cover this.'));
    }
    req.ctx = ctx;
    next();
  };
}
