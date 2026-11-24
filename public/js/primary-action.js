/**
 * What this person can do with this request, right now.
 *
 * Every list in the app — home, my requests, the inbox, the CS queue — shows rows that mean
 * different things to different people. The same request is "approve or reject" to the
 * person holding it, "fix and resubmit" to the requester it went back to, and "read" to
 * everyone else. Sending every row to the detail page was consistent but useless: an
 * approver had to land on a read-only page and find their way to the decision from there.
 *
 * So rows go to the one thing the viewer can do with them. The rule is the same everywhere
 * — that is what keeps it predictable — and the label is rendered on the row, so nobody has
 * to click to find out where a click goes.
 */

import { t } from '/shared/copy.js';
import { STATUS_GROUPS } from '/shared/status-map.js';
import { me, can } from './store.js';

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

const { AWAITING, EDITABLE, CS_QUEUE } = STATUS_GROUPS;

/**
 * @param {object} row a request row from decorateForList
 * @returns {{kind: string, href: string, label: string, tone: string}}
 */
export function primaryAction(row) {
  const user = me()?.user || {};
  const mine = same(row.created_by, user.email) || same(row.requester_email, user.email);

  // 1. It is sitting with you for a decision. Nothing else you could want to do first.
  if (AWAITING.includes(row.status) && same(row.waiting_on_email, user.email)) {
    const reviewing = row.status === 'IN_REVIEW' || row.review_depth === 'full';
    return {
      kind: 'decide',
      href: `/requests/${row.id}/decide`,
      label: reviewing ? t('action.review') : t('action.decide'),
      tone: 'primary',
    };
  }

  // 2. It is yours and it is open for editing — a draft, or one sent back to you.
  if (EDITABLE.includes(row.status) && mine) {
    return {
      kind: 'edit',
      href: `/requests/${row.id}/edit`,
      label: row.status === 'RETURNED' ? t('action.fixAndResubmit') : t('action.continueDraft'),
      tone: row.status === 'RETURNED' ? 'wait' : 'primary',
    };
  }

  // 3. You are customer service and it is in your queue.
  if (CS_QUEUE.includes(row.status) && can('request.cs')) {
    return {
      kind: 'cs',
      href: `/requests/${row.id}`,
      label: t('action.csDecide'),
      tone: 'primary',
    };
  }

  // 4. Nothing to do but read it — which is still an action, and still one click.
  return {
    kind: 'view',
    href: `/requests/${row.id}`,
    label: t('action.track'),
    tone: 'ghost',
  };
}

/** True when this row is waiting on the signed-in person. Used to sort and to mark. */
export function isWaitingOnMe(row) {
  return AWAITING.includes(row.status)
    && same(row.waiting_on_email, me()?.user?.email);
}
