/**
 * Demo requests.
 *
 * Requests covering the states somebody needs to see on first load: a draft with work still
 * to do, one in round 2 after the reviewer sent it back, a rejection with a real reason, one
 * fully approved and waiting in the customer-service queue, one customer service has
 * accepted, and one they sent back after the whole chain had signed it.
 *
 * They are built through the real services — the same policy engine computes their
 * approval chains and the same mail templates render their notifications — so the demo is
 * a demonstration of the app rather than a set of fixtures that happen to look like one.
 * Products and customers are taken from whatever the master sync loaded rather than
 * hardcoded, so this keeps working when the steward uploads the real files.
 */

import { ids } from './ids.js';
import { computeChain, materialiseSteps } from './policy.js';
import { archiveRound, contentOf } from './rounds.js';
import { diffContent, headerLabelsFrom } from '../../shared/diff.js';
import { computeTotals } from './validation.js';
import { buildSnapshot } from './review.js';
import { issueRef } from './numbering.js';
import { recordRequest } from './audit.js';
import { attachToken } from './tokens.js';
import { round2 } from '../../shared/format.js';

const DAY = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

function shipToFrom(customer) {
  if (!customer) return {};
  return {
    // The same account bills and receives here, which is the common case. They are separate
    // fields because often it is not — an institution buying for one of its labs.
    sold_to_customer: customer.customer_code,
    sold_to_name: customer.name,
    ship_to_customer: customer.customer_code,
    ship_to_name: customer.name,
    address: [customer.address?.street, customer.address?.name2].filter(Boolean).join(', ')
      || customer.address?.street || '—',
    city: customer.address?.city || '—',
    state: customer.address?.state || null,
    postal_code: customer.address?.postal_code || null,
  };
}

/** Provenance marks which header values came from the master record, not from typing. */
const SHIP_TO_PROVENANCE = {
  sold_to_name: 'MASTER',
  ship_to_name: 'MASTER',
  address: 'MASTER',
  city: 'MASTER',
  state: 'MASTER',
  postal_code: 'MASTER',
};

function makeLine(product, quantity, attrs = {}) {
  const unit = product.list_price_inr ?? 0;
  return {
    id: ids.line(),
    product_code: product.product_code,
    description: product.description,
    qty: quantity,
    unit_price_inr: round2(unit),
    ext_price_inr: round2(unit * quantity),
    line_attrs: attrs,
    price_source: 'MASTER',
  };
}

/**
 * Build one request and drive it to the requested state.
 * `advance` names how far the chain has progressed: how many steps approved, and whether
 * the next one rejected.
 */
function buildRequest(store, spec) {
  const region = spec.region || 'IN';
  const requester = store.findUser(spec.requesterEmail);
  const template = store.getPublishedTemplate(region, 'NVF');
  const createdAt = spec.createdAt || ago(spec.ageDays ?? 3);

  const request = store.createRequest({
    id: ids.request(),
    ref_no: null,
    region,
    request_type: 'NVF',
    template_version: template.version,
    purpose: spec.purpose,
    requester_email: requester.email,
    requester_name: requester.display_name,
    created_by: requester.email,
    created_by_name: requester.display_name,
    status: 'DRAFT',
    header: {
      requester_email: requester.email,
      function: requester.function,
      ...shipToFrom(spec.customer),
      ...(spec.header || {}),
    },
    provenance: spec.customer ? { ...SHIP_TO_PROVENANCE } : {},
    lines: spec.lines,
    steps: [],
    attachments: [],
    totals: { inr: 0, usd: null, fx_rate_used: null, fx_date: null },
    snapshot: null,
    entry_path: 'manual',
    created_at: createdAt,
    updated_at: createdAt,
    submitted_at: null,
  });

  const fx = store.getFxRate(region, 'INR', 'USD');
  const totals = computeTotals(request, fx, store);
  request.lines = totals.lines;
  request.totals = {
    inr: totals.inr, usd: totals.usd,
    fx_rate_used: totals.fx_rate_used, fx_date: totals.fx_date,
  };
  store.saveRequest(request);
  recordRequest(store, request, requester, 'DRAFT_CREATED');

  if (spec.status === 'DRAFT') return store.getRequest(request.id);

  // --- submit -------------------------------------------------------------
  const chain = computeChain(store, {
    region, purpose: spec.purpose, requester, totalInr: totals.inr,
  });
  if (!chain.resolved) {
    // A demo request that cannot route would misrepresent the app. Skip it loudly.
    console.warn(
      `[seed] Skipped demo request "${spec.purpose}" for ${requester.display_name}: ` +
      chain.issues.filter((i) => i.severity === 'blocking').map((i) => i.message).join('; ')
    );
    store.deleteRequest(request.id);
    return null;
  }

  const submittedAt = spec.submittedAt || createdAt;
  request.ref_no = issueRef(store, { region, type: 'NVF' });
  request.status = 'IN_APPROVAL';
  request.submitted_at = submittedAt;
  // Routed once. The service bumps this at release; the seed goes straight there.
  request.round = 1;
  request.routed_at = submittedAt;
  request.updated_at = submittedAt;
  request.band = chain.band;
  request.snapshot = buildSnapshot(store, request);
  request.steps = materialiseSteps(chain);
  store.saveRequest(request);
  recordRequest(store, request, requester, 'SUBMITTED', {
    after: { ref_no: request.ref_no, total_inr: totals.inr },
  });
  recordRequest(store, request, requester, 'ROUTED', {
    detail: `Routed to ${request.steps.find((s) => s.status === 'CURRENT')?.assignee_name}`,
  });

  // --- walk the chain -----------------------------------------------------
  const active = request.steps.filter((s) => s.status !== 'SKIPPED');
  const approveCount = spec.approvedSteps ?? 0;

  for (let i = 0; i < approveCount && i < active.length; i += 1) {
    const step = active[i];
    const actor = store.findUser(step.assignee_email);
    const actedAt = ago((spec.ageDays ?? 3) - (i + 1) * (spec.stepGapDays ?? 1));
    step.status = 'APPROVED';
    step.acted_at = actedAt;
    step.acted_by = step.assignee_email;
    step.acted_by_name = step.assignee_name;
    step.acted_via = i % 2 === 0 ? 'email' : 'app';
    step.action_tokens = [];
    recordRequest(store, request, actor, 'APPROVED', {
      detail: `${step.title} approved`, after: { seq: step.seq },
    });
    const next = active[i + 1];
    if (next) {
      next.status = 'CURRENT';
      next.assigned_at = actedAt;
    }
  }

  if (spec.status === 'REJECTED') {
    const step = active[approveCount];
    const actor = store.findUser(step.assignee_email);
    step.status = 'REJECTED';
    step.comment = spec.rejectReason;
    step.acted_at = ago(spec.rejectedDaysAgo ?? 1);
    step.acted_by = step.assignee_email;
    step.acted_by_name = step.assignee_name;
    step.acted_via = 'email';
    step.action_tokens = [];
    for (const other of request.steps) {
      if (other.status === 'PENDING') {
        other.status = 'SKIPPED';
        other.skipped_reason = 'Rejected earlier in the chain';
      }
    }
    request.status = 'REJECTED';
    request.reject_reason = spec.rejectReason;
    request.rejected_at = step.acted_at;
    store.saveRequest(request);
    recordRequest(store, request, actor, 'REJECTED', { detail: `${step.title}: ${spec.rejectReason}` });
    return store.getRequest(request.id);
  }

  if (approveCount >= active.length) {
    request.status = 'APPROVED';
    request.approved_at = active[active.length - 1].acted_at;
    recordRequest(store, request, store.findUser(active[active.length - 1].assignee_email), 'APPROVED', {
      detail: 'Chain complete',
    });
  }

  /*
    A round that was sent back, and the round that followed it.

    Built through the same archive the service uses rather than hand-written, so the demo
    exercises the real shape: the previous round keeps the content its approvers read, the
    diff is computed between the two, and the note is the requester's own words.
  */
  if (spec.sentBack) {
    const returner = active[spec.sentBack.atStep ?? 0];
    const at = ago(spec.sentBack.daysAgo ?? 2);
    const by = store.findUser(returner.assignee_email);

    returner.status = 'RETURNED';
    returner.comment = spec.sentBack.reason;
    returner.acted_at = at;
    returner.acted_by = by?.email;
    returner.acted_by_name = by?.display_name;
    returner.action_tokens = [];
    for (const other of request.steps) {
      if (other.status === 'PENDING' || other.status === 'CURRENT') other.status = 'SKIPPED';
    }

    const returnedBy = {
      email: by?.email,
      name: by?.display_name,
      role: returner.source === 'SALES_ADMIN' ? 'REVIEWER' : 'APPROVER',
    };
    const before = contentOf(request);
    archiveRound(request, { now: at, returnedBy, reason: spec.sentBack.reason });

    request.status = 'RETURNED';
    request.returned_at = at;
    request.returned_by = returnedBy;
    request.return_reason = spec.sentBack.reason;
    request.return_count = 1;
    store.saveRequest(request);
    recordRequest(store, request, by, 'RETURNED', {
      detail: `${returner.title}: ${spec.sentBack.reason}`,
    });

    // The fix, then round 2 through a freshly computed chain.
    request.header = { ...request.header, ...spec.sentBack.fix };
    request.change_note = spec.sentBack.note;
    const template2 = store.getPublishedTemplate(region, 'NVF');
    request.changes = diffContent(before, contentOf(request), {
      headerLabels: headerLabelsFrom(template2),
    });

    const at2 = ago(spec.sentBack.resubmittedDaysAgo ?? 1);
    const chain2 = computeChain(store, {
      region, purpose: spec.purpose, requester, totalInr: request.totals.inr,
    });
    request.steps = materialiseSteps(chain2);
    request.status = 'IN_APPROVAL';
    request.round = 2;
    request.routed_at = at2;
    request.resubmitted_at = at2;
    request.returned_at = null;
    request.returned_by = null;
    request.return_reason = null;
    request.updated_at = at2;
    store.saveRequest(request);
    recordRequest(store, request, requester, 'RESUBMITTED', {
      after: { round: 2, changes: request.changes.length },
    });

    // Let the reviewer pass it on, so the request is sitting with an approver reading a diff.
    const first = request.steps.find((s) => s.status === 'CURRENT');
    if (first && (spec.sentBack.approveAfter ?? 1) > 0) {
      first.status = 'APPROVED';
      first.acted_at = at2;
      first.acted_by = first.assignee_email;
      first.acted_by_name = first.assignee_name;
      first.action_tokens = [];
      const next = request.steps.find((s) => s.seq > first.seq && s.status === 'PENDING');
      if (next) { next.status = 'CURRENT'; next.assigned_at = at2; }
      store.saveRequest(request);
    }
    return store.getRequest(request.id);
  }

  /*
    Sent back by customer service, after the whole chain approved it.

    The expensive case, and the one worth having on screen: the approvals are archived, the
    approval date is cleared, and the requester is holding a request that four people signed.
  */
  if (spec.status === 'RETURNED_BY_CS') {
    const csr = store.listUsers({ region, role: 'CSR' })[0];
    const at = ago(spec.returnedDaysAgo ?? 1);
    const returnedBy = { email: csr?.email, name: csr?.display_name, role: 'CS' };

    archiveRound(request, {
      now: at, returnedBy, reason: spec.returnReason, approvedAt: request.approved_at,
    });
    request.status = 'RETURNED';
    request.returned_at = at;
    request.returned_by = returnedBy;
    request.return_reason = spec.returnReason;
    request.return_count = 1;
    request.approved_at = null;
    request.updated_at = at;
    store.saveRequest(request);
    recordRequest(store, request, csr, 'RETURNED', {
      detail: `Customer service: ${spec.returnReason}`,
    });
    return store.getRequest(request.id);
  }

  // --- customer service -----------------------------------------------------
  if (spec.status === 'CS_ACCEPTED') {
    const csr = store.listUsers({ region, role: 'CSR' })[0];
    request.status = 'CS_ACCEPTED';
    request.accepted_at = ago(spec.acceptedDaysAgo ?? 1);
    request.accepted_by = csr?.email;
    request.accepted_by_name = csr?.display_name;
    store.saveRequest(request);
    recordRequest(store, request, csr, 'CS_ACCEPTED', { detail: 'Accepted for processing' });
  }

  store.saveRequest(request);
  return store.getRequest(request.id);
}

/**
 * Seed the demo set. Returns the requests created.
 * @param {object} store
 * @param {{region?: string}} [options]
 */
export async function seedDemoRequests(store, { region = 'IN' } = {}) {
  const products = store.searchProducts('', { limit: 400 });
  const customers = store.searchCustomers('', { limit: 60 });
  if (!products.length || !customers.length) {
    console.warn('[seed] No master data loaded — skipping demo requests.');
    return [];
  }

  /**
   * Pick one product per distinct price, cheapest first.
   *
   * Product codes are issued in blocks that share a list price — 217 of the 250 sample
   * rows carry the same one — so picking by position would give every demo request an
   * identical value and hide the approval bands entirely. Indexing by price instead makes
   * `catalogue[0]` the cheapest line available and `catalogue[len-1]` the most expensive,
   * which is what the specs below are choosing between.
   */
  const byPrice = new Map();
  for (const product of products) {
    if (product.list_price_inr === null) continue;
    if (!byPrice.has(product.list_price_inr)) byPrice.set(product.list_price_inr, product);
  }
  const catalogue = [...byPrice.values()].sort((a, b) => a.list_price_inr - b.list_price_inr);
  const pick = (list, index) => list[index % list.length];
  const item = (index) => catalogue[Math.min(index, catalogue.length - 1)];
  const created = [];

  // 1 — a draft mid-flight, with the ship-to still to fill in so the checklist rail
  //     has something real to point at.
  created.push(buildRequest(store, {
    region,
    status: 'DRAFT',
    purpose: 'Samples',
    requesterEmail: 'jairaj_ware@example.com',
    customer: null,
    ageDays: 0,
    header: { foc_justification: 'Customer evaluation ahead of the Q3 tender.' },
    lines: [makeLine(item(1), 2), makeLine(item(3), 1)],
  }));

  /*
    2 — the headline scenario, and the whole of the 3 Sep change in one request.

    Sent back by the reviewer for the wrong delivery contact, fixed, and now in round 2 sitting
    with an approver who can see the note and the one-row diff — on screen, in the approval
    mail, and on the email decision page. Anyone opening the demo should meet this first.

    It used to be a wrong ship-to *city*, typed over. Since 23 Sep the address is the SAP
    record's and cannot be typed — a wrong address is fixed by choosing the right ship-to — so
    the story is told on the one thing a rep still types: who at the site takes delivery.
  */
  created.push(buildRequest(store, {
    region,
    status: 'IN_APPROVAL',
    purpose: 'Samples',
    requesterEmail: 'jairaj_ware@example.com',
    customer: pick(customers, 1),
    ageDays: 5,
    stepGapDays: 1,
    approvedSteps: 0,
    sentBack: {
      atStep: 0,
      daysAgo: 3,
      resubmittedDaysAgo: 1,
      reason: 'The contact is the purchase office, but the kits are for the lab — they will sit at the gate.',
      fix: { contact_person: 'Dr Pike, QC lab' },
      note: 'Changed the delivery contact to Dr Pike in the QC lab, who is running the trial.',
    },
    header: {
      foc_justification: 'Evaluation units for the customer trial agreed on 12 Jul.',
      ship_via: 'Courier',
      contact_person: 'Purchase office',
    },
    lines: [makeLine(item(0), 4), makeLine(item(2), 2)],
  }));

  // 3 — rejected, with the NDP price reason the business raised in review.
  created.push(buildRequest(store, {
    region,
    status: 'REJECTED',
    purpose: 'Samples',
    requesterEmail: 'beauden_ganga_kerlin@example.com',
    customer: pick(customers, 5),
    ageDays: 6,
    approvedSteps: 0,
    rejectedDaysAgo: 4,
    rejectReason: 'Unit price is below NDP for this account. Reprice at the approved NDP and resubmit.',
    header: {
      foc_justification: 'Demonstration units for the applications workshop.',
      ship_via: 'Air',
    },
    lines: [makeLine(item(4), 3)],
  }));

  // 4 — fully approved, sitting in the CS queue waiting to be punched. Priced into the
  //     $25k–$100k band on purpose, so the demo shows a chain that pulls in the director
  //     and the finance partner rather than stopping at the divisional head.
  created.push(buildRequest(store, {
    region,
    status: 'APPROVED',
    purpose: 'Reagent rental kits',
    requesterEmail: 'kirsty_skinner@example.com',
    customer: pick(customers, 9),
    ageDays: 5,
    stepGapDays: 1,
    approvedSteps: 99,
    header: {
      rr_contract_number: 'RR-IN-2026-0184',
      case_number: '00418827',
      original_invoice_number: 'INV-IN-26-118842',
      original_invoice_date: '2026-07-02',
      foc_justification: 'Reagent rental kits under the placement contract signed in June.',
      ship_via: 'Cold chain',
      contact_person: 'Stores in-charge',
    },
    lines: [makeLine(item(14), 1), makeLine(item(5), 2)],
  }));

  // 5 — accepted by customer service. The end of the story in the app: the order is being
  //     punched in SAP, which this app never sees.
  created.push(buildRequest(store, {
    region,
    status: 'CS_ACCEPTED',
    purpose: 'Registration Evaluation',
    requesterEmail: 'tama_lardner@example.com',
    customer: pick(customers, 14),
    ageDays: 9,
    stepGapDays: 2,
    approvedSteps: 99,
    acceptedDaysAgo: 2,
    header: {
      nib_testing_code: 'NIB-2026-0447',
      foc_justification: 'NIB evaluation',
      ship_via: 'Cold chain',
    },
    lines: [
      makeLine(item(3), 2, { lot_number: 'L26A0417', mfg_date: '2026-04-17', expiry: '2027-04-16' }),
      makeLine(item(1), 1, { lot_number: 'L26A0418', mfg_date: '2026-04-18', expiry: '2027-04-17' }),
    ],
  }));

  /*
    6 — sent back by customer service after the whole chain approved it.

    Nikita's case from 25 Aug, with the 3 Sep answer: everybody signed, the paperwork is
    wrong, and the request keeps its number instead of being raised again. Round 1's four
    approvals are in the history where the requester can see what they are undoing.
  */
  created.push(buildRequest(store, {
    region,
    status: 'RETURNED_BY_CS',
    purpose: 'Reagent rental placement',
    requesterEmail: 'gerard_grennan@example.com',
    customer: pick(customers, 18),
    ageDays: 12,
    stepGapDays: 2,
    approvedSteps: 99,
    returnedDaysAgo: 1,
    returnReason:
      'The sold-to on this request is the parent group, but invoice INV-IN-26-118842 was '
      + 'raised to the Pune site. SAP will not let me punch it against the parent.',
    header: {
      case_number: '00419104',
      original_invoice_number: 'INV-IN-26-118842',
      original_invoice_date: '2026-06-18',
      foc_justification: 'Reagent rental placement under the contract signed in May.',
      ship_via: 'Surface',
      contact_person: 'Receiving desk',
    },
    lines: [makeLine(item(9), 2), makeLine(item(7), 1)],
  }));

  const requests = created.filter(Boolean);

  // Give the outbox a live approval mail so the email path is demonstrable immediately,
  // including a working action link for whoever is currently holding the request.
  await seedOutbox(store, requests);

  return requests;
}

/**
 * Render the approval mail for every request that is currently waiting on someone.
 * Imported lazily: the mail layer imports the review model, which imports validation,
 * and pulling that in at module load would make this file part of a cycle.
 */
async function seedOutbox(store, requests) {
  const waiting = requests.filter((r) => r?.status === 'IN_APPROVAL');
  if (!waiting.length) return;

  try {
    const { DevOutboxMailProvider } = await import('../providers/mail-provider.js');
    const { sendApprovalNeeded } = await import('../mail/index.js');
    const providers = { mail: new DevOutboxMailProvider(store) };

    for (const request of waiting) {
      const live = store.getRequest(request.id);
      const step = (live.steps || []).find((s) => s.status === 'CURRENT');
      if (step) await sendApprovalNeeded(store, providers, live, step);
    }
  } catch (err) {
    console.warn('[seed] Could not render demo outbox mail:', err.message);
  }
}

export { buildRequest, attachToken };
