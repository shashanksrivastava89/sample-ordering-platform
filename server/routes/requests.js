/**
 * Request endpoints.
 *
 * Thin by design: every handler validates input shape, calls the request service and
 * returns. The rules live in server/core, which is what lets the email action routes
 * reuse them without duplicating a single decision.
 */

import { Router, json } from 'express';
import { context } from './context.js';
import { wrap, badRequest, notFound } from '../core/errors.js';
import {
  createDraft, patchDraft, previewDraft, deleteDraft, reviewDraft, submitRequest,
  recallRequest, copyRequest, decideStep, reopenStep, returnToRequester,
  csAccept, reassignStep, forceComplete,
  addAttachment, removeAttachment,
  getRequestDetail, listForScope, decorateForList,
} from '../core/requests.js';
import { validateRequest } from '../core/validation.js';
import { MAX_ATTACHMENT_BYTES } from '../core/env.js';

export function requestRoutes({ requireUser }) {
  const router = Router();

  // --- list ---------------------------------------------------------------
  router.get('/requests', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const { scope = 'mine', status, q, purpose, mine, view, limit, offset } = req.query;

    const { total, rows } = listForScope(ctx.store, ctx.user, ctx.roles, {
      scope,
      region: ctx.region,
      // Only the customer-service queue reads this. Everywhere else "mine" is the scope
      // itself rather than a filter applied on top of one.
      mine: mine === '1' || mine === 'true',
      view: view || undefined,
      status: status ? String(status).split(',') : undefined,
      purpose: purpose || undefined,
      q: q || undefined,
      limit: limit ? Number(limit) : 100,
      offset: offset ? Number(offset) : 0,
    });

    res.json({ total, scope, rows: decorateForList(ctx.store, rows) });
  }));

  // --- create / read / update ---------------------------------------------
  router.post('/requests', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const request = createDraft(ctx.store, ctx.user, ctx.roles, {
      region: ctx.region,
      division: req.body?.division,
      purpose: req.body?.purpose,
      requester_email: req.body?.requester_email,
      header: req.body?.header,
      entry_path: req.body?.entry_path,
    });
    res.status(201).json({ request, validation: validateRequest(ctx.store, request) });
  }));

  router.get('/requests/:id', requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.json(getRequestDetail(ctx.store, ctx.user, ctx.roles, req.params.id));
  }));

  router.put('/requests/:id', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const result = patchDraft(ctx.store, ctx.user, ctx.roles, req.params.id, {
      purpose: req.body?.purpose,
      header: req.body?.header,
      lines: req.body?.lines,
      provenance: req.body?.provenance,
      change_note: req.body?.change_note,
      entry_path: req.body?.entry_path,
    });
    res.json(result);
  }));

  /**
   * Validate a proposed change without saving it.
   *
   * The form asks this on every keystroke so the checklist, totals and approval chain stay
   * live, and saves separately when the user leaves the screen. Same validator, same
   * answer — the only difference is that nothing is written and nothing is audited.
   */
  router.post('/requests/:id/validate', requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.json(previewDraft(ctx.store, ctx.user, ctx.roles, req.params.id, {
      purpose: req.body?.purpose,
      header: req.body?.header,
      lines: req.body?.lines,
      provenance: req.body?.provenance,
      change_note: req.body?.change_note,
    }));
  }));

  router.delete('/requests/:id', requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.json(deleteDraft(ctx.store, ctx.user, ctx.roles, req.params.id));
  }));

  // --- review / submit ------------------------------------------------------
  router.post('/requests/:id/review', requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.json(reviewDraft(ctx.store, ctx.user, ctx.roles, req.params.id));
  }));

  router.post('/requests/:id/submit', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    const token = req.body?.confirmation_token;
    if (!token) throw badRequest('Review the request before submitting.');
    const result = await submitRequest(
      ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id, token
    );
    res.json(result);
  }));

  router.post('/requests/:id/recall', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    res.json(await recallRequest(
      ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id, req.body?.reason
    ));
  }));

  router.post('/requests/:id/copy', requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.status(201).json(copyRequest(ctx.store, ctx.user, ctx.roles, req.params.id));
  }));

  // --- approvals ------------------------------------------------------------
  for (const decision of ['approve', 'reject']) {
    router.post(`/requests/:id/steps/:seq/${decision}`, requireUser, wrap(async (req, res) => {
      const ctx = context(req);
      const result = await decideStep(
        ctx.store, ctx.providers, ctx.user, ctx.roles,
        req.params.id, req.params.seq, decision, req.body?.comment
      );
      res.json(result);
    }));
  }

  /** Sales admin sends it back to the requester for edits. Needs a reason. */
  /**
   * Move a waiting step to somebody else.
   *
   * The request is pinned to a path when it is submitted, so this is the only way a live
   * request changes hands. It invalidates the old approver's mail links as it goes.
   */
  router.post('/requests/:id/reassign', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    const result = await reassignStep(ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id, {
      to: req.body?.to,
      reason: req.body?.reason,
    });
    res.json(result);
  }));

  /** Approve a request without the approvals it still owes. Last resort, heavily audited. */
  router.post('/requests/:id/force-complete', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    const result = await forceComplete(ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id, {
      reason: req.body?.reason,
    });
    res.json(result);
  }));

  router.post('/requests/:id/return', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    res.json(await returnToRequester(
      ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id, req.body?.reason
    ));
  }));

  router.post('/requests/:id/steps/:seq/reopen', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    res.json(await reopenStep(
      ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id, req.params.seq
    ));
  }));

  // --- customer service ------------------------------------------------------

  /**
   * Customer service accepts the request for processing. Terminal, and it tells everybody.
   *
   * There is no SAP order number to post here. The app does not read SAP back, so recording
   * one would be storing a number nobody in this app can verify — see csAccept.
   */
  router.post('/requests/:id/cs-accept', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    res.json(await csAccept(ctx.store, ctx.providers, ctx.user, ctx.roles, req.params.id));
  }));

  // --- attachments ----------------------------------------------------------
  /*
    This route parses its own body, at its own limit.

    A 50 MB file is about 67 MB of base64, and the general parser stops at 12 MB — so without
    this the upload would be refused by Express before `addAttachment` ran, and the user would
    see a body-parser error instead of being told the limit in words. Same arrangement as the
    snapshot import; see server.js.
  */
  const attachmentBody = json({ limit: `${Math.ceil((MAX_ATTACHMENT_BYTES * 1.4) / 1048576) + 4}mb` });

  router.post('/requests/:id/attachments', attachmentBody, requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.status(201).json(addAttachment(ctx.store, ctx.user, ctx.roles, req.params.id, {
      filename: req.body?.filename,
      content_type: req.body?.content_type,
      content_base64: req.body?.content_base64,
    }));
  }));

  router.get('/requests/:id/attachments/:attachmentId', requireUser, wrap(async (req, res) => {
    const ctx = context(req);
    const detail = getRequestDetail(ctx.store, ctx.user, ctx.roles, req.params.id);
    const stored = ctx.store.getRequest(req.params.id);
    const attachment = (stored.attachments || []).find((a) => a.id === req.params.attachmentId);
    if (!attachment) throw notFound('That attachment does not exist.');
    void detail; // access already asserted above

    const bytes = await ctx.store.readAttachmentBytes(attachment.storage_ref || attachment.id);
    if (!bytes) throw notFound('That file is no longer stored.');

    /*
      Served as a download, with a type we chose rather than one the uploader did.

      There is no allowlist on upload — .msg and .eml have to be accepted, and an allowlist
      that has to admit arbitrary mail files is not much of one — so the defence is here:
      the browser is told to save the file, and only the handful of types worth rendering
      inline are named as themselves. Everything else is an octet-stream.
    */
    const declared = String(attachment.content_type || '');
    const safeType = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/plain)$/.test(declared)
      ? declared
      : 'application/octet-stream';

    res.setHeader('Content-Type', safeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(attachment.filename)}"`);
    res.send(Buffer.from(bytes, 'base64'));
  }));

  router.delete('/requests/:id/attachments/:attachmentId', requireUser, wrap((req, res) => {
    const ctx = context(req);
    res.json(removeAttachment(ctx.store, ctx.user, ctx.roles, req.params.id, req.params.attachmentId));
  }));

  return router;
}
