/**
 * A PDF text reader, for invoices.
 *
 * The counterpart to xlsx.js, and it exists for the same reason: the file the business
 * actually has is a PDF, and adding a document-intelligence service to read it would mean a
 * per-page fee, an external dependency and a conversation about sending invoices out of the
 * tenant — to recover text that is already sitting in the file.
 *
 * Because it is. The SAP commercial invoice is written by Adobe LiveCycle and carries a real
 * text layer: every string is a literal inside a content stream, with an exact position from
 * the text matrix. Reading it is zlib plus a tokeniser.
 *
 * ## What this does not do
 *
 * This is not a PDF renderer and does not pretend to be one. It does not resolve the page
 * tree, follow indirect references, apply CID font encodings, or handle rotation. What it
 * does is pull positioned text out of content streams, which is all that reading a form
 * requires. Anything cleverer belongs in a library, and a library is the thing being avoided.
 *
 * The one case it must not get wrong is a **scanned** invoice. Someone prints a copy, scans
 * it, and attaches that: there is no text layer at all, and returning "no problems found"
 * would be a lie. So `hasTextLayer` is part of the answer, and callers are expected to say
 * so out loud rather than treating an empty read as a clean one.
 */

import { inflateSync, inflateRawSync } from 'node:zlib';

/** Cheap sniff, the same shape as looksLikeXlsx. */
export function looksLikePdf(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

/**
 * Every stream in the file that inflates.
 *
 * Latin-1 throughout: a PDF is a byte format, and decoding as UTF-8 corrupts the binary
 * streams (fonts, images) badly enough that the text ones near them stop being findable.
 */
function inflatedStreams(raw) {
  const out = [];
  const re = /stream\r?\n/g;
  let match;

  while ((match = re.exec(raw))) {
    const start = match.index + match[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) continue;

    const slice = Buffer.from(raw.slice(start, end), 'latin1');
    // zlib streams here are usually zlib-wrapped, occasionally raw deflate. Neither is
    // worth distinguishing up front; both are cheap to try and most streams are neither.
    try {
      out.push(inflateSync(slice).toString('latin1'));
      continue;
    } catch { /* not zlib-wrapped */ }
    try {
      out.push(inflateRawSync(slice).toString('latin1'));
    } catch { /* an image, a font, or an uncompressed stream — not our business */ }
  }
  return out;
}

/** A content stream draws text; an object stream or a font program does not. */
function isContentStream(text) {
  return text.includes('BT') && /\bT[fjJ]\b/.test(text) && /\bTm\b|\bTd\b|\bTD\b/.test(text);
}

const TM = /(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm/;
const TD = /(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]/;

/**
 * Unescape a PDF literal string.
 *
 * `\(`, `\)` and `\\` are the escapes that appear in practice; `\ddd` is octal, and it is how
 * anything above ASCII arrives. A backslash-newline is a line continuation and contributes
 * nothing.
 */
function unescape(text) {
  return String(text)
    .replace(/\\\r?\n/g, '')
    .replace(/\\(\d{1,3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1');
}

/**
 * Is this run readable text, or bytes from a font this reader cannot decode?
 *
 * A subset font with its own CMap encodes glyphs as indices, and those come out as control
 * characters. Emitting them would put mojibake into an invoice field and it would look like
 * data. Dropping them silently is the lesser evil — the fields this reader is aimed at are
 * all drawn in the standard-encoded font.
 */
function isReadable(text) {
  if (!text.trim()) return false;
  const printable = [...text].filter((c) => c >= ' ' && c !== '').length;
  return printable / text.length > 0.8;
}

/**
 * Positioned text runs from one content stream.
 *
 * The text matrix is tracked rather than the full graphics state: `Tm` sets an absolute
 * position, `Td`/`TD` move relative to the line start. That is enough for a form, where every
 * field is positioned absolutely, and it is where a general reader would start needing the
 * CTM, clipping and all the rest.
 */
function runsIn(page) {
  const out = [];
  let x = 0;
  let y = 0;

  const re = /(-?[\d.]+\s+){6}Tm|(-?[\d.]+\s+){2}T[dD]|\(((?:\\.|[^\\()])*)\)\s*Tj|\[((?:\\.|[^\]\\])*)\]\s*TJ/g;
  let token;

  while ((token = re.exec(page))) {
    const op = token[0];

    if (op.endsWith('Tm')) {
      const m = TM.exec(op);
      x = parseFloat(m[5]);
      y = parseFloat(m[6]);
      continue;
    }
    if (/T[dD]$/.test(op)) {
      const m = TD.exec(op);
      x += parseFloat(m[1]);
      y += parseFloat(m[2]);
      continue;
    }

    // Tj is one string. TJ is an array of strings interleaved with kerning numbers, and the
    // numbers are spacing rather than content — a joined string is what was drawn.
    const text = op.endsWith('Tj')
      ? unescape(token[3])
      : [...(token[4] || '').matchAll(/\(((?:\\.|[^\\()])*)\)/g)].map((p) => unescape(p[1])).join('');

    if (isReadable(text)) out.push({ x, y, text: text.trim() });
  }

  return out.filter((run) => run.text);
}

/**
 * Read the text out of a PDF.
 *
 * @param {Buffer} buffer
 * @returns {{hasTextLayer: boolean, pages: {index: number, runs: {x: number, y: number, text: string}[]}[]}}
 *
 * Pages are returned in the order their content streams appear in the file, which is *not*
 * reliably the printed order — this document writes them backwards. Resolving that properly
 * means walking the page tree; for a form that prints "Page 2 of 4" on every page, reading
 * that is both simpler and more honest about what it is doing. See server/core/invoice.js.
 */
export function readPdfText(buffer) {
  if (!looksLikePdf(buffer)) {
    throw new Error('That file is not a PDF.');
  }

  const raw = buffer.toString('latin1');
  const pages = inflatedStreams(raw)
    .filter(isContentStream)
    .map((stream, index) => ({ index, runs: runsIn(stream) }))
    .filter((page) => page.runs.length);

  return {
    // A PDF of scanned images inflates fine and yields no text at all. Said plainly, because
    // the caller has to be able to tell "nothing wrong with this invoice" from "cannot read
    // this invoice", and those look identical from an empty result.
    hasTextLayer: pages.length > 0,
    pages,
  };
}

/**
 * Group a page's runs into visual lines, left to right.
 *
 * Rounded to the point, which is what holds a table row together: cells in one row share a
 * baseline exactly, because they were drawn from one layout pass. A tolerance would merge
 * adjacent rows on a dense table, which is worse than splitting a wrapped cell — the wrap is
 * recoverable from the x positions, a merge is not.
 */
export function toLines(runs) {
  const grouped = new Map();

  for (const run of runs) {
    const key = Math.round(run.y);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(run);
  }

  return [...grouped.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, cells]) => {
      const ordered = cells.sort((a, b) => a.x - b.x);
      return { y, cells: ordered, text: ordered.map((c) => c.text).join(' ') };
    });
}
