/**
 * People, and the approval lanes they sit in.
 *
 * Adding somebody to the platform and putting them into the approval matrix were two
 * separate jobs in two separate places, and doing only the first is the commonest way a
 * request ends up unroutable: the account exists, the sheet still names whoever left, and
 * nobody finds out until a request is stuck.
 *
 * So this is one screen with one question — *what is this person's address?* — and the
 * answer decides what it offers:
 *
 *   no account, no lanes    add them
 *   account, no lanes       they exist but cannot raise or approve anything; add a lane
 *   account with lanes      show every lane, and let one be added, changed or removed
 *
 * Lane edits stage rather than publish, exactly like a sheet upload. The matrix is the thing
 * that decides who approves what; nothing changes it without the same review.
 */

import { Router } from 'express';
import { requireCapability } from './context.js';
import { wrap, badRequest, notFound } from '../core/errors.js';
import { record } from '../core/audit.js';
import { isMailbox, rowKey } from '../core/matrix-import.js';
import { hasAccess } from '../core/access.js';

/** How far back Admin › People looks for people who were turned away. */
const TURNED_AWAY_WINDOW_DAYS = 30;

/** Stage a matrix edit the same way an upload does. */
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

/** The matrix a further edit builds on: the staged one if there is one, else live. */
function working(ctx) {
  return ctx.store.getStaged(ctx.region)?.sections?.matrix || ctx.store.getMatrix(ctx.region);
}

const norm = (value) => String(value || '').trim().toLowerCase();

export function peopleRoutes({ requireUser }) {
  const router = Router();
  const admin = [requireUser, requireCapability('admin.config')];

  /**
   * People who signed in and found they have no access, newest first, one row each.
   *
   * The commonest reason is not a stranger: it is somebody the approval matrix names under an
   * address spelt differently from the one their account has. The address here is the one
   * they signed in with, so it is the one to set them up under. Anybody who has been given
   * access since drops off the list.
   *
   * Declared before /admin/people/:email, which would otherwise read "turned-away" as an
   * address.
   */
  router.get('/admin/people/turned-away', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const since = new Date(Date.now() - TURNED_AWAY_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { rows } = ctx.store.queryAudit({
      region: ctx.region, action: 'ACCESS_DENIED', from: since, limit: 1000,
    });

    const latest = new Map();
    for (const event of rows) {
      const email = norm(event.entity_id);
      if (!latest.has(email)) latest.set(email, { event, times: 0 });
      latest.get(email).times += 1;
    }

    const people = [...latest.entries()]
      .filter(([email]) => !hasAccess(ctx.store, ctx.region, email, ctx.store.rolesFor(email, ctx.region)))
      .map(([email, { event, times }]) => ({
        email,
        display_name: event.actor_name || email,
        at: event.at,
        days: times,
        sign_in_name: event.after?.sign_in_name || null,
      }));

    res.json({ people, window_days: TURNED_AWAY_WINDOW_DAYS });
  }));

  /**
   * Everything known about one address.
   *
   * Answered for an address that has no account too — "not found" is a useful answer here,
   * and it is what turns the search box into the add-a-person flow rather than a dead end.
   */
  router.get('/admin/people/:email', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const email = norm(req.params.email);
    if (!isMailbox(email)) throw badRequest('Search for somebody by their Acme address.');

    const matrix = working(ctx);
    const user = ctx.store.findUser(email);

    // Lanes they *own* — the rows that decide how their own requests are approved.
    const lanes = (matrix.rows || [])
      .filter((row) => norm(row.requester) === email)
      .sort((a, b) => (a.lane ?? 0) - (b.lane ?? 0));

    // And the rows where they are somebody else's approver. Removing a person is the moment
    // this matters: their own lanes go, and every row that named them breaks.
    const approvesOn = (matrix.rows || [])
      .map((row) => {
        const fields = [
          ...Object.entries(row.levels || {})
            .filter(([, cell]) => (cell.people || []).some((p) => norm(p) === email))
            .map(([key]) => key),
          ...Object.entries(row.informed || {})
            .filter(([, list]) => list.some((p) => norm(p) === email))
            .map(([key]) => key),
        ];
        if (!fields.length) return null;
        return { key: rowKey(row), requester: row.requester, lane: row.lane ?? 0, fields };
      })
      .filter(Boolean);

    // Names for every address on this screen. The matrix stores addresses so that two
    // people with one name cannot be confused; a person reading the screen still wants the
    // name, and wants to see it *next to* the address rather than instead of it.
    const directory = {};
    const remember = (value) => {
      const key = norm(value);
      if (!key || directory[key]) return;
      const person = ctx.store.findUser(key);
      if (person) directory[key] = person.display_name;
    };
    for (const row of lanes) {
      remember(row.requester);
      for (const cell of Object.values(row.levels || {})) (cell.people || []).forEach(remember);
      for (const list of Object.values(row.informed || {})) list.forEach(remember);
    }

    res.json({
      email,
      directory,
      found: Boolean(user),
      user: user || null,
      can_approve: typeof ctx.store.canApprove === 'function' ? ctx.store.canApprove(email) : null,
      lanes,
      approves_on: approvesOn,
      levels: matrix.levels || [],
      informed: matrix.informed || [],
      // So the client can offer a sensible starting point for a new lane rather than an
      // empty row somebody has to fill in from nothing.
      groups: [...new Set((matrix.rows || []).map((r) => r.group).filter(Boolean))],
      zones: [...new Set((matrix.rows || []).map((r) => r.region_zone).filter(Boolean))],
      sub_groups: [...new Set((matrix.rows || []).map((r) => r.sub_group).filter(Boolean))],
    });
  }));

  /** Add somebody to the directory. Roles decide what they can do; lanes decide routing. */
  router.post('/admin/people', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const { email, display_name: displayName, function: fn, roles = [] } = req.body || {};
    if (!isMailbox(email)) throw badRequest('A Acme address is needed.');
    if (!String(displayName || '').trim()) throw badRequest('A name is needed.');
    if (ctx.store.findUser(email)) throw badRequest(`${email} already has an account.`);

    const user = ctx.store.upsertUser({
      email: norm(email),
      display_name: String(displayName).trim(),
      function: fn || null,
      roles: (roles.length ? roles : ['REQUESTER']).map((role) => ({ region: ctx.region, role })),
      source: 'admin',
    });

    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'USER',
      entity_id: user.email,
      action: 'USER_CREATED',
      after: { email: user.email, roles: user.roles },
    });
    res.status(201).json({ user });
  }));

  /** Change somebody's roles. Their address is their identity and does not change. */
  router.put('/admin/people/:email', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const email = norm(req.params.email);
    const existing = ctx.store.findUser(email);
    if (!existing) throw notFound('No account for that address.');

    const before = { roles: existing.roles, display_name: existing.display_name };
    const user = ctx.store.upsertUser({
      ...existing,
      display_name: String(req.body?.display_name || existing.display_name).trim(),
      function: req.body?.function ?? existing.function,
      roles: Array.isArray(req.body?.roles)
        ? req.body.roles.map((role) => ({ region: ctx.region, role }))
        : existing.roles,
    });

    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'USER',
      entity_id: user.email,
      action: 'USER_UPDATED',
      before,
      after: { roles: user.roles, display_name: user.display_name },
    });
    res.json({ user });
  }));

  /**
   * Add, change or remove one approval lane.
   *
   * Staged, never live. A lane is a row of the approval matrix, and the matrix decides who
   * signs off what — it gets the same review as a sheet upload, through the same staging
   * area, so there is one place to look before anything routes differently.
   */
  router.post('/admin/people/:email/lanes', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const email = norm(req.params.email);
    const { action, lane: laneIndex, row: incoming } = req.body || {};
    if (!['add', 'update', 'delete'].includes(action)) {
      throw badRequest('Say whether this adds, updates or deletes a lane.');
    }
    if (!ctx.store.findUser(email)) {
      throw badRequest(`${email} has no account yet. Add the person before giving them a lane.`);
    }

    const matrix = working(ctx);
    const rows = [...(matrix.rows || [])];
    const mine = rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => norm(row.requester) === email)
      .sort((a, b) => (a.row.lane ?? 0) - (b.row.lane ?? 0));

    let summary;
    if (action === 'delete') {
      const target = mine.find(({ row }) => (row.lane ?? 0) === Number(laneIndex));
      if (!target) throw notFound('That lane does not exist.');
      rows.splice(target.index, 1);
      summary = `Removed approval lane ${Number(laneIndex) + 1} for ${email}`;
    } else if (action === 'update') {
      const target = mine.find(({ row }) => (row.lane ?? 0) === Number(laneIndex));
      if (!target) throw notFound('That lane does not exist.');
      rows[target.index] = { ...target.row, ...incoming, requester: email, lane: target.row.lane ?? 0 };
      summary = `Changed approval lane ${Number(laneIndex) + 1} for ${email}`;
    } else {
      const template = mine.length ? mine[mine.length - 1].row : null;
      const next = {
        region: ctx.region,
        group: incoming?.group || template?.group || null,
        sub_group: incoming?.sub_group || template?.sub_group || null,
        region_zone: incoming?.region_zone || template?.region_zone || null,
        ...(template ? { levels: template.levels, informed: template.informed } : { levels: {}, informed: {} }),
        ...incoming,
        requester: email,
        lane: mine.length ? Math.max(...mine.map(({ row }) => row.lane ?? 0)) + 1 : 0,
      };
      // Immediately after the person's last lane, so the sheet reads in blocks the way the
      // business writes it rather than with one requester's rows scattered through it.
      const at = mine.length ? mine[mine.length - 1].index + 1 : rows.length;
      rows.splice(at, 0, next);
      summary = `Added approval lane ${next.lane + 1} for ${email}`;
    }

    // Lane numbers are positional within a requester, so they are renumbered after any
    // change — otherwise deleting lane 0 leaves a person whose only lane is called "2".
    const seen = new Map();
    const renumbered = rows.map((row) => {
      const key = norm(row.requester);
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      return { ...row, lane: n };
    });

    stageMatrix(ctx, { ...matrix, rows: renumbered }, summary);
    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'CONFIG',
      entity_id: 'matrix',
      action: 'CONFIG_STAGED',
      after: { section: 'matrix', summary },
    });

    res.json({ staged: true, summary, lanes: renumbered.filter((r) => norm(r.requester) === email) });
  }));

  return router;
}
