/**
 * The .xlsx reader.
 *
 * The steward uploads the real product and customer workbooks, so reading xlsx is a
 * requirement — but a spreadsheet library would be by far the largest dependency in a
 * project ADC wants kept minimal, so `server/core/xlsx.js` implements the small subset of
 * the format a flat data export uses.
 *
 * The fixture matters here: `tests/fixtures/products.xlsx` was written by .NET's
 * System.IO.Compression with hand-authored SpreadsheetML, not by this codebase. Testing a
 * reader against an archive produced by its own writer would only prove the two share the
 * same misunderstanding.
 *
 * It deliberately contains the things that break naive parsers: shared strings, a
 * rich-text run split across elements, XML entities, an inline string, a numeric cell,
 * and a sparse row with a missing column in the middle.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readXlsxRows, parseXlsx, looksLikeXlsx, excelSerialToDate } from '../server/core/xlsx.js';
import { stageRun } from '../server/core/sync.js';
import { buildTestRepo } from '../server/repos/index.js';

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'products.xlsx'
);
const buffer = fs.readFileSync(FIXTURE);

describe('xlsx reader', () => {
  test('recognises the format from the bytes, not the extension', () => {
    assert.equal(looksLikeXlsx(buffer), true);
    assert.equal(looksLikeXlsx(Buffer.from('product_code,description\n1,x\n')), false);
  });

  test('reads a workbook written by an independent ZIP implementation', () => {
    const rows = readXlsxRows(buffer);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], ['Material', 'Material Description', 'Division', 'List Price']);
  });

  test('resolves shared strings, including rich-text runs', () => {
    const rows = readXlsxRows(buffer);
    // "Rich " and "text & entity" are two runs inside one <si>; they must concatenate.
    assert.equal(rows[1][1], 'Rich text & entity');
  });

  test('decodes XML entities', () => {
    const rows = readXlsxRows(buffer);
    assert.equal(rows[2][1], 'Inline <string>');
  });

  test('reads inline strings as well as the shared table', () => {
    const rows = readXlsxRows(buffer);
    assert.equal(rows[2][0], 'XL-2');
    assert.equal(rows[2][1], 'Inline <string>');
  });

  test('keeps column alignment when a cell is missing from the middle of a row', () => {
    const rows = readXlsxRows(buffer);
    // Row 3 has A, B and D but no C. The price must stay in column D, not slide into C.
    assert.equal(rows[2][2], '');
    assert.equal(rows[2][3], '500');
  });

  test('reads numeric cells', () => {
    const rows = readXlsxRows(buffer);
    assert.equal(rows[1][3], '12345.67');
  });

  test('parseXlsx returns the same shape as parseCsv', () => {
    const { headers, rows } = parseXlsx(buffer);
    assert.deepEqual(headers, ['Material', 'Material Description', 'Division', 'List Price']);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].Material, 'XL-1');
    assert.equal(rows[1]['List Price'], '500');
  });

  test('a non-zip buffer fails with a readable message', () => {
    assert.throws(
      () => readXlsxRows(Buffer.from('this is not a spreadsheet')),
      /not a readable \.xlsx/i
    );
  });

  test('Excel date serials convert', () => {
    // 1 Jan 2026 is serial 46023 in Excel's 1900 system.
    const converted = excelSerialToDate(46023);
    assert.equal(converted.getUTCFullYear(), 2026);
    assert.equal(converted.getUTCMonth(), 0);
    assert.equal(converted.getUTCDate(), 1);
    assert.equal(excelSerialToDate('nope'), null);
  });
});

describe('xlsx through the sync pipeline', () => {
  test('an uploaded workbook stages against the real column mapping', async () => {
    const store = await buildTestRepo({ withDemoRequests: false });
    /*
      An empty master, because this test is about the column mapping alone.

      The fixture workbook carries three columns. The seeded master has divisions and
      categories, and since 8 Sep a file with no column for a field the master has values for
      is refused rather than allowed to blank it — see 'a file that would blank a column the
      master has' below. Starting empty keeps the two questions apart.
    */
    store.products.clear();
    const { headers, rows } = parseXlsx(buffer);

    // The fixture uses the real export headers ("Material", "List Price"), which the
    // source mapping lists as aliases — this is the path the steward's actual file takes.
    const run = stageRun(store, {
      sourceId: 'src_products_in',
      filename: 'products.xlsx',
      headers,
      rows,
      actor: { email: 'steward@example.com', display_name: 'A Data Steward' },
    });

    assert.ok(['STAGED', 'NEEDS_REVIEW'].includes(run.status));
    assert.equal(run.stats.added, 2);
    assert.equal(run.stats.rejected, 0);

    const added = run.staging.filter((s) => s.outcome === 'ADDED');
    assert.equal(added[0].record.product_code, 'XL-1');
    assert.equal(added[0].record.list_price_inr, 12345.67);
    assert.equal(added[0].record.description, 'Rich text & entity');
  });

  test('a file that would blank a column the master has is refused', async () => {
    /*
      This is what happened to the pricing in the middle of the 8 Sep review.

      The product master was re-uploaded from a file whose price header the mapping did not
      recognise. The column resolved to nothing and a FULL sync wrote null over the list price
      of all 35,820 products, without complaint, because only product_code and description are
      declared required. The demo was walked with hand-typed prices from that point on.

      The same workbook is used here as in the test above. What differs is that the master has
      something to lose.
    */
    const store = await buildTestRepo({ withDemoRequests: false });
    const before = store.countPopulated('PRODUCT', 'list_price_inr');
    assert.ok(before > 0, 'the seeded master has prices to lose');

    const { headers, rows } = parseXlsx(buffer);
    // Drop the price column the mapping would otherwise recognise.
    const priceHeader = headers.find((h) => /price/i.test(h));
    assert.ok(priceHeader, 'the fixture has a price column to remove');
    const withoutPrice = headers.filter((h) => h !== priceHeader);

    const run = stageRun(store, {
      sourceId: 'src_products_in',
      filename: 'products-without-prices.xlsx',
      headers: withoutPrice,
      rows,
      actor: { email: 'steward@example.com', display_name: 'A Data Steward' },
    });

    assert.equal(run.status, 'FAILED');
    assert.match(run.error, /list_price_inr/);
    assert.match(run.error, new RegExp(String(before)), 'it says how many rows were at risk');
    assert.match(run.error, /List Price/, 'and which header it was looking for');
    assert.equal(
      store.countPopulated('PRODUCT', 'list_price_inr'), before,
      'and the master is untouched'
    );
  });
});
