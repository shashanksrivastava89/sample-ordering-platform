/**
 * No copy key is defined twice.
 *
 * A JavaScript object literal does not complain about a repeated key — the last one silently
 * wins. On 23 Sep that turned the thank-you page after approving from an email, "Approved.
 * Thank you.", into the single word "approved": a new key added further down the same
 * namespace had the same name as an old one, and nothing noticed but a person looking at the
 * page. The copy-key scan in unit.test.js checks that every key the code uses exists; this
 * checks the other half, that no key exists twice.
 *
 * It reads shared/copy.js as text rather than importing it, because by the time the module
 * has been evaluated the first definition is already gone.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Every key defined twice within one object literal, as dotted paths.
 *
 * A small scanner rather than a parser: it skips strings, template literals and comments,
 * tracks which object it is inside and what that object was called, and notes the key at the
 * start of each member. That is all the shape copy.js has.
 */
function duplicateKeys(source) {
  const duplicates = [];
  const stack = []; // { kind: 'object'|'array'|'paren', name, keys: Set, expectKey }
  let pendingName = null;
  let i = 0;

  const top = () => stack[stack.length - 1];

  const skipString = (quote) => {
    i += 1;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') { i += 2; continue; }
      if (quote === '`' && ch === '$' && source[i + 1] === '{') {
        // A template expression: skip to its matching brace.
        let depth = 1;
        i += 2;
        while (i < source.length && depth > 0) {
          if (source[i] === '{') depth += 1;
          else if (source[i] === '}') depth -= 1;
          i += 1;
        }
        continue;
      }
      if (ch === quote) { i += 1; return; }
      i += 1;
    }
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') { while (i < source.length && source[i] !== '\n') i += 1; continue; }
    if (ch === '/' && next === '*') { i = source.indexOf('*/', i + 2) + 2; if (i < 2) break; continue; }

    const frame = top();

    if (ch === '\'' || ch === '"' || ch === '`') {
      // A quoted key at the start of a member counts as a key.
      if (frame?.kind === 'object' && frame.expectKey && ch !== '`') {
        const start = i;
        skipString(ch);
        const name = source.slice(start + 1, i - 1);
        let j = i;
        while (/\s/.test(source[j] || '')) j += 1;
        if (source[j] === ':') {
          if (frame.keys.has(name)) duplicates.push([...stack.map((f) => f.name), name].filter(Boolean).join('.'));
          frame.keys.add(name);
          frame.expectKey = false;
          pendingName = name;
          i = j + 1;
        }
        continue;
      }
      skipString(ch);
      continue;
    }

    if (ch === '{') {
      stack.push({ kind: 'object', name: pendingName, keys: new Set(), expectKey: true });
      pendingName = null;
      i += 1;
      continue;
    }
    if (ch === '[' || ch === '(') {
      stack.push({ kind: ch === '[' ? 'array' : 'paren', name: pendingName });
      pendingName = null;
      i += 1;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') { stack.pop(); i += 1; continue; }
    if (ch === ',') { if (frame?.kind === 'object') frame.expectKey = true; i += 1; continue; }

    if (frame?.kind === 'object' && frame.expectKey && /[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (/[\w$]/.test(source[j] || '')) j += 1;
      const name = source.slice(i, j);
      let k = j;
      while (/\s/.test(source[k] || '')) k += 1;
      if (source[k] === ':') {
        if (frame.keys.has(name)) duplicates.push([...stack.map((f) => f.name), name].filter(Boolean).join('.'));
        frame.keys.add(name);
        frame.expectKey = false;
        pendingName = name;
        i = k + 1;
        continue;
      }
      i = j;
      continue;
    }

    i += 1;
  }
  return duplicates;
}

test('the scanner finds a repeated key, and ignores look-alikes in strings and comments', () => {
  const sample = `const X = {
    a: { one: 'x', two: '{one} and: {two}', // one: not a key
      /* two: nor this */ one: 'again' },
    b: { one: 'fine — different parent' },
  };`;
  assert.deepEqual(duplicateKeys(sample), ['a.one']);
});

test('shared/copy.js defines every key once', () => {
  const source = fs.readFileSync(path.join(ROOT, 'shared', 'copy.js'), 'utf8');
  assert.deepEqual(duplicateKeys(source), [],
    'a repeated key silently replaces the first — rename one of them');
});
