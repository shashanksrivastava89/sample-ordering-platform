/**
 * What changed between one round and the next.
 *
 * An approver being asked a second time has one question: what is different. Answering it
 * with "the requester says they fixed the city" is a promise; answering it with the two
 * values side by side is evidence. The note and the diff are both shown, because the note
 * says what they meant to change and this says what they did.
 *
 * Isomorphic: rendered on screen, in the approval mail and on the email decision page from
 * one computation. No Node built-ins, no DOM.
 *
 * Field order follows the template, not the object. Objects preserve insertion order, which
 * means a diff would list fields in whatever order they were last patched — so two people
 * making the same edit would see it described differently.
 */

const NOT_SET = ['', null, undefined];

/** Empty, null and undefined are the same answer: nobody said. */
function same(a, b) {
  const left = typeof a === 'string' ? a.trim() : a;
  const right = typeof b === 'string' ? b.trim() : b;
  if (NOT_SET.includes(left) && NOT_SET.includes(right)) return true;
  if (typeof left === 'number' || typeof right === 'number') {
    return Number(left) === Number(right);
  }
  return String(left ?? '') === String(right ?? '');
}

const clean = (value) => (NOT_SET.includes(value) ? null : value);

/**
 * @param {object|null} prev  content of the previous round (see rounds.js contentOf)
 * @param {object} next       content of the round about to start
 * @param {object} [options]
 *   headerLabels  [{key, labelKey, type}] in template order — decides which header fields
 *                 are compared and what they are called
 * @returns {Array<{key, kind, change, labelKey, labelVars, type, before, after}>}
 *   kind    'purpose' | 'header' | 'line' | 'attachment' | 'total'
 *   change  'CHANGED' | 'ADDED' | 'REMOVED'
 *   type    'text' | 'date' | 'inr' | 'qty' — how to render the two values
 */
export function diffContent(prev, next, { headerLabels = [] } = {}) {
  // Round 1 has nothing to compare against, and "everything is new" is not a useful answer.
  if (!prev || !next) return [];

  const out = [];

  if (!same(prev.purpose, next.purpose)) {
    out.push({
      key: 'purpose',
      kind: 'purpose',
      change: 'CHANGED',
      labelKey: 'round.diffPurpose',
      type: 'text',
      before: clean(prev.purpose),
      after: clean(next.purpose),
    });
  }

  for (const field of headerLabels) {
    const before = prev.header?.[field.key];
    const after = next.header?.[field.key];
    if (same(before, after)) continue;
    out.push({
      key: field.key,
      kind: 'header',
      change: NOT_SET.includes(before) ? 'ADDED' : NOT_SET.includes(after) ? 'REMOVED' : 'CHANGED',
      labelKey: field.labelKey,
      type: field.type === 'date' ? 'date' : 'text',
      before: clean(before),
      after: clean(after),
    });
  }

  /*
    Lines are keyed by product code, not by position.

    Removing item 2 from a list of four otherwise reports three changes and a deletion, which
    describes the array rather than the order. Two lines for the same product on one request
    is rare and is treated as one entry — reporting it as an add and a remove would be worse
    than slightly imprecise.
  */
  const byCode = (lines) => new Map((lines || []).map((line) => [String(line.product_code || ''), line]));
  const before = byCode(prev.lines);
  const after = byCode(next.lines);

  for (const [index, line] of (next.lines || []).entries()) {
    const code = String(line.product_code || '');
    const old = before.get(code);
    const vars = { n: index + 1, code };

    if (!old) {
      out.push({
        key: `line:${code}`,
        kind: 'line',
        change: 'ADDED',
        labelKey: 'round.diffLineAdded',
        labelVars: vars,
        type: 'qty',
        before: null,
        after: describeLine(line),
      });
      continue;
    }
    if (!same(old.qty, line.qty) || !same(old.unit_price_inr, line.unit_price_inr)
        || !same(old.description, line.description)) {
      out.push({
        key: `line:${code}`,
        kind: 'line',
        change: 'CHANGED',
        labelKey: 'round.diffLine',
        labelVars: vars,
        type: 'qty',
        before: describeLine(old),
        after: describeLine(line),
      });
    }
  }

  for (const [code, line] of before) {
    if (after.has(code)) continue;
    out.push({
      key: `line:${code}`,
      kind: 'line',
      change: 'REMOVED',
      labelKey: 'round.diffLineRemoved',
      labelVars: { code },
      type: 'qty',
      before: describeLine(line),
      after: null,
    });
  }

  const prevFiles = new Set(prev.attachments || []);
  const nextFiles = new Set(next.attachments || []);
  for (const name of nextFiles) {
    if (prevFiles.has(name)) continue;
    out.push({
      key: `file:${name}`,
      kind: 'attachment',
      change: 'ADDED',
      labelKey: 'round.diffAttachment',
      labelVars: { name },
      type: 'text',
      before: null,
      after: name,
    });
  }
  for (const name of prevFiles) {
    if (nextFiles.has(name)) continue;
    out.push({
      key: `file:${name}`,
      kind: 'attachment',
      change: 'REMOVED',
      labelKey: 'round.diffAttachment',
      labelVars: { name },
      type: 'text',
      before: name,
      after: null,
    });
  }

  // Last, and always last: it is the consequence of everything above, and it is the one an
  // approver checks against the band they are approving under.
  if (!same(prev.totals?.inr, next.totals?.inr)) {
    out.push({
      key: 'total',
      kind: 'total',
      change: 'CHANGED',
      labelKey: 'round.diffTotal',
      type: 'inr',
      before: clean(prev.totals?.inr),
      after: clean(next.totals?.inr),
    });
  }

  return out;
}

/** "4 × 12,500" — quantity and unit price together, because they move together. */
function describeLine(line) {
  const qty = line.qty ?? '—';
  const price = line.unit_price_inr ?? '—';
  return `${qty} × ${price}`;
}

/** Header fields in template order, for `headerLabels`. */
export function headerLabelsFrom(template) {
  return (template?.schema?.header_fields || []).map((field) => ({
    key: field.key,
    labelKey: field.labelKey,
    type: field.type,
  }));
}
