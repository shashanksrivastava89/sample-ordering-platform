/**
 * Reading a Acme commercial invoice.
 *
 * Nikita Butala, 25 Aug, on why his team sends approved requests back: "any replacement we are
 * processing the NVF with the reference of invoice, so any invoice's sold-to ship-to should be
 * matched with the NVF details" — and, separately, "they are asking for the product which does
 * not mention in the invoice. In such cases we are rejecting."
 *
 * Both are checkable, and both were being checked by eye at the end of a four-approval chain.
 * This reads the invoice so they can be checked at the start.
 *
 * ## What the sheet looks like, and why it is read this way
 *
 * The SAP form prints one item per row, but a row is *not* a line of text. A long description
 * wraps, and when it does the cells after it are pushed onto the following lines — on the
 * sample invoice one item's material number ends up six points below the rest of its row.
 * Reading line by line gets that item wrong while looking entirely successful, which is the
 * worst way to be wrong.
 *
 * So a row is a *band*: it starts at a PO number in the leftmost column and runs down to just
 * above the next one. Every cell in the band belongs to that item, and which field it is comes
 * from its x position, not its order. That also makes an empty column harmless — the sample
 * invoice never fills Delivery #, and nothing shifts.
 *
 * ## When it does not recognise the layout
 *
 * The column positions are clustered from the data itself and then checked against the shape
 * each field should have — a currency is three letters, an expiry is `dd-MMM-yy`. If the
 * columns do not line up, this says so and returns no items, rather than returning items with
 * the batch number in the material field. A wrong invoice check is worse than no invoice check:
 * one is a nuisance, the other quietly approves the wrong thing.
 */

import { readPdfText, toLines, looksLikePdf } from './pdf.js';

/**
 * The item columns, left to right, each with the shape its values take.
 *
 * `optional` marks a column the form declares but does not always fill — Delivery # is empty on
 * every row of the sample. The mapper skips those rather than sliding every later column left.
 */
const COLUMNS = [
  { key: 'po_number', test: /^\d{6,}$/ },
  { key: 'so_number', test: /^\d{6,}$/ },
  { key: 'delivery_number', test: /^\d{4,}$/, optional: true },
  { key: 'material', test: /^[A-Z0-9][A-Z0-9-]{3,}$/i },
  { key: 'qty', test: /^\d+(\.\d+)?$/ },
  { key: 'uom', test: /^[A-Z]{2,4}$/ },
  { key: 'description', test: /[A-Za-z]/, joins: true },
  { key: 'batch', test: /^[A-Z0-9][A-Z0-9-]*$/i, optional: true },
  { key: 'expiry', test: /^\d{1,2}-[A-Z]{3}-\d{2,4}$/i, optional: true },
  { key: 'country_of_origin', test: /^[A-Z]{2}$/ },
  { key: 'hts_code', test: /^\d{6,}$/, optional: true },
  { key: 'gross_weight', test: /^[\d.,]+$/, optional: true },
  { key: 'net_weight', test: /^[\d.,]+$/, optional: true },
  { key: 'unit_price', test: /^[\d.,]+$/ },
  { key: 'line_total', test: /^[\d.,]+$/ },
  { key: 'currency', test: /^[A-Z]{3}$/ },
];

const MONTHS = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

/** "May 29, 2026" and "29-MAY-26" both appear on this form. ISO out, or null. */
export function parseInvoiceDate(text) {
  const value = String(text || '').trim();

  const long = /^([A-Za-z]{3,})\s+(\d{1,2}),\s*(\d{4})$/.exec(value);
  if (long) {
    const month = MONTHS[long[1].slice(0, 3).toUpperCase()];
    if (month) return iso(Number(long[3]), month, Number(long[2]));
  }

  const short = /^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/.exec(value);
  if (short) {
    const month = MONTHS[short[2].toUpperCase()];
    // A two-digit year on a shipping document is this century; these are expiry dates.
    const year = short[3].length === 2 ? 2000 + Number(short[3]) : Number(short[3]);
    if (month) return iso(year, month, Number(short[1]));
  }

  return null;
}

function iso(year, month, day) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Pages in the order they are printed, read off the "Page : n of m" the form prints. */
function inPrintedOrder(pages) {
  const numbered = pages.map((page) => {
    const line = toLines(page.runs).find((l) => l.cells.some((c) => /^Page\s*:/.test(c.text)));
    if (!line) return { page, printed: null };
    // The caption is one drawn string with the numbers laid into its gaps, so the first two
    // numbers to its right are the page and the total.
    const at = line.cells.findIndex((c) => /^Page\s*:/.test(c.text));
    const numbers = line.cells.slice(at + 1).map((c) => Number(c.text)).filter(Number.isInteger);
    return { page, printed: numbers.length ? numbers[0] : null };
  });

  if (numbered.some((entry) => entry.printed === null)) return pages;
  return numbered.sort((a, b) => a.printed - b.printed).map((entry) => entry.page);
}

/**
 * The value that belongs to a caption.
 *
 * Captions sit in one column and their values in another, and the value is drawn a point or
 * two off the caption's baseline rather than exactly on it — LiveCycle floats them. So: to the
 * right, and closest vertically, within a tight window. Tight because the captions on this form
 * are only twelve points apart, and a generous window would let one caption claim its
 * neighbour's value.
 */
function valueFor(runs, caption, { window = 5 } = {}) {
  const label = runs.find((run) => run.text.replace(/\s+/g, ' ').startsWith(caption));
  if (!label) return null;

  const candidates = runs
    .filter((run) => run.x > label.x + 20 && Math.abs(run.y - label.y) <= window)
    .sort((a, b) => Math.abs(a.y - label.y) - Math.abs(b.y - label.y) || a.x - b.x);

  return candidates.length ? candidates[0].text : null;
}

/**
 * An address block under a heading in the same column.
 *
 * Collected downwards while the lines stay together: a wider gap to the first line, because the
 * heading sits clear of the block, then tight gaps within it. The next block on this form is
 * more than a hundred points away, so nothing runs on.
 */
function blockUnder(runs, heading, { firstGap = 20, lineGap = 8, maxLines = 8 } = {}) {
  const label = runs.find((run) => run.text.replace(/\s+/g, ' ') === heading);
  if (!label) return [];

  const column = runs
    .filter((run) => Math.abs(run.x - label.x) < 40 && run.y < label.y)
    .sort((a, b) => b.y - a.y);

  const lines = [];
  let previous = label.y;
  for (const run of column) {
    const gap = previous - run.y;
    if (gap > (lines.length ? lineGap : firstGap)) break;
    lines.push(run.text);
    previous = run.y;
    if (lines.length >= maxLines) break;
  }
  return lines;
}

/**
 * Columns, clustered from the cells themselves rather than from the captions.
 *
 * The captions cannot be used: they are centred over their columns while the values are left
 * or right aligned within them, so on this form the Material # caption sits seven points right
 * of its values and the Quantity caption fourteen points left of its own. Matching a value to
 * its nearest caption gets several columns wrong.
 *
 * Clustering the values has its own wrinkle. A right-aligned number column starts at a
 * different x for every digit count, so `385.650` and `0.204` land seven points apart and look
 * like two columns. The tell is that they never occur in the same row — a line has one gross
 * weight — whereas quantity and unit-of-measure, which sit just as close together, always do.
 * So neighbouring clusters that never share a row are one column.
 */
function columnsFrom(rows, { tolerance = 6, merge = 24 } = {}) {
  const cells = rows
    .flatMap((row, index) => row.map((cell) => ({ x: cell.x, row: index })))
    .sort((a, b) => a.x - b.x);

  const clusters = [];
  for (const cell of cells) {
    const last = clusters[clusters.length - 1];
    if (last && cell.x - last.max <= tolerance) {
      last.max = cell.x;
      last.rows.add(cell.row);
    } else {
      clusters.push({ min: cell.x, max: cell.x, rows: new Set([cell.row]) });
    }
  }

  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < clusters.length - 1; i += 1) {
      const left = clusters[i];
      const right = clusters[i + 1];
      if (right.min - left.max > merge) continue;
      if ([...left.rows].some((row) => right.rows.has(row))) continue;

      left.max = right.max;
      for (const row of right.rows) left.rows.add(row);
      clusters.splice(i + 1, 1);
      changed = true;
      break;
    }
  }

  return clusters.map((c) => ({ min: c.min - tolerance, max: c.max + tolerance }));
}

/** Which column a cell sits in, or null if it falls outside all of them. */
function columnAt(columns, x) {
  return columns.findIndex((c) => x >= c.min && x <= c.max);
}

/**
 * Map clustered columns onto the declared fields, in order.
 *
 * Walks both lists together: a column whose values match the next field's shape takes it; a
 * field that no column matches is skipped if it is optional. Anything else means the layout is
 * not the one this reader knows, and it says so.
 */
function mapColumns(samples, field = 0, index = 0, taken = new Map()) {
  // Ran out of columns: fine only if every field still unclaimed is one that can be absent.
  if (index === samples.length) {
    return COLUMNS.slice(field).some((c) => !c.optional) ? null : taken;
  }
  if (field === COLUMNS.length) return null;

  const column = COLUMNS[field];
  const values = samples[index];

  /*
    Tried, not assumed.

    A greedy walk gets this wrong on the sample invoice. Delivery # is optional and its shape —
    a run of digits — is also the shape of a material number, so the first material column is
    claimed as a delivery number and every column after it shifts by one. Nothing about the
    result looks wrong; the batch number simply ends up in the material field.

    So the fit is searched rather than assumed: take the field if its shape matches, and if
    what follows cannot be made to work, put it back and skip it instead. The list is sixteen
    long, so the cost of being careful here is nothing.
  */
  if (values.some((value) => column.test.test(value))) {
    const next = new Map(taken);
    next.set(index, column);
    const solved = mapColumns(samples, field + 1, index + 1, next);
    if (solved) return solved;
  }

  return column.optional ? mapColumns(samples, field + 1, index, taken) : null;
}

/**
 * Item rows on one page.
 *
 * Anchored on the leftmost column: each value there starts a row, and the row owns every cell
 * down to the next one. That is what makes a wrapped description harmless.
 */
function itemsOn(page) {
  // No \b after the #: it is not a word character, so the boundary never matches.
  const header = toLines(page.runs).find((line) => {
    const text = line.text.replace(/\s+/g, ' ');
    return /PO\s*#/.test(text) && /Material\s*#/.test(text);
  });
  if (!header) return { items: [], recognised: true };

  // Everything below the caption rows, ignoring the totals block on the right of the last page.
  const body = page.runs.filter((run) => run.y < header.y - 4);
  if (!body.length) return { items: [], recognised: true };

  const anchorX = Math.min(...body.map((run) => run.x));
  const anchors = body
    .filter((run) => Math.abs(run.x - anchorX) < 6 && /^\d{6,}$/.test(run.text))
    .sort((a, b) => b.y - a.y);
  if (!anchors.length) return { items: [], recognised: true };

  const bands = anchors.map((anchor, index) => ({
    top: anchor.y,
    bottom: index + 1 < anchors.length ? anchors[index + 1].y : -Infinity,
  }));

  const rows = bands.map((band) => body.filter((run) => run.y <= band.top && run.y > band.bottom));

  const columns = columnsFrom(rows);
  const samples = columns.map(() => []);
  for (const run of rows.flat()) {
    const at = columnAt(columns, run.x);
    if (at >= 0) samples[at].push(run.text);
  }

  const mapped = mapColumns(samples);
  if (!mapped) return { items: [], recognised: false };

  const items = rows.map((cells) => {
    const item = {};
    // Top line first, so a wrapped description reads in the order it was printed.
    for (const cell of cells.sort((a, b) => b.y - a.y || a.x - b.x)) {
      const column = mapped.get(columnAt(columns, cell.x));
      if (!column) continue;
      if (column.joins) item[column.key] = [item[column.key], cell.text].filter(Boolean).join(' ');
      else if (item[column.key] === undefined) item[column.key] = cell.text;
    }
    return item;
  });

  return { items: items.filter((item) => item.material), recognised: true };
}

/**
 * Read a commercial invoice out of a PDF.
 *
 * @param {Buffer} buffer
 * @returns {{
 *   readable: boolean, reason: string|null,
 *   invoice_number: string|null, invoice_date: string|null,
 *   bill_to: string[], ship_to: string[], items: object[], currency: string|null,
 * }}
 */
export function readInvoice(buffer) {
  const blank = {
    readable: false,
    reason: null,
    invoice_number: null,
    invoice_date: null,
    bill_to: [],
    ship_to: [],
    items: [],
    currency: null,
  };

  if (!looksLikePdf(buffer)) {
    return { ...blank, reason: 'NOT_A_PDF' };
  }

  let doc;
  try {
    doc = readPdfText(buffer);
  } catch {
    return { ...blank, reason: 'NOT_A_PDF' };
  }

  // The case worth naming: somebody printed the invoice and scanned it back in. There is no
  // text to read, and reporting "nothing wrong" would be a lie about a check that never ran.
  if (!doc.hasTextLayer) {
    return { ...blank, reason: 'NO_TEXT_LAYER' };
  }

  const pages = inPrintedOrder(doc.pages);
  const front = pages[0].runs;

  const invoiceNumber = valueFor(front, 'Invoice Number #');
  const invoiceDate = valueFor(front, 'Invoice Date');

  let recognised = true;
  const items = [];
  for (const page of pages) {
    const read = itemsOn(page);
    if (!read.recognised) recognised = false;
    items.push(...read.items);
  }

  if (!recognised) {
    return { ...blank, invoice_number: invoiceNumber, reason: 'LAYOUT_NOT_RECOGNISED' };
  }

  return {
    readable: true,
    reason: null,
    invoice_number: invoiceNumber,
    invoice_date: parseInvoiceDate(invoiceDate),
    invoice_date_text: invoiceDate,
    // Bill-to is the party the invoice is raised on, which is what a request calls sold-to.
    bill_to: blockUnder(front, 'Bill To'),
    ship_to: blockUnder(front, 'Ship To'),
    items,
    currency: items.find((item) => item.currency)?.currency || null,
  };
}
