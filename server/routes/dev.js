/**
 * Development-only routes.
 *
 * Guarded by NODE_ENV: on App Service these 404 rather than existing in a disabled state,
 * so impersonation cannot be reached in production even by accident.
 *
 * The outbox is the workhorse here. Because mail is not connected, this is where QA and
 * the business see every message the app would send — and the action links in it are the
 * real ones, so the entire approval chain is demonstrable with no mail infrastructure.
 */

import { Router } from 'express';
import { context } from './context.js';
import { wrap, notFound, badRequest, conflict, forbidden } from '../core/errors.js';
import { escapeHtml } from '../mail/render.js';
import { t } from '../../shared/copy.js';
import { dateTime } from '../../shared/format.js';
import { DEV_MODE, DEV_IMPERSONATION_COOKIE } from '../core/env.js';

/*
  With Microsoft signing people in, the development stub no longer decides who anybody is.

  The switcher would still write its cookie and the stub would ignore it, since Easy Auth's
  header always wins — a control that looks as if it works and does nothing. So it is refused
  outright and the rail stops offering it. On UAT that means walking a chain by signing in as
  each person in it, which is what UAT is for.
*/
function refuseOnRealSignIn(ctx) {
  if (ctx.platformSignIn) throw conflict(t('access.viewingAsOff'));
}

/**
 * Which mail somebody may read here: all of it, or only their own.
 *
 * Under the stub everybody is a tester, and the outbox is how the whole chain is followed, so
 * it shows everything. Once real accounts sign in it is a mailbox like any other: you read
 * what was addressed or copied to you. Admins still see it all, because answering "did the
 * approver ever get it" is their job.
 *
 * @returns {string|null} the address to filter on, or null for everything
 */
function readableBy(ctx) {
  if (!ctx.platformSignIn || ctx.capabilities.includes('admin.config')) return null;
  return ctx.user.email;
}

/** Sent or copied to this address — the same test the outbox list filters on. */
function addressedTo(mail, email) {
  const same = (address) => String(address || '').trim().toLowerCase() === String(email).toLowerCase();
  return same(mail.to_address) || String(mail.cc || '').split(',').some(same);
}

export function devRoutes({ requireUser }) {
  const router = Router();

  router.use((req, res, next) => {
    if (!DEV_MODE) return next(notFound());
    next();
  });

  /**
   * "Viewing as" persona switcher. Writes the cookie the identity stub in server.js
   * reads; it never touches currentUser(), which still only reads platform headers.
   */
  router.post('/api/dev/impersonate', requireUser, wrap((req, res) => {
    const ctx = context(req);
    refuseOnRealSignIn(ctx);
    const email = req.body?.email;
    if (!email) throw badRequest('Which user?');
    const user = ctx.store.findUser(email);
    if (!user) throw notFound('That user is not in the seeded directory.');

    // Express's res.cookie percent-encodes the value itself. Encoding here as well would
    // double-encode the '@' and the server's identity stub would decode it back to a
    // still-escaped address that matches no user.
    res.cookie(DEV_IMPERSONATION_COOKIE, email, { httpOnly: false, sameSite: 'Lax', path: '/' });
    res.json({ viewing_as: { email: user.email, display_name: user.display_name, roles: user.roles } });
  }));

  /**
   * Everybody the app knows, with what the approval matrix names them as.
   *
   * It used to return one group per role and the switcher showed the first eight of each, so
   * most of the sheet was unreachable — you could not become a CDG requester and walk a CDG
   * request through its own chain, which is the only way to test one. The whole directory
   * comes back now and the picker filters; sixty-seven rows is not a payload worth trimming.
   *
   * The matrix summary is the useful part. "Requester, LSG" or "Sales manager on 7 rows" is
   * what tells you whether becoming this person will let you do the thing you are trying to
   * test.
   */
  router.get('/api/dev/personas', requireUser, wrap((req, res) => {
    const ctx = context(req);
    refuseOnRealSignIn(ctx);
    const matrix = ctx.store.getMatrix(ctx.region);

    /** What the sheet names each address as, and in which division. */
    const inMatrix = new Map();
    const note = (email, role, group) => {
      const key = String(email || '').toLowerCase();
      if (!key) return;
      if (!inMatrix.has(key)) inMatrix.set(key, { roles: new Map(), divisions: new Set() });
      const entry = inMatrix.get(key);
      entry.roles.set(role, (entry.roles.get(role) || 0) + 1);
      if (group) entry.divisions.add(group);
    };
    const titleFor = (key) => matrix.levels?.find((l) => l.key === key)?.title
      || matrix.informed?.find((i) => i.key === key)?.title
      || key;

    for (const row of matrix.rows || []) {
      if (row.requester) note(row.requester, 'Requester', row.group);
      for (const [key, level] of Object.entries(row.levels || {})) {
        for (const person of level.people || []) note(person, titleFor(key), row.group);
      }
      for (const [key, people] of Object.entries(row.informed || {})) {
        for (const person of people) note(person, titleFor(key), row.group);
      }
    }

    const people = ctx.store.listUsers({ region: ctx.region }).map((user) => {
      const found = inMatrix.get(user.email.toLowerCase());
      return {
        email: user.email,
        display_name: user.display_name,
        function: user.function,
        roles: user.roles.filter((r) => r.region === ctx.region).map((r) => r.role),
        divisions: found ? [...found.divisions].sort() : [],
        matrix: found
          ? [...found.roles.entries()].map(([role, rows]) => ({ role, rows }))
          : [],
      };
    });

    res.json({ current: ctx.user.email, people });
  }));

  router.get('/api/dev/outbox', requireUser, wrap((req, res) => {
    const ctx = context(req);
    const rows = ctx.store.listMail({ limit: Number(req.query.limit) || 100, recipient: readableBy(ctx) })
      .map(({ html, text, ...rest }) => rest);
    res.json({ rows, provider: ctx.providers.mail.describe(), only_mine: Boolean(readableBy(ctx)) });
  }));

  /** Human-readable outbox: a list, then each message rendered exactly as it would send. */
  router.get('/dev/outbox', requireUser, wrap((req, res) => {
    const ctx = context(req);
    // Not under /api, so the access gate does not stand in front of it; the same rule does.
    if (!ctx.participant) throw forbidden(t('access.gateRefusal'));
    const messages = ctx.store.listMail({ limit: 100, recipient: readableBy(ctx) });

    const rows = messages.map((mail) => `
      <tr>
        <td class="mono">${escapeHtml(dateTime(mail.at))}</td>
        <td>${escapeHtml(mail.to_name || mail.to_address)}<div class="dim">${escapeHtml(mail.to_address)}</div></td>
        <td>${escapeHtml(mail.subject)}<div class="dim">${escapeHtml(mail.template)}</div></td>
        <td><span class="pill pill--${mail.status === 'DEV_OUTBOX' ? 'info' : 'wait'}">${escapeHtml(mail.status)}</span></td>
        <td><a href="/dev/outbox/${escapeHtml(mail.id)}">${escapeHtml(t('mail.outboxOpen'))}</a></td>
      </tr>`).join('');

    res.send(`<!doctype html>
<html lang="en" data-theme="light"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(t('mail.outboxTitle'))}</title>
<link rel="stylesheet" href="/ds/styles.css"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/action.css">
<script>(function(){try{var p=localStorage.getItem('nvf.theme');var d=p==='dark'||(p!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light');}catch(e){}})();</script>
</head><body class="action-page">
<main class="action-shell action-shell--wide">
  <div class="action-card">
    <h1>${escapeHtml(t('mail.outboxTitle'))}</h1>
    <p>${escapeHtml(t('mail.outboxSubtitle'))}</p>
    ${messages.length ? `<table class="outbox">
      <thead><tr>
        <th>${escapeHtml(t('mail.outboxWhen'))}</th>
        <th>${escapeHtml(t('mail.outboxTo'))}</th>
        <th>${escapeHtml(t('mail.outboxSubject'))}</th>
        <th>Status</th><th></th>
      </tr></thead>
      <tbody>${rows}</tbody></table>`
      : `<div class="empty"><p><strong>${escapeHtml(t('mail.outboxEmpty'))}</strong></p><p>${escapeHtml(t('mail.outboxEmptyBody'))}</p></div>`}
    <p class="action-links"><a href="/">← ${escapeHtml(t('nav.home'))}</a></p>
  </div>
</main></body></html>`);
  }));

  router.get('/dev/outbox/:id', requireUser, wrap((req, res) => {
    const ctx = context(req);
    if (!ctx.participant) throw forbidden(t('access.gateRefusal'));
    const mail = ctx.store.getMail(req.params.id);
    const reader = readableBy(ctx);
    // Somebody else's message reads as not there at all, rather than as a refusal that
    // confirms it exists.
    if (!mail || (reader && !addressedTo(mail, reader))) throw notFound('No such message.');

    res.send(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(mail.subject)}</title>
<link rel="stylesheet" href="/ds/styles.css"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/action.css">
</head><body class="action-page">
<main class="action-shell action-shell--wide">
  <div class="action-card">
    <p class="action-links"><a href="/dev/outbox">← ${escapeHtml(t('mail.outboxTitle'))}</a></p>
    <dl class="mail-meta">
      <dt>${escapeHtml(t('mail.outboxTo'))}</dt><dd>${escapeHtml(mail.to_address)}</dd>
      <dt>${escapeHtml(t('mail.outboxSubject'))}</dt><dd>${escapeHtml(mail.subject)}</dd>
      <dt>${escapeHtml(t('mail.outboxWhen'))}</dt><dd>${escapeHtml(dateTime(mail.at))}</dd>
    </dl>
    <p class="dim">The frame below is the message exactly as it would be delivered. Its buttons are live.</p>
  </div>
  <iframe class="mail-frame" title="${escapeHtml(mail.subject)}" srcdoc="${escapeHtml(mail.html || '')}"></iframe>
</main></body></html>`);
  }));

  return router;
}
