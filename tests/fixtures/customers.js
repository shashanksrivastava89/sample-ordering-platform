/**
 * A customer SAP could actually ship to.
 *
 * Since 23 Sep the ship-to fields come from the customer master and nothing else — the
 * server overwrites whatever a request says with what the record says. A fixture that took
 * "the first customer" and typed `'City'` over a blank city was building a request no rep
 * could build any more, and it now fails to submit, correctly.
 *
 * The master genuinely holds accounts like that: on UAT, 36 of 5,724 have no address line
 * and 12 have no city. A test about approvals or customer service should not depend on
 * whether the search happens to put one of those first, so it asks for one that is whole.
 */

/** Complete enough to be a ship-to: a name, an address line and a city. */
function shippable(customer) {
  const address = customer?.address || {};
  return Boolean(customer?.name && (address.street || address.name2) && address.city);
}

/** The first `count` customers a request could be shipped to. */
export function shippableCustomers(store, count = 1) {
  const found = store.searchCustomers('', { limit: 100000 }).filter(shippable).slice(0, count);
  if (found.length < count) {
    throw new Error(`The test master has only ${found.length} shippable customers; ${count} asked for.`);
  }
  return found;
}

/** One customer a request could be shipped to. */
export function shippableCustomer(store) {
  return shippableCustomers(store, 1)[0];
}

/** One that could not — an account whose master record has no city. */
export function incompleteCustomer(store) {
  return store.searchCustomers('', { limit: 100000 })
    .find((c) => c?.name && !c.address?.city) || null;
}
