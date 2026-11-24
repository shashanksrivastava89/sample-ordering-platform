/**
 * What a chosen customer fills in on the form — and the rule that nobody else fills it.
 *
 * The 23 Sep review with Bhavini Keehan settled what these fields are for. They are SAP's: the
 * ship-to a request names is an SAP ship-to, and CS punches the order against that record.
 * An address typed over here does not change the account in SAP; it makes the request say
 * one thing and the document say another, under the same customer number. Jorja put the rule
 * plainly — "if any different address we need, then we have to create first ship-to, then
 * only we can select here" — and Gogan agreed the fields should simply not be editable. The
 * only things a rep adds are the ones SAP does not hold: who to deliver to and their number.
 *
 * So the mapping lives here, once, and both ends read it. The form uses it to show the values
 * the moment a customer is picked; the server uses it to *decide* them on every save, and
 * ignores whatever the browser sent for those fields. A rule enforced only in the browser is
 * a suggestion — the API, the email actions and a future assistant would all walk past it.
 *
 * It began in public/js/customer-link.js, for the release half of the same rule. It moved
 * here because the server now needs it too, and shared/ is the one place both can import.
 *
 * Isomorphic: imported by Node and fetched by the browser. No Node built-ins, no DOM.
 */

/**
 * Every field a customer choice fills, keyed by the customer field that fills it.
 *
 * Only the ship-to brings an address: that is where the goods go. The sold-to is the billed
 * account and brings its name alone, because two addresses on one form is two chances for CS
 * to use the wrong one. Must match the `provenance` declarations in server/core/templates.js —
 * tests/customer-fields.test.js holds the two to each other.
 */
export const CUSTOMER_FIELDS = {
  sold_to_customer: ['sold_to_name'],
  ship_to_customer: ['ship_to_name', 'address', 'city', 'state', 'postal_code'],
};

/** Every field that comes from the customer master and is never typed. */
export const MASTER_FILLED = new Set(Object.values(CUSTOMER_FIELDS).flat());

/** Is this header field one the master fills? */
export function isMasterFilled(key) {
  return MASTER_FILLED.has(key);
}

/** The name field that pairs with a customer field, by the template's own convention. */
export function nameFieldFor(key) {
  return String(key || '').replace(/_customer$/, '_name');
}

/**
 * An SAP address as one line: the street, then the second line.
 *
 * Once, when the two repeat. Three accounts in the India master carry the same text in both
 * — "IT'S A UNIT OF HOPE HEALTHCARE, IT'S A UNIT OF HOPE HEALTHCARE" — which is the master's
 * own duplication, but it is this line that puts it on screen twice.
 */
export function addressLine(address) {
  const street = String(address?.street || '').trim();
  const second = String(address?.name2 || '').trim();
  if (!second || second.toLowerCase() === street.toLowerCase()) return street;
  if (!street) return second;
  return `${street}, ${second}`;
}

/**
 * The values a customer record gives the fields its choice fills.
 *
 * Every field is present in the result, blank where the record has nothing, so that choosing
 * a second customer can never leave the first one's city behind.
 */
export function fieldsFromCustomer(customer, customerKey) {
  const fields = CUSTOMER_FIELDS[customerKey] || [];
  const address = customer?.address || {};
  const values = {
    [nameFieldFor(customerKey)]: String(customer?.name || '').trim(),
    address: addressLine(address),
    city: String(address.city || '').trim(),
    state: String(address.state || '').trim(),
    postal_code: String(address.postal_code || '').trim(),
  };
  return Object.fromEntries(fields.map((key) => [key, values[key] ?? '']));
}

// ------------------------------------------------ letting go of a chosen customer

/**
 * How a chosen customer reads in its box.
 *
 * Also what "still the same customer" looks like: the box is compared against this on every
 * keystroke, and anything else means the choice has been withdrawn.
 */
export function customerDisplay(header, key) {
  const code = header?.[key];
  if (!code) return '';
  return `${header[nameFieldFor(key)] || ''} (${code})`;
}

/** Has the box stopped showing the customer that was chosen? */
export function hasLetGo(header, key, text) {
  return String(text ?? '') !== customerDisplay(header, key);
}

/**
 * Which fields to empty when a customer is let go.
 *
 * Only the ones the master filled. Provenance draws that line — a value loses its MASTER mark
 * the moment somebody edits it — and it is the difference between tidying up after a
 * withdrawn choice and deleting somebody's work. Now that these fields cannot be typed at
 * all it rarely matters, but it keeps the rule honest for any field that is ever unlocked.
 *
 * The customer code itself is not in the list: it is always released.
 */
export function fieldsToRelease(header, provenance, key) {
  return (CUSTOMER_FIELDS[key] || []).filter((field) => provenance?.[field] === 'MASTER');
}

/** Is there a customer choice here to let go of at all? */
export function isLinked(header, key) {
  return Boolean(header?.[key] || header?.[nameFieldFor(key)]);
}
