/**
 * Admin console: configuration, staged then published, always audited.
 *
 * Nothing an admin changes takes effect on save. Edits accumulate in a staging area,
 * publishing applies them in one audited transaction, and discarding throws them away.
 * The reason is the approval matrix: a half-edited matrix routes requests to the wrong
 * people, and "I was still typing" is not a recoverable state once mail has gone out.
 */

import { Router } from 'express';
import { context, requireCapability } from './context.js';
import { wrap, badRequest, notFound, forbidden } from '../core/errors.js';
import { record, actionLabel, ACTIONS } from '../core/audit.js';
import { toCsv } from '../core/csv.js';
import { dateTime } from '../../shared/format.js';
import { buildNvfTemplate, templateFingerprint, currentFingerprint } from '../core/templates.js';

const SECTIONS = ['purposes', 'matrix', 'fx', 'flags', 'users', 'templates', 'region'];

export function adminRoutes({ requireUser }) {
  const router = Router();
  const admin = [requireUser, requireCapability('admin.config')];
  // The record is the platform admin's to read, not every region admin's. See /admin/audit.
  const platform = [requireUser, requireCapability('admin.platform')];

  router.get('/admin', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const region = ctx.region;
    res.json({
      live: {
        purposes: ctx.store.listPurposes(region),
        region: ctx.store.getRegion(region),
        matrix: ctx.store.getMatrix(region),
        fx: ctx.store.getFxRate(region, 'INR', 'USD'),
        flags: ctx.store.listFlags(region),
        users: ctx.store.listUsers({ region }),
        templates: ctx.store.listTemplates(region, 'NVF'),
      },
      /*
        Which form this environment is actually serving.

        Unanswerable before 8 Sep without exporting a snapshot and reading it, which is why
        UAT spent a review on a schema a week out of date. The template lives in the database
        and a deploy does not touch it, so "the code is current" and "the form is current" are
        two different questions and this is the second one.
      */
      form: (() => {
        const published = ctx.store.getPublishedTemplate(region, 'NVF');
        if (!published) return null;
        return {
          version: published.version,
          published_at: published.published_at || null,
          matches_code: templateFingerprint(published.schema) === currentFingerprint(),
        };
      })(),
      staged: ctx.store.getStaged(region),
      approvers: ctx.store.listUsers({ region }).map((u) => ({
        email: u.email, display_name: u.display_name, function: u.function,
      })),
    });
  }));

  /** Stage a section. The payload replaces that section wholesale. */
  router.put('/admin/:section', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const section = req.params.section;
    if (!SECTIONS.includes(section)) throw notFound(`Unknown section "${section}".`);

    const staged = ctx.store.getStaged(ctx.region) || {
      region: ctx.region, sections: {}, changes: [],
    };
    staged.sections[section] = req.body?.value;
    staged.changes = [
      ...staged.changes.filter((c) => c.section !== section),
      {
        section,
        by: ctx.user.email,
        by_name: ctx.user.display_name,
        at: new Date().toISOString(),
        summary: summarise(section, req.body?.value),
      },
    ];
    ctx.store.setStaged(ctx.region, staged);

    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'CONFIG',
      entity_id: section,
      action: 'CONFIG_STAGED',
      after: { section },
    });
    res.json({ staged });
  }));

  router.delete('/admin/staged', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    ctx.store.clearStaged(ctx.region);
    res.json({ staged: null });
  }));

  /** Apply every staged section at once. */
  router.post('/admin/publish', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const region = ctx.region;
    const staged = ctx.store.getStaged(region);
    if (!staged || !Object.keys(staged.sections || {}).length) {
      throw badRequest('There is nothing staged to publish.');
    }

    const before = {
      purposes: ctx.store.listPurposes(region),
      region: ctx.store.getRegion(region),
      matrix: ctx.store.getMatrix(region),
      fx: ctx.store.getFxRate(region, 'INR', 'USD'),
      flags: ctx.store.listFlags(region),
    };

    const applied = [];
    for (const [section, value] of Object.entries(staged.sections)) {
      switch (section) {
        case 'purposes':
          ctx.store.setPurposes(region, value);
          // The template denormalises purpose requirements, so a purpose change means a
          // new published template version — requests already submitted keep the version
          // they pinned.
          publishNewTemplateVersion(ctx.store, region);
          applied.push('purposes');
          break;
        case 'region': {
          // Only the approval basis is editable here. The rest of a region record — its
          // code, currency, timezone — is not the kind of thing an admin changes between
          // Tuesdays, and letting this route rewrite it would make a typo unrecoverable.
          const basisChanged = value.approval_basis !== undefined
            && value.approval_basis !== ctx.store.getRegion(region)?.approval_basis;
          ctx.store.setRegion(region, { approval_basis: value.approval_basis });
          // The basis is pinned into the template so an approved request still reads as
          // approved on the number it was approved on. Changing it needs a new version.
          if (basisChanged) publishNewTemplateVersion(ctx.store, region);
          applied.push('region');
          break;
        }
        case 'matrix':
          ctx.store.setMatrix(region, value);
          applied.push('matrix');
          break;
        case 'fx':
          ctx.store.setFxRate(region, { from: 'INR', to: 'USD', ...value });
          applied.push('fx');
          break;
        case 'flags':
          for (const flag of value) {
            const live = ctx.store.getFlag(region, flag.key);
            if (!live) continue;
            if (live.locked && flag.value !== live.value) {
              throw forbidden(`"${live.label}" cannot be changed yet — ${live.locked_reason}`);
            }
            ctx.store.setFlag(region, flag.key, flag.value);
          }
          applied.push('flags');
          break;
        case 'users':
          for (const user of value) ctx.store.upsertUser(user);
          applied.push('users');
          break;
        case 'templates':
          for (const template of value) ctx.store.upsertTemplate({ ...template, region });
          applied.push('templates');
          break;
        default:
          break;
      }
    }

    ctx.store.clearStaged(region);

    record(ctx.store, {
      region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'CONFIG',
      entity_id: region,
      action: 'CONFIG_PUBLISHED',
      before,
      after: { sections: applied },
    });

    res.json({
      published: applied,
      at: new Date().toISOString(),
      by: ctx.user.display_name,
    });
  }));

  /** Flags are toggled directly — a single boolean has nothing to stage. */
  router.put('/admin/flags/:key', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const flag = ctx.store.getFlag(ctx.region, req.params.key);
    if (!flag) throw notFound('Unknown flag.');
    if (flag.locked) throw forbidden(`"${flag.label}" cannot be changed yet — ${flag.locked_reason}`);

    const updated = ctx.store.setFlag(ctx.region, req.params.key, req.body?.value);
    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'FLAG',
      entity_id: req.params.key,
      action: 'FLAG_CHANGED',
      before: { value: flag.value },
      after: { value: updated.value },
    });
    res.json({ flag: updated });
  }));

  /**
   * Republish the form from this build of the code and the purposes now in the database.
   *
   * Needed because a deploy replaces the code and not the form. Safe to press: requests
   * already submitted pin the template version they were approved against, so nothing in
   * flight moves — only drafts and new requests pick up the rebuilt form.
   *
   * Not automatic at boot on purpose. The purposes are database rows too, and rebuilding
   * from a stale one would produce a different wrong answer with no warning; a person
   * pressing this can see what the purposes say first.
   */
  router.post('/admin/form/republish', ...admin, wrap((req, res) => {
    const ctx = req.ctx;
    const before = ctx.store.getPublishedTemplate(ctx.region, 'NVF');
    publishNewTemplateVersion(ctx.store, ctx.region);
    const after = ctx.store.getPublishedTemplate(ctx.region, 'NVF');

    record(ctx.store, {
      region: ctx.region,
      actor: ctx.user.email,
      actor_name: ctx.user.display_name,
      entity: 'CONFIG',
      entity_id: 'form_template',
      action: 'TEMPLATE_PUBLISHED',
      before: before ? { version: before.version, published_at: before.published_at } : null,
      after: { version: after.version, published_at: after.published_at },
    });

    res.json({
      form: {
        version: after.version,
        published_at: after.published_at,
        matches_code: templateFingerprint(after.schema) === currentFingerprint(),
      },
    });
  }));

  /*
    The audit trail, for the person who answers for the app.

    Euan put its purpose on 23 Sep: when an auditor asks how a request was approved, the
    evidence should be in the system, not in somebody's inbox. Every state change already
    writes an event, and the tracker already shows a request's own trail to the platform admin
    alone. This is the same record across the region — filtered by NVF number, person, action
    and date — and a CSV of whatever the filter selects. Filtered to one NVF number, the CSV is
    that request's evidence pack: every step, and every notification it sent.

    Platform admin only. It was gated on admin.config, which a region admin also holds; the
    trail records every decision everybody made, and reading all of it is not configuration.
  */
  function auditFilter(ctx, query) {
    const filter = { region: ctx.region };
    const ref = String(query.ref || '').trim();
    if (ref) {
      const request = ctx.store.getRequestByRef(ref.toUpperCase()) || ctx.store.getRequest(ref);
      // An NVF number that matches nothing selects nothing — not the whole trail.
      filter.entityId = request?.id || `__no_such_request__${ref}`;
    }
    if (query.actor) filter.actor = String(query.actor);
    if (query.action) filter.action = String(query.action);
    // Whole days, inclusive at both ends, on the region's calendar — an auditor asking for
    // 24 Sep means India's 24 Sep, not the eighteen and a half hours of it that UTC calls so.
    const zone = ctx.store.getRegion(ctx.region)?.timezone || 'UTC';
    if (query.from) filter.from = dayEdge(query.from, zone, false);
    if (query.to) filter.to = dayEdge(query.to, zone, true);
    return filter;
  }

  /** An event, with the request it belongs to named in the words people search by. */
  function describeEvent(ctx, event, requests) {
    let request = null;
    if (event.entity === 'REQUEST' && event.entity_id) {
      if (!requests.has(event.entity_id)) requests.set(event.entity_id, ctx.store.getRequest(event.entity_id));
      request = requests.get(event.entity_id);
    }
    return {
      id: event.id,
      at: event.at,
      action: event.action,
      label: actionLabel(event.action),
      actor: event.actor,
      actor_name: event.actor_name || null,
      entity: event.entity,
      entity_id: event.entity_id,
      request_id: request?.id || null,
      ref_no: request?.ref_no || null,
      purpose: request?.purpose || null,
      requester_name: request?.requester_name || null,
      detail: eventDetail(event),
    };
  }

  router.get('/admin/audit', ...platform, wrap((req, res) => {
    const ctx = req.ctx;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const { rows, total } = ctx.store.queryAudit({ ...auditFilter(ctx, req.query), limit, offset });
    const requests = new Map();
    res.json({
      events: rows.map((event) => describeEvent(ctx, event, requests)),
      total,
      limit,
      offset,
      // For the action picker, in the words the trail uses.
      actions: Object.keys(ACTIONS).map((code) => ({ code, label: actionLabel(code) })),
    });
  }));

  router.get('/admin/audit.csv', ...platform, wrap((req, res) => {
    const ctx = req.ctx;
    const filter = auditFilter(ctx, req.query);
    const { rows } = ctx.store.queryAudit({ ...filter, limit: 100000, offset: 0 });
    const requests = new Map();
    const events = rows.map((event) => describeEvent(ctx, event, requests));

    const lines = events.map((e) => ({
      when: dateTime(e.at),
      timestamp: e.at,
      what: e.label,
      ref_no: e.ref_no || '',
      purpose: e.purpose || '',
      who: e.actor_name || e.actor || '',
      who_email: e.actor || '',
      detail: e.detail || '',
      to: '',
      subject: '',
    }));

    // One request: its notifications too, so the file answers "who was told" as well.
    if (filter.entityId && !filter.entityId.startsWith('__no_such_request__')) {
      const request = ctx.store.getRequest(filter.entityId);
      for (const mail of ctx.store.listMail({ requestId: filter.entityId })) {
        lines.push({
          when: dateTime(mail.at),
          timestamp: mail.at,
          what: 'Notification',
          ref_no: request?.ref_no || '',
          purpose: request?.purpose || '',
          who: 'System',
          who_email: '',
          detail: `${mail.template || ''} · ${mail.status || ''}`,
          to: [mail.to_address, mail.cc].filter(Boolean).join(', '),
          subject: mail.subject || '',
        });
      }
      lines.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
    }

    const ref = String(req.query.ref || '').trim().replace(/[^A-Za-z0-9-]/g, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename="nvf-audit${ref ? `-${ref}` : ''}.csv"`);
    // toCsv prints its column keys as the header row, so the rows are keyed by the headings.
    const COLUMNS = [
      ['when', 'When (IST)'], ['timestamp', 'Timestamp (UTC)'], ['what', 'What'],
      ['ref_no', 'NVF number'], ['purpose', 'Purpose'], ['who', 'Who'],
      ['who_email', 'Who (address)'], ['detail', 'Detail'], ['to', 'Sent to'], ['subject', 'Subject'],
    ];
    const headed = lines.map((line) => Object.fromEntries(COLUMNS.map(([key, heading]) => [heading, line[key]])));
    res.send(toCsv(headed, COLUMNS.map(([, heading]) => heading)));
  }));

  return router;
}

export function publishNewTemplateVersion(store, region) {
  const versions = store.listTemplates(region, 'NVF');
  const next = Math.max(0, ...versions.map((t) => t.version)) + 1;
  store.upsertTemplate(
    buildNvfTemplate({
      region,
      version: next,
      purposes: store.listPurposes(region),
      approvalBasis: store.getRegion(region)?.approval_basis,
    })
  );
}

/**
 * One line of detail for an event, for people reading the trail rather than the JSON.
 *
 * Most events say it themselves. Where they only carry before/after, the status change is the
 * part an auditor is looking for.
 */
/**
 * The first or last instant of a calendar day in a time zone, as an ISO string.
 *
 * Worked out from the zone rather than written down, so the filter is right for any region
 * the platform grows into, daylight saving included.
 */
function dayEdge(day, timeZone, endOfDay) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const wall = Date.UTC(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  return new Date(wall - zoneOffsetMinutes(timeZone, new Date(wall)) * 60000).toISOString();
}

/** Minutes a zone is ahead of UTC at an instant — +330 for India. */
function zoneOffsetMinutes(timeZone, at) {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(at).find((part) => part.type === 'timeZoneName')?.value || '';
    const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name);
    if (!match) return 0;
    return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] || 0));
  } catch {
    return 0;
  }
}

function eventDetail(event) {
  if (event.detail) return String(event.detail);
  const from = event.before?.status;
  const to = event.after?.status;
  if (from && to && from !== to) return `${from} → ${to}`;
  if (to) return String(to);
  return '';
}

function summarise(section, value) {
  if (Array.isArray(value)) return `${value.length} rows`;
  if (section === 'fx' && value) return `rate ${value.rate}`;
  if (section === 'matrix' && value) return `${(value.rows || []).length} matrix rows`;
  return 'updated';
}
