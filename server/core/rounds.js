/**
 * Rounds — a request that came back.
 *
 * On 25 Aug a request was an atomic thing with one outcome, and anything wrong after
 * approval meant a fresh number. On 3 Sep the business asked for a case: the number survives
 * a send-back by anyone — the reviewer, an approver, or customer service after full
 * approval — the requester fixes it under the same number with a note on what changed, and
 * it goes through review and the whole chain again as a new round. Gogan's model out loud was
 * the SAP MDG change request.
 *
 * The shape follows from one decision: `request.steps` stays the *current* round.
 *
 * Forty-odd places read `request.steps` — inbox filters, tokens, reminders, `currentStep`,
 * the chain view, the write-only step index. Turning it into an array of arrays would touch
 * every one of them to fix a problem none of them have. So history is inert data alongside:
 * `request.rounds` is a list of what happened, read by three screens and written here.
 *
 *   request.round        0 at createDraft, 1 when first routed, +1 at each later routing
 *   request.rounds[]     closed rounds, one appended per return
 *   request.change_note  the note that will open the next round; patched while RETURNED
 *   request.changes      the diff this round's approvers are being asked to read
 *   request.returned_by  {email, name, role} — who sent it back, and in what capacity
 *
 * Rounds are archived at the moment of *return*, not at resubmit. The diff has to compare
 * against what the previous round's approvers actually read, and by resubmit time the
 * requester has already edited it.
 */

/**
 * What a round contained, for comparing one against the next.
 *
 * Deliberately not the whole request. Ids, timestamps, provenance marks and price-source
 * flags all change without anybody meaning anything by it, and a diff that reports them
 * buries the one line that matters. This is what somebody would read off the paper form.
 */
export function contentOf(request) {
  return {
    purpose: request.purpose || null,
    header: { ...(request.header || {}) },
    lines: (request.lines || []).map((line) => ({
      product_code: line.product_code,
      description: line.description,
      qty: line.qty,
      unit_price_inr: line.unit_price_inr,
      line_attrs: { ...(line.line_attrs || {}) },
    })),
    attachments: (request.attachments || []).map((a) => a.filename),
    totals: { inr: request.totals?.inr ?? null, usd: request.totals?.usd ?? null },
  };
}

/** The content the previous round's approvers read, or null on round 1. */
export function previousContent(request) {
  const last = (request.rounds || []).at(-1);
  return last ? last.content : null;
}

/** Which round the request is in now — 1 while it is first in flight. */
export function roundNumber(request) {
  return request.round || 1;
}

/**
 * Close the current round and file it.
 *
 * Called from `returnToRequester`, and only from there: a round ends exactly when somebody
 * sends it back. Rejection and recall end the request rather than the round, and a request
 * that completes has no next round to distinguish itself from.
 *
 * The steps are copied with their action tokens stripped. A token is a live capability — it
 * approves a step from an email — and an archived round is a record; leaving them in would
 * mean a mail from round 1 could act on a request in round 3.
 *
 * @param {object} request
 * @param {object} options
 *   now         ISO timestamp
 *   returnedBy  {email, name, role: 'REVIEWER' | 'APPROVER' | 'CS'}
 *   reason      what they said needs changing
 *   approvedAt  set only when customer service returned an approved request, so the history
 *               still records that this round reached the end of the chain
 */
export function archiveRound(request, { now, returnedBy, reason, approvedAt = null }) {
  const round = {
    round: roundNumber(request),
    submitted_at: request.resubmitted_at || request.submitted_at || null,
    routed_at: request.routed_at || null,
    ended_at: now,
    outcome: 'RETURNED',
    returned_by: returnedBy,
    return_reason: reason,
    // The note and diff that *opened* this round — null and [] for round 1, which nobody
    // opened with anything.
    change_note: request.change_note || null,
    changes: request.changes || [],
    approved_at: approvedAt,
    content: contentOf(request),
    snapshot: request.snapshot || null,
    steps: (request.steps || []).map(({ action_tokens, ...step }) => {
      void action_tokens;
      return { ...step };
    }),
    totals: request.totals || null,
    band: request.band || null,
    informed: request.informed || [],
  };

  request.rounds = [...(request.rounds || []), round];
  return round;
}

/**
 * Every step anybody has ever held on this request, current round and earlier ones.
 *
 * Used by the access check and by "decided by you". Somebody who approved round 1 has a
 * legitimate interest in round 3 — they may well be asked again — and a list of their own
 * decisions that quietly drops the first one reads as though it never happened.
 */
export function allSteps(request) {
  return [...(request.steps || []), ...(request.rounds || []).flatMap((r) => r.steps || [])];
}
