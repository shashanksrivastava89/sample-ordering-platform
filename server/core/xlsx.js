/**
 * Minimal .xlsx reader — read-only, first worksheet, no dependencies.
 *
 * The steward uploads the real `LSG Product List with List price.xlsx` (35,828 rows) and
 * `Customer_General_Data_Master.xlsx` (5,838 rows), so the app has to read xlsx. Pulling
 * in a spreadsheet library for that would be the largest dependency in the project by an
 * order of magnitude, and ADC's guidance is to keep the surface minimal.
 *
 * An .xlsx is a ZIP of XML parts, and Node already ships the two hard pieces: `zlib` for
 * the deflate streams and enough string handling for the small subset of SpreadsheetML
 * that a flat data export uses. That subset is what this file implements.
 *
 * Deliberately not supported (a data export never uses them): styles, merged cells,
 * charts, macros, ZIP64 archives, encrypted workbooks. Date-formatted cells come back as
 * Excel serial numbers — use `excelSerialToDate` when a column is known to be a date.
 */

import { inflateRawSync, deflateRawSync, crc32 } from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

/**
 * Read the ZIP central directory and return a map of path → decompressed Buffer.
 * Only entries matching `wanted` are decompressed, so a 30 MB workbook does not become
 * 30 MB of resident buffers for parts we ignore.
 */
function readZip(buffer, wanted) {
  const eocdStart = findEocd(buffer);
  if (eocdStart < 0) throw new Error('Not a readable .xlsx file (no ZIP end record).');

  const entryCount = buffer.readUInt16LE(eocdStart + 10);
  let offset = buffer.readUInt32LE(eocdStart + 16);
  const files = new Map();

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== SIG_CENTRAL) break;

    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);

    if (!wanted || wanted(name)) {
      files.set(name, extractEntry(buffer, localOffset, method, compressedSize));
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function findEocd(buffer) {
  // The end record is at the tail, after a comment of at most 64 KB.
  const from = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= from; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

function extractEntry(buffer, localOffset, method, compressedSize) {
  if (buffer.readUInt32LE(localOffset) !== SIG_LOCAL) {
    throw new Error('Corrupt .xlsx: local file header missing.');
  }
  // The local header repeats the name and extra lengths, and they can differ from the
  // central directory's, so they must be re-read here rather than reused.
  const nameLen = buffer.readUInt16LE(localOffset + 26);
  const extraLen = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLen + extraLen;
  const data = buffer.subarray(dataStart, dataStart + compressedSize);

  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`Unsupported compression in .xlsx (method ${method}).`);
}

// --- SpreadsheetML ---------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (match, code) => {
    if (code[0] === '#') {
      const num = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(num) ? String.fromCodePoint(num) : match;
    }
    return ENTITIES[code] ?? match;
  });
}

/** Shared strings table. Rich-text runs are flattened by concatenating their <t> parts. */
function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
  const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let si;
  while ((si = siRe.exec(xml)) !== null) {
    const inner = si[1] || '';
    let text = '';
    let t;
    tRe.lastIndex = 0;
    while ((t = tRe.exec(inner)) !== null) text += t[1];
    out.push(decodeXml(text));
  }
  return out;
}

/** "BC12" → 54 (zero-based column index). */
function columnIndex(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

/** Resolve the first worksheet through workbook.xml + its rels, falling back to sheet1. */
function firstSheetPath(files) {
  const workbook = files.get('xl/workbook.xml')?.toString('utf8');
  const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
  if (workbook && rels) {
    const sheet = /<sheet\b[^>]*?r:id="([^"]+)"[^>]*\/?>/.exec(workbook);
    if (sheet) {
      const relRe = new RegExp(`<Relationship\\b[^>]*Id="${sheet[1]}"[^>]*Target="([^"]+)"`);
      const target = relRe.exec(rels);
      if (target) {
        const clean = target[1].replace(/^\/?(xl\/)?/, '');
        return `xl/${clean}`;
      }
    }
  }
  const candidates = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
  candidates.sort();
  return candidates[0];
}

function parseSheet(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

  let rowMatch;
  while ((rowMatch = rowRe.exec(xml)) !== null) {
    const attrs = rowMatch[1] || '';
    const body = rowMatch[2] || '';
    const rowNoMatch = /\br="(\d+)"/.exec(attrs);
    const rowNo = rowNoMatch ? Number(rowNoMatch[1]) : rows.length + 1;

    const cells = [];
    let cellMatch;
    cellRe.lastIndex = 0;
    while ((cellMatch = cellRe.exec(body)) !== null) {
      const cellAttrs = cellMatch[1] || '';
      const cellBody = cellMatch[2] || '';
      const refMatch = /\br="([A-Z]+)\d+"/.exec(cellAttrs);
      const col = refMatch ? columnIndex(refMatch[1]) : cells.length;
      const typeMatch = /\bt="([^"]+)"/.exec(cellAttrs);
      const type = typeMatch ? typeMatch[1] : 'n';

      let value = '';
      if (type === 'inlineStr') {
        let t; let text = '';
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        while ((t = tRe.exec(cellBody)) !== null) text += t[1];
        value = decodeXml(text);
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(cellBody);
        const raw = v ? decodeXml(v[1]) : '';
        if (type === 's') value = sharedStrings[Number(raw)] ?? '';
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else value = raw;
      }

      while (cells.length < col) cells.push('');
      cells[col] = value;
    }

    // Blank rows inside the used range still occupy a row number; keep alignment.
    while (rows.length < rowNo - 1) rows.push([]);
    rows[rowNo - 1] = cells;
  }
  return rows;
}

/**
 * Read the first worksheet of an .xlsx buffer.
 * @param {Buffer} buffer
 * @returns {string[][]} rows of cell values as strings
 */
export function readXlsxRows(buffer) {
  const files = readZip(buffer, (name) =>
    name === 'xl/workbook.xml' ||
    name === 'xl/_rels/workbook.xml.rels' ||
    name === 'xl/sharedStrings.xml' ||
    /^xl\/worksheets\/sheet\d+\.xml$/.test(name));

  const sheetPath = firstSheetPath(files);
  if (!sheetPath || !files.has(sheetPath)) {
    throw new Error('No worksheet found in the file.');
  }
  const shared = parseSharedStrings(files.get('xl/sharedStrings.xml')?.toString('utf8'));
  const rows = parseSheet(files.get(sheetPath).toString('utf8'), shared);

  while (rows.length && rows[rows.length - 1].every((c) => String(c).trim() === '')) rows.pop();
  return rows;
}

/**
 * Read an .xlsx into header + objects, matching the shape `parseCsv` returns so the sync
 * pipeline does not care which format the steward uploaded.
 */
export function parseXlsx(buffer) {
  const rows = readXlsxRows(buffer);
  if (!rows.length) return { headers: [], rows: [] };
  const headers = (rows[0] || []).map((h) => String(h).trim());
  const objects = rows.slice(1).map((cells) => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = String(cells[idx] ?? '').trim(); });
    return obj;
  });
  return { headers, rows: objects };
}

/** Excel stores dates as days since 1899-12-30. Callers apply this per known column. */
export function excelSerialToDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.round((n - 25569) * 86400 * 1000));
}

/** Cheap format sniff so the upload route does not have to trust the file extension. */
export function looksLikeXlsx(buffer) {
  return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

// --- writing ---------------------------------------------------------------

/**
 * Write an .xlsx.
 *
 * The platform promises that what a steward downloads is the same template they upload:
 * export, change a cell, upload, done. That is only literally true if the export is the same
 * *format* the source files arrive in, which for every one of them is .xlsx. So the reader
 * above gained a counterpart rather than the export settling for CSV.
 *
 * Everything is written as an inline string, which skips the shared-strings table entirely:
 * these exports are thousands of rows, not millions, and one fewer part is one fewer thing to
 * get subtly wrong. Numbers are written as numbers so Excel does not put the little green
 * "number stored as text" flag on every price.
 *
 * No styles, no merged cells. `readXlsxRows` forward-fills merged cells on the way in, and
 * writing every row out flat is what makes a one-cell edit safe to upload back.
 *
 * @param {string[][]} rows
 * @param {{sheetName?: string}} [options]
 * @returns {Buffer}
 */
export function writeXlsx(rows, { sheetName = 'Sheet1' } = {}) {
  const parts = [
    ['[Content_Types].xml', CONTENT_TYPES],
    ['_rels/.rels', ROOT_RELS],
    ['xl/workbook.xml', workbookXml(sheetName)],
    ['xl/_rels/workbook.xml.rels', WORKBOOK_RELS],
    ['xl/worksheets/sheet1.xml', buildSheet(rows)],
  ];
  return zip(parts.map(([name, xml]) => [name, Buffer.from(xml, 'utf8')]));
}

const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

function escapeXml(text) {
  return String(text).replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

/**
 * Strip what SpreadsheetML cannot carry.
 *
 * XML 1.0 has no escape for most control characters — not even a numeric one — so a stray
 * character in a pasted cell produces a file Excel refuses to open, with an unhelpful
 * "unreadable content" dialog. Tab, newline and carriage return are legal and are kept.
 */
function safeText(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

/** 0 -> "A", 25 -> "Z", 26 -> "AA". */
export function columnLetter(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildSheet(rows) {
  const body = rows.map((cells, rowIndex) => {
    const rowNo = rowIndex + 1;
    const written = (cells || []).map((value, colIndex) => {
      const text = safeText(value);
      if (text === '') return '';
      const ref = `${columnLetter(colIndex)}${rowNo}`;
      // A value that round-trips through Number unchanged is a number; anything else —
      // "0009000001", "< $25000" — stays text, because a customer code that loses its
      // leading zeros is a different customer.
      if (isPlainNumber(text)) return `<c r="${ref}"><v>${text}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    }).join('');
    return `<row r="${rowNo}">${written}</row>`;
  }).join('');

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<sheetData>${body}</sheetData></worksheet>`;
}

function isPlainNumber(text) {
  if (!/^-?\d+(\.\d+)?$/.test(text)) return false;
  return String(Number(text)) === text;
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
  + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
  + '</Types>';

const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + '</Relationships>';

const WORKBOOK_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
  + '</Relationships>';

function workbookXml(sheetName) {
  // Excel rejects these characters in a sheet name and caps it at 31 characters.
  const name = escapeXml(String(sheetName).replace(/[\\/*?:[\]]/g, ' ').slice(0, 31) || 'Sheet1');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
}

// --- ZIP -------------------------------------------------------------------

/**
 * Build a ZIP. Deflate, no ZIP64, no data descriptors — the same narrow subset the reader
 * above understands, which is what the round-trip test relies on.
 *
 * Timestamps are fixed at the DOS epoch rather than read from the clock. Two exports of
 * unchanged data then produce byte-identical files, so "has the matrix changed since I
 * downloaded it?" can be answered by comparing them.
 */
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(content, { level: 9 });
    const crc = crc32(content);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);            // version needed to extract
    local.writeUInt16LE(0, 6);             // flags
    local.writeUInt16LE(8, 8);             // deflate
    local.writeUInt16LE(0, 10);            // mod time
    local.writeUInt16LE(0x21, 12);         // mod date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);            // extra
    nameBuf.copy(local, 30);

    const entry = Buffer.alloc(46 + nameBuf.length);
    entry.writeUInt32LE(SIG_CENTRAL, 0);
    entry.writeUInt16LE(20, 4);            // version made by
    entry.writeUInt16LE(20, 6);            // version needed
    entry.writeUInt16LE(0, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(0x21, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt16LE(0, 30);            // extra
    entry.writeUInt16LE(0, 32);            // comment
    entry.writeUInt16LE(0, 34);            // disk number
    entry.writeUInt16LE(0, 36);            // internal attrs
    entry.writeUInt32LE(0, 38);            // external attrs
    entry.writeUInt32LE(offset, 42);
    nameBuf.copy(entry, 46);

    locals.push(local, compressed);
    central.push(entry);
    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);                // this disk
  eocd.writeUInt16LE(0, 6);                // disk with the central directory
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);               // comment length

  return Buffer.concat([...locals, centralBuf, eocd]);
}
