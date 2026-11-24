/**
 * Mailer — turns a request event into a rendered, addressed, sent message.
 *
 * Templates render, the provider delivers, and this module decides who gets what. Keeping
 * the recipient logic here (rather than in the request service) means the rules about who
 * hears about an approval live in one readable place.
 *
 * Sending never throws into the caller. A queued mail that fails must not roll back an
 * approval that already happened — the decision is the durable thing, the notification is
 * best-effort and is recorded either way.
 */

import approvalNeeded from './templates/approval-needed.js';
import submitted from './templates/submitted.js';
import rejected from './templates/rejected.js';
import approved from './templates/approved.js';
import handoff from './templates/handoff.js';
import csAccepted from './templates/cs-accepted.js';
import recalled from './templates/recalled.js';
import returned from './templates/returned.js';
import reminder from './templates/reminder.js';

import { buildReviewModel } from '../core/review.js';
import { attachToken, attachCsToken, retireCsTokens } from '../core/tokens.js';
import { owners, mailableInformed, involvedPeople } from '../core/participants.js';
import { csMailbox } from '../providers/mail-provider.js';
import { recordRequest } from '../core/audit.js';
import { MAX_MAIL_ATTACHMENT_BYTES } from '../core/env.js';

export const TEMPLATES = {
  'approval-needed': approvalNeeded,
  submitted,
  rejected,
  approved,
  handoff,
  'cs-accepted': csAccepted,
  recalled,
  returned,
  reminder,
};

function regionName(store, code) {
  return store.getRegion(code)?.name || code;
}

function recipientFor(store, email, fallbackName) {
  const user = store.findUser(email);
  return { email, name: user?.display_name || fallbackName || email };
}

/**
 * Files the requester attached — as many as one message can carry.
 *
 * Approvers asked for these in the mail rather than behind a link: the common case is
 * approving a quotation or a customer's written request from a phone, and a link means
 * signing in first. Gogan put it plainly on 8 Sep — "then only they will be able to review
 * it" — and for a photograph or a quotation that still holds.
 *
 * What changed the same day is the ceiling. Hritik needs to enclose tender copies that run
 * to 20 or 30 MB, and no mail system will carry those: Graph's inline attachment collection
 * stops at 3 MB per message. So the message takes what fits, in the order they were attached,
 * and the ones left behind are named in the body with a link to the request. An approver who
 * cannot see the file is told there is one, which is the difference between a link and a
 * silence.
 */
async function mailAttachments(store, request) {
  const attached = [];
  const omitted = [];
  let budget = MAX_MAIL_ATTACHMENT_BYTES;

  for (const meta of request?.attachments || []) {
    if ((meta.size || 0) > budget) { omitted.push(meta); continue; }
    const bytes = await store.readAttachmentBytes(meta.storage_ref || meta.id);
    // Metadata whose file has gone — an old snapshot, or a failed write. Named, not silent.
    if (!bytes) { omitted.push(meta); continue; }
    budget -= meta.size || 0;
    attached.push({
      filename: meta.filename,
      content_type: meta.content_type,
      size: meta.size,
      content_base64: bytes,
    });
  }

  return { attached, omitted };
}

/**
 * Render + deliver, swallowing delivery failures into the mail record.
 *
 * `cc` exists for the mails addressed to more than one person. Sending those as one message
 * rather than a copy each is what Nikita and Euan asked for on 8 Sep: separate copies are
 * why the demo looked as though Mahi and Leigh were being mailed individually, and why ten
 * minutes of the call went on establishing that they were not.
 */
async function deliver(store, providers, { template, to, toName, cc, request, ctx, attachments }) {
  const spec = TEMPLATES[template];
  if (!spec) throw new Error(`Unknown mail template "${template}".`);

  const rendered = spec.render.call(spec, ctx);
  const subject = spec.subject.call(spec, ctx);

  try {
    return await providers.mail.send({
      to,
      to_name: toName,
      cc: cc?.length ? cc.join(', ') : null,
      subject,
      html: rendered.html,
      text: rendered.text,
      template,
      request_id: request?.id || null,
      region: request?.region || null,
      data: { ref_no: request?.ref_no || null },
      action_url: rendered.action_url || null,
      attachments: attachments || [],
    });
  } catch (err) {
    console.error(`[mail] ${template} → ${to} failed:`, err.message);
    return { status: 'FAILED', error: err.message };
  }
}

/**
 * Ask the current approver to decide. Issues a fresh single-use token bound to the
 * request's current content, so an edit after this point invalidates the link.
 */
export async function sendApprovalNeeded(store, providers, request, step, { save = true } = {}) {
  /*
    Everyone who can act on this step is told, not only the assignee.

    A step can be offered to several people — a shared desk, or a requester with more than
    one path through the approval sheet — and the assignee is just the one the chain named
    first. Mailing only them would leave the others waiting for a request they are perfectly
    able to take, and would quietly make the alternative paths unusable.

    Each recipient gets their own token, because a token is single-use: one shared link would
    mean the second person to open it finds a dead page rather than a request.
  */
  const candidates = step.candidates?.length
    ? step.candidates
    : [{ email: step.assignee_email, name: step.assignee_name },
      ...(step.alternates || [])];

  const recipients = candidates
    .map((c) => recipientFor(store, c.email, c.name))
    .filter((r, index, all) => r.email
      && all.findIndex((o) => String(o.email).toLowerCase() === String(r.email).toLowerCase()) === index);

  const tokens = recipients.map(() => attachToken(request, step));
  if (save) store.saveRequest(request);

  const model = buildReviewModel(store, request);
  const { attached, omitted } = await mailAttachments(store, request);

  const results = [];
  for (const [index, recipient] of recipients.entries()) {
    results.push(await deliver(store, providers, {
      template: 'approval-needed',
      to: recipient.email,
      toName: recipient.name,
      request,
      attachments: attached,
      ctx: {
        model,
        recipient,
        token: tokens[index],
        step,
        attachments: attached,
        omitted,
        // So the mail can say "you or Hritik Bowman can take this" rather than implying
        // it is theirs alone.
        alsoAsked: recipients.filter((r) => r !== recipient).map((r) => r.name),
        region: regionName(store, request.region),
      },
    }));
  }

  recordRequest(store, request, { email: 'system', display_name: 'System' }, 'MAIL_QUEUED', {
    detail: `Approval request sent to ${recipients.map((r) => r.name).join(', ')}`,
  });
  return results[0];
}

export async function sendSubmittedConfirmation(store, providers, request, nextApproverName) {
  const model = buildReviewModel(store, request);
  // The rep it is for and the admin who typed it. See `owners` in core/participants.js.
  const [first, ...rest] = owners(store, request);
  return deliver(store, providers, {
    template: 'submitted',
    to: first.email,
    toName: first.name,
    cc: rest.map((p) => p.email),
    request,
    ctx: {
      model,
      recipient: first,
      nextApprover: nextApproverName,
      region: regionName(store, request.region),
    },
  });
}

export async function sendRejectedNotice(store, providers, request, { rejectedBy, reason }) {
  const model = buildReviewModel(store, request);
  const results = [];
  for (const recipient of outcomeRecipients(store, request, model)) {
    results.push(await deliver(store, providers, {
      template: 'rejected',
      to: recipient.email,
      toName: recipient.name,
      request,
      ctx: { model, recipient, rejectedBy, reason, region: regionName(store, request.region) },
    }));
  }
  return results[0];
}

/**
 * Accepted by customer service — the closing note, and it goes to two people.
 *
 * It used to go to everyone who had touched the request: the requester, whoever typed it in,
 * every approver, and the whole customer-service column. Nikita asked for that to stop —
 * "Ilango, texting, Feargal, Kirsten, I think they don't require such type of
 * notification" — and Gogan agreed: "it should only go to the initial requester and the
 * reviewer... for them also it will be a lot of emails coming into their kitty, which is
 * unwanted". The approvers have finished with the request; the two people who own it have
 * to know it is being punched, because everything after this happens in SAP.
 *
 * One message, no per-person greeting, and no attachments. Gogan, asked directly whether the
 * files should ride along on this one: "it will unnecessarily carry a lot of junk data".
 *
 * The list is still handed in rather than recomputed, because the same list was shown to the
 * person who clicked Accept and the dialog's whole purpose is to say who finds out.
 */
export async function sendAcceptedByCs(store, providers, request, { acceptedBy, notified }) {
  const model = buildReviewModel(store, request);
  const told = (notified || []).filter((p) => p.email);
  if (!told.length) return [];

  const [first, ...rest] = told;
  const result = await deliver(store, providers, {
    template: 'cs-accepted',
    to: first.email,
    toName: first.name,
    cc: rest.map((p) => p.email),
    request,
    ctx: {
      model,
      recipient: first,
      acceptedBy,
      acceptedAt: request.accepted_at,
      region: regionName(store, request.region),
    },
  });

  /*
    The trail records who was told and who was not.

    Taking the approvers off this mail was Nikita's ask and it is the right call for their
    inboxes, but "who found out that this order is being processed" is exactly the sort of
    question an audit gets asked six months later. So the row names the two who were mailed
    and counts the rest, who are all recoverable from the steps above it.
  */
  const cast = involvedPeople(store, request);
  const unmailed = cast.length - told.length;
  recordRequest(store, request, { email: 'system', display_name: 'System' }, 'MAIL_QUEUED', {
    detail: `Accepted by customer service — told ${told.map((p) => p.name).join(', ')}`
      + (unmailed > 0 ? `; ${unmailed} others were party to it and not mailed` : ''),
  });
  return [result];
}

export async function sendApprovedNotice(store, providers, request) {
  const model = buildReviewModel(store, request);
  const [first, ...rest] = owners(store, request);
  return deliver(store, providers, {
    template: 'approved',
    to: first.email,
    toName: first.name,
    cc: rest.map((p) => p.email),
    request,
    ctx: { model, recipient: first, region: regionName(store, request.region) },
  });
}

/**
 * Who hears that a request did not go through.
 *
 * The requester, and the sales admin who reviewed it. Gogan asked for exactly those two on
 * 25 Aug — "only the requester and sales admin, because then their inboxes will be flooded"
 * — and the reasoning holds: the approvers have finished with this request, and the sales
 * admin is the person who will actually correct it and raise it again.
 *
 * The reviewer is whoever held the review step, alternates included, because a shared desk
 * is one desk and either half of it may be the one who picks this up. Deduplicated by
 * address, so a sales admin who raised the request for somebody is not mailed twice.
 */
function outcomeRecipients(store, request, model) {
  // Both owners, not the requester alone: the admin who typed it is the one who will raise it
  // again, and on 8 Sep they turned out to be missing from the chain entirely.
  const out = owners(store, request).map((p) => recipientFor(store, p.email, p.name));

  const review = (request.steps || []).find((step) => step.level_code === 'SA');
  if (review) {
    for (const person of review.candidates?.length
      ? review.candidates
      : [{ email: review.assignee_email, name: review.assignee_name }, ...(review.alternates || [])]) {
      if (person?.email) out.push(recipientFor(store, person.email, person.name));
    }
  } else if (request.created_by) {
    /*
      No review step on this request, which happens for a good reason: the person who entered
      it *is* the named reviewer, and nobody reviews their own work. They are still the sales
      admin on it — the one who will actually correct it and raise it again — so leaving them
      off would tell only the rep, who did not type it and cannot fix it.
    */
    out.push(recipientFor(store, request.created_by, request.created_by_name));
  }

  return out.filter((r, index, all) => r.email
    && all.findIndex((o) => String(o.email).toLowerCase() === String(r.email).toLowerCase()) === index);
}

/**
 * Hand off to customer service.
 *
 * Three answers, in order. The approval matrix names customer service per row and is the
 * real one: LSG resolves to the India_Orderservice shared mailbox, CDG to a named person by
 * zone, and Nikita Butala is on every row as the CS manager. Failing that a configured
 * CS_MAILBOX, and failing that the seeded CSR accounts individually — visibly a stopgap in
 * the outbox, which is better than mail vanishing into an unset address.
 */
export async function sendHandoffToCs(store, providers, request) {
  const model = buildReviewModel(store, request);
  const mailbox = csMailbox();
  const results = [];

  // The approval matrix names the customer-service people for each row — they are the ones
  // who do the SAP work — so they are the right recipients when the matrix has been
  // imported. They approve nothing; this is the first they hear of it, and it is the only
  // thing the CS columns do.
  // What the requester attached goes with it. Nikita asked directly — "this email, including
  // all the attachments" — and this was the only approval mail not carrying them, which meant
  // the one desk that has to act on the paperwork was the one desk without it.
  const { attached, omitted } = await mailAttachments(store, request);

  /*
    Who this goes to: the desk, as one message.

    The sheet's `cs_rep` cell is a shared mailbox on every LSG row and a named person by zone
    on the CDG ones, which is right either way. What was wrong was sending a separate copy to
    each address, because Nikita read the outbox as proof that Mahi and Leigh were being
    mailed personally — "it should not reflect on the Chatura and Leigh e-mail box now, it
    should reflect only for the India order services" — and Euan pressed the same point.
    One message, addressed to the desk, with anybody else on the row copied.

    The CS manager is deliberately not on it; see `mailableInformed`. Not at the price of an
    order nobody punches, though: if the sheet's rep could not be resolved and he is the only
    address on the row, he is told anyway and the trail records why.
  */
  const informed = (request.informed || []).filter((person) => person.email);
  const mailable = mailableInformed(request);
  const onlyTheManager = informed.length > 0 && mailable.length === 0;
  const named = mailable.length ? mailable : informed;
  const fallback = named.length ? []
    : mailbox ? [{ email: mailbox, name: 'Customer service' }]
      : store.listUsers({ region: request.region, role: 'CSR' })
        .map((csr) => ({ email: csr.email, name: csr.display_name }));
  const recipients = named.length ? named : fallback;
  if (!recipients.length) return results;

  /*
    One token, not one per recipient.

    It was one each on the theory that a token is single-use, which is true of an approver's
    and not of this one: nothing checks who a customer-service token was addressed to, the
    capability decides that, and the token is retired only when an answer is given. So the
    second person to open a shared link sees "already handled" if somebody has answered and
    the live request if nobody has — which is exactly what a shared desk should see.

    A second hand-off — round two, after a send-back — retires the links from the first, so a
    click on the old mail says the request changed rather than accepting the new version.
  */
  retireCsTokens(request);
  const [desk, ...alsoTold] = recipients;
  const token = attachCsToken(request, desk.email);
  store.saveRequest(request);

  results.push(await deliver(store, providers, {
    template: 'handoff',
    to: desk.email,
    toName: desk.name,
    cc: alsoTold.map((person) => person.email),
    request,
    attachments: attached,
    ctx: {
      model,
      recipient: desk,
      token,
      attachments: attached,
      omitted,
      region: regionName(store, request.region),
    },
  }));

  // Anyone named in the sheet who is not in the directory cannot be mailed. Recorded rather
  // than dropped, because silence here means an order nobody punches.
  const unknown = (request.informed || []).filter((person) => !person.email);
  if (unknown.length || onlyTheManager) {
    recordRequest(store, request, { email: 'system', display_name: 'System' }, 'MAIL_QUEUED', {
      detail: [
        unknown.length ? `No directory account for ${unknown.map((p) => p.name).join(', ')}` : null,
        onlyTheManager
          ? `No customer-service rep on this row, so ${desk.name} was told despite being the manager`
          : null,
      ].filter(Boolean).join('. '),
    });
  }
  return results;
}

/**
 * Sent back for edits. The note is the payload — without it the person fixing it is guessing,
 * which is how a request goes round three times.
 *
 * Addressed to the person who filled the form in, with the person it is for copied.
 *
 * The form-filler is addressed because they are the one who can act: when a sales admin
 * raises a request for a rep, the rep never saw what was typed. On 4 Sep that was read as a
 * reason to mail only the admin; on 8 Sep the room corrected it — "both the requester and the
 * one on whose behalf the request was sent back, both will receive the e-mail and opportunity
 * to edit it". The rep has to know their order has stalled even though somebody else fixes
 * it. Where the two are the same person, which is most of the time, it is one name, no copy.
 */
export async function sendReturnedNotice(store, providers, request, { returnedBy, returnedByRole, reason }) {
  const model = buildReviewModel(store, request);
  const recipients = owners(store, request).map((p) => recipientFor(store, p.email, p.name));

  const results = [];
  {
    const [recipient, ...rest] = recipients;
    results.push(await deliver(store, providers, {
      template: 'returned',
      to: recipient.email,
      toName: recipient.name,
      cc: rest.map((p) => p.email),
      request,
      ctx: {
        model,
        recipient,
        returnedBy,
        returnedByRole,
        reason,
        round: request.round || 1,
        region: regionName(store, request.region),
      },
    }));
  }
  recordRequest(store, request, { email: 'system', display_name: 'System' }, 'MAIL_QUEUED', {
    detail: `Sent back to ${recipients.map((r) => r.name).join(', ')} for edits`,
  });
  return results[0];
}

export async function sendRecalledNotice(store, providers, request, step, recalledBy) {
  const model = buildReviewModel(store, request);
  const recipient = recipientFor(store, step.assignee_email, step.assignee_name);
  return deliver(store, providers, {
    template: 'recalled',
    to: recipient.email,
    toName: recipient.name,
    request,
    ctx: { model, recipient, recalledBy, region: regionName(store, request.region) },
  });
}

/**
 * Reminder. Issues its own token — the raw value of the original cannot be recovered from
 * its hash — and the first link stays valid, so whichever mail the approver reaches for
 * works.
 */
export async function sendReminder(store, providers, request, step, days) {
  const token = attachToken(request, step);
  store.saveRequest(request);

  const model = buildReviewModel(store, request);
  const recipient = recipientFor(store, step.assignee_email, step.assignee_name);

  const result = await deliver(store, providers, {
    template: 'reminder',
    to: recipient.email,
    toName: recipient.name,
    request,
    ctx: { model, recipient, token, days, region: regionName(store, request.region) },
  });

  recordRequest(store, request, { email: 'system', display_name: 'System' }, 'REMINDER_SENT', {
    detail: `Reminder sent to ${recipient.name} after ${days} business days`,
  });
  return result;
}
