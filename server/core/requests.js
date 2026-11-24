/**
 * Request service — the one path.
 *
 * The UI, the email action links and (when it exists) the assistant all call these
 * functions. Nothing else writes a request. That is the guarantee behind "approvals also
 * work entirely from email": approving from a phone runs the identical code as approving
 * from the app, including validation, the state machine, audit and notifications.
 */

import { createHash } from 'node:crypto';

import { ids } from './ids.js';
import { badRequest, forbidden, notFound, conflict } from './errors.js';
import { validateRequest, computeTotals } from './validation.js';
import { computeChain, materialiseSteps, currentStep, nextStepAfter } from './policy.js';
import { purposeDefaults } from './templates.js';
import { readInvoice } from './invoice.js';
import { transition, EDITABLE_STATUSES } from './state-machine.js';
import { issueRef, previewRef } from './numbering.js';
import { buildReviewModel, buildSnapshot } from './review.js';
import { draftHash, clearTokens, retireTokens, retireCsTokens } from './tokens.js';
import { recordRequest, buildTimeline } from './audit.js';
import { LINE_ATTR_KEYS } from './templates.js';
import { can } from '../providers/directory-port.js';
import {
  sendApprovalNeeded, sendSubmittedConfirmation, sendRejectedNotice,
  sendApprovedNotice, sendHandoffToCs, sendRecalledNotice,
  sendReturnedNotice, sendAcceptedByCs,
} from '../mail/index.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_REQUEST, DEFAULT_REGION } from './env.js';
import { toNumber, round2 } from '../../shared/format.js';
import { blockedReason } from '../../shared/divisions.js';
import { STATUS_GROUPS } from '../../shared/status-map.js';
import { owners, csContact } from './participants.js';
import { archiveRound, contentOf, previousContent, allSteps } from './rounds.js';
import { diffContent, headerLabelsFrom } from '../../shared/diff.js';
import { CUSTOMER_FIELDS, fieldsFromCustomer } from '../../shared/customer-fields.js';

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

// --- access ----------------------------------------------------------------

export function canView(request, user, roles) {
  if (!request) return false;
  if (can(roles, 'request.viewAll')) return true;
  if (same(request.created_by, user.email)) return true;
  if (same(request.requester_email, user.email)) return true;
  // Earlier rounds count. Somebody who approved round 1 has a legitimate interest in round
  // 3 — they are very likely being asked again — and losing access to a request they signed
  // the moment it comes back is exactly backwards.
  return allSteps(request).some((s) => same(s.assignee_email, user.email));
}

export function canEdit(request, user, roles) {
  if (!request) return false;
  if (!EDITABLE_STATUSES.includes(request.status)) return false;
  if (same(request.created_by, user.email)) return true;
  if (same(request.requester_email, user.email)) return true;
  return can(roles, 'admin.config');
}

/**
 * Write access, which is now one question rather than two.
 *
 * A reviewer holding the request could edit it until 8 Sep. See the note where
 * REVIEW_EDITABLE_STATUSES used to be, in state-machine.js, for why they cannot.
 */
export function canWrite(request, user, roles) {
  return canEdit(request, user, roles);
}

function assertView(request, user, roles) {
  if (!request) throw notFound('That request does not exist.');
  if (!canView(request, user, roles)) throw forbidden('You do not have access to this request.');
}

// --- drafts ----------------------------------------------------------------

export function createDraft(store, actor, roles, input = {}) {
  const region = input.region || DEFAULT_REGION;
  if (!can(roles, 'request.create')) {
    throw forbidden('Your roles do not allow raising requests.');
  }

  const requesterEmail = input.requester_email || actor.email;
  if (!same(requesterEmail, actor.email) && !can(roles, 'request.onBehalf')) {
    throw forbidden('You cannot raise requests on behalf of someone else.');
  }

  const template = store.getPublishedTemplate(region, 'NVF');
  if (!template) throw conflict(`No published NVF form template for ${region}.`);

  const requester = store.findUser(requesterEmail);

  // Which part of the business this is for. Derived from the requester's matrix rows when
  // there is only one answer, asked for when there is more than one, and refused when the
  // division exists but its rules do not.
  const candidates = store.divisionsForUser(region, requester?.email);
  const divisionCode = String(
    input.division || (candidates.length === 1 ? candidates[0] : '') || 'LSG'
  ).toUpperCase();
  const division = store.getDivision(region, divisionCode);
  const blocked = blockedReason(division);
  if (blocked) throw conflict(`${blocked.message} ${blocked.fix}`);
  const now = new Date().toISOString();

  const request = store.createRequest({
    id: ids.request(),
    ref_no: null,
    region,
    division: division.code,
    request_type: 'NVF',
    template_version: template.version,
    purpose: input.purpose || null,
    requester_email: requesterEmail,
    requester_name: requester?.display_name || requesterEmail,
    created_by: actor.email,
    created_by_name: actor.display_name,
    status: 'DRAFT',
    header: {
      requester_email: requesterEmail,
      function: requester?.function || null,
      ...(input.header || {}),
    },
    provenance: {},
    lines: [],
    steps: [],
    attachments: [],
    totals: { inr: 0, usd: null, fx_rate_used: null, fx_date: null },
    snapshot: null,
    entry_path: input.entry_path || 'manual',
    // Round 0: raised, never routed. It becomes 1 the moment it is.
    round: 0,
    rounds: [],
    change_note: null,
    changes: [],
    created_at: now,
    updated_at: now,
    submitted_at: null,
  });

  if (applyPurposeDefaults(store, request).length) store.saveRequest(request);

  recordRequest(store, request, actor, 'DRAFT_CREATED');
  return request;
}

/**
 * Move the draft to whichever division its requester actually belongs to.
 *
 * The division decides which approval matrix is read, and the requester decides which row —
 * so a draft can only be coherent if the two agree. Picking Constance Condron, who is LSG, on a
 * CDG draft used to leave a request that could never route and no way out but starting
 * again. That happened live on the 25 Aug call.
 *
 * The requester's own rows in the sheet are the authority:
 *
 *   one division    move to it, silently — there is nothing to ask
 *   several         keep the current one if it is among them, else take the first
 *   none            leave it be, so the chain reports NO_MATRIX_ROW and names the person
 *
 * Drafts only. A submitted request is pinned, and re-routing one under the approvers who
 * have already read it is exactly what pinning exists to prevent.
 */
function followRequesterDivision(store, request, requester) {
  if (!EDITABLE_STATUSES.includes(request.status)) return;
  const candidates = store.divisionsForUser(request.region, requester?.email);
  if (!candidates.length) return;
  if (candidates.includes(request.division)) return;

  const next = store.getDivision(request.region, candidates[0]);
  if (!next) return;
  request.division = next.code;
}

/**
 * Fill in the answers a purpose already knows, without overwriting anybody.
 *
 * Gogan, 25 Aug, on NIB: the justification is always "NIB evaluation", so asking for it cold
 * is asking somebody to retype a constant. It is offered instead — pre-filled and editable,
 * and marked in `provenance` so the form shows it as a suggestion rather than passing it off
 * as the requester's own words.
 *
 * Only ever writes into an empty field. A default that can overwrite is a default that
 * eventually eats something somebody meant.
 *
 * @returns {string[]} the keys actually filled, so the caller can record why.
 */
function applyPurposeDefaults(store, request) {
  const template = store.getTemplate(request.region, request.request_type || 'NVF', request.template_version)
    || store.getPublishedTemplate(request.region, request.request_type || 'NVF');
  const defaults = purposeDefaults(template, request.purpose);
  const filled = [];

  for (const [key, value] of Object.entries(defaults)) {
    const current = request.header?.[key];
    if (current !== undefined && current !== null && String(current).trim() !== '') continue;
    request.header = { ...request.header, [key]: value };
    request.provenance = { ...(request.provenance || {}), [key]: 'PURPOSE_DEFAULT' };
    filled.push(key);
  }
  return filled;
}

/** Normalise a line coming off the wire into the stored shape. */
function normaliseLine(store, raw) {
  const attrs = {};
  for (const key of LINE_ATTR_KEYS) {
    if (raw.line_attrs && raw.line_attrs[key] !== undefined) attrs[key] = raw.line_attrs[key];
    else if (raw[key] !== undefined) attrs[key] = raw[key];
  }

  const code = String(raw.product_code || '').trim();
  const product = code ? store.getProduct(code) : null;

  const qty = toNumber(raw.qty);
  const unit = toNumber(raw.unit_price_inr);

  // Price provenance is derived, not trusted from the client: a price that still matches
  // the master row is master-backed, anything else is a hand-typed override and is
  // flagged to approvers as such.
  let priceSource = 'USER';
  if (product && unit !== null && product.list_price_inr !== null
      && round2(unit) === round2(product.list_price_inr)) {
    priceSource = 'MASTER';
  }

  return {
    id: raw.id || ids.line(),
    product_code: code,
    description: String(raw.description ?? product?.description ?? '').trim(),
    qty: qty === null ? null : qty,
    unit_price_inr: unit === null ? null : round2(unit),
    ext_price_inr: qty === null || unit === null ? null : round2(qty * unit),
    line_attrs: attrs,
    price_source: priceSource,
  };
}

/**
 * Patch a draft and revalidate the whole thing.
 *
 * The entire draft is revalidated on every patch rather than just the changed field,
 * because most rules here are cross-field: the purpose decides which fields are required,
 * the line total decides the approval band, and the band decides whether the chain
 * resolves at all.
 */
/**
 * The fields a customer fills are the customer's, and they are decided here.
 *
 * Settled with Bhavini Keehan on 23 Sep: the ship-to on a request is an SAP ship-to, and CS
 * punches the order against that record. An address typed over in this app does not change
 * the account in SAP — it makes the request say one thing and the SAP document another, under
 * one customer number. A different address is a new ship-to in SAP, chosen here afterwards.
 *
 * So whatever the browser sent for these fields is overwritten from the customer master on
 * every write, and on every validation preview so the checklist tells the same story. The
 * form shows the same values because it uses the same mapping, but it is not trusted to: a
 * rule enforced only in the browser would be walked past by the API, the email actions and
 * the assistant, which is the whole reason there is one validation path.
 *
 * A customer code the master no longer holds leaves the fields blank rather than keeping
 * whatever was there, and validation says why. Submitted requests never come through here.
 */
function deriveCustomerFields(store, request) {
  request.header = request.header || {};
  request.provenance = request.provenance || {};
  for (const [customerKey, fields] of Object.entries(CUSTOMER_FIELDS)) {
    const code = String(request.header[customerKey] || '').trim();
    const customer = code ? store.getCustomer(code) : null;
    const values = customer ? fieldsFromCustomer(customer, customerKey) : {};
    for (const field of fields) {
      request.header[field] = values[field] ?? '';
      if (customer) request.provenance[field] = 'MASTER';
      else delete request.provenance[field];
    }
  }
}

export function patchDraft(store, actor, roles, id, patch = {}) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');

  if (!canEdit(request, actor, roles)) {
    if (EDITABLE_STATUSES.includes(request.status)) {
      throw forbidden('This draft belongs to someone else.');
    }
    /*
      Out for approval, so nobody edits it — the holder included.

      Naming the holder matters more than the refusal does: the requester's next move is to
      ask that person to send it back, and they cannot ask if they are not told who.
    */
    if (STATUS_GROUPS.AWAITING.includes(request.status)) {
      const holder = currentStep(request);
      throw forbidden(
        holder
          ? `This request is with ${holder.assignee_name}. Ask them to send it back if it needs a change.`
          : 'This request is out for approval and cannot be changed.'
      );
    }
    throw conflict('Only drafts can be edited. Withdraw the request first, or copy it to a new one.');
  }

  const before = {
    purpose: request.purpose,
    line_count: request.lines.length,
    total_inr: request.totals?.inr ?? null,
  };

  const purposeChanged = patch.purpose !== undefined && patch.purpose !== request.purpose;
  if (patch.purpose !== undefined) request.purpose = patch.purpose || null;
  if (patch.entry_path) request.entry_path = patch.entry_path;

  /*
    What the requester says they changed.

    On the request root, not in the header: it belongs to this round rather than to the
    order, so a copy of the request does not carry somebody else's note about a fix, and the
    approval mail can show it above the form rather than buried among the fields.

    Guarded on status all the same. Only a draft or a sent-back request can be edited at
    all now, so this is belt and braces rather than a rule — but the note belongs to the
    round being resubmitted, and a stray write from anywhere else would be a lie about who
    said it.
  */
  if (patch.change_note !== undefined && EDITABLE_STATUSES.includes(request.status)) {
    request.change_note = String(patch.change_note || '').trim().slice(0, 600) || null;
  }

  if (patch.header) {
    // Who the request is *for* is a routing decision — it picks the approval matrix row —
    // so changing it is gated. Restating the value it already has is not a change: the form
    // sends the whole header on every save, and the reviewer editing someone else's request
    // would otherwise be refused for leaving the requester alone.
    const changingRequester = patch.header.requester_email
      && !same(patch.header.requester_email, request.requester_email);

    request.header = { ...request.header, ...patch.header };

    if (changingRequester && !same(patch.header.requester_email, actor.email)
        && !can(roles, 'request.onBehalf')) {
      throw forbidden('You cannot raise requests on behalf of someone else.');
    }
    if (changingRequester) {
      const requester = store.findUser(patch.header.requester_email);
      request.requester_email = patch.header.requester_email;
      request.requester_name = requester?.display_name || patch.header.requester_email;
      followRequesterDivision(store, request, requester);
    }
  }

  // Provenance: which header values were filled from a master record rather than typed.
  if (patch.provenance) request.provenance = { ...request.provenance, ...patch.provenance };

  // After the client's values, so the master's win. See deriveCustomerFields.
  deriveCustomerFields(store, request);

  // Switching purpose can bring new fields into view, and one of them may have a suggested
  // answer. Applied after the header patch so anything the client just sent wins.
  if (purposeChanged) applyPurposeDefaults(store, request);

  if (patch.lines) {
    request.lines = patch.lines.map((line) => normaliseLine(store, line));
  }

  const fxRate = store.getFxRate(request.region, 'INR', 'USD');
  const totals = computeTotals(request, fxRate, store);
  request.lines = totals.lines;
  request.totals = {
    inr: totals.inr, usd: totals.usd,
    fx_rate_used: totals.fx_rate_used, fx_date: totals.fx_date,
  };

  const validation = validateRequest(store, request);

  const saved = store.saveRequest(request);
  // One audit row per editing session, not one per save. The trail still says who changed
  // what and when it last happened; it just stops burying the approvals under a hundred
  // keystroke-sized events. See coalesceDraftEdit in audit.js.
  recordRequest(store, saved, actor, 'DRAFT_UPDATED', {
    before,
    after: { purpose: saved.purpose, line_count: saved.lines.length, total_inr: saved.totals.inr },
    coalesce: true,
  });

  return { request: saved, validation };
}

/**
 * Validate a proposed change without storing it.
 *
 * The form needs a live answer on every keystroke — which fields are still missing, what
 * the total is, who it will route to — but it should not write to the database to get one.
 * This applies the patch to a throwaway copy and returns only the answer, so typing costs
 * nothing in storage or audit rows.
 */
export function previewDraft(store, actor, roles, id, patch = {}) {
  const stored = store.getRequest(id);
  if (!stored) throw notFound('That request does not exist.');
  if (!canWrite(stored, actor, roles)) {
    throw forbidden('You cannot change this request.');
  }

  const draft = { ...stored, header: { ...stored.header }, provenance: { ...(stored.provenance || {}) } };
  if (patch.purpose !== undefined) draft.purpose = patch.purpose || null;
  if (patch.change_note !== undefined) {
    draft.change_note = String(patch.change_note || '').trim().slice(0, 600) || null;
  }
  if (patch.header) draft.header = { ...draft.header, ...patch.header };
  if (patch.provenance) draft.provenance = { ...draft.provenance, ...patch.provenance };
  deriveCustomerFields(store, draft);
  if (patch.lines) draft.lines = patch.lines.map((line) => normaliseLine(store, line));

  const fxRate = store.getFxRate(draft.region, 'INR', 'USD');
  const totals = computeTotals(draft, fxRate, store);
  draft.lines = totals.lines;
  draft.totals = {
    inr: totals.inr, usd: totals.usd,
    fx_rate_used: totals.fx_rate_used, fx_date: totals.fx_date,
  };

  return {
    validation: validateRequest(store, draft),
    totals: draft.totals,
    // Normalised lines come back so the grid can show derived state — the typed-price
    // mark, the computed line value — without waiting for a write.
    lines: draft.lines,
    saved: false,
  };
}

export function deleteDraft(store, actor, roles, id) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  if (request.status !== 'DRAFT') throw conflict('Only drafts can be deleted.');
  if (!canEdit(request, actor, roles)) throw forbidden('This draft belongs to someone else.');
  recordRequest(store, request, actor, 'DRAFT_DELETED');
  store.deleteRequest(id);
  return { deleted: true };
}

// --- review & submit --------------------------------------------------------

/**
 * A confirmation token ties a submit to the exact content that was reviewed. If anything
 * changes between the review card and the submit click, the token no longer matches and
 * the user is sent back to look again.
 */
function confirmationToken(request) {
  return createHash('sha256').update(`${request.id}:${draftHash(request)}`).digest('hex').slice(0, 32);
}

export function reviewDraft(store, actor, roles, id) {
  const request = store.getRequest(id);
  assertView(request, actor, roles);

  const validation = validateRequest(store, request);
  const model = buildReviewModel(store, request, { chain: validation.chain });

  return {
    model: { ...model, ref_no: model.ref_no || previewRef(store, { region: request.region }) },
    validation,
    confirmation_token: validation.can_submit ? confirmationToken(request) : null,
    ref_preview: previewRef(store, { region: request.region }),
  };
}

/**
 * Submit, or resubmit after a send-back.
 *
 * Works the chain out, pins the masters, routes to the first person and tells them. A
 * resubmission is the same act on a request that kept its number: it computes what changed
 * since the round that was sent back and starts a fresh round through the whole chain.
 */
export async function submitRequest(store, providers, actor, roles, id, token, { now = Date.now() } = {}) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  if (!canEdit(request, actor, roles)) {
    throw EDITABLE_STATUSES.includes(request.status)
      ? forbidden('This draft belongs to someone else.')
      : conflict('This request has already been submitted.');
  }

  const validation = validateRequest(store, request);
  if (!validation.can_submit) {
    throw badRequest('This request is not ready to submit.', { validation });
  }
  if (token !== confirmationToken(request)) {
    throw conflict('This request changed since you reviewed it. Look again before submitting.');
  }

  // A request sent back for edits is resubmitted, not submitted afresh: it keeps its number
  // and its history, and it goes through the whole chain again as a new round.
  const previousStatus = request.status;
  const resubmit = previousStatus === 'RETURNED';

  /*
    Whoever owns this draft may submit it.

    `canEdit` above has already settled ownership — this is their draft, or they raised it
    for somebody. The state machine then asks a second, different question, "do you hold one
    of the owner roles", and a sales admin holds none of them: they are not a REQUESTER,
    because they have no row in the approval matrix of their own.

    So a sales admin could create a draft on a rep's behalf, fill it in completely, and be
    refused at the last step with "your roles do not allow you to submit this request" — which
    is exactly what happened on screen during the 25 Aug review, and reads as a broken account
    rather than as a rule. Ownership is passed through the same way recallRequest does it.
  */
  const owns = same(request.created_by, actor.email) || same(request.requester_email, actor.email);
  transition(previousStatus, 'SUBMITTED', { roles: owns ? [...roles, 'REQUESTER'] : roles });

  const nowIso = new Date(now).toISOString();

  if (!request.ref_no) {
    request.ref_no = issueRef(store, { region: request.region, type: request.request_type });
  }
  request.status = 'SUBMITTED';
  // First submission, always. Reports measure the whole journey — a request that went round
  // three times took as long as it took, and restarting the clock on each round would make
  // the slowest requests look like the fastest.
  request.submitted_at = resubmit ? request.submitted_at : nowIso;
  request.resubmitted_at = resubmit ? nowIso : null;
  request.totals = validation.totals;
  request.band = validation.chain.band;
  // Who to tell once approval completes, taken from the matrix row at submit. Pinned like
  // the chain: a customer-service reassignment next month must not change who was notified
  // about a request that has already been through.
  request.informed = validation.chain.informed || [];
  // Pin the master rows so the approval stays audit-proof against later master changes.
  request.snapshot = buildSnapshot(store, request);
  // What the invoice check found, pinned so the customer-service queue can show it on a row
  // without re-reading a PDF for every line it draws.
  request.invoice_findings = (validation.todo || [])
    .filter((item) => String(item.code || '').startsWith('INVOICE_'))
    .map((item) => ({
      code: item.code,
      message: item.message || null,
      fix: item.fix || null,
    }));

  /*
    What changed since the last round, computed now rather than described later.

    The note says what the requester meant to change; this says what actually moved. An
    approver being asked a second time needs both — the note to know where to look, the diff
    to know they have been told everything.
  */
  const template = store.getTemplate(request.region, request.request_type || 'NVF', request.template_version)
    || store.getPublishedTemplate(request.region, request.request_type || 'NVF');
  request.changes = diffContent(previousContent(request), contentOf(request), {
    headerLabels: headerLabelsFrom(template),
  });

  /*
    A fresh full chain every time, recomputed from the matrix and the new total.

    In August a resubmission resumed where it stopped, which was cheaper and wrong: an approver
    who signed a request for four units did not sign one for forty, and the point of a round
    is that everybody reads the version they are approving.
  */
  request.steps = materialiseSteps(validation.chain);
  request.round = (request.round || 0) + 1;
  request.routed_at = nowIso;
  // The send-back is over.
  request.returned_by = null;
  request.return_reason = null;
  request.returned_at = null;

  store.saveRequest(request);
  recordRequest(store, request, actor, resubmit ? 'RESUBMITTED' : 'SUBMITTED', {
    after: {
      ref_no: request.ref_no,
      total_inr: request.totals.inr,
      steps: request.steps.length,
      round: request.round,
      changes: request.changes.length,
    },
  });

  // Routing is a system move, immediately after submit — the request is never left sitting
  // in SUBMITTED with nobody holding it. Where it goes depends on whether the region has a
  // reviewer: to review if it does, to the approvers if it does not.
  const first = currentStep(request);
  const routedTo = first?.source === 'SALES_ADMIN' ? 'IN_REVIEW' : 'IN_APPROVAL';
  transition('SUBMITTED', routedTo, { system: true });
  request.status = routedTo;
  if (first) first.assigned_at = nowIso;
  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'ROUTED', {
    detail: first
      ? `${routedTo === 'IN_REVIEW' ? 'Sent for review to' : 'Routed to'} ${first.assignee_name}`
      : 'No approver',
    after: { round: saved.round },
  });

  if (first) {
    const live = store.getRequest(saved.id);
    await sendApprovalNeeded(store, providers, live, live.steps.find((s) => s.seq === first.seq));
  }
  await sendSubmittedConfirmation(store, providers, store.getRequest(saved.id), first?.assignee_name);

  return { request: store.getRequest(saved.id), routed_to: first?.assignee_name || null };
}

export async function recallRequest(store, providers, actor, roles, id, reason) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  const isOwner = same(request.created_by, actor.email) || same(request.requester_email, actor.email);
  if (!isOwner && !can(roles, 'admin.config')) {
    throw forbidden('Only the requester can withdraw this request.');
  }

  transition(request.status, 'RECALLED', { roles: isOwner ? [...roles, 'REQUESTER'] : roles });

  const pending = currentStep(request);
  request.status = 'RECALLED';
  request.recalled_at = new Date().toISOString();
  request.recall_reason = reason || null;
  for (const step of request.steps) {
    if (step.status === 'CURRENT' || step.status === 'PENDING') {
      step.status = 'SKIPPED';
      step.skipped_reason = 'Request withdrawn';
      clearTokens(step);
    }
  }

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'RECALLED', { detail: reason || null });

  if (pending) {
    await sendRecalledNotice(store, providers, saved, pending, actor.display_name);
  }
  return { request: saved };
}

/** Copy an existing request into a fresh draft — the usual response to a rejection. */
export function copyRequest(store, actor, roles, id) {
  const source = store.getRequest(id);
  assertView(source, actor, roles);
  if (!can(roles, 'request.create')) throw forbidden('Your roles do not allow raising requests.');

  const draft = createDraft(store, actor, roles, {
    region: source.region,
    purpose: source.purpose,
    requester_email: source.requester_email,
    entry_path: source.entry_path,
  });

  draft.header = { ...source.header };
  draft.provenance = { ...(source.provenance || {}) };
  draft.lines = (source.lines || []).map((line) => ({ ...line, id: ids.line() }));
  draft.copied_from = source.ref_no || source.id;
  // A copy is a new request, not the next round of an old one. It inherits the content and
  // none of the history: the note and the diff describe a journey this draft has not taken.
  draft.round = 0;
  draft.rounds = [];
  draft.change_note = null;
  draft.changes = [];

  const fxRate = store.getFxRate(draft.region, 'INR', 'USD');
  const totals = computeTotals(draft, fxRate, store);
  draft.lines = totals.lines;
  draft.totals = {
    inr: totals.inr, usd: totals.usd,
    fx_rate_used: totals.fx_rate_used, fx_date: totals.fx_date,
  };

  const saved = store.saveRequest(draft);
  recordRequest(store, saved, actor, 'COPIED', { detail: `Copied from ${source.ref_no || source.id}` });
  return { request: saved };
}

// --- approvals --------------------------------------------------------------

/**
 * Approve or reject one step.
 *
 * Reached from the app and from an email link. `viaToken` only changes how the actor
 * arrived; the identity check, the state machine and the audit record are the same.
 */
export async function decideStep(store, providers, actor, roles, id, seq, decision, comment, options = {}) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');

  const step = (request.steps || []).find((s) => s.seq === Number(seq));
  if (!step) throw notFound('That approval step does not exist.');

  if (step.status !== 'CURRENT') {
    throw conflict(
      step.status === 'APPROVED' || step.status === 'REJECTED'
        ? `This step was already ${step.status.toLowerCase()}.`
        : 'This step is not waiting for a decision.'
    );
  }

  /*
    Who may act here.

    Not just the named assignee. A step can be offered to several people at once — because
    the cell names a shared desk, or because the requester has more than one lane and each
    starts somewhere different — and every one of them is a legitimate approver. The assignee
    is simply the one the mail was addressed to.

    This is the point at which the path narrows: whoever acts decides which lanes are still
    live, and the steps after this one are recomputed from that.
  */
  const candidates = candidatesOf(step);
  const isAssignee = candidates.some((c) => same(c.email, actor.email));

  // Acting on somebody else's step is a different act, and is recorded as one. A trail that
  // reads "approved by X" when X was never asked is a trail nobody can rely on.
  const isOverride = !isAssignee && can(roles, 'request.override');
  if (isOverride && !String(comment || '').trim()) {
    throw badRequest(
      'Deciding a step that is not yours needs a reason. It is recorded as an override.'
    );
  }

  if (!isAssignee && !isOverride && !can(roles, 'admin.config')) {
    const others = candidates.filter((c) => !same(c.email, step.assignee_email));
    throw forbidden(
      others.length
        ? `This decision belongs to ${step.assignee_name} — or to `
          + `${others.map((c) => c.name).join(' or ')}, who are on the same step.`
        : `This decision belongs to ${step.assignee_name}.`,
      { assignee_name: step.assignee_name, assignee_email: step.assignee_email }
    );
  }

  // The person who actually acted becomes the step's owner, so the trail reads as what
  // happened rather than as who was asked first.
  if (isAssignee && !same(step.assignee_email, actor.email)) {
    step.assignee_email = actor.email;
    step.assignee_name = actor.display_name;
    step.alternates = candidates
      .filter((c) => !same(c.email, actor.email))
      .map((c) => ({ email: c.email, name: c.name }));
  }

  if (decision === 'reject' && !String(comment || '').trim()) {
    throw badRequest('A reason is needed to reject.');
  }

  const now = new Date().toISOString();
  step.comment = comment ? String(comment).trim() : null;
  step.acted_at = now;
  step.acted_by = actor.email;
  step.acted_by_name = actor.display_name;
  step.acted_via = options.viaToken ? 'email' : 'app';
  if (isOverride) {
    step.overridden = true;
    step.override_reason = step.comment;
  }
  // Retired, not forgotten: a colleague who was offered the same step opens their link and is
  // told who did it and when. See retireTokens.
  retireTokens(step, now);

  if (decision === 'reject') {
    transition(request.status, 'REJECTED', { roles: isAssignee ? [...roles, 'APPROVER'] : roles });
    step.status = 'REJECTED';
    for (const other of request.steps) {
      if (other.status === 'PENDING') {
        other.status = 'SKIPPED';
        other.skipped_reason = 'Rejected earlier in the chain';
        clearTokens(other);
      }
    }
    request.status = 'REJECTED';
    request.reject_reason = step.comment;
    request.rejected_at = now;

    const saved = store.saveRequest(request);
    recordRequest(store, saved, actor, 'REJECTED', {
      detail: `${step.title}: ${step.comment}`,
      after: { seq: step.seq },
    });
    await sendRejectedNotice(store, providers, saved, {
      rejectedBy: actor.display_name,
      reason: step.comment,
    });
    return { request: saved, step, outcome: 'REJECTED' };
  }

  step.status = 'APPROVED';

  /*
    Nothing is recomputed here, deliberately.

    The path was pinned at submit and stays pinned. An approver who has read a chain should
    find the same chain when they come back to it, and a request should not quietly change
    who it is waiting on because somebody edited a spreadsheet in the meantime.

    When the matrix does change under a live request, that is surfaced at publish — Admin
    reports which in-flight requests are affected — and a Super Approver moves them by hand.
    A person decides, and the decision is recorded.
  */
  const next = nextStepAfter(request, step.seq);

  if (next) {
    next.status = 'CURRENT';
    next.assigned_at = now;
    // The review is over once the sales admin passes it on: from here the request is with
    // the approvers, and the status has to say so.
    if (request.status === 'IN_REVIEW') {
      transition('IN_REVIEW', 'IN_APPROVAL', { system: true });
      request.status = 'IN_APPROVAL';
    }
    const saved = store.saveRequest(request);
    recordRequest(store, saved, actor, step.source === 'SALES_ADMIN' ? 'REVIEW_PASSED' : 'APPROVED', {
      detail: `${step.title} approved — routed to ${next.assignee_name}`,
      after: { seq: step.seq },
    });
    const live = store.getRequest(saved.id);
    await sendApprovalNeeded(store, providers, live, live.steps.find((s) => s.seq === next.seq));
    return { request: store.getRequest(saved.id), step, outcome: 'ROUTED', next };
  }

  transition(request.status, 'APPROVED', { system: true });
  request.status = 'APPROVED';
  request.approved_at = now;
  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'APPROVED', {
    detail: `${step.title} approved — chain complete`,
    after: { seq: step.seq },
  });

  await sendApprovedNotice(store, providers, saved);
  await sendHandoffToCs(store, providers, saved);

  return { request: saved, step, outcome: 'APPROVED' };
}

/**
 * Everybody a step is offered to, not only the name on the mail.
 *
 * A step can name a shared desk, or a requester with more than one lane can start in more
 * than one place, and every one of those people is a legitimate holder. Extracted so the
 * decision path and the send-back path ask the same question — they disagreed, and the
 * result was that an alternate could approve a step but not send it back.
 */
export function candidatesOf(step) {
  if (!step) return [];
  return step.candidates?.length
    ? step.candidates
    : [{ email: step.assignee_email, name: step.assignee_name }, ...(step.alternates || [])];
}

/** May this person send this request back right now? Used by the UI and by the route. */
export function canReturn(request, actor, roles) {
  if (!request) return false;
  if (request.status === 'APPROVED') return can(roles, 'request.cs');
  const step = currentStep(request);
  if (!step) return false;
  if (candidatesOf(step).some((c) => same(c.email, actor.email))) return true;
  return can(roles, 'admin.config') || can(roles, 'request.override');
}

/**
 * Send the request back to the requester for edits.
 *
 * The one act three different people perform, which is why it is one function. The reviewer
 * sends back what is wrong on the form; an approver sends back what they will not approve as
 * it stands; customer service sends back what they cannot punch. In August only the first of
 * those existed, and the other two were a rejection or a phone call.
 *
 * What happens is the same in all three cases and it is not small: the round closes, the
 * request goes back to the requester with its number, and when they resubmit it walks the
 * *whole* chain again — including whoever sent it back. That is the business's decision, not
 * a shortcut we could take; a request that changed after four people read it is a request
 * those four people have not read.
 *
 * The role is derived rather than passed: it comes from the step the actor holds, or from
 * the status when there is no step. A caller that could name its own role could name the
 * wrong one, and the role is what the requester is told.
 */
export async function returnToRequester(store, providers, actor, roles, id, reason) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');

  const text = String(reason || '').trim();
  const fromCs = request.status === 'APPROVED';
  const step = fromCs ? null : currentStep(request);

  if (fromCs) {
    if (!can(roles, 'request.cs')) {
      throw forbidden('Only customer service can send an approved request back.');
    }
    if (text.length < 10) {
      throw badRequest(
        'Say why this cannot be processed, in enough detail for the requester to fix it. '
        + 'They cannot see your SAP screen.'
      );
    }
  } else {
    if (!step) throw conflict('This request is not waiting with anyone.');
    const isCandidate = candidatesOf(step).some((c) => same(c.email, actor.email));
    if (!isCandidate && !can(roles, 'admin.config') && !can(roles, 'request.override')) {
      throw forbidden(`This decision belongs to ${step.assignee_name}.`);
    }
    if (!text) {
      throw badRequest('Say what needs changing, so the requester knows what to fix.');
    }
  }

  const role = fromCs ? 'CS' : (step.source === 'SALES_ADMIN' ? 'REVIEWER' : 'APPROVER');
  // The state machine asks a second, different question: does this person hold a role that
  // may make this move. Somebody the chain named is granted it, the same way submit does.
  const granted = fromCs ? roles
    : (candidatesOf(step).some((c) => same(c.email, actor.email))
      ? [...roles, role === 'REVIEWER' ? 'SALES_ADMIN' : 'APPROVER']
      : roles);
  transition(request.status, 'RETURNED', { roles: granted });

  const now = new Date().toISOString();
  const approvedAt = request.approved_at || null;

  if (step) {
    // Whoever actually acted owns the step, so the trail reads as what happened rather than
    // as who was asked first. Same rule as decideStep.
    if (candidatesOf(step).some((c) => same(c.email, actor.email))
        && !same(step.assignee_email, actor.email)) {
      step.alternates = candidatesOf(step)
        .filter((c) => !same(c.email, actor.email))
        .map((c) => ({ email: c.email, name: c.name }));
      step.assignee_email = actor.email;
      step.assignee_name = actor.display_name;
    }
    step.status = 'RETURNED';
    step.comment = text;
    step.acted_at = now;
    step.acted_by = actor.email;
    step.acted_by_name = actor.display_name;
    retireTokens(step, now);
  }

  const returnedBy = { email: actor.email, name: actor.display_name, role };
  // A send-back from customer service is the other answer their mail offered. The links go.
  if (fromCs) retireCsTokens(request, now);
  // Archived now rather than at resubmit: the diff has to compare against what these people
  // read, and by resubmit time the requester has already changed it.
  archiveRound(request, { now, returnedBy, reason: text, approvedAt });

  request.status = 'RETURNED';
  request.returned_at = now;
  request.returned_by = returnedBy;
  request.return_reason = text;
  request.return_count = (request.return_count || 0) + 1;
  // It is no longer approved. Leaving the timestamp would make it approved and returned at
  // once, and the reports read this field.
  request.approved_at = null;
  // The note belongs to the round about to start, and nobody has written it yet.
  request.change_note = null;
  request.changes = [];

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'RETURNED', {
    detail: step ? `${step.title}: ${text}` : `Customer service: ${text}`,
    after: { seq: step?.seq ?? null, role, return_count: saved.return_count },
  });

  await sendReturnedNotice(store, providers, saved, {
    returnedBy: actor.display_name,
    returnedByRole: role,
    reason: text,
  });

  return { request: saved, step, outcome: 'RETURNED' };
}

/** Put a decided step back in play. Admin-only, always audited. */
export async function reopenStep(store, providers, actor, roles, id, seq) {
  if (!can(roles, 'admin.config')) throw forbidden('Only an admin can reopen a step.');

  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  const step = (request.steps || []).find((s) => s.seq === Number(seq));
  if (!step) throw notFound('That approval step does not exist.');
  if (!['APPROVED', 'REJECTED', 'RETURNED', 'SKIPPED'].includes(step.status)) {
    throw conflict('That step has not been decided yet.');
  }
  if (request.status === 'CS_ACCEPTED') {
    throw conflict('Customer service has already accepted this request for processing.');
  }

  const before = { status: step.status, request_status: request.status };
  for (const other of request.steps) {
    if (other.seq >= step.seq) {
      other.status = other.seq === step.seq ? 'CURRENT' : 'PENDING';
      other.comment = null;
      other.acted_at = null;
      other.acted_by = null;
      clearTokens(other);
    }
  }
  step.assigned_at = new Date().toISOString();
  request.status = 'IN_APPROVAL';
  request.reject_reason = null;
  request.approved_at = null;

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'STEP_REOPENED', {
    before, after: { seq: step.seq }, detail: `Step ${step.seq} (${step.title}) reopened`,
  });

  const live = store.getRequest(saved.id);
  await sendApprovalNeeded(store, providers, live, live.steps.find((s) => s.seq === step.seq));
  return { request: store.getRequest(saved.id), step };
}

// --- after the chain --------------------------------------------------------

/**
 * A finished request is a record, not a workflow.
 *
 * Reassigning a step on something already approved would rewrite what happened, and the
 * whole value of the trail is that it says what happened. Rejected and recalled count as
 * finished for the same reason. The set itself lives in shared/status-map.js.
 */
export function isFinished(request) {
  return STATUS_GROUPS.FINISHED.includes(request.status);
}

/**
 * Point a step at somebody else.
 *
 * The escape hatch for a request that has outlived its own approval path. The path is pinned
 * at submit — which is what makes it trustworthy — so when the person holding a request
 * leaves, or the matrix turns out to have named the wrong desk, no amount of editing the
 * spreadsheet will move it. A person moves it, and says why.
 *
 * Three things happen together, and all three matter:
 *
 *   - the step changes hands
 *   - the old holder's mail links stop working, so the request cannot be approved twice or
 *     by somebody who is no longer meant to
 *   - the new holder is told, with a working link
 *
 * Only the step that is waiting. Steps already decided are history; steps not yet reached
 * will be pointed at whoever the request already says, and reassigning them in advance would
 * be guessing at a problem that has not happened.
 */
export async function reassignStep(store, providers, actor, roles, id, { to, reason }) {
  if (!can(roles, 'request.reassign')) {
    throw forbidden('Reassigning an approval step needs the super approver role.');
  }
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  if (isFinished(request)) {
    throw conflict(
      `This request is ${request.status.toLowerCase().replace(/_/g, ' ')} and is kept as a `
      + 'record. Its approvals cannot be moved.'
    );
  }

  const step = currentStep(request);
  if (!step) throw conflict('This request is not waiting on anybody.');

  const next = store.findUser(to);
  if (!next) throw badRequest(`${to} has no account in the platform.`);
  if (typeof store.canApprove === 'function' && !store.canApprove(next.email)) {
    throw badRequest(`${next.display_name} has no role that can approve a request.`);
  }
  if (same(next.email, step.assignee_email)) {
    throw badRequest(`This step is already with ${next.display_name}.`);
  }
  if (!String(reason || '').trim()) {
    throw badRequest('Say why this is being moved. It is recorded against the request.');
  }

  const from = { email: step.assignee_email, name: step.assignee_name };

  // Every live link for this step dies here. Without that, the person who was holding it
  // could still approve from an email they already have — which is exactly the case this
  // whole mechanism exists to close.
  clearTokens(step);

  step.assignee_email = next.email;
  step.assignee_name = next.display_name;
  step.alternates = [];
  step.candidates = [{ email: next.email, name: next.display_name }];
  step.branching = false;
  step.assigned_at = new Date().toISOString();
  step.reassigned = {
    from,
    by: actor.email,
    by_name: actor.display_name,
    at: step.assigned_at,
    reason: String(reason).trim(),
  };

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'STEP_REASSIGNED', {
    detail: `${step.title}: ${from.name} → ${next.display_name} — ${String(reason).trim()}`,
    before: { assignee_email: from.email },
    after: { assignee_email: next.email, seq: step.seq },
  });

  const live = store.getRequest(saved.id);
  await sendApprovalNeeded(store, providers, live, live.steps.find((x) => x.seq === step.seq));
  return { request: store.getRequest(saved.id), step, from, to: next };
}

/**
 * Declare a request approved without walking the rest of its path.
 *
 * The last resort, and deliberately uncomfortable. It is a way to approve something without
 * the approvals, which is why it is a named power held by few people, needs a reason, and is
 * recorded as its own action rather than as an approval — nobody reading the trail should be
 * able to mistake it for one.
 *
 * It exists because a matrix can break badly enough that no valid approver is left, and a
 * customer waiting on a sample does not care whose spreadsheet is wrong.
 */
export async function forceComplete(store, providers, actor, roles, id, { reason }) {
  if (!can(roles, 'request.forceComplete')) {
    throw forbidden('Completing a request without its approvals needs the super approver role.');
  }
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  if (isFinished(request)) {
    throw conflict(`This request is already ${request.status.toLowerCase().replace(/_/g, ' ')}.`);
  }
  if (!String(reason || '').trim()) {
    throw badRequest('Say why this is being completed without its remaining approvals.');
  }

  const skipped = [];
  for (const step of request.steps || []) {
    if (step.status === 'CURRENT' || step.status === 'PENDING') {
      step.status = 'SKIPPED';
      step.skipped_reason = `Completed by ${actor.display_name} without this approval`;
      clearTokens(step);
      skipped.push(step.assignee_name);
    }
  }

  transition(request.status, 'APPROVED', { system: true });
  request.status = 'APPROVED';
  request.approved_at = new Date().toISOString();
  request.force_completed = {
    by: actor.email,
    by_name: actor.display_name,
    at: request.approved_at,
    reason: String(reason).trim(),
    skipped,
  };

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'FORCE_COMPLETED', {
    detail: `Completed without ${skipped.length} remaining approval(s) — ${String(reason).trim()}`,
    after: { skipped },
  });

  await sendHandoffToCs(store, providers, store.getRequest(saved.id));
  return { request: store.getRequest(saved.id), skipped };
}

/**
 * Customer service has read a fully approved request and is punching it in SAP.
 *
 * The end of the request's life in this app, and the whole of what customer service can do
 * with it besides sending it back. Nikita Butala set both bounds on 3 Sep: his team never
 * edits a request, because everybody signed what they read; and they never approve one here,
 * because they approve it in SAP and doing it twice is duplicate work.
 *
 * So there is no SAP order number to type, no supplied date, no closing step. The app does
 * not read SAP back and would only be recording a number nobody here can verify. What it
 * records is the one thing it does know: a named person in customer service looked at this
 * and said it was fine to process.
 *
 * Everybody involved is told once, together — the requester, whoever raised it, the people
 * who approved it, and the customer-service desks the matrix named. It is the last mail this
 * request generates, and it says so.
 */
export async function csAccept(store, providers, actor, roles, id) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  if (!can(roles, 'request.cs')) {
    throw forbidden('Only customer service can accept a request for processing.');
  }
  transition(request.status, 'CS_ACCEPTED', { roles });

  const now = new Date().toISOString();
  // The two people the request belongs to, and nobody else — Nikita and Gogan, 8 Sep.
  const notified = owners(store, request);

  request.status = 'CS_ACCEPTED';
  request.accepted_at = now;
  request.accepted_by = actor.email;
  request.accepted_by_name = actor.display_name;
  // Every link in every customer-service inbox dies here. One answer has been given.
  retireCsTokens(request, now);

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'CS_ACCEPTED', {
    detail: notified.length === 1
      ? `Accepted for processing — ${notified[0].name} told`
      : `Accepted for processing — ${notified.length} people told`,
    after: { notified: notified.map((p) => p.email) },
  });

  await sendAcceptedByCs(store, providers, saved, { acceptedBy: actor.display_name, notified });

  return { request: store.getRequest(saved.id), notified };
}

// --- attachments ------------------------------------------------------------

export function addAttachment(store, actor, roles, id, { filename, content_type, content_base64 }) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');

  /*
    Who may attach, and when.

    Normally a draft only. The exception is customer service on an approved request, and it is
    for one document: the invoice. The requester attaches whatever copy they have — often one a
    customer forwarded them — and CS have the authoritative one out of SAP. Making them return
    the whole request to swap a file would be the "huge task again from start to end" Jorja was
    trying to avoid.

    It is deliberately not a general write, and it is the only one customer service has. An
    approved request, a PDF, and audited as its own act — because a document added after the
    approvals is the first thing anybody auditing this will want to see.
  */
  const csAttaching = request.status === 'APPROVED'
    && can(roles, 'request.cs')
    && /pdf/i.test(content_type || '');

  if (!csAttaching && !canEdit(request, actor, roles)) {
    throw conflict(
      request.status === 'APPROVED'
        ? 'Only customer service can attach the invoice to an approved request.'
        : 'Attachments can only be added to a draft.'
    );
  }

  if (!filename || !content_base64) throw badRequest('A filename and file content are needed.');
  if ((request.attachments || []).length >= MAX_ATTACHMENTS_PER_REQUEST) {
    throw badRequest(`Up to ${MAX_ATTACHMENTS_PER_REQUEST} attachments per request.`);
  }
  const size = Buffer.byteLength(content_base64, 'base64');
  if (size > MAX_ATTACHMENT_BYTES) {
    throw badRequest(`${filename} is larger than the ${Math.round(MAX_ATTACHMENT_BYTES / 1048576)} MB limit.`);
  }

  const attachment = {
    id: ids.attachment(),
    filename: String(filename).slice(0, 160),
    content_type: content_type || 'application/octet-stream',
    size,
    /*
      The bytes are stored beside the request, not in it.

      `storage_ref` is the attachment's own id, which is what both repos key the bytes on.
      It reads as redundant and is not: it is the difference between metadata that happens to
      have no file and metadata whose file is somewhere else, and a download that finds
      nothing can say which.
    */
    added_at: new Date().toISOString(),
    added_by: actor.email,
  };
  attachment.storage_ref = attachment.id;
  request.attachments = [...(request.attachments || []), attachment];
  store.putAttachmentBytes(attachment.id, content_base64);

  const wasInvoice = request.invoice?.invoice_number || null;
  readInvoiceInto(request, attachment, content_base64);
  const replacedInvoice = csAttaching && request.invoice?.attachment_id === attachment.id;

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, replacedInvoice ? 'CS_INVOICE_REPLACED' : 'ATTACHMENT_ADDED', {
    detail: replacedInvoice
      ? `Invoice replaced after approval: ${wasInvoice || '(none)'} → ${saved.invoice?.invoice_number || attachment.filename}`
      : attachment.filename,
  });
  // The metadata and what was read off the file, not the whole request.
  return { attachment, invoice: saved.invoice || null };
}

/**
 * If this attachment is an invoice, read it now and keep the result on the request.
 *
 * Read once at upload rather than on every validation pass: the file does not change, parsing
 * it is not free, and validation runs on every keystroke. The bytes stay on the attachment;
 * what is stored here is the handful of fields the checks compare against.
 *
 * A PDF that turns out not to be an invoice is not an error — people attach quotations and
 * customer emails too, and always have. It simply is not the invoice.
 *
 * The bytes are passed in rather than read back out of the store. This runs at upload, when
 * they are already in hand, and fetching what the caller is holding would be the one place
 * the store is asked for a 50 MB file it has just been given.
 */
function readInvoiceInto(request, attachment, contentBase64) {
  if (!/pdf/i.test(attachment.content_type) && !/\.pdf$/i.test(attachment.filename)) return;

  let parsed;
  try {
    parsed = readInvoice(Buffer.from(contentBase64, 'base64'));
  } catch {
    return;
  }

  // An unreadable PDF still counts when it is the only one attached to a purpose that asks for
  // an invoice — "this is a scan and was not checked" is a finding, not a non-event. But it
  // must not displace an invoice that *was* read.
  if (!parsed.readable && request.invoice?.readable) return;
  if (!parsed.readable && !/invoice/i.test(attachment.filename)) return;

  request.invoice = {
    attachment_id: attachment.id,
    filename: attachment.filename,
    read_at: new Date().toISOString(),
    readable: parsed.readable,
    reason: parsed.reason,
    invoice_number: parsed.invoice_number,
    invoice_date: parsed.invoice_date,
    bill_to: parsed.bill_to,
    ship_to: parsed.ship_to,
    currency: parsed.currency,
    items: (parsed.items || []).map((item) => ({
      material: item.material,
      description: item.description,
      qty: item.qty,
      batch: item.batch,
      unit_price: item.unit_price,
      line_total: item.line_total,
      currency: item.currency,
    })),
  };
}

export function removeAttachment(store, actor, roles, id, attachmentId) {
  const request = store.getRequest(id);
  if (!request) throw notFound('That request does not exist.');
  if (!canEdit(request, actor, roles)) throw conflict('Attachments can only be removed from a draft.');

  const attachment = (request.attachments || []).find((a) => a.id === attachmentId);
  if (!attachment) throw notFound('That attachment does not exist.');

  request.attachments = request.attachments.filter((a) => a.id !== attachmentId);
  // The parsed invoice belongs to the file it came from; removing one removes the other, or
  // the checks go on comparing against a document nobody can open any more.
  if (request.invoice?.attachment_id === attachmentId) request.invoice = null;

  const saved = store.saveRequest(request);
  recordRequest(store, saved, actor, 'ATTACHMENT_REMOVED', { detail: attachment.filename });
  return { request: saved };
}

// --- reads ------------------------------------------------------------------

export function getRequestDetail(store, actor, roles, id) {
  const request = store.getRequest(id);
  assertView(request, actor, roles);

  const model = buildReviewModel(store, request);
  const timeline = buildTimeline(store, request);
  const step = currentStep(request);

  // The record is the platform admin's. See can_see_trail below.
  const seesTrail = can(roles, 'admin.platform');

  return {
    request: stripAttachmentBytes(request),
    model,
    timeline: seesTrail ? timeline : { ...timeline, events: [] },
    audit: seesTrail ? store.listAudit({ entityId: request.id }) : [],
    mails: seesTrail
      ? store.listMail({ requestId: request.id }).map(({ html, text, ...rest }) => rest)
      : [],
    current_step: step,
    can_edit: canEdit(request, actor, roles),
    can_return: canReturn(request, actor, roles),
    can_recall: STATUS_GROUPS.RECALLABLE.includes(request.status)
      && (same(request.created_by, actor.email) || same(request.requester_email, actor.email)),
    // Anyone the step is offered to, not only the name the mail happened to be addressed to.
    // The decision path already worked this way; the flag the UI reads did not, so an
    // alternate saw a read-only page and a working email link for the same request.
    can_decide: Boolean(step && candidatesOf(step).some((c) => same(c.email, actor.email))),
    /*
      Who sees the machinery.

      The timeline, the notifications and the audit table are the record, and the record is
      for the person who has to answer for the app — not for a requester wondering where their
      samples are or an approver deciding. Everyone else gets the chain, which says the same
      thing in the words they use.
    */
    can_see_trail: seesTrail,
    can_cs: can(roles, 'request.cs'),
    /*
      What customer service may do, and who finds out.

      `will_notify` is here so the confirmation dialog can name the people by name instead of
      counting them or guessing. The dialog and the mail read from one list, which is the
      only way naming the people who find out can be a promise rather than a hope.
    */
    cs: request.status === 'APPROVED' && can(roles, 'request.cs')
      ? { can_accept: true, can_return: true, will_notify: owners(store, request) }
      : null,
  };
}

/**
 * Belt and braces: a request document has carried attachment metadata only since 8 Sep.
 *
 * Kept because a snapshot imported from before that date arrives with the bytes inline, and
 * an old request restored from one would otherwise put a 5 MB file into every list payload
 * that mentions it.
 */
function stripAttachmentBytes(request) {
  return {
    ...request,
    attachments: (request.attachments || []).map(({ content_base64, ...rest }) => rest),
  };
}

export function listForScope(store, actor, roles, { scope = 'mine', ...filter }) {
  const base = { region: filter.region || DEFAULT_REGION, ...filter };
  delete base.scope;

  if (scope === 'inbox') {
    return store.listRequests({
      ...base,
      assignee: actor.email,
      status: filter.status || STATUS_GROUPS.AWAITING,
    });
  }
  if (scope === 'decided') {
    // No capability gate: everyone can see their own decisions, and nobody else's.
    return store.listRequests({ ...base, decidedBy: actor.email, status: filter.status });
  }
  if (scope === 'cs') {
    if (!can(roles, 'request.cs')) throw forbidden('The customer service queue is not open to you.');
    /*
      "Mine" means the matrix named my desk on this request, not that I claimed it.

      India's customer service is split by zone and by division, and every person in the team
      could see all of it. Gogan, 3 Sep: a queue where four fifths of the rows belong to
      somebody else is a queue nobody reads. So the default is the rows pinned to you at
      submit, with the whole queue one click away — nothing is hidden, it is just not first.
    */
    const mine = filter.mine === true || filter.mine === '1' || filter.mine === 'true';
    delete base.mine;
    delete base.view;
    // The history tab: what this desk has accepted or sent back, at any point. Status is
    // deliberately unconstrained there — a request customer service returned is RETURNED
    // or in a later round, and it is still theirs to look up.
    if (filter.view === 'handled') {
      return store.listRequests({ ...base, csHandled: true, status: filter.status });
    }
    return store.listRequests({
      ...base,
      status: filter.status || STATUS_GROUPS.CS_QUEUE,
      informedEmail: mine ? actor.email : undefined,
    });
  }
  if (scope === 'all') {
    if (!can(roles, 'request.viewAll')) throw forbidden('You cannot view every request.');
    return store.listRequests(base);
  }
  return store.listRequests({ ...base, createdBy: actor.email });
}

/** Waiting-time context so lists can render "Waiting on {name} · {n}d" from the status map. */
export function decorateForList(store, rows) {
  return rows.map((request) => {
    const step = (request.steps || []).find((s) => s.status === 'CURRENT');
    const since = step?.assigned_at || request.submitted_at;
    return {
      id: request.id,
      ref_no: request.ref_no,
      region: request.region,
      purpose: request.purpose,
      status: request.status,
      requester_name: request.requester_name,
      requester_email: request.requester_email,
      created_by: request.created_by,
      created_by_name: request.created_by_name,
      totals: request.totals,
      line_count: (request.lines || []).length,
      created_at: request.created_at,
      updated_at: request.updated_at,
      submitted_at: request.submitted_at,
      waiting_on_name: step?.assignee_name || null,
      waiting_on_email: step?.assignee_email || null,
      waiting_since: since || null,
      waiting_days: since ? Math.floor((Date.now() - new Date(since).getTime()) / 86400000) : null,
      reject_reason: request.reject_reason || null,
      return_reason: request.return_reason || null,
      return_count: request.return_count || 0,
      returned_by_name: request.returned_by?.name || null,
      returned_by_role: request.returned_by?.role || null,
      review_depth: step?.review_depth || null,
      entry_path: request.entry_path,
      round: request.round || 0,
      approved_at: request.approved_at || null,
      accepted_at: request.accepted_at || null,
      accepted_by_name: request.accepted_by_name || null,
      cs_rep: csContact(request),
      // Pinned at submit so the queue can show the invoice chips without re-reading a PDF
      // for every row it draws.
      invoice_findings: request.invoice_findings || [],
      has_invoice: Boolean(request.invoice),
      step_count: (request.steps || []).filter((s) => s.status !== 'SKIPPED').length,
      steps_done: (request.steps || []).filter((s) => s.status === 'APPROVED').length,
    };
  });
}
