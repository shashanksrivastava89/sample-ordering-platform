/**
 * Master data lookups for the form.
 *
 * Every response carries as-of metadata, because a price the app shows is only as good as
 * the last sync and the requester deserves to see that alongside the number.
 */

import { Router } from 'express';
import { context } from './context.js';
import { wrap, notFound } from '../core/errors.js';
import { STALE_AFTER_DAYS } from '../core/env.js';

export function masterRoutes({ requireUser }) {
  const router = Router();

  router.get('/master/products', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const rows = ctx.store.searchProducts(req.query.q, {
      limit: Math.min(Number(req.query.limit) || 25, 100),
      includeInactive: req.query.include_inactive === 'true',
    });
    res.json({
      rows,
      as_of: ctx.store.datasetStats('PRODUCT'),
      stale_after_days: STALE_AFTER_DAYS,
    });
  }));

  router.get('/master/products/:code', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const product = ctx.store.getProduct(req.params.code);
    if (!product) throw notFound('That product is not in the master list.');
    res.json({ product, as_of: ctx.store.datasetStats('PRODUCT') });
  }));

  router.get('/master/customers', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const rows = ctx.store.searchCustomers(req.query.q, {
      limit: Math.min(Number(req.query.limit) || 25, 100),
      kind: req.query.kind || null,
      includeInactive: req.query.include_inactive === 'true',
    });
    res.json({
      rows,
      as_of: ctx.store.datasetStats('CUSTOMER'),
      stale_after_days: STALE_AFTER_DAYS,
    });
  }));

  router.get('/master/customers/:code', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const customer = ctx.store.getCustomer(req.params.code);
    if (!customer) throw notFound('That customer is not in the master list.');
    res.json({ customer, as_of: ctx.store.datasetStats('CUSTOMER') });
  }));

  /**
   * Directory lookup for the "on behalf of" picker.
   *
   * `divisions` rides along because the form needs it the moment somebody is picked: the
   * division a request belongs to comes from the requester's rows in the approval matrix,
   * and asking for it separately would mean a second round trip per keystroke-picked name.
   * An empty list is the useful answer — it means the sheet does not list them, so no
   * request can be raised for them, and the form says so instead of failing at submit.
   */
  /*
    Who a request can be raised for.

    `scope=matrix-requesters` narrows the directory to the addresses the approval matrix names
    in its requester column, and that is the list a sales admin should see. Everyone else in
    the directory is there because the sheet names them as an approver or a customer-service
    contact; raising a request "for" an approver produces one that cannot route, and the form
    only found out at the end.

    It is the sheet that decides, not who has an account. Gogan was explicit on 8 Sep that some
    reps will never open the app — they ask Kirstin by email and hear back by email — and the
    matrix is where they are named either way.
  */
  const matrixRequesters = (store, region) => {
    const rows = store.getMatrix(region)?.rows || [];
    return new Set(rows.map((row) => String(row.requester || '').toLowerCase()).filter(Boolean));
  };

  router.get('/directory/users', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const q = String(req.query.q || '').trim().toLowerCase();
    const requesters = req.query.scope === 'matrix-requesters'
      ? matrixRequesters(ctx.store, ctx.region)
      : null;
    const rows = ctx.store.listUsers({ region: ctx.region, role: req.query.role || undefined })
      .filter((u) => !requesters || requesters.has(u.email.toLowerCase()))
      .filter((u) => !q || `${u.display_name} ${u.email}`.toLowerCase().includes(q))
      .slice(0, Number(req.query.limit) || 25)
      .map((u) => ({
        email: u.email,
        display_name: u.display_name,
        function: u.function,
        roles: u.roles,
        divisions: ctx.store.divisionsForUser(ctx.region, u.email),
      }));
    res.json({ rows });
  }));

  return router;
}
