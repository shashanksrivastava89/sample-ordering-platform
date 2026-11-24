/**
 * Export, edit a cell, upload: the loop that maintains every dataset.
 *
 * The steward's job is not "learn the admin console"; it is "Kirsten has taken over the North
 * zone". The way that gets done is to download the current sheet, change the cells, and put
 * it back — one loop, the same for the approval matrix, the product list and the customer
 * list, so nobody has to remember which screen behaves differently.
 *
 * That loop only holds if two things are true, and neither is obvious enough to leave
 * untested:
 *
 *   1. What comes out is what goes in. The exporter writes the headers the importer
 *      declares, so a file that has been through both is the same matrix, and a re-export
 *      of it is the same bytes.
 *   2. Uploading a file that is missing rows removes those rows *deliberately* — reported,
 *      reversible, and never in one click when it is most of the sheet. A truncated export
 *      saved over the top is the likeliest accident here, and it should fail safe.
 */

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parseMatrixSheet, matrixToGrid, matrixToXlsx, matrixToCsv, canonicalHeaders,
  diffMatrix, massChangeReason, replacePerson, rowKey,
  OPERATION_COLUMN,
} from '../server/core/matrix-import.js';
import { writeXlsx, readXlsxRows } from '../server/core/xlsx.js';
import { buildTestRepo } from '../server/repos/index.js';

const SHEET = 'Approval_Matrix_India.xlsx';

/**
 * The workbook as Excel wrote it, kept as a fixture.
 *
 * The checked-in Approval_Matrix_India.xlsx is now this project's own export — which is the
 * point of the round trip — but that means it has no styles, and red text is meaningful data
 * here. This is the received file, red marks intact.
 */
const RED_FIXTURE = 'tests/fixtures/approval-matrix-red.xlsx';

/**
 * The live matrix, as the app actually holds it.
 *
 * The seed rather than the workbook, deliberately. The workbook is an interchange format and
 * cannot carry everything the platform knows — the red marks being the case in point — so
 * testing the round trip from the file would quietly test a weaker claim than the one the
 * steward relies on.
 */
let live;

before(() => {
  live = JSON.parse(readFileSync('seed/approval_matrix.json', 'utf8'));
});

/** Compare the parts of a matrix that decide routing, ignoring bookkeeping. */
function routingShape(matrix) {
  return JSON.stringify((matrix.rows || []).map((row) => ({
    key: rowKey(row),
    levels: row.levels,
    informed: row.informed,
  })));
}

// ---------------------------------------------------------------------------

describe('the xlsx writer', () => {
  test('what it writes, the reader reads back unchanged', () => {
    const rows = [
      ['Sr. No', 'Name', 'Price', 'Band'],
      ['1', 'Jairaj Ware', '1234.5', '< $25000'],
      ['2', 'Gogan Boylan/Hritik Bowman', '0', '> $25000 - < $100000'],
      ['3', 'Ampersand & <angle> "quote" it’s', '', ''],
    ];
    const back = readXlsxRows(writeXlsx(rows));
    const pad = (grid) => grid.map((row) => {
      const copy = [...row];
      while (copy.length < 4) copy.push('');
      return copy;
    });
    assert.deepEqual(pad(back), pad(rows));
  });

  test('a code that looks like a number keeps its leading zeros', () => {
    // Excel's own instinct is to turn 0009000001 into 1055173, which is a different
    // customer. The writer only emits a numeric cell when the text survives Number().
    const back = readXlsxRows(writeXlsx([['code'], ['0009000001'], ['42']]));
    assert.equal(back[1][0], '0009000001');
    assert.equal(back[2][0], '42');
  });

  test('the same data twice is the same file', () => {
    // No timestamps in the archive, so "has this changed since I downloaded it?" can be
    // answered by comparing the bytes.
    const rows = [['a', 'b'], ['1', '2']];
    assert.ok(writeXlsx(rows).equals(writeXlsx(rows)));
  });

  test('a control character does not produce a file Excel refuses to open', () => {
    const rows = [['note'], [`bad${String.fromCharCode(7)}cell`]];
    assert.equal(readXlsxRows(writeXlsx(rows))[1][0], 'badcell');
  });
});

// ---------------------------------------------------------------------------

describe('exporting the approval matrix', () => {
  test('the header row is the canonical one, whatever the source sheet said', () => {
    const [headers] = matrixToGrid(live);
    assert.deepEqual(headers, canonicalHeaders());
    // The sheet Jorja sent says "Customer Service Manager" and "Divisonal". The platform has
    // one name for each, and the export writes that name — otherwise every round trip would
    // carry whichever spelling the last upload happened to use.
    assert.ok(headers.includes('Customer Service Admin'));
    assert.ok(headers.some((h) => /Divisional Head/.test(h)));
  });

  test('group, sub-group and zone are written on every row, not merged', () => {
    const [, , ...rows] = matrixToGrid(live);
    const [group, sub, zone] = [1, 2, 3];
    assert.ok(rows.every((row) => row[group] && row[sub] && row[zone]),
      'a merged export would make editing one row silently change the ones below it');
  });

  test('the band row survives, because it is what decides who signs', () => {
    const [, bandRow] = matrixToGrid(live);
    assert.ok(bandRow.some((cell) => /\$/.test(cell)));
    const back = parseMatrixSheet(matrixToXlsx(live), { region: 'IN' });
    assert.deepEqual(
      back.levels.map((l) => l.applies_from_usd),
      live.levels.map((l) => l.applies_from_usd)
    );
  });

  test('csv and xlsx exports describe the same matrix', () => {
    const fromXlsx = parseMatrixSheet(matrixToXlsx(live), { region: 'IN' });
    const fromCsv = parseMatrixSheet(matrixToCsv(live), { region: 'IN' });
    assert.equal(routingShape(fromXlsx), routingShape(fromCsv));
  });
});

// ---------------------------------------------------------------------------

describe('the round trip', () => {
  test('export then upload changes nothing', () => {
    const uploaded = parseMatrixSheet(matrixToXlsx(live), { region: 'IN' });
    assert.equal(routingShape(uploaded), routingShape(live));
    assert.deepEqual(diffMatrix(live, uploaded).summary,
      { added: 0, removed: 0, changed: 0, cells: 0, structural: 0 });
  });

  test('changing one cell is reported as one change', () => {
    const grid = matrixToGrid(live).map((row) => [...row]);
    const headers = grid[0];
    const managerAt = headers.findIndex((h) => /Sales Manager/.test(h));
    const before = grid[2][managerAt];
    grid[2][managerAt] = 'Someone Else';

    const uploaded = parseMatrixSheet(writeXlsx(grid), { region: 'IN' });
    const diff = diffMatrix(live, uploaded);

    assert.deepEqual(diff.summary,
      { added: 0, removed: 0, changed: 1, cells: 1, structural: 0 });
    assert.equal(diff.changed[0].cells[0].from, before);
    assert.equal(diff.changed[0].cells[0].to, 'Someone Else');
  });

  test('red text in the sheet is read as ordinary text', () => {
    /*
      The received workbook has eleven cells written in red, which the business used to mean
      "this name is not final". The platform used to carry that through as a provisional flag
      — imported, chipped on the chain, and deliberately re-applied after an export so the
      maintenance loop could not launder a guess into a fact.

      That state is gone as of 25 Aug: the matrix is followed as written. So the red cells are
      read as what they say, and nothing anywhere carries a hedge. This is the test that the
      concept is actually gone rather than merely unused — a stray `provisional` key on a cell
      would still be read by anything that went looking for one.
    */
    const marked = parseMatrixSheet(readFileSync(RED_FIXTURE), { region: 'IN' });
    const hedged = marked.rows
      .flatMap((row) => Object.values(row.levels))
      .filter((cell) => 'provisional' in cell);

    assert.equal(hedged.length, 0, 'no cell should carry a provisional flag');
    assert.ok(!marked.warnings.some((w) => w.code === 'PROVISIONAL_CELLS'));

    // And the names themselves still route — the eleven were CDG field-application sales
    // managers, and dropping them along with the flag would take those rows out of service.
    const stacey = marked.rows.filter((row) => Object.values(row.levels)
      .some((cell) => (cell.people || []).some((p) => /stacey/i.test(p))));
    assert.ok(stacey.length > 0, 'the red-marked names are still in the matrix');
  });

  test('the workbook checked in beside the seed is an export of it', () => {
    // If the two drift, a steward who downloads the file is editing something other than
    // what the app is running. A plain comparison now: nothing in the sheet depends on
    // styling, so the export carries everything the import reads.
    const fromFile = parseMatrixSheet(readFileSync(SHEET), { region: 'IN' });
    assert.equal(routingShape(fromFile), routingShape(live));
  });
});

// ---------------------------------------------------------------------------

describe('removing rows', () => {
  test('a row left out of the file is reported as removed', () => {
    const grid = matrixToGrid(live).map((row) => [...row]);
    const dropped = grid[5][4];
    grid.splice(5, 1);

    const diff = diffMatrix(live, parseMatrixSheet(writeXlsx(grid), { region: 'IN' }));
    assert.equal(diff.summary.removed, 1);
    assert.equal(diff.removed[0].requester, dropped);
  });

  test('a row marked in the operation column is removed by name', () => {
    const grid = matrixToGrid(live).map((row) => [...row]);
    const opAt = grid[0].indexOf(OPERATION_COLUMN);
    assert.ok(opAt >= 0, 'the export has to carry the column that marks a removal');
    const marked = grid[3][4];
    grid[3][opAt] = 'D';

    const uploaded = parseMatrixSheet(writeXlsx(grid), { region: 'IN' });
    assert.deepEqual(uploaded.removals.map((r) => r.requester), [marked]);
    assert.ok(!uploaded.rows.some((r) => r.requester === marked));
    assert.ok(uploaded.warnings.some((w) => w.code === 'MARKED_FOR_REMOVAL'));
  });

  test('a file that would gut the matrix is held for review, not applied', () => {
    // The likeliest accident: a partial export saved over the full sheet.
    const grid = matrixToGrid(live).map((row) => [...row]);
    const truncated = parseMatrixSheet(writeXlsx(grid.slice(0, 6)), { region: 'IN' });
    const reason = massChangeReason(live, diffMatrix(live, truncated));

    assert.ok(reason, 'a file dropping most of the sheet must not apply in one click');
    assert.match(reason, /would remove \d+ of \d+ rows/);
  });

  test('an ordinary edit is not held', () => {
    const uploaded = parseMatrixSheet(matrixToXlsx(live), { region: 'IN' });
    assert.equal(massChangeReason(live, diffMatrix(live, uploaded)), null);
  });
});

// ---------------------------------------------------------------------------

describe('the same loop for master data', () => {
  test('a product export reads back as the same products', async () => {
    const store = await buildTestRepo({ withDemoRequests: false });
    const rows = [...store.products.values()];
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const grid = [headers, ...rows.map((row) => headers.map((h) => {
      const value = row[h];
      if (value === null || value === undefined) return '';
      return Array.isArray(value) ? value.join('/') : String(value);
    }))];

    const back = readXlsxRows(writeXlsx(grid));
    assert.equal(back.length, rows.length + 1);
    assert.deepEqual(back[0], headers);

    /*
      The two easiest to lose through a spreadsheet: a code that looks numeric, and a price.

      A product code like 0012345 is a string that Excel would very much like to make into a
      number, and CS punching 12345 into SAP finds nothing. The lot list used to be the other
      one here — it was multi-valued and had to survive being collapsed into one cell — until
      lots stopped being master data at all.
    */
    const codeAt = headers.indexOf('product_code');
    const priceAt = headers.indexOf('list_price_inr');
    assert.deepEqual(back.slice(1).map((r) => r[codeAt]), rows.map((r) => r.product_code));
    assert.deepEqual(
      back.slice(1).map((r) => r[priceAt]),
      rows.map((r) => String(r.list_price_inr ?? ''))
    );
  });
});
