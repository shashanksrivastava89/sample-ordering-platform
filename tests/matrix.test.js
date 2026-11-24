/**
 * Approval matrix import.
 *
 * The workbook is the agreed format for every future update, and it is written for people:
 * merged cells, a band row, a typo in a header, several names in one cell, "N/A" meaning one
 * thing and an empty cell meaning another. Each of those is a decision that would otherwise
 * be made wrongly and silently, so each has a test — including against the real file, so a
 * change to the parser that breaks the actual sheet fails here rather than in production.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

import {
  parseMatrixSheet, parseBand, splitPeople, replacePerson, occurrences,
  peopleIn, diffMatrix, LEVEL_KIND,
} from '../server/core/matrix-import.js';

const SHEET = 'Approval_Matrix_India.xlsx';

/** A minimal sheet in the agreed shape, as CSV — enough to exercise every rule. */
const CSV = [
  'Sr. No,Group,Sub Group,Region,➊ Sales Reps or Requester,Sales Admin,➋ Sales Manager,➌ Divisonal Head,Director,Customer Service Admin',
  ',,,,,,,< $25000,> $25000 - < $100000,',
  '1,LSG,Sales,South,Alice Requester,Sam Admin,Mgr One,Head One,Dir One,CS One',
  '2,,,,Bob Requester,Sam Admin,Mgr One,,Dir One,CS One',
  '3,,,East,Carol Requester,N/A,Mgr Two,Head One,Dir One,CS One',
  '4,CDG,FAS,West,Dan Requester,Pat A/Pat B,Mgr Three,Head Two,Dir Two,CS One',
].join('\n');

describe('reading the band row', () => {
  test('a ceiling, a floor, and a range', () => {
    assert.deepEqual(parseBand('< $25000'), { min_usd: null, max_usd: 25000, label: '< $25000' });
    assert.deepEqual(parseBand('> $25000'), { min_usd: 25000, max_usd: null, label: '> $25000' });
    assert.deepEqual(
      parseBand('> $25000 - < $100000'),
      { min_usd: 25000, max_usd: 100000, label: '> $25000 - < $100000' }
    );
  });

  test('commas in the number, and no band at all', () => {
    assert.equal(parseBand('< $1,000,000').max_usd, 1000000);
    assert.deepEqual(parseBand(''), { min_usd: null, max_usd: null, label: null });
    assert.deepEqual(parseBand(null), { min_usd: null, max_usd: null, label: null });
  });
});

describe('splitting a cell that names several people', () => {
  test('slash, comma, ampersand and the word or', () => {
    assert.deepEqual(splitPeople('Gogan Boylan/Hritik Bowman'), ['Gogan Boylan', 'Hritik Bowman']);
    assert.deepEqual(splitPeople('A One, B Two'), ['A One', 'B Two']);
    assert.deepEqual(splitPeople('A One & B Two'), ['A One', 'B Two']);
    assert.deepEqual(splitPeople('A One or B Two'), ['A One', 'B Two']);
  });

  test('one name, and nothing', () => {
    assert.deepEqual(splitPeople('Just One'), ['Just One']);
    assert.deepEqual(splitPeople('   '), []);
    assert.deepEqual(splitPeople(undefined), []);
  });
});

describe('parsing the sheet shape', () => {
  const matrix = parseMatrixSheet(CSV, { region: 'IN' });

  test('the band row is recognised and not read as data', () => {
    assert.equal(matrix.rows.length, 4, 'four requesters, not five rows');
    assert.ok(!matrix.rows.some((row) => !row.requester));
  });

  test('merged group, sub-group and zone are carried down', () => {
    assert.deepEqual(
      matrix.rows.map((row) => [row.group, row.sub_group, row.region_zone]),
      [
        ['LSG', 'Sales', 'South'],
        ['LSG', 'Sales', 'South'],
        ['LSG', 'Sales', 'East'],
        ['CDG', 'FAS', 'West'],
      ]
    );
  });

  test('levels come from the header, with their bands', () => {
    const byCode = Object.fromEntries(matrix.levels.map((l) => [l.code, l]));
    assert.equal(byCode.SA.kind, LEVEL_KIND.REVIEWER);
    assert.equal(byCode.L1.kind, LEVEL_KIND.APPROVER);
    // A level with only a ceiling applies from zero: value adds approvers, never removes.
    assert.equal(byCode.L2.applies_from_usd, 0);
    assert.equal(byCode.L3.applies_from_usd, 25000);
    assert.equal(matrix.band_ceiling_usd, 100000);
    assert.equal(matrix.band_interpretation, 'CUMULATIVE');
  });

  test('a misspelled header still matches its level', () => {
    // The shipped sheet says "Divisonal". Fixing that upstream must not drop the level.
    assert.ok(matrix.levels.some((l) => l.code === 'L2'));
  });

  test('blank and N/A are the same answer, written two ways', () => {
    /*
      They used to be different states, on the reading that "N/A" said the level did not
      exist while a blank said it was skipped. The business has said plainly that it does not
      make that distinction — "N/A or Blank means skip this level" — so the routing sees one
      state, and the spelling survives only so the sheet can be handed back as it came.
    */
    const [alice, bob, carol, dan] = matrix.rows;
    assert.deepEqual(alice.levels.L2_divisional_head, { state: 'NAMED', people: ['Head One'] });
    assert.deepEqual(bob.levels.L2_divisional_head,
      { state: 'SKIPPED', people: [], notation: 'BLANK' });
    assert.deepEqual(carol.levels.sales_admin,
      { state: 'SKIPPED', people: [], notation: 'N/A' });
    assert.deepEqual(dan.levels.sales_admin, { state: 'NAMED', people: ['Pat A', 'Pat B'] });
  });

  test('customer service is imported as informed, not as a level', () => {
    assert.ok(!matrix.levels.some((l) => l.key === 'cs_admin'));
    assert.ok(matrix.informed.some((i) => i.key === 'cs_admin'));
    assert.deepEqual(matrix.rows[0].informed.cs_admin, ['CS One']);
  });

  test('a row with no requester continues the one above it', () => {
    /*
      A blank requester used to mean a broken row. It now means "another lane for the person
      above" — the sheet merges the cell upward and leaves the rows beneath it empty, which
      is how one person gets two possible approval paths.
    */
    const withLane = `${CSV}\n5,,,,,Second Admin,Mgr One,Head One,Dir One,CS One`;
    const parsed = parseMatrixSheet(withLane, { region: 'IN' });

    assert.equal(parsed.rows.length, 5, 'the continuation row is data, not a gap');
    const lanes = parsed.rows.filter((r) => r.requester === 'Dan Requester');
    assert.equal(lanes.length, 2);
    assert.deepEqual(lanes.map((l) => l.lane), [0, 1]);
    assert.deepEqual(lanes[1].levels.sales_admin.people, ['Second Admin']);
    assert.equal(parsed.warnings.filter((w) => w.code === 'NO_REQUESTER').length, 0);
  });

  test('a stray row with nobody above it is still reported', () => {
    // The distinction that matters: a continuation belongs to a requester, and a row that
    // belongs to nobody is a mistake worth naming rather than routing.
    const orphan = [
      'Sr. No,Group,Sub Group,Region,\u278a Sales Reps or Requester,Sales Admin,\u278b Sales Manager',
      ',,,,,,',
      '1,,,,,Sam Admin,Mgr One',
    ].join('\n');
    const parsed = parseMatrixSheet(orphan, { region: 'IN' });
    assert.equal(parsed.rows.length, 0);
    assert.equal(parsed.warnings.filter((w) => w.code === 'NO_REQUESTER').length, 1);
  });

  test('a sheet with no requester column is refused with a reason', () => {
    assert.throws(
      () => parseMatrixSheet('Group,Region\nLSG,South', { region: 'IN' }),
      /requester column/i
    );
  });
});

describe('finding and replacing a person', () => {
  const matrix = parseMatrixSheet(CSV, { region: 'IN' });

  test('everyone named anywhere is listed once', () => {
    const people = peopleIn(matrix.rows);
    assert.ok(people.includes('Sam Admin'));
    assert.ok(people.includes('Pat B'));
    assert.ok(people.includes('Alice Requester'));
    assert.equal(new Set(people).size, people.length);
  });

  test('occurrences name the column, so a replacement can be checked first', () => {
    const where = occurrences(matrix, 'Sam Admin');
    assert.equal(where.length, 2);
    assert.ok(where.every((entry) => entry.field === 'sales_admin'));
    assert.deepEqual(where.map((e) => e.requester), ['Alice Requester', 'Bob Requester']);
  });

  test('replacing swaps every appearance and counts them', () => {
    const { matrix: next, replacements } = replacePerson(matrix, { from: 'Mgr One', to: 'Mgr New' });
    assert.equal(replacements, 2);
    assert.deepEqual(next.rows[0].levels.L1_sales_manager.people, ['Mgr New']);
    assert.deepEqual(next.rows[1].levels.L1_sales_manager.people, ['Mgr New']);
    // Untouched rows keep their own person.
    assert.deepEqual(next.rows[2].levels.L1_sales_manager.people, ['Mgr Two']);
    // And the original is not mutated.
    assert.deepEqual(matrix.rows[0].levels.L1_sales_manager.people, ['Mgr One']);
  });

  test('replacing works on a requester as well as an approver', () => {
    const { matrix: next, replacements } = replacePerson(matrix, {
      from: 'Alice Requester', to: 'Alice Married',
    });
    assert.equal(replacements, 1);
    assert.equal(next.rows[0].requester, 'Alice Married');
  });

  test('replacing one half of a shared cell leaves the other', () => {
    const { matrix: next } = replacePerson(matrix, { from: 'Pat A', to: 'Pat New' });
    assert.deepEqual(next.rows[3].levels.sales_admin.people, ['Pat New', 'Pat B']);
  });

  test('a merge that would duplicate somebody collapses instead', () => {
    // Replacing Pat A with Pat B must not leave "Pat B / Pat B".
    const { matrix: next } = replacePerson(matrix, { from: 'Pat A', to: 'Pat B' });
    assert.deepEqual(next.rows[3].levels.sales_admin.people, ['Pat B']);
  });

  test('a replacement can be limited to named columns', () => {
    const { matrix: next, replacements } = replacePerson(matrix, {
      from: 'Sam Admin', to: 'Other Admin', fields: ['L1_sales_manager'],
    });
    assert.equal(replacements, 0, 'Sam is not a sales manager anywhere');
    assert.deepEqual(next.rows[0].levels.sales_admin.people, ['Sam Admin']);
  });

  test('both names are required', () => {
    assert.throws(() => replacePerson(matrix, { from: '', to: 'X' }), /being replaced/i);
    assert.throws(() => replacePerson(matrix, { from: 'X', to: '  ' }), /replaces them/i);
  });
});

describe('diffing an update against what is live', () => {
  const live = parseMatrixSheet(CSV, { region: 'IN' });

  test('the same sheet twice is no change at all', () => {
    const again = parseMatrixSheet(CSV, { region: 'IN' });
    assert.deepEqual(diffMatrix(live, again).summary,
      { added: 0, removed: 0, changed: 0, cells: 0, structural: 0 });
  });

  test('a changed cell is reported by row, column, and both values', () => {
    const { matrix: next } = replacePerson(live, { from: 'Head One', to: 'Head New' });
    const diff = diffMatrix(live, next);
    assert.equal(diff.summary.changed, 2);
    const [first] = diff.changed;
    assert.deepEqual(first.cells[0], {
      field: 'L2_divisional_head',
      label: 'Divisional head',
      from: 'Head One',
      to: 'Head New',
    });
  });

  test('added and removed rows are named, not just counted', () => {
    const trimmed = { ...live, rows: live.rows.slice(0, 3) };
    const diff = diffMatrix(live, trimmed);
    assert.equal(diff.summary.removed, 1);
    assert.equal(diff.removed[0].requester, 'Dan Requester');
  });

  test('a level appearing is called out as structural', () => {
    const extra = {
      ...live,
      levels: [...live.levels, { key: 'L4_new', code: 'L4', title: 'New level', kind: 'APPROVER', band: {} }],
    };
    const diff = diffMatrix(live, extra);
    assert.deepEqual(diff.levels_added, ['L4_new']);
    assert.equal(diff.summary.structural, 1);
  });
});

// ---------------------------------------------------------------------------

describe('the real workbook', () => {
  const available = existsSync(SHEET);

  test('parses, and the format is what the platform expects', (t) => {
    if (!available) {
      t.skip(`${SHEET} is not in the working tree`);
      return;
    }
    const matrix = parseMatrixSheet(readFileSync(SHEET), { region: 'IN' });

    // Lanes, not people: some requesters have more than one row.
    assert.equal(matrix.rows.length, 68);
    assert.equal(new Set(matrix.rows.map((r) => r.requester)).size, 49);
    assert.ok(matrix.rows.some((r) => (r.lane ?? 0) > 0), 'the sheet should carry second lanes');
    assert.deepEqual(matrix.stats.groups, ['LSG', 'CDG']);
    assert.deepEqual(matrix.levels.map((l) => l.code), ['SA', 'L1', 'L2', 'L3', 'L3F']);
    assert.deepEqual(matrix.informed.map((i) => i.key), ['cs_rep', 'cs_admin']);
    // Not "no warnings": the parser now reports the header spellings it accepted and the
    // cells the business marked in red. Those are information, not problems. A row it could
    // not read would be a problem, and there are none.
    assert.deepEqual(matrix.warnings.filter((w) => w.code === 'NO_REQUESTER'), []);

    // The two LSG/CDG differences that live in the data rather than in code.
    const cdgFas = matrix.rows.filter((r) => r.group === 'CDG' && r.sub_group === 'FAS');
    assert.ok(cdgFas.length > 0);
    assert.ok(
      cdgFas.every((row) => row.levels.sales_admin.notation === 'N/A'),
      'CDG field application rows have no sales-admin review'
    );
    // The shared desk is written as two lanes now rather than two names in one cell.
    const twoLane = matrix.rows.filter((r) => (r.lane ?? 0) === 1);
    assert.ok(twoLane.length > 0, 'the sheet has requesters with a second lane');
    assert.ok(
      twoLane.every((r) => matrix.rows.some((o) => o.requester === r.requester && o.lane === 0)),
      'every continuation lane belongs to a requester'
    );
  });
});

// ---------------------------------------------------------------------------

describe('the sheet changing shape underneath us', () => {
  test('a renamed column is accepted and normalised, not dropped', () => {
    /*
      The August sheet heads it "Customer Service Manager"; every earlier one said "Admin".
      Matching only the old spelling would drop the column with no warning — the same failure
      the "Divisonal" typo caused once already — and dropping a column silently means the
      people who do the SAP work stop being told an order is ready.

      Accepted on the way in, one canonical name on the way out, and the substitution is
      reported so nobody has to notice it themselves.
    */
    const renamed = CSV.replace('Customer Service Admin', 'Customer Service Manager');
    const parsed = parseMatrixSheet(renamed, { region: 'IN' });

    assert.ok(parsed.informed.some((i) => i.key === 'cs_admin'));
    assert.deepEqual(parsed.rows[0].informed.cs_admin, ['CS One']);

    const note = parsed.warnings.find((w) => w.code === 'HEADER_ALIAS' && w.field === 'cs_admin');
    assert.ok(note, 'the substitution has to be visible');
    assert.match(note.message, /Customer Service Manager/);
    assert.match(note.message, /Customer Service Admin/);
  });

  test('the typo that has been in every sheet so far still reads', () => {
    const parsed = parseMatrixSheet(CSV, { region: 'IN' });
    assert.ok(parsed.levels.some((l) => l.code === 'L2'), '"Divisonal Head" must still match');
  });

  test('a column nobody recognises is kept as context, never as an approver', () => {
    // A sheet gains a column occasionally. It must not become an approval level by accident,
    // because that would make every request wait on a header nobody meant as a step.
    const lines = CSV.split(String.fromCharCode(10));
    const extra = lines
      .map((line, i) => (i === 0 ? `${line},Something New` : `${line},x`))
      .join(String.fromCharCode(10));

    const parsed = parseMatrixSheet(extra, { region: 'IN' });
    assert.ok(!parsed.levels.some((l) => /something/i.test(l.title)));
    assert.ok(!parsed.informed.some((i) => /something/i.test(i.title)));
    assert.equal(parsed.rows.length, 4, 'the rows still read');
  });
});

describe('a cell that is an address rather than a name', () => {
  test('a shared mailbox survives as written', () => {
    // LSG's customer service is now India_Orderservice@example.com. Run through the
    // name-to-address convention it would become indiaorderserviceacme_com@example.com,
    // and the one mail that tells CS to place the order would go nowhere.
    const withMailbox = CSV.replace(/CS One/g, 'India_Orderservice@example.com');
    const parsed = parseMatrixSheet(withMailbox, { region: 'IN' });
    assert.deepEqual(parsed.rows[0].informed.cs_admin, ['India_Orderservice@example.com']);
  });

  test('an address is one recipient even when it reads like a list', () => {
    // splitPeople breaks a cell on "and", among other things. Without the address guard,
    // sales_and_marketing@example.com becomes three recipients, none of them real.
    assert.deepEqual(splitPeople('sales_and_marketing@example.com'),
      ['sales_and_marketing@example.com']);
    assert.deepEqual(splitPeople('Gogan Boylan/Hritik Bowman'), ['Gogan Boylan', 'Hritik Bowman']);
    assert.deepEqual(splitPeople('Pat A and Pat B'), ['Pat A', 'Pat B']);
  });
});
