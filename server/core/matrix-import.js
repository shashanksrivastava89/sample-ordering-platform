/**
 * Approval matrix import — the sheet is the source of record.
 *
 * `Approval_Matrix_India.xlsx` is the agreed shape for every future update, and it is a
 * spreadsheet written for people rather than for a parser. Four things about it drive this
 * module, and each one is a decision that would otherwise be made wrongly and silently:
 *
 *   1. **The second row declares the value bands.** Under "Divisonal Head" it says
 *      `< $25000`; under "Director" and the finance partner, `> $25000 - < $100000`. So which
 *      levels a request needs is stated in the sheet, per column, not hardcoded here. Adding
 *      a level to the chain is then a column in the sheet, not a code change.
 *
 *   2. **Group, Sub Group and Region are merged cells.** They appear once and apply to every
 *      row beneath until the next value. Read literally, 49 of 51 rows have no group at all.
 *      They are forward-filled.
 *
 *   3. **Blank and "N/A" both mean "skip this level".** A name is an approver; anything
 *      else is the sheet saying this lane is one step shorter. The two spellings are
 *      recorded separately so the screen can show which one the author used, but they
 *      behave identically — the business asked for exactly that ("N/A or Blank means skip
 *      this level", comment on the August sheet).
 *
 *   4. **A requester can have several rows, and each one is a different lane.** The sheet
 *      leaves the requester cell blank on the continuation rows and merges it upward. Those
 *      rows are not headerless data to be skipped: they are alternative approval paths for
 *      the same person, and which one a request takes is decided as it goes.
 *
 *      This is the "fish bone" the business describes: wide on the left, narrowing to the
 *      right. Several people may be able to take the first step; whoever does decides who
 *      is asked next, because only the lanes they appear in are still live. A lane can also
 *      be shorter than its neighbour — an empty cell in one path and a name in the other.
 *
 *   5. **A cell can still name more than one person**, separated by a slash. Those are
 *      alternates within one lane: either may act and the lane does not branch.
 *
 * Customer Service columns are not approvers. They are the people told once approval is
 * complete, because they do the SAP work. They are imported as recipients, and a change to
 * them can never alter who approves anything.
 */

import { parseXlsx, writeXlsx, looksLikeXlsx } from './xlsx.js';
import { parseCsv, toCsv } from './csv.js';

/**
 * Column roles.
 *
 * `kind` is what the platform does with the column, and it is decided by the header rather
 * than by position, so a column can move without breaking the import.
 */
export const LEVEL_KIND = {
  /** The requester the row is about — the row's key, not a step. */
  REQUESTER: 'REQUESTER',
  /** The detailed first pass. One per row, may be N/A. */
  REVIEWER: 'REVIEWER',
  /** A step in the approval chain, gated by its band. */
  APPROVER: 'APPROVER',
  /** Told when approval completes. Never gates anything. */
  INFORMED: 'INFORMED',
  /** Group, sub-group, region, serial — context, not people. */
  CONTEXT: 'CONTEXT',
};

/**
 * Header patterns → column meaning.
 *
 * Matched loosely on purpose: the shipped sheet spells it "Divisonal", carries ➊➋➌ ordinals
 * in some headers, and a future edit may retitle "Div. Controller/Fin. Partner (A2)". The
 * import should survive a typo being fixed.
 */
const COLUMN_RULES = [
  { key: 'sr_no', kind: LEVEL_KIND.CONTEXT, canonical: 'Sr. No', match: /^sr\.?\s*no/i },
  { key: 'group', kind: LEVEL_KIND.CONTEXT, canonical: 'Group', match: /^group$/i, fill: true },
  { key: 'sub_group', kind: LEVEL_KIND.CONTEXT, canonical: 'Sub Group', match: /^sub\s*group/i, fill: true },
  { key: 'region_zone', kind: LEVEL_KIND.CONTEXT, canonical: 'Region', match: /^region/i, fill: true },
  {
    key: 'requester', kind: LEVEL_KIND.REQUESTER, canonical: '\u278a Sales Reps or Requester',
    match: /(sales\s*reps?|requester)/i,
  },
  {
    key: 'sales_admin', kind: LEVEL_KIND.REVIEWER, canonical: 'Sales Admin',
    match: /^sales\s*admin/i, title: 'Sales admin review',
  },
  {
    key: 'L1_sales_manager', kind: LEVEL_KIND.APPROVER, canonical: '\u278b Sales Manager',
    match: /sales\s*manager/i, code: 'L1', title: 'Sales manager',
  },
  // The shipped sheet spells it "Divisonal". Matching both spellings means fixing the typo
  // upstream does not silently drop the level - which is what happened while writing this.
  {
    key: 'L2_divisional_head', kind: LEVEL_KIND.APPROVER, canonical: '\u278c Divisional Head',
    match: /divis?i?onal\s*head/i, code: 'L2', title: 'Divisional head',
  },
  {
    key: 'L3_director', kind: LEVEL_KIND.APPROVER, canonical: 'Director',
    match: /^director/i, code: 'L3', title: 'Director',
  },
  {
    key: 'L3_fin_partner_A2', kind: LEVEL_KIND.APPROVER, canonical: 'Div. Controller/Fin. Partner (A2)',
    match: /(controller|fin\.?\s*partner)/i, code: 'L3F', title: 'Finance partner',
  },
  {
    key: 'cs_rep', kind: LEVEL_KIND.INFORMED, canonical: 'Customer Service Rep',
    match: /customer\s*service\s*rep/i, title: 'Customer service rep',
  },
  // The August sheet heads this column "Customer Service Manager"; earlier ones said
  // "Admin". Both are accepted and both normalise to one column, because the platform having
  // two names for the same desk is how a level ends up imported twice or not at all.
  {
    key: 'cs_admin', kind: LEVEL_KIND.INFORMED, canonical: 'Customer Service Admin',
    match: /customer\s*service\s*(admin|manager|mgr)/i, title: 'Customer service admin',
  },
];

/**
 * The column that marks a row for removal in a partial upload.
 *
 * Same spelling and same meaning as the product and customer feeds (see
 * seed/sync_sources.json): one vocabulary for every dataset, so a steward learns it once.
 */
export const OPERATION_COLUMN = '_op';

/**
 * The header row an export writes.
 *
 * This is the half of the round-trip promise that is easy to get wrong. Reading is
 * deliberately tolerant - "Divisonal", "Customer Service Manager", missing ordinals all
 * parse - but writing is not, because an export whose headers drift from the canonical set
 * is an export that reimports as a different sheet. One declaration, both directions.
 */
export function canonicalHeaders() {
  return [...COLUMN_RULES.map((rule) => rule.canonical), OPERATION_COLUMN];
}

/**
 * A cell that says "skip this level".
 *
 * The same meaning as an empty cell — the business was explicit about that — but written
 * deliberately rather than left blank, which is worth keeping so the sheet can be handed
 * back looking as it arrived.
 */
const NOT_APPLICABLE = /^(n\/?a|na|none|not\s*applicable|-{1,2})$/i;

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/**
 * Is this cell an address rather than a person?
 *
 * The LSG customer-service column now reads India_Orderservice@example.com - a shared
 * mailbox, not somebody's name. It has to survive as written: deriving an address from it
 * the way a display name is derived produces indiaorderserviceacme.com@example.com, which
 * routes the completed-approval handoff into nowhere.
 */
export function isMailbox(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(value));
}

/**
 * Split a cell that names several people.
 * "Gogan Boylan/Hritik Bowman" → ['Gogan Boylan', 'Hritik Bowman'].
 * Commas and ampersands are accepted too, because a hand-maintained sheet will use them.
 */
export function splitPeople(value) {
  const text = clean(value);
  // A lone address is one recipient, not several. Splitting on a bare "and" would cut
  // sales.and.marketing@example.com into three, so the whole-cell case is settled first and
  // the word forms require surrounding space.
  if (isMailbox(text)) return [text];
  return text
    .split(/\s*[/,&]\s*|\s+(?:or|and)\s+/i)
    .map(clean)
    .filter(Boolean);
}

/**
 * Read "< $25000" or "> $25000 - < $100000" into a band.
 * A column with no band label applies to every request.
 */
export function parseBand(label) {
  const text = clean(label);
  if (!text) return { min_usd: null, max_usd: null, label: null };

  const numbers = [...text.matchAll(/\$?\s*([\d,]+(?:\.\d+)?)/g)]
    .map((m) => Number(m[1].replace(/,/g, '')))
    .filter((n) => Number.isFinite(n));

  if (numbers.length === 0) return { min_usd: null, max_usd: null, label: text };
  if (numbers.length === 1) {
    // A single bound: "< $25000" is a ceiling, "> $25000" is a floor.
    const isFloor = /^[^<]*>/.test(text);
    return isFloor
      ? { min_usd: numbers[0], max_usd: null, label: text }
      : { min_usd: null, max_usd: numbers[0], label: text };
  }
  const [a, b] = numbers;
  return { min_usd: Math.min(a, b), max_usd: Math.max(a, b), label: text };
}

/** Match a header to its rule. Unknown columns are kept as context, never dropped. */
function classify(header) {
  const rule = COLUMN_RULES.find((r) => r.match.test(header));
  if (rule) return { ...rule, header };
  return {
    key: clean(header).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
    kind: LEVEL_KIND.CONTEXT,
    header,
    unknown: true,
  };
}

/**
 * Parse the workbook (or CSV) into the matrix the platform stores.
 *
 * @param {Buffer|string} input xlsx buffer or csv text
 * @param {{region: string}} options
 * @returns {{levels: object[], rows: object[], columns: object[], warnings: object[], stats: object}}
 */
export function parseMatrixSheet(input, { region = 'IN' } = {}) {
  const parsed = typeof input === 'string' ? parseCsv(input) : parseXlsx(input);
  const { headers, rows: raw } = parsed;
  if (!headers?.length) throw new Error('That file has no header row.');

  const columns = headers.map(classify);
  const headerNotes = columns
    .filter((c) => c.canonical && clean(c.header) !== c.canonical)
    .map((c) => ({
      code: 'HEADER_ALIAS',
      field: c.key,
      message: `Column "${c.header}" was read as "${c.canonical}".`,
    }));

  const requesterColumn = columns.find((c) => c.kind === LEVEL_KIND.REQUESTER);
  if (!requesterColumn) {
    throw new Error(
      'No requester column found. The sheet needs a column naming the sales rep or requester.'
    );
  }

  // --- the band row ----------------------------------------------------------
  // Row one carries the value bands rather than data. It is recognised by having no
  // requester name in it, so a sheet that drops the band row still imports.
  const hasBandRow = raw.length > 0 && !clean(raw[0][requesterColumn.header]);
  const bandRow = hasBandRow ? raw[0] : null;
  const dataRows = hasBandRow ? raw.slice(1) : raw;

  const levels = columns
    .filter((c) => c.kind === LEVEL_KIND.APPROVER || c.kind === LEVEL_KIND.REVIEWER)
    .map((c, index) => {
      const band = parseBand(bandRow ? bandRow[c.header] : null);
      return {
        key: c.key,
        header: c.header,
        kind: c.kind,
        code: c.code || (c.kind === LEVEL_KIND.REVIEWER ? 'SA' : `L${index}`),
        title: c.title || clean(c.header),
        seq: index + 1,
        band,
        // --- how the band label is read -------------------------------------
        //
        // The sheet writes "< $25000" under Divisional Head and "> $25000 - < $100000"
        // under Director and the finance partner. That is read *cumulatively*: value
        // decides how far up the chain a request goes, and a bigger order adds levels
        // rather than swapping them. So a level applies from the floor of its band
        // upwards, and Divisional Head — whose label is only a ceiling — applies from zero.
        //
        // The alternative reading, that a level applies *only* inside its band, would mean
        // a $30,000 order skips the Divisional Head entirely. That is not how an approval
        // ladder normally works and it is not what the previous agreed configuration said,
        // so it is not the default here. It is recorded as a named interpretation rather
        // than buried in an inequality, because it decides who signs and the sheet alone
        // does not settle it.
        applies_from_usd: band.min_usd ?? 0,
        // The top of the last band is where the agreed path runs out, not where the level
        // stops applying. Carried through so the >$100k gap stays visible.
        band_ceiling_usd: band.max_usd ?? null,
      };
    });

  const informed = columns
    .filter((c) => c.kind === LEVEL_KIND.INFORMED)
    .map((c) => ({ key: c.key, header: c.header, title: c.title || clean(c.header) }));

  // --- the rows --------------------------------------------------------------
  const fill = {};
  const warnings = [];
  const out = [];
  const removals = [];

  // The requester of the block currently being read. A continuation row inherits it: the
  // sheet merges the cell upward and leaves the rows beneath it empty.
  let block = null;
  let lane = 0;

  dataRows.forEach((row, index) => {
    const sheetRow = index + (hasBandRow ? 3 : 2); // 1-based, plus the header
    const record = { sheet_row: sheetRow, region };

    for (const column of columns) {
      const value = clean(row[column.header]);
      if (column.fill) {
        // Merged cell: carry the last value down.
        if (value) fill[column.key] = value;
        record[column.key] = fill[column.key] || null;
        continue;
      }
      if (column.kind === LEVEL_KIND.CONTEXT) {
        record[column.key] = value || null;
      }
    }

    /*
      Whose row is this?

      A name starts a new block. A blank continues the one above — that is how the sheet
      writes a second lane for the same person, with the requester cell merged upward. And a
      blank with nothing else in it is just an empty row at the foot of the sheet.

      Getting this wrong in either direction is bad in a specific way: read a continuation as
      its own requester and it routes for nobody; read a trailing blank as a continuation and
      the last person on the sheet gains a lane with no approvers in it.
    */
    const named = clean(row[requesterColumn.header]);
    const hasLevelData = levels.some((level) => clean(row[level.header]))
      || informed.some((column) => clean(row[column.header]));

    if (named) {
      block = named;
      lane = 0;
    } else if (block && hasLevelData) {
      lane += 1;
    } else {
      if (hasLevelData) {
        warnings.push({
          sheet_row: sheetRow,
          code: 'NO_REQUESTER',
          message: 'Row has approvers but no requester above it, and was skipped.',
        });
      }
      return;
    }

    record.requester = block;
    record.lane = lane;

    // An explicit removal in a partial upload. Same column and same spelling as the
    // product and customer feeds, so one rule covers every dataset.
    const operation = clean(row[OPERATION_COLUMN]).toUpperCase();
    record.operation = /^(D|X|DELETE|REMOVE)$/.test(operation) ? 'REMOVE' : null;

    // Levels: a name, a skip, or not applicable.
    record.levels = {};
    for (const level of levels) {
      const value = clean(row[level.header]);

      // Blank and "N/A" are one state with two spellings. They used to be two states, on the
      // reading that "N/A" said the level did not exist while a blank said it was skipped —
      // a distinction the business has since said it does not make. `notation` keeps which
      // one the author wrote so the sheet can be handed back as it came, and so the screen
      // can say "the sheet says N/A" rather than inventing an emptiness.
      if (!value || NOT_APPLICABLE.test(value)) {
        record.levels[level.key] = {
          state: 'SKIPPED',
          people: [],
          notation: value ? 'N/A' : 'BLANK',
        };
        continue;
      }
      /*
        Every named cell is final.

        The sheet used to carry a third state: red text, meaning the business had not settled
        on the name. It was imported, flagged in the console, chipped on the chain preview and
        carried across uploads so an export-edit-upload round trip could not quietly promote
        it. All of that is gone as of 25 Aug — the matrix is followed as written, so a name in
        a cell routes and there is nothing to hedge. Whether a name is agreed is a
        conversation to have before the sheet is uploaded.
      */
      record.levels[level.key] = { state: 'NAMED', people: splitPeople(value) };
    }

    record.informed = {};
    for (const column of informed) {
      record.informed[column.key] = splitPeople(row[column.header]);
    }

    if (record.operation === 'REMOVE') {
      removals.push(record);
      return;
    }
    out.push(record);
  });

  // The highest ceiling any level declares. Above it the sheet says nothing, which is the
  // open question the platform already refuses to guess at rather than routing blind.
  const topCeiling = levels
    .map((level) => level.band_ceiling_usd)
    .filter((value) => Number.isFinite(value))
    .reduce((max, value) => Math.max(max, value), 0) || null;

  warnings.push(...headerNotes);

  if (removals.length) {
    warnings.push({
      code: 'MARKED_FOR_REMOVAL',
      count: removals.length,
      message: `${removals.length} rows are marked "${OPERATION_COLUMN}=D" and will be removed: `
        + `${removals.map((r) => r.requester).join(', ')}.`,
    });
  }

  return {
    region,
    removals,
    levels,
    informed,
    band_interpretation: 'CUMULATIVE',
    band_ceiling_usd: topCeiling,
    columns: columns.map(({ match, ...rest }) => rest),
    rows: out,
    warnings,
    stats: {
      rows: out.length,
      skipped: warnings.length,
      groups: [...new Set(out.map((r) => r.group).filter(Boolean))],
      sub_groups: [...new Set(out.map((r) => r.sub_group).filter(Boolean))],
      zones: [...new Set(out.map((r) => r.region_zone).filter(Boolean))],
      people: peopleIn(out).length,
    },
  };
}

/**
 * Turn a stored matrix back into the sheet it came from.
 *
 * The load-bearing half of "export, change a cell, upload". Two things are deliberate:
 *
 *   - Group, Sub Group and Region are written on **every** row. The sheet merges them and
 *     the reader forward-fills, but an export that merged would mean editing one row's zone
 *     silently changed every row below it.
 *   - Sr. No is renumbered rather than preserved. It repeats in the source and is not an
 *     identity - the diff keys on group + sub-group + zone + requester - so carrying a stale
 *     number through would only invite someone to trust it.
 *
 * @returns {string[][]} header row, band row, then one row per matrix row
 */
export function matrixToGrid(matrix) {
  const headers = canonicalHeaders();
  const levels = matrix.levels || [];
  const informed = matrix.informed || [];
  const byKey = new Map(COLUMN_RULES.map((rule) => [rule.key, rule.canonical]));

  const blank = () => headers.map(() => '');
  const put = (row, canonical, value) => {
    const at = headers.indexOf(canonical);
    if (at >= 0) row[at] = value ?? '';
  };

  const bandRow = blank();
  for (const level of levels) put(bandRow, byKey.get(level.key), level.band?.label || '');

  const dataRows = (matrix.rows || []).map((record, index) => {
    const row = blank();
    put(row, 'Sr. No', String(index + 1));
    put(row, 'Group', record.group);
    put(row, 'Sub Group', record.sub_group);
    put(row, 'Region', record.region_zone);
    // The requester is written on the first lane only, and left blank on the rest.
    //
    // This is the one column the export does not flatten, and it is deliberate: a blank
    // requester is the sheet's own grammar for "another lane for the person above". Writing
    // the name on every row would read back as one requester per row, each with a single
    // lane, and the branching would be gone. Group and zone are flattened precisely because
    // they carry no such meaning.
    put(row, byKey.get('requester'), (record.lane ?? 0) === 0 ? record.requester : '');
    for (const level of levels) {
      put(row, byKey.get(level.key), describeCell(record.levels?.[level.key]));
    }
    for (const column of informed) {
      put(row, byKey.get(column.key), (record.informed?.[column.key] || []).join('/'));
    }
    return row;
  });

  return [headers, bandRow, ...dataRows];
}

/** The matrix as the .xlsx a steward downloads, edits, and uploads back. */
export function matrixToXlsx(matrix) {
  return writeXlsx(matrixToGrid(matrix), { sheetName: 'Approval Matrix' });
}

/** The same grid as CSV, for anyone who would rather not open Excel. */
export function matrixToCsv(matrix) {
  const [headers, ...rows] = matrixToGrid(matrix);
  return toCsv(rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]]))), headers);
}

/**
 * The domain an approver's account has to be in.
 *
 * Not an identity value — no tenant, no client id, nothing ADC scans for — but it is the one
 * thing that separates "an address" from "an address at this company". A sheet naming a
 * personal address would parse perfectly and route approvals outside Acme.
 */
const APPROVER_DOMAIN = 'example.com';

/**
 * Can every person the sheet names actually approve something?
 *
 * The sheet identifies people by address now rather than by display name. That was the
 * business's call and it is the right one: two people share a name eventually, and an
 * address is the same identifier Entra will check when mail-based approval is wired up.
 *
 * Four ways a cell can be wrong, and they need different fixes, so they are reported
 * separately rather than as one "invalid person":
 *
 *   NOT_AN_EMAIL       somebody typed a name — the old format
 *   WRONG_DOMAIN       an address, but not a Acme one
 *   NO_ACCOUNT         a Acme address with no account in the platform
 *   NO_APPROVER_ACCESS an account that exists but cannot approve anything
 *
 * The last two are what "verified as real people who can approve" means today: checked
 * against the platform's own directory. When the Graph adapter is provisioned the same
 * function asks it instead, and nothing above here changes — see directory-port.js.
 */
export function validateMatrixPeople(store, matrix) {
  const problems = [];
  const seen = new Map();

  /**
   * @param {string} value the cell text
   * @param {boolean} mustApprove whether this column decides anything
   *
   * Customer service are told when approval completes and approve nothing, so they need an
   * account and nothing more. Requiring approver access of them would fail every row in the
   * sheet for a reason that is not true.
   */
  const check = (value, mustApprove) => {
    const text = clean(value);
    const key = `${mustApprove ? 'approve' : 'notify'}:${text}`;
    if (seen.has(key)) return seen.get(key);

    let verdict = null;
    if (!isMailbox(text)) {
      verdict = {
        code: 'NOT_AN_EMAIL',
        message: `"${text}" is a name, not an address. The sheet identifies people by their `
          + 'Acme address so the platform can tell two people with the same name apart.',
      };
    } else if (!text.toLowerCase().endsWith(`@${APPROVER_DOMAIN}`)) {
      verdict = {
        code: 'WRONG_DOMAIN',
        message: `${text} is not a ${APPROVER_DOMAIN} address. Approvals cannot be routed `
          + 'outside Acme.',
      };
    } else {
      const user = store.findUser(text);
      if (!user) {
        verdict = {
          code: 'NO_ACCOUNT',
          message: `${text} has no account in the platform, so nothing can be sent to them.`,
        };
      } else if (mustApprove && typeof store.canApprove === 'function' && !store.canApprove(text)) {
        verdict = {
          code: 'NO_APPROVER_ACCESS',
          message: `${text} has an account but no role that can approve a request.`,
        };
      }
    }

    seen.set(key, verdict);
    return verdict;
  };

  const levelTitle = (key) => (key === 'requester' ? 'Requester'
    : matrix.levels?.find((l) => l.key === key)?.title
      || matrix.informed?.find((i) => i.key === key)?.title
      || key);

  const note = (row, key, person, verdict) => {
    if (!verdict) return;
    problems.push({
      sheet_row: row.sheet_row,
      requester: row.requester,
      lane: row.lane ?? 0,
      field: key,
      label: levelTitle(key),
      value: person,
      ...verdict,
    });
  };

  for (const row of matrix.rows || []) {
    // The requester is a person too, and identified the same way — but they raise requests
    // rather than approve them, so approver access is not asked of them.
    note(row, 'requester', row.requester, check(row.requester, false));

    for (const [key, cell] of Object.entries(row.levels || {})) {
      for (const person of cell.people || []) note(row, key, person, check(person, true));
    }
    for (const [key, list] of Object.entries(row.informed || {})) {
      for (const person of list) note(row, key, person, check(person, false));
    }
  }

  return { problems, ok: problems.length === 0 };
}

/** Every distinct person named anywhere in the matrix, approvers and informed alike. */
export function peopleIn(rows) {
  const names = new Set();
  for (const row of rows) {
    if (row.requester) names.add(row.requester);
    for (const entry of Object.values(row.levels || {})) {
      for (const person of entry.people || []) names.add(person);
    }
    for (const list of Object.values(row.informed || {})) {
      for (const person of list) names.add(person);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Where a person appears, so a rename can be previewed before it is applied.
 * @returns {Array<{sheet_row: number, requester: string, field: string, label: string}>}
 */
export function occurrences(matrix, name) {
  const target = clean(name).toLowerCase();
  if (!target) return [];
  const found = [];
  const labelFor = (key) => matrix.levels.find((l) => l.key === key)?.title
    || matrix.informed.find((i) => i.key === key)?.title
    || key;

  for (const row of matrix.rows || []) {
    if (clean(row.requester).toLowerCase() === target) {
      found.push({ sheet_row: row.sheet_row, requester: row.requester, field: 'requester', label: 'Requester' });
    }
    for (const [key, entry] of Object.entries(row.levels || {})) {
      if ((entry.people || []).some((p) => clean(p).toLowerCase() === target)) {
        found.push({ sheet_row: row.sheet_row, requester: row.requester, field: key, label: labelFor(key) });
      }
    }
    for (const [key, list] of Object.entries(row.informed || {})) {
      if (list.some((p) => clean(p).toLowerCase() === target)) {
        found.push({ sheet_row: row.sheet_row, requester: row.requester, field: key, label: labelFor(key) });
      }
    }
  }
  return found;
}

/**
 * Replace one person with another everywhere they appear.
 *
 * The common maintenance job by a wide margin: somebody leaves and their successor inherits
 * every row they were named in. Doing that by hand across 51 rows and six columns is how a
 * chain ends up half-migrated, so it is one operation with one audit record.
 *
 * Returns a new matrix; the input is not modified.
 *
 * @param {object} matrix
 * @param {{from: string, to: string, fields?: string[]}} options
 *   fields — restrict to these columns; omit to replace everywhere including as requester.
 */
export function replacePerson(matrix, { from, to, fields = null }) {
  const target = clean(from).toLowerCase();
  const next = clean(to);
  if (!target) throw new Error('Say who is being replaced.');
  if (!next) throw new Error('Say who replaces them.');

  const allowed = fields && fields.length ? new Set(fields) : null;
  let replacements = 0;

  const rows = (matrix.rows || []).map((row) => {
    const copy = { ...row, levels: {}, informed: {} };

    if ((!allowed || allowed.has('requester')) && clean(row.requester).toLowerCase() === target) {
      copy.requester = next;
      replacements += 1;
    }

    for (const [key, entry] of Object.entries(row.levels || {})) {
      if (allowed && !allowed.has(key)) { copy.levels[key] = entry; continue; }
      const people = (entry.people || []).map((person) => {
        if (clean(person).toLowerCase() !== target) return person;
        replacements += 1;
        return next;
      });
      // One person cannot appear twice in the same cell after a merge.
      copy.levels[key] = { ...entry, people: [...new Set(people)] };
    }

    for (const [key, list] of Object.entries(row.informed || {})) {
      if (allowed && !allowed.has(key)) { copy.informed[key] = list; continue; }
      const people = list.map((person) => {
        if (clean(person).toLowerCase() !== target) return person;
        replacements += 1;
        return next;
      });
      copy.informed[key] = [...new Set(people)];
    }

    return copy;
  });

  return { matrix: { ...matrix, rows }, replacements };
}

/**
 * Share of the live matrix whose removal in one upload demands a second look.
 * The same threshold the product and customer feeds use, for the same reason.
 */
export const MASS_CHANGE_RATIO = 0.2;

/**
 * Would applying this file remove so much of the matrix that it is probably a mistake?
 *
 * A file that drops most of the sheet is far more likely to be a partial export somebody
 * saved over the top than a real reorganisation. It is still allowed - reorganisations
 * happen - but never in one click, and the reason says what it would do.
 *
 * @returns {string|null} the reason to hold it for review, or null to let it through
 */
export function massChangeReason(live, diff) {
  const liveRows = (live?.rows || []).length;
  if (!liveRows) return null;
  const removed = diff?.summary?.removed || 0;
  if (removed <= Math.max(5, liveRows * MASS_CHANGE_RATIO)) return null;
  return `This file would remove ${removed} of ${liveRows} rows from the approval matrix. `
    + 'That usually means a partial export was uploaded over the full sheet. Check the file, '
    + 'then apply it deliberately if the removals are intended.';
}

/**
 * Row identity, everywhere.
 *
 * Sr. No repeats in the source and is not an identity. Group + sub-group + zone + requester
 * is, and it is the same key the diff, the carry-forward and the upload's removal detection
 * all use - one definition, so they cannot drift apart and disagree about which row is which.
 */
export function rowKey(row) {
  // The lane ordinal is part of the identity, because one requester now has several rows and
  // they are not interchangeable. Ordinal rather than "whoever is named first": a lane whose
  // first approver is replaced is the same lane with a new person in it, and reporting that
  // as a removal plus an addition would hide the one thing the reader wants to see.
  return [row.group, row.sub_group, row.region_zone, row.requester, row.lane ?? 0]
    .map((part) => clean(part).toLowerCase()).join(' | ');
}

/**
 * What changed between the live matrix and an uploaded one.
 *
 * Keyed on group + sub-group + zone + requester rather than the sheet's Sr. No, which
 * repeats and is not an identity. Reported per cell, because "40 rows changed" is not
 * something anyone can approve — "Ranbir Barrqushi replaced Sayanta Dhar as sales manager on
 * four East rows" is.
 */
export function diffMatrix(live, next) {
  const before = new Map((live?.rows || []).map((row) => [rowKey(row), row]));
  const after = new Map((next?.rows || []).map((row) => [rowKey(row), row]));

  const added = [];
  const removed = [];
  const changed = [];

  for (const [key, row] of after) {
    if (!before.has(key)) { added.push(row); continue; }
    const was = before.get(key);
    const cells = [];
    for (const level of next.levels || []) {
      const a = describeCell(was.levels?.[level.key]);
      const b = describeCell(row.levels?.[level.key]);
      if (a !== b) cells.push({ field: level.key, label: level.title, from: a, to: b });
    }
    for (const column of next.informed || []) {
      const a = (was.informed?.[column.key] || []).join(', ');
      const b = (row.informed?.[column.key] || []).join(', ');
      if (a !== b) cells.push({ field: column.key, label: column.title, from: a, to: b });
    }
    if (cells.length) changed.push({ row, cells });
  }
  for (const [key, row] of before) {
    if (!after.has(key)) removed.push(row);
  }

  // A level appearing or disappearing is a structural change, called out separately —
  // it alters every row at once and deserves more than a cell diff.
  const levelsBefore = (live?.levels || []).map((l) => l.key);
  const levelsAfter = (next?.levels || []).map((l) => l.key);
  const levelsAdded = levelsAfter.filter((k) => !levelsBefore.includes(k));
  const levelsRemoved = levelsBefore.filter((k) => !levelsAfter.includes(k));

  return {
    added,
    removed,
    changed,
    levels_added: levelsAdded,
    levels_removed: levelsRemoved,
    summary: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      cells: changed.reduce((n, entry) => n + entry.cells.length, 0),
      structural: levelsAdded.length + levelsRemoved.length,
    },
  };
}

function describeCell(entry) {
  if (!entry) return '';
  // Written back the way the author wrote it. The two spellings mean the same thing to the
  // routing engine, and the sheet is still theirs.
  if (entry.state === 'SKIPPED') return entry.notation === 'N/A' ? 'N/A' : '';
  return (entry.people || []).join(', ');
}
