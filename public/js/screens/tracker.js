/**
 * Tracker — one request, everything about it.
 *
 * The review card, the chain, the timeline, the fulfilment checkpoints and the audit
 * trail, in that order: what it is, where it is, what happened, and the evidence. The
 * audit view reads the audit records directly rather than a parallel "activity" feed, so
 * the screen and the record cannot tell different stories.
 */

import { h, clear, keepingPlace, mount } from '../dom.js';
import { t, tn } from '/shared/copy.js';
import { dateTime, relative } from '/shared/format.js';
import { api } from '../api.js';
import { navigate, currentQuery } from '../router.js';
import { pageHead } from '../components/layout.js';
import { reviewCard } from '../components/review-card.js';
import { entryPathChip } from '../components/review-card.js';
import { statusChip, chip } from '../components/chip.js';
import { emptyState } from '../components/empty-state.js';
import { confirmAction, modal } from '../components/modal.js';
import { toast, toastApiError } from '../components/toast.js';
import { seamBar } from '../components/seam-note.js';
import { simpleField } from '../components/field.js';
import { banner } from '../components/banner.js';
import { peopleList } from '../components/people-list.js';
import { roundCard, roleWord } from '../components/round-card.js';
import { chainView } from '../components/chain.js';
import { can } from '../store.js';

export default async function trackerScreen(ctx) {
  const { id } = ctx.params;
  let detail;
  try {
    detail = await api.getRequest(id);
  } catch (err) {
    if (err.status === 404 || err.status === 403) throw err;
    return emptyState({ glyph: '✕', title: t('common.error'), body: err.message });
  }

  const host = h('div');

  async function reload() {
    detail = await api.getRequest(id);
    // After an action on this page: the reader stays where they were, not at the top.
    keepingPlace(host, paint);
    window.dispatchEvent(new CustomEvent('nvf:counts-changed'));
  }

  function actions() {
    const list = [];
    const request = detail.request;

    if (detail.can_edit) {
      list.push(h('a', {
        class: 'btn btn--primary',
        href: `#/requests/${id}/edit`,
      }, t('common.edit')));
    }

    if (detail.can_decide) {
      const reviewing = detail.current_step?.review_depth === 'full';
      list.push(h('a', {
        class: 'btn btn--primary btn--touch',
        href: `#/requests/${id}/decide`,
      }, reviewing ? t('action.review') : t('action.decide')));
    }

    if (detail.can_recall) {
      list.push(h('button', {
        class: 'btn',
        type: 'button',
        onClick: async () => {
          const yes = await confirmAction({
            title: t('request.recall'),
            consequence: t('request.recallConsequence', {
              ref: request.ref_no,
              name: detail.current_step?.assignee_name || t('role.approver'),
            }),
            confirmLabel: t('request.recall'),
            tone: 'bad',
          });
          if (!yes) return;
          try {
            await api.recallRequest(id);
            toast(t('request.recalled', { ref: request.ref_no }), { tone: 'ok' });
            reload();
          } catch (err) {
            toastApiError(err);
          }
        },
      }, t('request.recall')));
    }

    if (can('request.create')) {
      list.push(h('button', {
        class: 'btn btn--ghost',
        type: 'button',
        onClick: async () => {
          try {
            const copy = await api.copyRequest(id);
            toast(t('request.copied', { ref: copy.request.ref_no || copy.request.id }), { tone: 'ok' });
            navigate(`/requests/${copy.request.id}/edit`);
          } catch (err) {
            toastApiError(err);
          }
        },
      }, t('request.copyRequest')));
    }

    if (detail.can_cs) list.push(...csActions());

    // A desk thing: nobody prints from a phone, and on one it cost a row of its own.
    list.push(h('button', {
      class: 'btn btn--ghost desk-only',
      type: 'button',
      onClick: () => window.print(),
    }, t('common.print')));

    return list;
  }

  /**
   * What customer service can do here.
   *
   * Two things, and the server agrees: APPROVED has exactly two exits. Accepting is the
   * primary because it is what happens to almost every request; sending back is amber
   * because it costs the requester and every approver another round.
   */
  function csActions() {
    const request = detail.request;
    if (request.status !== 'APPROVED') return [];
    return [
      h('button', {
        class: 'btn btn--primary',
        type: 'button',
        onClick: () => openCsAccept(request, reload),
      }, t('cs.accept')),
      h('button', {
        class: 'btn btn--wait',
        type: 'button',
        onClick: () => openCsSendBack(request, reload),
      }, `↰ ${t('cs.sendBack')}`),
    ];
  }

  /**
   * The one banner that explains why this page looks the way it does.
   *
   * Ordered, and only one shows. A request that is both sent back and carrying an invoice
   * warning has one thing the reader needs first, and stacking three tinted panels above the
   * fold is how a page stops having a top.
   */
  function statusBanners() {
    const request = detail.request;

    if (request.status === 'RETURNED') {
      return [banner({
        tone: 'wait',
        glyph: '↰',
        title: t('request.returnedTitle'),
        meta: [
          t('request.returnedByLine', {
            name: request.returned_by?.name || t('role.reviewer'),
            role: roleWord(request.returned_by?.role),
            when: dateTime(request.returned_at),
          }),
          request.return_count > 1 ? ' · ' + tn('request.returnCount', request.return_count) : '',
        ].join(''),
        quote: request.return_reason,
        hint: t('request.returnedFixHint', {
          ref: request.ref_no,
          next: (request.round || 1) + 1,
        }),
        actions: [
          detail.can_edit && h('a', {
            class: 'btn btn--wait',
            href: `#/requests/${id}/edit`,
          }, t('action.fixAndResubmit')),
        ],
      })];
    }

    if (request.status === 'REJECTED' && request.reject_reason) {
      return [banner({
        tone: 'bad',
        glyph: '✕',
        title: t('mail.rejectedReason'),
        quote: request.reject_reason,
      })];
    }

    if (request.status === 'CS_ACCEPTED') {
      return [banner({
        tone: 'ok',
        glyph: '●',
        title: t('cs.acceptedTitle', {
          when: dateTime(request.accepted_at),
          name: request.accepted_by_name || t('role.cs'),
        }),
        body: t('cs.acceptedBody'),
      })];
    }

    // Warnings, never blocks. The approvals are in; this buys the person about to punch the
    // order thirty seconds of "look at line 2 first".
    const findings = request.invoice_findings || [];
    if (request.status === 'APPROVED' && findings.length) {
      return [banner({
        tone: 'wait',
        glyph: '⚠',
        title: t('cs.invoiceBannerTitle'),
        body: h('span', {}, ...findings.map((f) => h('span', { class: 'block' },
          `${f.message}${f.fix ? ` ${f.fix}` : ''}`))),
        actions: [h('a', { class: 'btn', href: '#attachments' }, t('detail.attachments'))],
      })];
    }

    return [];
  }

  function timeline() {
    const events = detail.timeline?.events || [];
    if (!events.length) return h('p', { class: 'dim small' }, t('detail.noAudit'));
    return h('ol', { class: 'timeline' },
      ...[...events].reverse().map((event) => h('li', { class: 'timeline__item' },
        h('div', { class: 'timeline__when' }, dateTime(event.at)),
        h('div', { class: 'timeline__what' },
          h('div', { class: 'strong' }, event.label),
          h('div', { class: 'timeline__detail' },
            event.actor,
            event.detail ? ` — ${event.detail}` : '')))));
  }

  function auditTable() {
    const events = detail.audit || [];
    if (!events.length) return h('p', { class: 'dim small' }, t('detail.noAudit'));
    return h('div', { class: 'table-wrap' },
      h('table', { class: 'table table--compact' },
        h('thead', h('tr',
          h('th', { scope: 'col' }, t('detail.auditWhen')),
          h('th', { scope: 'col' }, t('detail.auditAction')),
          h('th', { scope: 'col' }, t('detail.auditActor')),
          h('th', { scope: 'col' }, t('detail.auditDetail')))),
        h('tbody', ...events.map((event) => h('tr',
          h('td', { class: 'nowrap dim' }, dateTime(event.at)),
          h('td', { class: 'mono' }, event.action),
          h('td', {}, event.actor_name || event.actor),
          h('td', { class: 'dim small' },
            event.detail || (event.after ? JSON.stringify(event.after).slice(0, 120) : '—')))))));
  }

  /**
   * Earlier rounds, collapsed, newest first.
   *
   * Kept out of the chain rather than merged into it: a chain is a sequence read top to
   * bottom, and interleaving two rounds of the same five names turns it into a puzzle. Closed
   * by default because on most requests it is history, and open is a claim that it matters.
   */
  function earlierRounds(rounds) {
    if (!rounds.length) return null;
    return h('section', { class: 'card rounds-history' },
      h('h2', { class: 'card__title' }, t('round.earlierTitle')),
      ...rounds.map((round) => h('details', {},
        h('summary', {}, t('round.earlierSummary', {
          n: round.round,
          when: round.submitted_at ? dateTime(round.submitted_at) : '—',
          name: round.returned_by?.name || '—',
          role: roleWord(round.returned_by?.role),
        })),
        h('div', { style: { marginTop: 'var(--s-2)' } },
          round.change_note
            ? h('div', {},
              h('p', { class: 'help' }, t('round.earlierOpenedWith')),
              h('blockquote', { class: 'quote' }, round.change_note))
            : null,
          chainView(round.steps, { showBand: false })))));
  }

  function mailList() {
    const mails = detail.mails || [];
    if (!mails.length) return h('p', { class: 'dim small' }, t('detail.noMails'));
    // Each notification is a link, whole. Wrapping the row rather than putting a small
    // button in the corner of it means the target is the thing you are looking at.
    return h('ul', { class: 'stack stack--sm' },
      ...mails.map((mail) => h('li', {},
        h('a', { class: 'rowlink', href: `/dev/outbox/${mail.id}` },
          h('div', {},
            h('div', {}, mail.subject),
            h('div', { class: 'dim small' }, `${mail.to_address} · ${relative(mail.at)}`)),
          h('span', { class: 'rowaction rowaction--primary', 'aria-hidden': 'true' },
            t('mail.outboxOpen'), ' →')))));
  }

  function paint() {
    clear(host);
    const request = detail.request;
    const model = detail.model;
    const rounds = detail.timeline?.rounds || [];

    /*
      What goes beside the request.

      The timeline, the notifications and the audit table are the record, and the record is
      for the person who answers for the app. A requester wants to know where their samples
      are and an approver wants to decide; both get that from the chain, in the words they
      use. So the machinery is the platform admin's, and for everyone else the page is one
      column wide unless there is history to show.
    */
    const side = [
      earlierRounds(rounds),
      ...(detail.can_see_trail ? [
        h('section', { class: 'card' },
          h('h2', { class: 'card__title' }, t('detail.timeline')),
          timeline()),
        h('section', { class: 'card' },
          h('h2', { class: 'card__title' }, t('detail.mails')),
          mailList()),
        h('details', { class: 'card' },
          h('summary', { class: 'card__title', style: { cursor: 'pointer' } }, t('detail.audit')),
          h('div', { style: { marginTop: 'var(--s-3)' } }, auditTable())),
      ] : []),
    ].filter(Boolean);

    mount(host,
      pageHead({
        title: request.ref_no || t('request.newTitle'),
        subtitle: `${request.purpose} · ${t('detail.raisedBy', { name: request.requester_name })}`,
        // The reference is what someone checks a line against; it has to stay on screen.
        sticky: true,
        chips: [
          statusChip(request, {
            waitingOn: detail.current_step?.assignee_name,
            waitingDays: detail.current_step?.assigned_at
              ? Math.floor((Date.now() - new Date(detail.current_step.assigned_at)) / 86400000)
              : null,
            returnedBy: request.returned_by?.name,
            acceptedAt: request.accepted_at,
          }, { title: request.return_reason || undefined }),
          (request.round || 0) > 1
            && chip({ glyph: '↻', tone: 'info', label: t('round.chip', { n: request.round }) }),
          entryPathChip(request.entry_path),
        ].filter(Boolean),
        actions: actions(),
      }),

      // Someone who arrives here holding the request needs the next step in front of them,
      // not tucked beside the title where a long reference pushes it out of view.
      detail.can_decide && h('section', {
        class: 'flagbox flagbox--info',
        style: { marginBottom: 'var(--s-4)' },
      },
      h('div', { class: 'row row--between' },
        h('div', {},
          h('strong', {}, t('detail.yourTurnTitle')),
          h('p', {}, t('detail.yourTurnBody', {
            step: detail.current_step?.title || '',
          }))),
        h('a', {
          class: 'btn btn--primary btn--touch',
          href: `#/requests/${id}/decide`,
        }, detail.current_step?.review_depth === 'full' ? t('action.review') : t('action.decide')))),

      request.status === 'APPROVED' || request.status === 'CS_ACCEPTED'
        ? seamBar(['sap', 'mail'])
        : seamBar(['mail']),

      ...statusBanners(),

      // `tracker__body`: on a phone the approval path leads the card (app.css) — "where is it
      // now?" is the question somebody opens this on a phone to answer.
      h('div', { class: ['tracker__body', side.length ? 'grid grid--split' : 'stack'] },
        // The page header already carries the reference and the status chip.
        h('div', { class: 'stack' },
          roundCard({ round: model.round, thread: model.thread }),
          reviewCard(model, { showHeader: false })),

        side.length ? h('div', { class: 'stack' }, ...side) : null)
    );
  }

  paint();

  // Deep links from mail: ?print=1 opens the print dialog, ?action=copy starts a copy.
  const query = currentQuery();
  if (query.get('print') === '1') setTimeout(() => window.print(), 400);
  if (query.get('action') === 'copy' && can('request.create')) {
    api.copyRequest(id)
      .then((copy) => navigate(`/requests/${copy.request.id}/edit`))
      .catch((err) => toastApiError(err));
  }

  return host;
}

/**
 * Customer service says it is fine to process.
 *
 * The dialog exists for one sentence: this ends the request in the app, and these named
 * people find out. Both halves matter. The first because there is no undo and no later step
 * — customer service punches it in SAP and this app never hears about it again. The second
 * because "everyone involved will be told" is the kind of promise that quietly turns out to
 * mean two people, so the names come from the server's own recipient list and are shown
 * before the click rather than discovered in a reply-all afterwards.
 */
export function openCsAccept(row, onDone) {
  let errorEl;
  const body = h('div', { class: 'stack' },
    h('p', { class: 'consequence' }, t('cs.acceptConsequence', { ref: row.ref_no })),
    h('div', {},
      h('strong', {}, t('cs.acceptTells')),
      h('div', { class: 'dim small' }, t('common.loading'))),
    h('p', { class: 'field-error', role: 'alert', hidden: true, ref: (el) => { errorEl = el; } }));

  const dialog = modal({
    title: t('cs.acceptTitle', { ref: row.ref_no }),
    body,
    actions: [
      { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
      {
        label: t('cs.accept'),
        tone: 'ok',
        autofocus: true,
        onClick: async ({ close, setBusy }) => {
          setBusy(t('cs.accepting'));
          try {
            const result = await api.csAccept(row.id);
            close();
            toast(tn('cs.acceptDone', result.notified?.length || 0, { ref: row.ref_no }), { tone: 'ok' });
            onDone?.();
            window.dispatchEvent(new CustomEvent('nvf:counts-changed'));
          } catch (err) {
            setBusy(null);
            errorEl.textContent = err.message;
            errorEl.hidden = false;
          }
        },
      },
    ],
  });

  // Fetched rather than guessed. The row does not carry the approvers, and a list assembled
  // here from what the row happens to know is exactly the list that turns out to be wrong.
  api.getRequest(row.id)
    .then((detail) => {
      const list = peopleList(detail.cs?.will_notify || []);
      const slot = body.children[1];
      clear(slot);
      mount(slot, h('strong', {}, t('cs.acceptTells')), list);
    })
    .catch(() => {
      const slot = body.children[1];
      clear(slot);
      mount(slot, h('strong', {}, t('cs.acceptTells')));
    });

  return dialog;
}

/**
 * Customer service cannot punch this one, and says why.
 *
 * The reason is the whole dialog and it is free text. Jorja refused a dropdown outright on
 * 25 Aug — "no option, it can be elaborate, it can be in detail, otherwise your team will
 * reject and we have to reach out again" — so it is required at a length that rules out "no".
 *
 * It is no longer the expensive act it was in August. The request keeps its number, the
 * requester fixes it, and it comes back through the whole chain as a new round. The
 * consequence text says that plainly, because "this ends the request" would now be false.
 */
export function openCsSendBack(row, onDone) {
  let reason = '';
  let errorEl;
  const nextRound = (row.round || 1) + 1;
  // Whoever filled the form in is who gets it back — not always the requester.
  const owner = row.created_by_name || row.requester_name;

  const body = h('div', { class: 'stack' },
    h('p', { class: 'consequence' }, t('cs.sendBackConsequence', {
      ref: row.ref_no,
      requester: owner,
      next: nextRound,
    })),
    simpleField({
      key: 'cs_reason',
      label: t('cs.sendBackReason'),
      type: 'textarea',
      rows: 4,
      required: true,
      help: t('cs.sendBackReasonHint', { requester: owner }),
      onInput: (v) => { reason = v; },
    }),
    h('p', { class: 'field-error', role: 'alert', hidden: true, ref: (el) => { errorEl = el; } }));

  return modal({
    title: t('cs.sendBackTitle', { ref: row.ref_no }),
    body,
    actions: [
      { label: t('common.cancel'), tone: 'ghost', onClick: ({ close }) => close() },
      {
        label: t('cs.sendBack'),
        tone: 'wait',
        onClick: async ({ close, setBusy }) => {
          if (reason.trim().length < 10) {
            errorEl.textContent = t('cs.sendBackTooShort');
            errorEl.hidden = false;
            return;
          }
          setBusy(t('cs.sendingBack'));
          try {
            await api.returnRequest(row.id, reason.trim());
            close();
            toast(t('cs.sendBackDone', { ref: row.ref_no, requester: owner }), { tone: 'wait' });
            onDone?.();
            window.dispatchEvent(new CustomEvent('nvf:counts-changed'));
          } catch (err) {
            setBusy(null);
            errorEl.textContent = err.message;
            errorEl.hidden = false;
          }
        },
      },
    ],
  });
}
