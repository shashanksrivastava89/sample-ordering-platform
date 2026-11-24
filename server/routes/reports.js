/**
 * Reports and exports.
 *
 * Deliberately small: tiles that answer "how much is moving and where is it stuck", plus
 * a CSV so anyone can take the numbers into Excel rather than asking for a new chart.
 */

import { Router } from 'express';
import { context } from './context.js';
import { wrap } from '../core/errors.js';
import { toCsv } from '../core/csv.js';
import { REQUEST_STATUS, STATUS_GROUPS } from '../../shared/status-map.js';
import { round2 } from '../../shared/format.js';

/**
 * Median rather than mean: one request stuck for a month should not move the headline.
 *
 * To a tenth of a day, in both branches. The odd-count branch used to return the raw value,
 * which is a float of milliseconds divided down — and on 23 Sep the tile read
 * "4.000000023148148 days" in front of the people deciding whether to sign this off.
 */
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(value * 10) / 10;
}

function zoneFor(store, region, requesterEmail) {
  return store.findMatrixRow(region, requesterEmail)?.region_zone || 'Unassigned';
}

export function reportRoutes({ requireUser }) {
  const router = Router();

  router.get('/reports/summary', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const canSeeAll = ctx.capabilities.includes('request.viewAll');
    const { rows } = ctx.store.listRequests({
      region: ctx.region,
      createdBy: canSeeAll ? undefined : ctx.user.email,
      limit: 5000,
    });

    const byStatus = {};
    for (const code of Object.keys(REQUEST_STATUS)) byStatus[code] = { count: 0, value_inr: 0 };
    const byPurpose = {};
    const byZone = {};
    const byEntryPath = {};
    const cycleDays = [];

    for (const request of rows) {
      const value = request.totals?.inr || 0;

      byStatus[request.status] = byStatus[request.status] || { count: 0, value_inr: 0 };
      byStatus[request.status].count += 1;
      byStatus[request.status].value_inr = round2(byStatus[request.status].value_inr + value);

      const purpose = request.purpose || 'Not set';
      byPurpose[purpose] = byPurpose[purpose] || { count: 0, value_inr: 0 };
      byPurpose[purpose].count += 1;
      byPurpose[purpose].value_inr = round2(byPurpose[purpose].value_inr + value);

      const zone = zoneFor(ctx.store, ctx.region, request.requester_email);
      byZone[zone] = byZone[zone] || { count: 0, value_inr: 0 };
      byZone[zone].count += 1;
      byZone[zone].value_inr = round2(byZone[zone].value_inr + value);

      const path = request.entry_path || 'manual';
      byEntryPath[path] = (byEntryPath[path] || 0) + 1;

      if (request.submitted_at && request.approved_at) {
        cycleDays.push(
          (new Date(request.approved_at) - new Date(request.submitted_at)) / 86400000
        );
      }
    }

    const approvedValue = rows
      .filter((r) => STATUS_GROUPS.DONE.includes(r.status))
      .reduce((sum, r) => sum + (r.totals?.inr || 0), 0);

    res.json({
      scope: canSeeAll ? 'all' : 'mine',
      total: rows.length,
      open: rows.filter((r) => ['SUBMITTED', ...STATUS_GROUPS.AWAITING].includes(r.status)).length,
      // Sent back is open too, but it is waiting on the requester rather than on us.
      returned: rows.filter((r) => r.status === 'RETURNED').length,
      in_review: rows.filter((r) => r.status === 'IN_REVIEW').length,
      approved_value_inr: round2(approvedValue),
      median_cycle_days: median(cycleDays),
      by_status: byStatus,
      by_purpose: byPurpose,
      by_zone: byZone,
      // Adoption telemetry: how requests were entered, ready for when the assistant ships.
      by_entry_path: byEntryPath,
    });
  }));

  router.get('/exports/requests.csv', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const canSeeAll = ctx.capabilities.includes('request.viewAll');
    const { rows } = ctx.store.listRequests({
      region: ctx.region,
      createdBy: canSeeAll ? undefined : ctx.user.email,
      status: req.query.status ? String(req.query.status).split(',') : undefined,
      limit: 5000,
    });

    const flat = rows.map((request) => {
      const current = (request.steps || []).find((s) => s.status === 'CURRENT');
      return {
        reference: request.ref_no || '(draft)',
        status: request.status,
        purpose: request.purpose,
        requester: request.requester_name,
        entered_by: request.created_by_name,
        zone: zoneFor(ctx.store, ctx.region, request.requester_email),
        lines: (request.lines || []).length,
        total_inr: request.totals?.inr ?? 0,
        total_usd: request.totals?.usd ?? '',
        fx_rate: request.totals?.fx_rate_used ?? '',
        created_at: request.created_at,
        submitted_at: request.submitted_at || '',
        approved_at: request.approved_at || '',
        waiting_on: current?.assignee_name || '',
        sap_so: request.closure?.sap_so || '',
        awb: request.closure?.awb || '',
        invoice_no: request.closure?.invoice_no || '',
        closed_at: request.closure?.closed_at || '',
        entry_path: request.entry_path || 'manual',
      };
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nvf-requests.csv"');
    res.send(toCsv(flat));
  }));

  return router;
}
