/**
 * Approval matrix maintenance.
 *
 * The matrix is the system of record for who approves what, and it changes often — people
 * move, a zone splits, a level is added. So the operations here are the ones that job
 * actually consists of, rather than a generic table editor:
 *
 *   export    download the live matrix as the same sheet the upload accepts
 *   preview   upload the new sheet and see exactly what it would change, cell by cell,
 *             before anything routes differently
 *   replace   swap one person for another everywhere they appear, in one audited step
 *   people    who is named where, so a leaver can be found before they are replaced
 *
 * Export and preview are two halves of one loop, and that is the point: to change a cell you
 * download the current sheet, change it, and upload it back. The exporter writes the headers
 * the importer declares, so the file that comes out is the file that goes in. Same loop, same
 * words, and the same removal rules as the product and customer feeds - a steward learns it
 * once for every dataset rather than once per screen.
 *
 * Everything writes to the staging area, never straight to live. Publishing is the existing
 * one-transaction, fully-audited step in admin.js. A half-applied matrix sends approval mail
 * to the wrong people, and there is no undo for a sent email.
 */

import { Router } from 'express';
import { requireCapability } from './context.js';
import { wrap, badRequest, notFound } from '../core/errors.js';
import { record } from '../core/audit.js';
import { STATUS_GROUPS } from '../../shared/status-map.js';
import {
  parseMatrixSheet, diffMatrix, replacePerson, peopleIn, occurrences,
  matrixToXlsx, matrixToCsv, massChangeReason, isMailbox, validateMatrixPeople,
} from '../core/matrix-import.js';

/** Stage a matrix, the same way the admin section editor does. */
function stageMatrix(ctx, matrix, summary) {
  const staged = ctx.store.getStaged(ctx.region) || { region: ctx.region, sections: {}, changes: [] };
  staged.sections.matrix = matrix;
  staged.changes = [
    ...staged.changes.filter((c) => c.section !== 'matrix'),
    {
      section: 'matrix',
      by: ctx.user.email,
      by_name: ctx.user.display_name,
      at: new Date().toISOString(),
      summary,
    },
  ];
  ctx.store.setStaged(ctx.region, staged);
  return staged;
}

/**
 * Requests already in flight that this upload touches.
 *
 * "Touches" means the person currently holding it is named differently by the new sheet, or
 * has gone from it. Those requests keep the path they were pinned to — nothing here moves
 * them — so the list exists to tell a human which ones now need moving by hand.
 *
 * Deliberately not a re-route. Re-routing live requests on a spreadsheet upload was
 * considered and rejected: it changes the terms of an approval under an approver who has
 * already read it, and a wrong file would do it to everything at once.
 */
function inFlightAffectedBy(ctx, live, next) {
  const beforePeople = new Set(peopleIn(live.rows || []).map((p) => String(p).toLowerCase()));
  const afterPeople = new Set(peopleIn(next.rows || []).map((p) => String(p).toLowerCase()));
  const gone = [...beforePeople].filter((p) => !afterPeople.has(p));
  if (!gone.length) return [];

  const goneSet = new Set(gone);
  const open = ctx.store.listRequests({
    region: ctx.region,
    status: STATUS_GROUPS.OPEN,
    limit: 500,
  });

  return (open.rows || [])
    .map((row) => {
      const request = ctx.store.getRequest(row.id);
      const step = (request.steps || []).find((s) => s.status === 'CURRENT');
      if (!step || !goneSet.has(String(step.assignee_email).toLowerCase())) return null;
      return {
        id: request.id,
        ref_no: request.ref_no,
        status: request.status,
        waiting_on: step.assignee_name,
        waiting_on_email: step.assignee_email,
        step: step.title,
      };
    })
    .filter(Boolean);
}

/** The matrix a further edit should build on: the staged one if there is one, else live. */
function workingMatrix(ctx) {
  const staged = ctx.store.getStaged(ctx.region);
  return staged?.sections?.matrix || ctx.store.getMatrix(ctx.region);
}

export function matrixRoutes({ requireUser }) {
  const router = Router();
  const admin = [requireUser, requireCapability('admin.config')];

  /** The live matrix plus everyone in it — what the maintenance screen opens with. */
  router.get('/admin/matrix', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const live = ctx.store.getMatrix(ctx.region);
    const staged = ctx.store.getStaged(ctx.region)?.sections?.matrix || null;

    /*
      Addresses identify; names are what people read.

      The sheet holds addresses now — that is the whole point, so two people with one name
      cannot be confused — but a table of 68 rows of addresses is unreadable, and a steward
      looking for "who reviews the North zone" is not looking for a mailbox. So the directory
      is sent alongside, and the console shows the name with the address underneath.
    */
    const named = {};
    for (const email of peopleIn(live.rows || [])) {
      const user = ctx.store.findUser(email);
      if (user) named[String(email).toLowerCase()] = user.display_name;
    }

    res.json({
      live,
      staged,
      directory: named,
      diff: staged ? diffMatrix(live, staged) : null,
      // Counted against the working copy so the numbers match what is on screen.
      people: peopleIn(workingMatrix(ctx).rows || []).map((name) => ({
        name,
        occurrences: occurrences(workingMatrix(ctx), name).length,
        known: Boolean(ctx.store.findUserByName(name)),
      })),
    });
  }));

  /**
   * The live matrix as a sheet.
   *
   * Deliberately the *live* one, not the staged working copy: this is the file someone edits
   * and uploads, and starting that from a half-finished draft is how two people's changes
   * silently overwrite each other.
   */
  router.get('/admin/matrix/export.xlsx', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    res.setHeader('Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition',
      `attachment; filename="approval-matrix-${ctx.region}.xlsx"`);
    res.send(matrixToXlsx(ctx.store.getMatrix(ctx.region)));
  }));

  router.get('/admin/matrix/export.csv', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename="approval-matrix-${ctx.region}.csv"`);
    res.send(matrixToCsv(ctx.store.getMatrix(ctx.region)));
  }));

  /**
   * Upload a sheet and see what it would do. Nothing is stored unless `stage` is set, so
   * the normal flow is: preview, read the diff, then stage the same file.
   */
  router.post('/admin/matrix/preview', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const { filename, content_base64: content, stage = false } = req.body || {};
    if (!content) throw badRequest('No file content was received.');

    const buffer = Buffer.from(content, 'base64');
    const isCsv = /\.csv$/i.test(filename || '');

    let parsed;
    try {
      parsed = parseMatrixSheet(isCsv ? buffer.toString('utf8') : buffer, { region: ctx.region });
    } catch (err) {
      // A parse failure is the most likely thing to happen here and the most confusing, so
      // it is reported as a bad upload with the reason rather than a 500.
      throw badRequest(`That file could not be read as an approval matrix. ${err.message}`);
    }

    parsed.source = {
      file: String(filename || 'upload').split(/[\\/]/).pop(),
      uploaded_by: ctx.user.email,
      uploaded_at: new Date().toISOString(),
    };

    const live = ctx.store.getMatrix(ctx.region);
    const diff = diffMatrix(live, parsed);
    const holdReason = massChangeReason(live, diff);

    /*
      Can everybody this sheet names actually be routed to?

      Checked before the sheet can be staged, because after it is published the same problem
      is somebody else's blocked submit — discovered by whoever raised the request, days
      later, with no idea why. The sheet identifies people by address now, so this is a real
      check rather than a spelling comparison: the account exists, it is a Acme account,
      and it holds a role that can approve something.
    */
    const people = validateMatrixPeople(ctx.store, parsed);

    /*
      What this upload would do to requests already in flight.

      Nothing, is the answer — a request keeps the path it was pinned to. That is the point,
      and it is also the thing somebody publishing a sheet needs to be told, because the
      obvious assumption is the opposite. So the requests sitting with people this upload
      changes or removes are listed by name and number: they will not move on their own, and
      a super approver has to move them.
    */
    const affected = inFlightAffectedBy(ctx, live, parsed);

    // Anyone the sheet names who has no directory account cannot be routed to. Surfaced
    // here, before publishing, because after publishing it is a blocked submit for
    // somebody else.
    // A cell that is already an address is a shared mailbox, and it resolves by address
    // rather than by display name. Without this the LSG customer-service line reports as an
    // unknown person on every upload - a false alarm on the one screen whose job is to catch
    // real ones, which is how people learn to click past it.
    const unknown = peopleIn(parsed.rows).filter((name) => (
      isMailbox(name)
        ? !ctx.store.findUser(String(name).trim())
        : !ctx.store.findUserByName(name)
    ));

    // A file that removes most of the sheet is staged only when the caller says the
    // removals are intended. Previewing it is always allowed - seeing what it would do is
    // exactly how someone finds out they uploaded the wrong file.
    const { confirm_removals: confirmRemovals = false } = req.body || {};
    const blocked = Boolean(holdReason) && !confirmRemovals;

    // A sheet naming people who cannot be routed to is never staged, however the caller
    // asks. Removals can be confirmed; an unroutable approver cannot be confirmed into
    // working.
    const unroutable = people.problems.length > 0;

    let staged = null;
    if (stage && !blocked && !unroutable) {
      staged = stageMatrix(ctx, parsed, describeDiff(diff, parsed));
      record(ctx.store, {
        region: ctx.region,
        actor: ctx.user.email,
        actor_name: ctx.user.display_name,
        entity: 'CONFIG',
        entity_id: 'matrix',
        action: 'CONFIG_STAGED',
        after: { section: 'matrix', file: parsed.source.file, ...diff.summary },
      });
    }

    res.json({
      matrix: parsed,
      diff,
      unknown_people: unknown,
      staged: Boolean(staged),
      // Set when the file would remove a large share of the matrix. The client shows the
      // reason and offers to stage it again with confirm_removals.
      needs_review: blocked ? holdReason : null,
      // Cells naming somebody the platform cannot route to. Blocking, always.
      people_problems: people.problems,
      // Live requests sitting with someone this sheet changes. They do not move on their own.
      affected_requests: affected,
      warnings: parsed.warnings,
      stats: parsed.stats,
    });
  }));

  /**
   * Replace one person everywhere they appear.
   *
   * The single most common maintenance job: somebody leaves and their successor inherits
   * every row. Doing it by hand across fifty rows and six columns is how a chain ends up
   * half-migrated, so it is one operation, staged, with the count in the audit record.
   */
  router.post('/admin/matrix/replace-person', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const { from, to, fields, preview = false } = req.body || {};
    if (!from) throw badRequest('Say who is being replaced.');

    const working = workingMatrix(ctx);
    const where = occurrences(working, from);
    if (!where.length) throw notFound(`"${from}" is not named anywhere in the matrix.`);

    if (preview) {
      res.json({ from, to: to || null, occurrences: where, replacements: where.length });
      return;
    }
    if (!to) throw badRequest('Say who replaces them.');

    const { matrix, replacements } = replacePerson(working, { from, to, fields });
    matrix.source = {
      ...(working.source || {}),
      last_edit: `Replaced ${from} with ${to}`,
      edited_by: ctx.user.email,
      edited_at: new Date().toISOString(),
    };

    const known = Boolean(ctx.store.findUserByName(to));
    stageMatrix(ctx, matrix, `${from} → ${to} in ${replacements} place${replacements === 1 ? '' : 's'}`);

    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'CONFIG',
      entity_id: 'matrix',
      action: 'CONFIG_STAGED',
      before: { person: from },
      after: { person: to, replacements, known_user: known },
    });

    res.json({
      from,
      to,
      replacements,
      occurrences: where,
      // Said plainly rather than blocking: the successor may simply not be in the directory
      // yet, and the person doing this cannot always fix that themselves.
      unknown_user: !known,
      diff: diffMatrix(ctx.store.getMatrix(ctx.region), matrix),
    });
  }));

  /** Where one person appears. Used to confirm a replacement before making it. */
  router.get('/admin/matrix/people/:name', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const working = workingMatrix(ctx);
    res.json({
      name: req.params.name,
      occurrences: occurrences(working, req.params.name),
      known: Boolean(ctx.store.findUserByName(req.params.name)),
    });
  }));

  return router;
}

function describeDiff(diff, parsed) {
  const parts = [];
  if (diff.summary.changed) parts.push(`${diff.summary.cells} cell(s) on ${diff.summary.changed} row(s)`);
  if (diff.summary.added) parts.push(`${diff.summary.added} new row(s)`);
  if (diff.summary.removed) parts.push(`${diff.summary.removed} row(s) gone`);
  if (diff.summary.structural) parts.push(`${diff.summary.structural} level change(s)`);
  if (!parts.length) parts.push('no changes');
  return `${parsed.source?.file || 'upload'}: ${parts.join(', ')}`;
}
