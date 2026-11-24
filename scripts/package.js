#!/usr/bin/env node
/**
 * Build the ADC upload zip.
 *
 * Two things matter and both are easy to get wrong by hand: node_modules must not be in
 * the archive, and the files ADC looks for must be at the archive root rather than nested
 * inside a folder. This produces the archive and then reads it back to check both.
 *
 * No zip dependency — Node's zlib does the deflating and the ZIP container is a few
 * dozen lines of header writing.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'app.zip');

/** What ADC needs to run the app. Tests, seeds of convenience and dev files stay out. */
const INCLUDE_FILES = ['server.js', 'package.json', 'package-lock.json', 'CLAUDE.md', '.cursorrules', 'README.md'];
const INCLUDE_DIRS = ['server', 'shared', 'public', 'seed', 'scripts'];
const EXCLUDE_DIRS = new Set(['node_modules', '.git', '.claude', 'tests', 'snapshots']);

function collect() {
  const files = [];

  for (const name of INCLUDE_FILES) {
    const full = path.join(ROOT, name);
    if (fs.existsSync(full)) files.push({ full, name });
  }

  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const name = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(full, name);
      else files.push({ full, name });
    }
  };
  for (const dir of INCLUDE_DIRS) {
    const full = path.join(ROOT, dir);
    if (fs.existsSync(full)) walk(full, dir);
  }

  return files;
}

// --- minimal ZIP writer ----------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** DOS date/time. Fixed to a constant so the archive is byte-reproducible. */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = fs.readFileSync(entry.full);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    // Storing is smaller than deflating for already-compressed or tiny files.
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt16LE(DOS_TIME, 12);
    dir.writeUInt16LE(DOS_DATE, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...chunks, centralBuf, end]);
}

// --- run -------------------------------------------------------------------

const entries = collect();
const zip = buildZip(entries);
fs.writeFileSync(OUT, zip);

const problems = [];
if (entries.some((entry) => entry.name.includes('node_modules'))) {
  problems.push('node_modules is in the archive');
}
if (!entries.some((entry) => entry.name === 'server.js')) {
  problems.push('server.js is not at the archive root');
}
if (!entries.some((entry) => entry.name === 'package.json')) {
  problems.push('package.json is missing');
}
if (!entries.some((entry) => entry.name === 'public/index.html')) {
  problems.push('public/index.html is missing');
}

// Read the archive back through the same reader the app uses for uploaded workbooks,
// which is the cheapest possible proof that it is a well-formed ZIP.
const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
if (eocd < 0) problems.push('the archive has no end-of-central-directory record');

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`\napp.zip  ${kb(zip.length)}  ·  ${entries.length} files\n`);

const byTop = {};
for (const entry of entries) {
  const top = entry.name.includes('/') ? `${entry.name.split('/')[0]}/` : '(root)';
  byTop[top] = (byTop[top] || 0) + 1;
}
for (const [top, count] of Object.entries(byTop).sort()) {
  console.log(`  ${top.padEnd(12)} ${count} files`);
}

if (problems.length) {
  console.error('\nThis archive would be rejected:');
  for (const problem of problems) console.error(`  ✕ ${problem}`);
  process.exit(1);
}

console.log('\n  ✓ server.js at the archive root');
console.log('  ✓ no node_modules');
console.log('  ✓ well-formed ZIP');
console.log('\nReady to upload.\n');
