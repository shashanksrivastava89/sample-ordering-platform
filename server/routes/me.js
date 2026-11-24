/** Who am I, what may I do, and what does the app look like for me. */

import { Router } from 'express';
import { context } from './context.js';
import { wrap, badRequest } from '../core/errors.js';
import { DEV_MODE } from '../core/env.js';
import { STATUS_GROUPS } from '../../shared/status-map.js';
import { accessAdmins } from '../core/access.js';
import { record } from '../core/audit.js';

/** How often one person being turned away is written down. */
const TURNED_AWAY_EVERY_MS = 24 * 60 * 60 * 1000;

export function meRoutes({ requireUser }) {
  const router = Router();

  router.get('/me', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const regions = ctx.store.listRegions();

    res.json({
      user: ctx.user,
      roles: ctx.roles,
      capabilities: ctx.capabilities,
      region: ctx.region,
      regions,
      dev_mode: DEV_MODE,
      /*
        How this person was signed in. `platform` is Microsoft rather than the development
        stub, and it is what retires the persona switcher. The sign-in name is kept so the
        page for somebody without access can say which account it saw; at Acme that is
        u######@example.com, which nobody would recognise as the address to give.
      */
      identity: {
        platform: ctx.platformSignIn,
        sign_in_name: req.signIn?.name || null,
        matched_by: req.signIn ? (req.signIn.mail ? 'mail' : 'sign-in-name') : null,
      },
      // Somebody signed in but not set up is told who can add them, and nothing else.
      access: {
        participant: ctx.participant,
        admins: ctx.participant ? [] : accessAdmins(ctx.store, ctx.region),
      },
      seams: ctx.providers.describeAll(),
      counts: {
        // The home screen's role-aware cards read straight off these, so a requester
        // never sees an approvals card that turns out to be empty.
        mine: ctx.store.countRequests({ region: ctx.region, createdBy: ctx.user.email }),
        drafts: ctx.store.countRequests({ region: ctx.region, createdBy: ctx.user.email, status: 'DRAFT' }),
        inbox: ctx.store.countRequests({
          region: ctx.region, assignee: ctx.user.email,
          status: STATUS_GROUPS.AWAITING,
        }),
        // The rail badge counts what is assigned to *you*, not the whole queue. A badge that
        // never drops because somebody else's rows keep it up is a badge people stop reading.
        cs: ctx.capabilities.includes('request.cs')
          ? ctx.store.countRequests({
            region: ctx.region, status: STATUS_GROUPS.CS_QUEUE, informedEmail: ctx.user.email,
          })
          : 0,
        cs_all: ctx.capabilities.includes('request.cs')
          ? ctx.store.countRequests({ region: ctx.region, status: STATUS_GROUPS.CS_QUEUE })
          : 0,
      },
    });
  }));

  /**
   * Somebody signed in and found they have no access.
   *
   * The page for them says who to ask, but the person most likely to land there is somebody
   * the approval matrix already names under an address that is spelt differently — and they
   * may never write in. Writing it down lets Admin › People show who was turned away, by the
   * address they actually have, which is the fix.
   *
   * A POST from the page rather than a side effect of GET /me: reads stay reads, and the
   * write goes through the same durability boundary as every other. Once a day per person,
   * so a page left open or reloaded does not fill the audit trail.
   */
  router.post('/me/turned-away', requireUser, wrap((req, res) => {
    const ctx = context(req);
    if (ctx.participant) return res.json({ recorded: false });

    const email = ctx.user.email.toLowerCase();
    const since = new Date(Date.now() - TURNED_AWAY_EVERY_MS).toISOString();
    const recent = ctx.store.queryAudit({
      region: ctx.region, entityId: email, action: 'ACCESS_DENIED', from: since, limit: 1,
    });
    if (recent.total) return res.json({ recorded: false });

    record(ctx.store, {
      region: ctx.region,
      actor: email,
      actor_name: ctx.user.display_name,
      entity: 'USER',
      entity_id: email,
      action: 'ACCESS_DENIED',
      after: { sign_in_name: req.signIn?.name || null },
    });
    res.status(201).json({ recorded: true });
  }));

  /** Theme preference lives on the profile so it follows a user between devices. */
  router.put('/me/theme', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const pref = req.body?.theme_pref;
    if (!['system', 'light', 'dark'].includes(pref)) {
      throw badRequest('Theme must be system, light or dark.');
    }
    ctx.store.setThemePref(ctx.user.email, pref);
    res.json({ theme_pref: pref });
  }));

  return router;
}
