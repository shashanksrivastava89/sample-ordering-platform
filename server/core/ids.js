/**
 * Identifier generation.
 *
 * Deliberately NOT UUIDs. Generated ids end up inside seed fixtures and snapshot exports
 * that live in the repository, and ADC rejects any upload containing a GUID-shaped
 * string. These ids are time-ordered, short, and readable in a URL.
 */

import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

function randomSuffix(len = 5) {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** e.g. "req_m4kf1q_a7c2p" — prefix keeps ids self-describing in logs and URLs. */
export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomSuffix()}`;
}

export const ids = {
  request: () => newId('req'),
  line: () => newId('ln'),
  step: () => newId('stp'),
  audit: () => newId('aud'),
  mail: () => newId('mail'),
  attachment: () => newId('att'),
  syncRun: () => newId('run'),
  template: () => newId('tpl'),
  session: () => newId('sess'),
};

/** URL-safe secret for email action links. The hash is what gets stored. */
export function newToken() {
  return randomBytes(24).toString('base64url');
}
