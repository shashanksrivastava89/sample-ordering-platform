/**
 * Regional configuration for the client.
 *
 * One call gives the SPA everything it needs to render the form without further round
 * trips: purposes with their requirements, the published template, the FX rate, the
 * flags, the seam states and the next reference number.
 */

import { Router } from 'express';
import { context } from './context.js';
import { wrap, notFound } from '../core/errors.js';
import { previewRef } from '../core/numbering.js';
import { STALE_AFTER_DAYS, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_REQUEST } from '../core/env.js';
import { templateFingerprint, currentFingerprint, unknownTemplateFields } from '../core/templates.js';

export function configRoutes({ requireUser }) {
  const router = Router();

  router.get('/config/:region', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const region = req.params.region;
    const regionRecord = ctx.store.getRegion(region);
    if (!regionRecord) throw notFound(`Region ${region} is not configured.`);

    const purposes = ctx.store.listPurposes(region);
    const template = ctx.store.getPublishedTemplate(region, 'NVF');
    const fx = ctx.store.getFxRate(region, 'INR', 'USD');
    const matrix = ctx.store.getMatrix(region);

    /*
      Every purpose routes.

      There used to be a per-purpose approver to resolve, and a purpose whose approver nobody
      had named could not be submitted — which took five of the ten out of service while the
      requester's matrix row sat there complete. Approvers come from the matrix now, and the
      matrix does not know what a request is for, so routability is not a property of a
      purpose at all.

      `config_pending` stays: an order type or sales office still marked TBC is a real gap,
      and it is CS who hits it, so it is worth showing on the chip.
    */
    const purposeStates = purposes.map((purpose) => ({
      ...purpose,
      routable: true,
      config_pending: purpose.order_type === 'TBC' || purpose.sales_office === 'TBC',
    }));

    /*
      Whether the form this environment publishes is the form this build describes.

      Sent to every client, not just the admin screen, because the person who needs to know
      is the one filling it in. On 8 Sep a requester on UAT was shown a required case number
      NIB had not asked for in a week and a field labelled FIELDS.REMARKS, and nothing on the
      page suggested anything was wrong — the warning existed, in a boot log nobody reads.
    */
    const form = template ? {
      version: template.version,
      published_at: template.published_at || null,
      matches_code: templateFingerprint(template.schema) === currentFingerprint(),
      unknown_fields: unknownTemplateFields(template.schema),
    } : null;

    res.json({
      region: regionRecord,
      purposes: purposeStates,
      template,
      form,
      fx,
      bands: matrix.bands,
      matrix_notes: matrix.notes,
      flags: ctx.store.listFlags(region),
      ref_preview: previewRef(ctx.store, { region }),
      master: {
        products: ctx.store.datasetStats('PRODUCT'),
        customers: ctx.store.datasetStats('CUSTOMER'),
        stale_after_days: STALE_AFTER_DAYS,
      },
      // The form enforces these before reading a file, so an oversized attachment is
      // refused in the browser rather than after a slow upload.
      attachments: {
        max_bytes: MAX_ATTACHMENT_BYTES,
        max_files: MAX_ATTACHMENTS_PER_REQUEST,
      },
      sales_admin: matrix.sales_admin || null,
      // Divisions, and which of them this person raises requests for. The form asks only
      // when that is ambiguous; with one answer it states it and moves on.
      //
      // An empty list is meaningful rather than a gap. A sales admin has no row of their
      // own — they raise for the reps — so the form has to ask who the request is for
      // before it can ask anything else. See the start screen in new-request.js.
      divisions: ctx.store.listDivisions(region),
      my_divisions: ctx.store.divisionsForUser(region, ctx.user.email),
      seams: ctx.providers.describeAll(),
      sync_sources: ctx.store.listSyncSources(region),
    });
  }));

  return router;
}
