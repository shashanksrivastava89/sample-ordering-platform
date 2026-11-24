/**
 * In-process schedulers.
 *
 * One process, `setInterval`, no extra infrastructure — which is the right trade while
 * this is a single App Service instance. It is also a known limit: if the app is ever
 * scaled out, every instance would run these, so reminders need moving to a queue or a
 * leader election at that point. Recording that here rather than discovering it in
 * production.
 */

import { getRepo } from '../repos/index.js';
import { getProviders } from '../providers/index.js';
import { sendReminder } from '../mail/index.js';
import { businessDaysSince } from '../../shared/format.js';
import { REMINDER_SLA_DAYS, SCHEDULER_INTERVAL_MS, DEFAULT_REGION } from '../core/env.js';
import { STATUS_GROUPS } from '../../shared/status-map.js';

let timer = null;

/**
 * Nudge approvers who have been sitting on a decision past the SLA.
 *
 * Business days, not calendar days — a Friday submission should not be nagged on Sunday.
 * One reminder per SLA period per step, so a slow week produces a reminder, not a stream.
 */
export async function runReminderSweep({ now = Date.now() } = {}) {
  const store = getRepo();
  const providers = getProviders();

  if (!store.flagValue(DEFAULT_REGION, 'reminders.enabled', true)) return { sent: 0, skipped: 'flag off' };

  const { rows } = store.listRequests({ status: STATUS_GROUPS.AWAITING, limit: 1000 });
  let sent = 0;

  for (const request of rows) {
    const step = (request.steps || []).find((s) => s.status === 'CURRENT');
    if (!step) continue;

    const since = step.assigned_at || request.submitted_at;
    if (!since) continue;

    const waited = businessDaysSince(since, now);
    if (waited < REMINDER_SLA_DAYS) continue;

    if (step.reminded_at) {
      const sinceReminder = businessDaysSince(step.reminded_at, now);
      if (sinceReminder < REMINDER_SLA_DAYS) continue;
    }

    // One clone, one object graph. `sendReminder` attaches a token to the step and then
    // saves the request it was given — handing it a step from a *different* read would
    // save a copy without the new token, and the reminder's link would be dead on
    // arrival.
    const live = store.getRequest(request.id);
    const liveStep = live.steps.find((s) => s.seq === step.seq);
    liveStep.reminded_at = new Date(now).toISOString();
    liveStep.reminder_count = (liveStep.reminder_count || 0) + 1;

    await sendReminder(store, providers, live, liveStep, waited);
    sent += 1;
  }

  return { sent };
}

/**
 * Master-data freshness watch.
 *
 * The OneDrive watcher that would actually re-sync is dormant (checkpoint H9), so all
 * this can honestly do is notice staleness and let the UI say so. It does not pretend to
 * fetch anything.
 */
export function runFreshnessCheck() {
  const store = getRepo();
  const stale = [];
  for (const dataset of ['PRODUCT', 'CUSTOMER']) {
    const stats = store.datasetStats(dataset);
    if (stats.stale) stale.push({ dataset, age_days: stats.age_days });
  }
  return { stale };
}

async function tick() {
  try {
    await runReminderSweep();
    runFreshnessCheck();
  } catch (err) {
    console.error('[scheduler]', err.message);
  }
}

export function startSchedulers() {
  if (timer) return timer;
  timer = setInterval(tick, SCHEDULER_INTERVAL_MS);
  // Do not hold the process open for a timer; App Service restarts should be clean.
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

export function stopSchedulers() {
  if (timer) clearInterval(timer);
  timer = null;
}
