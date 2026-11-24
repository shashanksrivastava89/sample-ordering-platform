/**
 * Audit trail.
 *
 * Every state change writes one event with who, what, before and after. The tracker
 * renders these directly, so the audit view and the audit record cannot diverge — there
 * is no separate "activity" concept that could tell a different story.
 */

/** Human-readable action names. Anything missing falls back to the raw code. */
export const ACTIONS = {
  DRAFT_CREATED: 'Draft created',
  DRAFT_UPDATED: 'Draft edited',
  DRAFT_DELETED: 'Draft deleted',
  SUBMITTED: 'Submitted',
  RESUBMITTED: 'Resubmitted after edits',
  ROUTED: 'Routed for approval',
  // Retired on 8 Sep — nothing writes this any more. The label stays so trails recorded
  // while reviewers could edit in place still read as what happened.
  REVIEW_EDITED: 'Edited by the reviewer',
  REVIEW_PASSED: 'Review passed on to approvers',
  RETURNED: 'Sent back for edits',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  RECALLED: 'Recalled',
  STEP_REOPENED: 'Step reopened',
  STEP_REASSIGNED: 'Approval step moved to somebody else',
  FORCE_COMPLETED: 'Completed without its remaining approvals',
  REMINDER_SENT: 'Reminder sent',
  MAIL_QUEUED: 'Notification sent',
  // The end of the story in this app. Not "closed" or "punched": the order lives in SAP from
  // here and the app never learns what became of it, so the trail says what it actually
  // knows — a named person in customer service said it was fine to process.
  CS_ACCEPTED: 'Accepted by customer service',
  CS_INVOICE_REPLACED: 'Invoice replaced by customer service after approval',
  COPIED: 'Copied to a new request',
  ATTACHMENT_ADDED: 'Attachment added',
  ATTACHMENT_REMOVED: 'Attachment removed',
  SYNC_APPLIED: 'Master data updated',
  SYNC_DISCARDED: 'Sync run discarded',
  AUTHORITY_CHANGED: 'Source of truth changed',
  CONFIG_PUBLISHED: 'Configuration published',
  TEMPLATE_PUBLISHED: 'Form republished',
  CONFIG_STAGED: 'Configuration staged',
  FLAG_CHANGED: 'Feature flag changed',
  SNAPSHOT_IMPORTED: 'Snapshot restored',
  // Somebody signed in with their Acme account and the app does not know them. Recorded by
  // the address they signed in with, which is what Admin › People needs to set them up.
  ACCESS_DENIED: 'Signed in without access',
};

export function actionLabel(action) {
  return ACTIONS[action] || String(action || '').replace(/_/g, ' ').toLowerCase();
}

/**
 * How long two edits by the same person count as one editing session.
 *
 * Draft editing is inherently many small writes. Recording each one produced an audit
 * trail and a timeline where the approvals were buried under dozens of "Draft edited"
 * rows, and a store that grew without bound while someone thought about a quantity. So
 * consecutive edits by the same person collapse into one event that keeps the first
 * `before`, the latest `after`, the latest timestamp and a count of how many saves it
 * covers. Nothing is lost that anyone reading the trail was using: who changed it, what it
 * looked like before they started, what it looks like now, and when they stopped.
 *
 * Any different action — submitting, approving, another person editing — starts a new row,
 * so the sequence of *decisions* is still exact.
 */
const EDIT_SESSION_MS = 30 * 60 * 1000;

/** Actions eligible for session coalescing. Decisions are never coalesced. */
const COALESCABLE = new Set(['DRAFT_UPDATED', 'REVIEW_EDITED']);

/**
 * Record an event.
 * @param {object} store
 * @param {object} event {region, actor, entity, entity_id, action, before, after, detail}
 */
export function record(store, event) {
  if (event.coalesce && COALESCABLE.has(event.action)) {
    const merged = coalesceEdit(store, event);
    if (merged) return merged;
  }
  return store.addAudit({
    region: event.region,
    actor: event.actor,
    actor_name: event.actor_name || null,
    entity: event.entity || 'REQUEST',
    entity_id: event.entity_id,
    action: event.action,
    before: event.before ?? null,
    after: event.after ?? null,
    detail: event.detail ?? null,
  });
}

/**
 * Fold this edit into the caller's own most recent one, if it is still the same session.
 * Returns the updated event, or null when a new row is needed.
 */
function coalesceEdit(store, event) {
  if (typeof store.updateAudit !== 'function') return null;

  const [latest] = store.listAudit({ entityId: event.entity_id, limit: 1 });
  if (!latest) return null;
  if (latest.action !== event.action) return null;
  if (String(latest.actor).toLowerCase() !== String(event.actor || '').toLowerCase()) return null;
  if (Date.now() - new Date(latest.at).getTime() > EDIT_SESSION_MS) return null;

  return store.updateAudit(latest.id, {
    at: new Date().toISOString(),
    // The first `before` is the one worth keeping — it is the state this session started from.
    before: latest.before ?? event.before ?? null,
    after: { ...(event.after || {}), saves: (latest.after?.saves || 1) + 1 },
    detail: event.detail ?? latest.detail ?? null,
  });
}

/** Convenience wrapper for the common case: an action on a request. */
export function recordRequest(store, request, actor, action, extra = {}) {
  return record(store, {
    region: request.region,
    actor: actor?.email || 'system',
    actor_name: actor?.display_name || null,
    entity: 'REQUEST',
    entity_id: request.id,
    action,
    ...extra,
  });
}

/**
 * Timeline for the tracker: audit events reshaped into the sequence a human reads,
 * with the approval steps interleaved so the chain and the history are one story.
 */
export function buildTimeline(store, request) {
  const events = store.listAudit({ entityId: request.id, limit: 500 })
    .map((event) => ({
      at: event.at,
      kind: 'audit',
      action: event.action,
      label: actionLabel(event.action),
      actor: event.actor_name || event.actor,
      detail: event.detail,
    }));

  const steps = (request.steps || []).map((step) => ({
    at: step.acted_at || null,
    kind: 'step',
    seq: step.seq,
    level_code: step.level_code,
    title: step.title,
    assignee: step.assignee_name,
    status: step.status,
    comment: step.comment,
    skipped_reason: step.skipped_reason || null,
  }));

  /*
    Earlier rounds, newest first.

    Kept out of the main step list rather than merged into it. A chain is a sequence somebody
    reads top to bottom, and interleaving two rounds of the same five names turns it into a
    puzzle. The tracker renders these collapsed, one panel per round.
  */
  const rounds = [...(request.rounds || [])].reverse().map((round) => ({
    round: round.round,
    submitted_at: round.submitted_at,
    ended_at: round.ended_at,
    outcome: round.outcome,
    returned_by: round.returned_by,
    return_reason: round.return_reason,
    change_note: round.change_note,
    changes: round.changes || [],
    approved_at: round.approved_at || null,
    totals: round.totals || null,
    steps: (round.steps || []).map((step) => ({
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
    })),
  }));

  return {
    events: events.sort((a, b) => String(a.at).localeCompare(String(b.at))),
    steps: steps.sort((a, b) => a.seq - b.seq),
    rounds,
  };
}
