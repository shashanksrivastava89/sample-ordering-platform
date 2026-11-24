/**
 * Policy engine — who has to approve this request, and why.
 *
 * ## One source, and only one
 *
 * The division and the requester decide the chain. Their row in that division's approval
 * matrix gives the levels, in the sheet's own column order, gated by the sheet's own band
 * row. Nothing else contributes — not the purpose, not a role table, not a reviewer
 * configured beside the sheet. Two requests raised by the same person in the same division
 * have the same approvers whatever they are for.
 *
 * That is a decision, not an accident. There used to be a second pass appending the purpose's
 * approver roles, and it did damage in both directions: it put a CDG manager on LSG requests
 * because a role table named him, and it blocked five of the ten purposes outright because
 * their roles named nobody — while the requester's row sat there, complete, the whole time.
 * A chain assembled from two sources cannot answer "why is this person approving" with
 * anything better than "one of the two places says so".
 *
 * There is one answer now, and it is a named cell in a named column.
 *
 * The same function produces the preview a requester sees before submitting and the steps
 * materialised at submit, so "Submitting will route to…" is a promise the app keeps.
 *
 * ## Lanes, and why the path is still frozen
 *
 * A requester can have more than one row in the sheet. The rows are alternative paths, and
 * the obvious reading is that the path stays open — whoever acts first decides who is asked
 * next, narrowing as it goes.
 *
 * That engine was built, and then measured against the sheet it was built for: all eighteen
 * multi-row blocks are *identical after the first step*. The only real branching is that
 * either Gogan or Hritik can review a CDG request, which is one desk with two people. So
 * the narrowing computed, on every request, exactly what a frozen path computes — at the
 * cost of a request whose approvers could change under an approver who had already read it.
 *
 * So the lanes are read, merged into one path, and pinned at submit:
 *
 *   - Each position offers everyone the lanes name there. Any of them may act; the request
 *     is not stuck behind one person's leave.
 *   - What comes after does not depend on which of them acts, because in this sheet it
 *     cannot. Where a future sheet makes it depend, that is reported rather than guessed —
 *     see LANES_DIVERGE below. The simple model has a boundary and the app knows where.
 *   - A change to the matrix does not move a request that is already in flight. Somebody has
 *     to decide that, and Super Approver is how they do it.
 *
 * Positions line up by *order within a lane*, not by level: a lane that skips the divisional
 * head has its director in third place while its neighbour has the divisional head there.
 *
 * Step 1 is the sales admin. Because a request can be raised by anyone in the requester
 * group, the first pass has to be the thorough one: they read every line, fix what they
 * can themselves, and send it back to the requester when they cannot. Everyone after them
 * is marked `review_depth: 'skim'` — they are confirming a decision, not proofreading a
 * form, and the decision screen shows them correspondingly less by default.
 *
 * With one exception, which the sheet asks for in its own footnote: sales admins raise
 * requests themselves, and every CDG row names the same two people as the reviewer. Nobody
 * reviews their own work, so when the person entering the request is the named reviewer that
 * step is dropped — visibly, with the reason kept in the chain, because a request that
 * silently has one fewer approval looks the same as one that never needed it.
 *
 * The levels themselves come from the approval-matrix sheet, not from this file. The sheet's
 * header row names them and its band row says from what value each one applies, so adding a
 * level to the chain is a column in the sheet rather than an edit here. What this file owns
 * is the *rules* for reading that: cumulative bands, a blank meaning one step fewer, "N/A"
 * meaning the level does not exist for that row at all, and several names in a cell meaning
 * alternates who may each act.
 *
 * Every cell is read as final. There is no provisional state and no way to hedge a name: if
 * the sheet says it, it routes. Whether a name is agreed is a conversation to have before the
 * sheet is uploaded, not a flag for the engine to carry through to an approver's inbox.
 *
 * Where configuration is genuinely missing — the >$100k band, the Service matrix — this
 * returns a blocking issue naming the checkpoint rather than inventing a plausible approver.
 * A wrong approver is worse than a blocked submit.
 */

import { toUsd, inr, usd, APPROVAL_BASIS, basisLabel } from '../../shared/format.js';
import { blockedReason } from '../../shared/divisions.js';

/** Matrix column → step metadata. `title` is the regional label an approver sees. */
/**
 * Resolve the people named in one matrix cell to directory users.
 *
 * A cell may name more than one — "Gogan Boylan/Hritik Bowman" — and they are alternates:
 * either may act. The first resolvable one is assigned so the request has a definite owner,
 * and the rest ride along so it is never stuck behind one person's leave.
 */
/**
 * Is this sheet name the same person as this email address?
 *
 * The matrix names people; the app identifies them by address. A cell may also name a
 * mailbox, in which case the text is already an address and matches directly.
 */
function isSamePerson(store, name, email) {
  if (!name || !email) return false;
  const target = String(email).toLowerCase();
  if (String(name).toLowerCase() === target) return true;
  const user = store.findUserByName(name);
  return Boolean(user) && String(user.email).toLowerCase() === target;
}

function resolvePeople(store, names) {
  const users = [];
  const unknown = [];
  for (const name of names || []) {
    const user = store.findUserByName(name) || (String(name).includes('@') ? store.findUser(name) : null);
    if (user) users.push(user);
    else unknown.push(name);
  }
  return { users, unknown };
}

/**
 * How much the decision screen shows this approver before they act.
 * 'full' opens every line and attachment; 'skim' leads with the summary.
 */
export const REVIEW_DEPTH = { FULL: 'full', SKIM: 'skim' };

function isOpenQuestion(level) {
  return typeof level === 'string' && level.toUpperCase().includes('OPEN_QUESTION');
}

/**
 * Pick the value band. Bands are scanned in ascending ceiling order.
 * Retained for the legacy `bands` shape and for reporting; the chain itself is now built
 * from each level's own `applies_from_usd`.
 */
export function selectBand(bands, amountUsd) {
  if (!bands?.length) return null;
  const ordered = [...bands].sort(
    (a, b) => (a.max_usd ?? Number.POSITIVE_INFINITY) - (b.max_usd ?? Number.POSITIVE_INFINITY)
  );
  const value = Number(amountUsd) || 0;
  return ordered.find((b) => value <= (b.max_usd ?? Number.POSITIVE_INFINITY)) || ordered[ordered.length - 1];
}

/**
 * Who reviews first.
 *
 * Read from the matrix so it is admin-editable alongside everything else that decides
 * routing: a per-row `sales_admin` wins (zones have their own), otherwise the matrix-level
 * default. A region with none configured simply has no review step — the app says so
 * rather than inventing a reviewer.
 */
export function resolveSalesAdmin(store, { region, division, row }) {
  const matrix = store.getMatrix(region, division) || {};
  const level = (matrix.levels || []).find((l) => l.kind === 'REVIEWER');
  const cell = level && row?.levels ? row.levels[level.key] : null;

  // The row is the authority. "N/A" is a deliberate statement that this row has no review
  // step — that is how CDG's field application specialists are configured — and it is not
  // the same as an empty cell or a missing row.
  if (cell?.state === 'NOT_APPLICABLE') return { named: null, user: null, notApplicable: true };

  const names = cell?.people?.length
    ? cell.people
    : [row?.sales_admin || matrix.sales_admin].filter(Boolean);
  if (!names.length) return { named: null, user: null };

  const { users, unknown } = resolvePeople(store, names);
  return {
    named: names.join(' / '),
    user: users[0] || null,
    alternates: users.slice(1),
    unknown,
  };
}

/**
 * Compute the approval chain.
 *
 * @param {object} store
 * @param {object} options
 *   region, division, requester {email, display_name}, createdBy (email of whoever is
 *   entering it, which is the requester unless it is being raised on their behalf), totalInr
 *
 * There is deliberately no `purpose` here. What a request is for decides which fields the
 * form asks for, its SAP order type and its sales office — it does not decide who approves
 * it. Callers may still pass one; it is ignored, which is the point.
 * @returns {{
 *   steps: object[], issues: object[], band: object|null, fx: object|null,
 *   total_inr: number, total_usd: number|null, resolved: boolean
 * }}
 */
export function computeChain(store, {
  region, division = 'LSG', requester, createdBy = null, totalInr = 0,
  standardCostInr = null, linesWithoutStandardCost = 0,
} = {}) {
  const issues = [];

  // A division whose rules have not been configured cannot produce a chain. Borrowing
  // another division's would route the request to people who have never seen one.
  const divisionRecord = store.getDivision(region, division);
  const blocked = blockedReason(divisionRecord);
  if (blocked) {
    issues.push({ ...blocked, severity: 'blocking', field: 'division' });
  }
  /*
    Which number gates the chain.

    One setting for the region, not one per purpose. Jorja, 25 Aug: "we have to make it
    uniformity for all type of NVF requests" — and it has to be, because the basis decides the
    USD band and the band decides the chain. A per-purpose basis would be a way for the
    purpose to change the approvers through the back door, which is exactly what this file no
    longer allows.

    India ships on LIST_PRICE. The switch exists and is tested, so turning it on the day
    finance answers is one admin edit rather than ten.

    A region set to STANDARD_COST whose lines have no cost on file is refused rather than
    routed on the incomplete figure. Treating a missing cost as zero would drop a request to
    the shortest chain in the sheet, and it would look exactly like a cheap order.
  */
  const basis = store.getRegion(region)?.approval_basis === APPROVAL_BASIS.STANDARD_COST
    ? APPROVAL_BASIS.STANDARD_COST
    : APPROVAL_BASIS.LIST_PRICE;

  const basisInr = basis === APPROVAL_BASIS.STANDARD_COST
    ? Number(standardCostInr) || 0
    : totalInr;

  const fx = store.getFxRate(region, 'INR', 'USD');
  const totalUsd = fx ? toUsd(basisInr, fx.rate) : null;
  const listUsd = fx ? toUsd(totalInr, fx.rate) : null;

  if (basis === APPROVAL_BASIS.STANDARD_COST && linesWithoutStandardCost > 0) {
    issues.push({
      code: 'NO_STANDARD_COST',
      severity: 'blocking',
      message: `${region} approves on standard cost, and ${linesWithoutStandardCost} `
        + `${linesWithoutStandardCost === 1 ? 'item has' : 'items have'} no standard cost in the `
        + 'master list, so the approval band cannot be worked out.',
      fix: 'Ask the data steward to upload a product file that carries standard cost.',
    });
  }

  if (!fx) {
    issues.push({
      code: 'NO_FX',
      severity: 'blocking',
      message: 'No INR → USD rate is configured, so the approval band cannot be decided.',
      fix: 'An admin sets this in Admin › FX rate.',
    });
  } else if (String(fx.source || '').toUpperCase().includes('PLACEHOLDER')) {
    issues.push({
      code: 'FX_PLACEHOLDER',
      severity: 'warning',
      message: 'The FX rate in use is a placeholder, not an official source.',
      fix: 'Confirm the official rate source (checkpoint H2).',
    });
  }

  const matrix = store.getMatrix(region, division);
  const matrixLevels = matrix.levels || [];
  const band = selectBand(matrix.bands, totalUsd ?? 0);
  const steps = [];
  let seq = 0;

  // --- 1. The requester's lanes -----------------------------------------------
  // By address. The sheet identifies people that way now, and so does the directory, so
  // there is one identifier from the spreadsheet cell all the way to the mail that is sent.
  const lanes = requester ? store.findMatrixLanes(region, requester.email, division) : [];
  const row = lanes[0] || null;

  if (!requester) {
    issues.push({
      code: 'NO_REQUESTER',
      severity: 'blocking',
      message: 'No requester is set on this request.',
      fix: 'Pick who this request is for.',
      field: 'requester_email',
    });
  } else if (!row) {
    /*
      Say what happened, not what is missing.

      "X has no row in the IN LSG approval matrix" is accurate and tells the reader nothing
      they can act on. The two cases behind it are quite different: somebody who was never in
      the sheet, and somebody the last update took out — which happened to four people in the
      August sheet, and will happen again. Where the audit trail can tell them apart, it says
      which, and when.

      The code stays on the issue either side of this. Support needs the stable token; the
      person in front of the screen needs the sentence.
    */
    /*
      Whose problem is this?

      Two quite different people read this message. One picked somebody the sheet does not
      list, and can fix it by picking somebody else. The other is a sales admin who has been
      made the requester by default — they have no row because they are not a sales rep, and
      "you are not in the matrix" reads to them as a fault in their account rather than as
      "say who this is for". Jorja put the rule plainly: "Kirsten cannot raise for himself, he
      has to put a name from Sales."
    */
    const self = createdBy && String(createdBy).toLowerCase() === String(requester.email).toLowerCase();
    const removal = lastMatrixUpdate(store, region);
    issues.push({
      code: 'NO_MATRIX_ROW',
      severity: 'blocking',
      message: self
        ? `You are not listed in the ${division} approval matrix as a requester, so a request `
          + 'in your own name has no approval path.'
        : removal
          ? `${requester.display_name} is not in the ${division} approval matrix. The matrix was `
            + `last updated on ${removal}, and this request cannot be routed until they are `
            + 'listed again.'
          : `${requester.display_name} is not listed in the ${division} approval matrix, so there `
            + 'is no approval path for a request raised for them.',
      fix: self
        ? 'Choose the sales person this request is for — the approval path follows them.'
        : 'A platform admin adds them in Admin › People and lanes, or you can raise this for '
          + 'someone who is listed.',
      field: 'requester_email',
    });
  }

  /*
    Turn one lane into the ordered list of people it would ask, in its own order.

    Compacted as it goes: a level this lane skips simply is not in the list, which is what
    makes one lane shorter than its neighbour. The reasons are kept beside it so the preview
    can grey the missing levels rather than leaving the reader to wonder.
  */
  function readLane(lane) {
    const positions = [];
    const skipped = [];
    const unknown = [];

    for (const level of matrixLevels) {
      const cell = lane.levels?.[level.key];
      const isReviewer = level.kind === 'REVIEWER';

      // Blank and "N/A" are the same answer with two spellings: this lane does not have
      // this step. The spelling is carried through so the screen can say which was written.
      if (!cell || cell.state === 'SKIPPED' || !(cell.people || []).length) {
        skipped.push({ level, reason: 'SKIPPED', notation: cell?.notation || 'BLANK' });
        continue;
      }

      // Value gate. A level with no band applies to everything; otherwise it starts at the
      // floor of its band and keeps applying above it (see matrix-import.js on why).
      const from = Number(level.applies_from_usd) || 0;
      if (!isReviewer && from > 0 && (totalUsd ?? 0) < from) {
        skipped.push({ level, reason: 'BELOW_BAND' });
        continue;
      }

      // Nobody reviews their own request. The sheet's footnote says NIB requests are raised
      // by the sales admin, and every CDG row names that same desk as the reviewer.
      if (isReviewer && createdBy
          && (cell.people || []).some((name) => isSamePerson(store, name, createdBy))) {
        skipped.push({ level, reason: 'RAISED_BY_REVIEWER' });
        continue;
      }

      const resolved = resolvePeople(store, cell.people);
      if (!resolved.users.length) {
        unknown.push({ level, names: resolved.unknown });
        continue;
      }

      positions.push({
        level,
        users: resolved.users,
        unknownAlternates: resolved.unknown,
      });
    }

    return { lane, positions, skipped, unknown };
  }

  const read = lanes.map(readLane);

  const live = read.filter((entry) => entry.positions.length);

  /*
    Fold the lanes into the one path a request carries.

    By *level*, not by position in the lane. The sheet's columns are the levels, and once the
    path is pinned that is the only alignment that reads correctly: a lane that skips the
    sales-admin review contributes nothing to that level rather than sliding its sales
    manager up into the empty slot and being merged with somebody else's reviewer.

    Each level then offers everyone any lane names there. One is the assignee, so the request
    has a definite owner and a definite mailbox; the rest may act in their place, which is
    what stops a shared desk being stuck behind whichever half of it is on leave.
  */
  const byLevel = new Map();
  for (const entry of live) {
    for (const slot of entry.positions) {
      if (!byLevel.has(slot.level.key)) byLevel.set(slot.level.key, { level: slot.level, slots: [] });
      byLevel.get(slot.level.key).slots.push({ ...slot, lane: entry.lane });
    }
  }

  /*
    When merging is exact, and when it is a guess.

    Offering a level to everyone the lanes name there describes the sheet faithfully only
    while the lanes are otherwise the same. Two lanes differing at one level are a shared
    desk: every combination the merge allows is a combination the sheet allows. Differing at
    two levels is not — the merge would authorise pairing one lane's manager with another
    lane's director, which no row in the sheet says.

    In this sheet the lanes differ at exactly one level, the sales admin. If that changes,
    this refuses rather than quietly routing requests down a path nobody wrote.
  */
  if (live.length > 1) {
    const differing = [...byLevel.values()].filter(({ slots }) => {
      const named = live.map((entry) => {
        const slot = entry.positions.find((p) => p.level.key === slots[0].level.key);
        return slot ? slot.users.map((u) => u.email).sort().join('+') : '';
      });
      return new Set(named).size > 1;
    });

    if (differing.length > 1) {
      issues.push({
        code: 'LANES_DIVERGE',
        severity: 'blocking',
        message: `${requester?.display_name || 'This requester'} has approval paths in the `
          + `matrix that differ at more than one level (${differing.map((d) => d.level.title).join(', ')}). `
          + 'The platform pins one path when a request is submitted, and merging these would '
          + 'allow combinations of approvers the sheet does not actually authorise.',
        fix: 'Make the paths differ at only one level — usually who takes the first step — or '
          + 'the approval engine has to keep the path open, which is a decision for the '
          + 'business rather than a configuration change.',
      });
    }
  }

  if (row && !live.length && read.length) {
    // Every lane exists but none of them resolves to a real account.
    const names = [...new Set(read.flatMap((entry) => entry.unknown.flatMap((u) => u.names)))];
    if (names.length) {
      issues.push({
        code: 'UNKNOWN_APPROVER',
        severity: 'blocking',
        message: `The approval matrix names ${names.map((n) => `"${n}"`).join(', ')} on this `
          + `request's approval path, but ${names.length === 1 ? 'that name has' : 'those names have'} `
          + 'no account in the directory, so there is nobody to send it to.',
        fix: 'A platform admin adds the account in Admin › Users and roles, or corrects the '
          + 'spelling in the approval matrix — the two have to match exactly.',
      });
    }
  } else if (live.length) {
    // Some lanes resolve and some do not. The request can still travel, but a path being
    // unavailable is worth saying: it may be the path somebody was expecting to use.
    const names = [...new Set(live.flatMap((entry) => entry.unknown.flatMap((u) => u.names)))];
    if (names.length) {
      issues.push({
        code: 'UNKNOWN_APPROVER_ON_LANE',
        severity: 'warning',
        message: `${names.map((n) => `"${n}"`).join(', ')} ${names.length === 1 ? 'is' : 'are'} `
          + 'named on an approval path for this request but not in the directory, so that '
          + 'path cannot be used.',
        fix: 'A platform admin can add the account in Admin › Users and roles.',
      });
    }
  }

  // In the sheet's own column order, not the order the lanes happened to be read in. A
  // lane that skips a level contributes nothing to it, so iterating the lanes would put a
  // shortened lane's manager ahead of another lane's reviewer.
  for (const level of matrixLevels) {
    const bucket = byLevel.get(level.key);
    if (!bucket) continue;
    const { slots } = bucket;
    const byEmail = new Map();
    for (const slot of slots) {
      for (const user of slot.users) {
        const key = String(user.email).toLowerCase();
        if (!byEmail.has(key)) {
          byEmail.set(key, {
            email: user.email,
            name: user.display_name,
            level_code: level.code,
          });
        }
      }
    }

    const candidates = [...byEmail.values()];
    if (!candidates.length) continue;
    const [first, ...rest] = candidates;
    const isReviewer = level.kind === 'REVIEWER';

    seq += 1;
    steps.push({
      seq,
      level_code: level.code,
      level_key: level.key,
      title: level.title,
      assignee_email: first.email,
      assignee_name: first.name,
      // Anyone here may act. They are equivalent by construction: the lanes agree about
      // every other level, which LANES_DIVERGE above is the guard for.
      alternates: rest.map((c) => ({ email: c.email, name: c.name })),
      candidates,
      branching: candidates.length > 1,
      source: isReviewer ? 'SALES_ADMIN' : 'MATRIX',
      status: 'PENDING',
      // How much of the request this step is expected to read, which is still a real
      // difference: the reviewer checks every line, the approvers above them check the shape
      // and the value. What each may *do* is not stored on the step — sending back became
      // everyone's on 3 Sep and editing became nobody's on 8 Sep, and a per-step flag would
      // be a stale answer sitting inside every request already submitted.
      review_depth: isReviewer ? REVIEW_DEPTH.FULL : REVIEW_DEPTH.SKIM,
      band_label: level.band?.label || null,
      unknown_alternates: [...new Set(slots.flatMap((slot) => slot.unknownAlternates))],
    });
  }

  // Levels no lane uses, with the reason. Reported once per level rather than per lane: the
  // reader wants "there is no director on this one, because of the value", not a list.
  const skipped = [];
  const seenSkip = new Set();
  for (const entry of live.length ? live : read) {
    for (const item of entry.skipped) {
      if (steps.some((step) => step.level_key === item.level.key)) continue;
      if (seenSkip.has(item.level.key)) continue;
      seenSkip.add(item.level.key);
      skipped.push(item);
    }
  }

  // Above the highest band the sheet describes, there is no agreed path. Refused rather
  // than routed on the last band's approvers.
  const ceiling = matrix.band_ceiling_usd;
  if (Number.isFinite(ceiling) && ceiling > 0 && (totalUsd ?? 0) > ceiling) {
    issues.push({
      code: 'BAND_OPEN',
      severity: 'blocking',
      message: `This request comes to ${usd(totalUsd)}, and the approval matrix only says who `
        + `signs off up to ${usd(ceiling)}. Nobody has agreed who approves above that, so it `
        + 'cannot be routed rather than being sent to the highest approver on the sheet.',
      fix: 'The business needs to agree the top band (carried open item, checkpoint H2). '
        + 'Splitting the request below the ceiling is not a workaround — say so if that is '
        + 'what is intended.',
    });
  }

  // --- 2. Dedupe -------------------------------------------------------------
  // One person, one decision. If the same approver lands on two steps they are asked
  // once and the later step is skipped, with the reason kept visible in the chain.
  const seen = new Map();
  for (const step of steps) {
    const key = String(step.assignee_email).toLowerCase();
    if (seen.has(key)) {
      step.status = 'SKIPPED';
      step.skipped_reason = `Same person as step ${seen.get(key)}`;
    } else {
      seen.set(key, step.seq);
    }
  }

  // Self-approval is surfaced, not silently rerouted — changing the path is a business
  // decision, but nobody should sign off their own request without it being visible. The
  // reviewer case is already handled above, so what reaches here is a genuine approver who
  // happens to be the requester.
  if (requester) {
    const selfStep = steps.find(
      (s) => s.status !== 'SKIPPED'
        && String(s.assignee_email).toLowerCase() === String(requester.email).toLowerCase()
    );
    if (selfStep) {
      issues.push({
        code: 'SELF_APPROVAL',
        severity: 'warning',
        message: `${requester.display_name} is both the requester and the ${selfStep.title} on this request.`,
        fix: 'An admin can reassign the step, or the business can confirm self-approval is acceptable here.',
      });
    }
  }

  const active = steps.filter((s) => s.status !== 'SKIPPED');
  if (!active.length && !issues.some((i) => i.severity === 'blocking')) {
    issues.push({
      code: 'NO_APPROVERS',
      severity: 'blocking',
      message: 'This request resolves to no approvers at all.',
      fix: 'Check the requester\'s row in Admin › Approval matrix — every level on it is '
        + 'either blank, marked N/A, or above this request\'s value.',
    });
  }

  return {
    steps,
    issues,
    band: band ? { ...band, label: bandLabel(band) } : bandFromLevels(matrixLevels, totalUsd, matrix),
    fx: fx ? { rate: fx.rate, effective_date: fx.effective_date, source: fx.source } : null,
    division: divisionRecord ? divisionRecord.code : division,
    // Levels the sheet declared but this request does not use, with the reason. The chain
    // preview shows them greyed rather than hiding them, so "why is there no Director on
    // this one?" is answered on the screen instead of in a phone call.
    skipped_levels: skipped.map((entry) => ({
      key: entry.level.key,
      code: entry.level.code,
      title: entry.level.title,
      reason: entry.reason,
      // Which spelling the sheet used, so the screen can say "the sheet says N/A" rather
      // than reporting an emptiness the author did not write.
      notation: entry.notation || null,
      band_label: entry.level.band?.label || null,
      // The single threshold this level starts at, which is what "why is it not here" wants:
      // "not needed below $25,000" reads, where the full band range does not.
      applies_from_usd: entry.level.applies_from_usd ?? null,
    })),

    /*
      Every path this request could still take, for the preview.

      Shown all at once rather than one guessed path: before anybody acts there genuinely is
      no single answer, and picking one to display would be a promise the app cannot keep.
      After each approval the set narrows, which is what makes the picture on screen shrink
      as the request travels.
    */
    lanes: live.map((entry) => ({
      lane: entry.lane.lane ?? 0,
      steps: entry.positions.map((slot) => ({
        level_code: slot.level.code,
        title: slot.level.title,
        names: slot.users.map((u) => u.display_name),
      })),
    })),
    lane_count: live.length,
    // Customer service are told once approval completes. They approve nothing, so they are
    // returned beside the chain rather than in it.
    // Customer service, from the lanes still live — they are the same on every lane of a
    // requester in practice, but taking the union means a lane-specific CS desk would not be
    // silently dropped the moment another lane won.
    informed: informedFor(store, matrix, live.length ? live.map((e) => e.lane) : lanes),
    total_inr: totalInr,
    total_usd: listUsd,
    // Which number decided the chain, and what it was. The preview and the decision screen
    // both print this: "why is the director on this one" has to be answerable on the screen
    // rather than by reading the purpose config.
    approval_basis: basis,
    approval_basis_label: basisLabel(basis),
    approval_value_inr: basisInr,
    approval_value_usd: totalUsd,
    basis: fx ? `${usd(totalUsd)} (${inr(basisInr)})` : inr(basisInr),
    basis_note: basis === APPROVAL_BASIS.STANDARD_COST
      ? `Approved on standard cost ${inr(basisInr)}, not list price ${inr(totalInr)}.`
      : null,
    resolved: !issues.some((i) => i.severity === 'blocking'),
  };
}

/**
 * When the approval matrix was last changed, as a date somebody can quote.
 *
 * Used only to make "you are not in the matrix" a more useful sentence. Returns null when
 * there is no record, and the message falls back to the plainer wording rather than
 * inventing a date.
 */
function lastMatrixUpdate(store, region) {
  if (typeof store.listAudit !== 'function') return null;
  const events = store.listAudit({ region, entityId: 'matrix' }) || [];
  const applied = events.filter((event) => String(event.action || '').startsWith('CONFIG_'));
  const at = applied.length ? applied[applied.length - 1].at : null;
  if (!at) return null;
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * Describe the value band from the levels themselves.
 *
 * The sheet does not carry a band table — it carries a threshold per level — so the band a
 * request falls into is derived: the highest threshold it has reached, up to the next one.
 * Kept because the reviewer and the reports both want to say "up to $25,000" rather than
 * reprinting the whole ladder.
 */
function bandFromLevels(levels, totalUsd, matrix) {
  const thresholds = [...new Set(
    (levels || [])
      .filter((level) => level.kind === 'APPROVER')
      .map((level) => Number(level.applies_from_usd) || 0)
  )].sort((a, b) => a - b);
  if (!thresholds.length) return null;

  const value = Number(totalUsd) || 0;
  const floor = [...thresholds].reverse().find((t) => value >= t) ?? thresholds[0];
  const next = thresholds.find((t) => t > floor) ?? null;
  const ceiling = next ?? matrix?.band_ceiling_usd ?? null;

  const applied = (levels || [])
    .filter((level) => level.kind === 'APPROVER' && (Number(level.applies_from_usd) || 0) <= value)
    .map((level) => level.code);

  return {
    band: floor > 0 ? `ABOVE_${floor}` : 'BASE',
    min_usd: floor || null,
    max_usd: ceiling,
    levels: applied,
    label: bandLabel({ min_usd: floor || null, max_usd: ceiling, band: floor > 0 ? `Above ${floor}` : 'Base' }),
  };
}

/**
 * The people to tell once the chain completes — customer service, who do the SAP work.
 *
 * Deliberately not steps. Putting them in the chain would mean a change to a CS name could
 * alter who approves something, and it would leave requests sitting "waiting on" somebody
 * who has nothing to decide.
 */
function informedFor(store, matrix, rows) {
  const out = [];
  const seen = new Set();
  const names = (key) => [...new Set((rows || []).flatMap((row) => row?.informed?.[key] || []))];
  for (const column of matrix.informed || []) {
    for (const name of names(column.key)) {
      // A cell that is already an address is a shared mailbox — LSG's customer service is
      // India_Orderservice@example.com — and it is used as written rather than looked up as
      // somebody's display name.
      const mailbox = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(name).trim());
      const user = mailbox
        ? store.findUser(String(name).trim())
        : store.findUserByName(name);
      const email = user?.email || (mailbox ? String(name).trim().toLowerCase() : null);
      const key = String(email || name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        role: column.key,
        title: column.title,
        name: user?.display_name || name,
        email,
        mailbox: mailbox || undefined,
        known: Boolean(email),
      });
    }
  }
  return out;
}

function bandLabel(band) {
  if (band.min_usd && band.max_usd) return `${usd(band.min_usd, { decimals: 0 })} – ${usd(band.max_usd, { decimals: 0 })}`;
  if (band.max_usd) return `Up to ${usd(band.max_usd, { decimals: 0 })}`;
  if (band.min_usd) return `Above ${usd(band.min_usd, { decimals: 0 })}`;
  return band.band;
}

/** One-line summary for the consequence text on the submit button. */
export function chainSummary(chain) {
  const active = chain.steps.filter((s) => s.status !== 'SKIPPED');
  if (!active.length) return null;
  return active.map((s, i) => `${s.level_code} ${s.assignee_name}${i === 0 ? '' : ''}`).join(' → ');
}

/**
 * Turn a computed chain into the steps stored on a request. Step 1 becomes CURRENT so
 * the request has somewhere to be the moment it is submitted.
 */
export function materialiseSteps(chain) {
  const steps = planSteps(chain);
  activateFirstStep({ steps });
  return steps;
}

/**
 * The chain as stored steps, with nobody holding it yet.
 *
 * Split out for the submit hold: a held request has a chain worked out and waiting, but no
 * current step — which is precisely what keeps it out of every inbox, out of the reminder
 * sweep, and unable to issue an action token, without a single one of those places needing
 * to learn what a hold is. `currentStep` returns null and they all do the right thing.
 */
export function planSteps(chain) {
  return (chain.steps || []).map((step) => ({ ...step }));
}

/** Hand the request to the first person who is actually being asked. */
export function activateFirstStep(request, nowIso = null) {
  const first = (request.steps || []).find((s) => s.status !== 'SKIPPED');
  if (!first) return null;
  first.status = 'CURRENT';
  if (nowIso) first.assigned_at = nowIso;
  return first;
}

/** The step currently awaiting a decision, if any. */
export function currentStep(request) {
  return (request.steps || []).find((s) => s.status === 'CURRENT') || null;
}

/** The next step that would become current after `seq` is approved. */
export function nextStepAfter(request, seq) {
  return (request.steps || [])
    .filter((s) => s.seq > seq && s.status === 'PENDING')
    .sort((a, b) => a.seq - b.seq)[0] || null;
}
