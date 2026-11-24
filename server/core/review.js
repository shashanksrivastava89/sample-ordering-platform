/**
 * Review model — one description of a request, rendered four ways.
 *
 * The review card before submit, the approver's decision screen, the approval email and
 * the print view all render *this* object. That is why an approver deciding from their
 * phone sees exactly what the requester confirmed: there is only one layout, described
 * once, and three renderers reading it.
 *
 * It mirrors the paper NVF deliberately — the people signing these have been signing that
 * form for years, and the order of the blocks is part of how they check it.
 */

import { visibleHeaderFields, visibleLineColumns, purposeRequirements } from './templates.js';
import { computeTotals } from './validation.js';
import { round2 } from '../../shared/format.js';
import { diffContent, headerLabelsFrom } from '../../shared/diff.js';
import { contentOf, previousContent } from './rounds.js';

const SOLD_TO_KEYS = ['sold_to_customer', 'sold_to_name'];

const SHIP_TO_KEYS = [
  'ship_to_customer',
  'ship_to_name', 'address', 'city', 'state', 'postal_code',
  'contact_person', 'contact_phone', 'ship_via', 'required_by',
];

/**
 * @param {object} store
 * @param {object} request
 * @param {object} [options] {chain} — pass a freshly computed chain for a draft preview;
 *                            omit it for a submitted request to use its stored steps.
 */
export function buildReviewModel(store, request, options = {}) {
  const region = request.region;
  const purposeConfig = store.getPurpose(region, request.purpose);
  const template = store.getTemplate(region, request.request_type || 'NVF', request.template_version)
    || store.getPublishedTemplate(region, request.request_type || 'NVF');
  // The template's expanded requirements, not the raw purpose row — the row still carries
  // `requires_invoice` as a switch, and only the template knows what it stands for.
  const requirements = purposeRequirements(template, request.purpose);

  const fxRate = store.getFxRate(region, 'INR', 'USD');
  const totals = request.totals?.inr !== undefined && request.status !== 'DRAFT'
    ? request.totals
    : computeTotals(request, fxRate, store);

  const header = request.header || {};
  const provenance = request.provenance || {};

  const requesterEmail = header.requester_email || request.requester_email || request.created_by;
  const requester = store.findUser(requesterEmail);
  const creator = store.findUser(request.created_by);

  // Sold-to and ship-to blocks, in the order the paper form prints them. Two blocks rather
  // than one: an approver checking who is billed and an approver checking where it goes are
  // asking different questions, and running them together is how the wrong one gets read.
  const blockOf = (keys) => visibleHeaderFields(template, requirements)
    .filter((f) => keys.includes(f.key))
    .map((f) => ({
      key: f.key,
      labelKey: f.labelKey,
      type: f.type,
      value: header[f.key] ?? null,
      provenance: provenance[f.key] || null,
    }))
    .filter((f) => f.value !== null && f.value !== '');

  const soldToFields = blockOf(SOLD_TO_KEYS);
  const shipToFields = blockOf(SHIP_TO_KEYS);

  // Purpose-driven fields — only the ones this purpose actually asks for.
  const purposeFields = visibleHeaderFields(template, requirements)
    .filter((f) => f.section === 'purpose' && f.key !== 'foc_justification')
    .map((f) => ({
      key: f.key,
      labelKey: f.labelKey,
      type: f.type,
      value: header[f.key] ?? null,
    }));

  const extraColumns = visibleLineColumns(template, requirements)
    .filter((c) => c.attr)
    .map((c) => ({ key: c.key, labelKey: c.labelKey, type: c.type }));

  let hasTypedPrice = false;
  let hasDeactivated = false;

  const lines = (totals.lines || request.lines || []).map((line, index) => {
    const attrs = line.line_attrs || {};
    const product = line.product_code ? store.getProduct(line.product_code) : null;
    if (line.price_source === 'USER') hasTypedPrice = true;
    if (product && product.status !== 'ACTIVE') hasDeactivated = true;
    return {
      n: index + 1,
      product_code: line.product_code,
      description: line.description,
      qty: line.qty,
      unit_price_inr: line.unit_price_inr,
      ext_price_inr: line.ext_price_inr ?? round2((Number(line.qty) || 0) * (Number(line.unit_price_inr) || 0)),
      price_source: line.price_source || 'USER',
      master_status: product ? product.status : 'UNKNOWN',
      attrs: extraColumns.map((c) => ({ key: c.key, labelKey: c.labelKey, value: attrs[c.key] ?? null })),
    };
  });

  const steps = (options.chain?.steps || request.steps || []).map((step) => ({
    seq: step.seq,
    level_code: step.level_code,
    title: step.title,
    assignee_name: step.assignee_name,
    assignee_email: step.assignee_email,
    status: step.status,
    comment: step.comment || null,
    acted_at: step.acted_at || null,
    source: step.source,
    skipped_reason: step.skipped_reason || null,
    reminded_at: step.reminded_at || null,
  }));

  return {
    id: request.id,
    ref_no: request.ref_no || null,
    status: request.status,
    region,
    request_type: request.request_type || 'NVF',
    template_version: request.template_version ?? template?.version ?? null,

    purpose: request.purpose,
    order_type: purposeConfig?.order_type || null,
    sales_office: purposeConfig?.sales_office || null,
    purpose_note: purposeConfig?.note || null,

    requester: requester
      ? { name: requester.display_name, email: requester.email, function: header.function || requester.function }
      : { name: requesterEmail, email: requesterEmail, function: header.function || null },
    created_by: creator
      ? { name: creator.display_name, email: creator.email }
      : { name: request.created_by, email: request.created_by },
    on_behalf: Boolean(requesterEmail && request.created_by
      && String(requesterEmail).toLowerCase() !== String(request.created_by).toLowerCase()),
    /*
      Who fixes it when it comes back.

      The person who filled the form in. Usually the requester; when a sales admin raised it
      for a rep, the sales admin — the rep never saw what was typed and cannot own the
      mistakes in it. Every send-back names and mails this person, not the requester.
    */
    owner: creator
      ? { name: creator.display_name, email: creator.email }
      : { name: request.created_by || requesterEmail, email: request.created_by || requesterEmail },

    created_at: request.created_at,
    submitted_at: request.submitted_at || null,
    // The latest time it went round again. Beside "Submitted" wherever that is printed, so
    // an approver can see at a glance that this is not the version they read last week.
    resubmitted_at: request.resubmitted_at || null,
    updated_at: request.updated_at || null,
    entry_path: request.entry_path || 'manual',

    sold_to: soldToFields,
    ship_to: shipToFields,
    purpose_fields: purposeFields,
    /*
      Why the request exists, in the requester's own words.

      Its own field rather than one more row in `purpose_fields`, because it is a paragraph
      and the renderers give it a block of its own. It replaced Remarks outright: two free-text
      boxes on one form meant people wrote the reason in whichever they met first and approvers
      read whichever they looked at first.
    */
    justification: header.foc_justification || null,

    lines,
    extra_columns: extraColumns,

    totals: {
      inr: totals.inr,
      usd: totals.usd,
      fx_rate_used: totals.fx_rate_used,
      fx_date: totals.fx_date,
      line_count: lines.length,
    },

    chain: steps,
    band: options.chain?.band || request.band || null,

    /*
      The conversation so far.

      Every send-back and every note that answered it, oldest first, as a thread — the way
      the people involved actually experience it. A request that has been round twice reads
      as "sent back: wrong city — changed the city — sent back: wrong invoice — attached the
      right one", which is a story, where a diff table and a reason box side by side were two
      facts. The diff still comes along, folded under the latest note.
    */
    thread: buildThread(request, creator || { display_name: request.created_by }),

    /*
      Which time round this is, and what changed since the last one.

      Present on every request and mostly boring: round 1 with no note and no diff. It is
      shaped that way so the three renderers can ask one question — "is this round > 1" —
      rather than each working out whether a request has history.
    */
    round: {
      number: request.round || (request.status === 'DRAFT' ? 0 : 1),
      change_note: request.change_note || null,
      /*
        The diff, pinned once it has gone and computed live before it does.

        `request.changes` is written at submit, which is the version the approvers are shown
        and the one that has to stay put. But the requester reads this screen *before* that,
        while the stored value still says what the last round changed — which on a request
        just sent back is an empty list, and "nothing on the form changed" printed over a
        form they have just edited is simply false. So while it is theirs, it is recomputed.
      */
      changes: request.status === 'RETURNED'
        ? diffContent(previousContent(request), contentOf(request), {
          headerLabels: headerLabelsFrom(template),
        })
        : (request.changes || []),
      previous: (request.rounds || []).length
        ? {
          round: request.rounds.at(-1).round,
          returned_by: request.rounds.at(-1).returned_by,
          reason: request.rounds.at(-1).return_reason,
          ended_at: request.rounds.at(-1).ended_at,
        }
        : null,
    },

    attachments: (request.attachments || []).map((a) => ({
      id: a.id, filename: a.filename, size: a.size, content_type: a.content_type,
    })),

    flags: {
      has_typed_price: hasTypedPrice,
      has_deactivated_product: hasDeactivated,
      snapshot_pinned: Boolean(request.snapshot),
    },
  };
}

/**
 * The thread: what was said, by whom, in the order it was said.
 *
 * Built from the archived rounds and the round in flight. Each archived round contributes
 * the note that opened it (if any) and the reason it was sent back; the current round
 * contributes its note, which on a request still with the requester is the one being
 * written now.
 */
function buildThread(request, owner) {
  const ownerRole = String(request.created_by || '').toLowerCase()
    === String(request.requester_email || '').toLowerCase() ? 'REQUESTER' : 'CREATOR';
  const items = [];

  for (const round of request.rounds || []) {
    if (round.change_note) {
      items.push({
        kind: 'note', round: round.round, by: owner.display_name, role: ownerRole,
        at: round.submitted_at || null, text: round.change_note,
      });
    }
    items.push({
      kind: 'sent_back', round: round.round,
      by: round.returned_by?.name || null, role: round.returned_by?.role || 'REVIEWER',
      at: round.ended_at || null, text: round.return_reason || null,
    });
  }

  if (request.change_note) {
    // Still with the requester: the note opens the *next* round and has not been sent yet.
    const opensRound = request.status === 'RETURNED' ? (request.round || 0) + 1 : (request.round || 1);
    items.push({
      kind: 'note', round: opensRound, by: owner.display_name, role: ownerRole,
      at: request.status === 'RETURNED' ? null : (request.resubmitted_at || null),
      text: request.change_note,
    });
  }

  return items;
}

/**
 * Master rows pinned at submit.
 *
 * Approvals have to be audit-proof against later master changes: if a price moves next
 * week, what was approved must still read as what was approved.
 */
export function buildSnapshot(store, request) {
  const products = {};
  for (const line of request.lines || []) {
    if (!line.product_code) continue;
    const product = store.getProduct(line.product_code);
    if (product) products[line.product_code] = product;
  }
  // Both customers are pinned. The sold-to decides who is invoiced, so a later change to
  // that record must not rewrite what the approvers agreed to any more than a price change
  // may — and it is a different record from the ship-to more often than not.
  const customers = {};
  for (const code of [request.header?.sold_to_customer, request.header?.ship_to_customer]) {
    if (!code || customers[code]) continue;
    const customer = store.getCustomer(code);
    if (customer) customers[code] = customer;
  }
  const fx = store.getFxRate(request.region, 'INR', 'USD');
  return {
    pinned_at: new Date().toISOString(),
    products,
    customers,
    fx_rate: fx ? { rate: fx.rate, effective_date: fx.effective_date, source: fx.source } : null,
  };
}
