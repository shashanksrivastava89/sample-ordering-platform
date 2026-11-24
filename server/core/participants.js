/**
 * Who is involved in a request — the people an outcome is worth telling.
 *
 * One list, computed one way, so that the confirmation dialog customer service reads before
 * accepting and the mail that goes out afterwards can never name different people. The
 * dialog is the promise; the mail is the promise kept. Deriving them separately is how a
 * dialog ends up saying "four people will be told" while three get the mail.
 */

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

/**
 * Everybody with a stake in this request, in the order a person would name them.
 *
 * Requester first, then whoever raised it if that is somebody else, then the people who
 * actually approved it, then the customer-service desks pinned from the matrix at submit.
 *
 * Only the *current* round's approvers. Earlier rounds approved different content — that is
 * the whole point of a round — and telling somebody "the request you approved is being
 * processed" when what is being processed is a later version they never saw would be worse
 * than telling them nothing. They keep their place in the history either way.
 *
 * @param {object} store
 * @param {object} request
 * @returns {Array<{email:string, name:string, role:string}>} deduped by email
 */
export function involvedPeople(store, request) {
  const out = [];
  const seen = new Set();

  const add = (email, name, role) => {
    const address = String(email || '').trim().toLowerCase();
    if (!address) return;
    if (seen.has(address)) return;
    seen.add(address);
    out.push({ email: address, name: name || address, role });
  };

  const requesterEmail = request.requester_email || request.created_by;
  const requester = typeof store.findUser === 'function' ? store.findUser(requesterEmail) : null;
  add(requesterEmail, requester?.display_name || request.requester_name, 'REQUESTER');

  if (request.created_by && !same(request.created_by, requesterEmail)) {
    const creator = typeof store.findUser === 'function' ? store.findUser(request.created_by) : null;
    add(request.created_by, creator?.display_name || request.created_by_name, 'CREATOR');
  }

  for (const step of request.steps || []) {
    if (step.status !== 'APPROVED') continue;
    add(
      step.acted_by || step.assignee_email,
      step.acted_by_name || step.assignee_name,
      step.source === 'SALES_ADMIN' ? 'REVIEWER' : 'APPROVER'
    );
  }

  // Pinned at submit, so a customer-service reassignment next month does not change who was
  // told about a request that has already been through. Entries the matrix named but the
  // directory could not resolve carry no address and are skipped rather than guessed at.
  for (const person of request.informed || []) {
    add(person.email, person.name, person.role === 'cs_admin' ? 'CS_ADMIN' : 'CS_REP');
  }

  return out;
}

/** The customer-service desk this request is assigned to, for the queue's "mine" filter. */
/**
 * The two people a request belongs to: whoever it is for, and whoever typed it in.
 *
 * The same pair on every mail that is news rather than a request to act. Until 8 Sep the
 * confirmation went to the requester alone, so when Kirstin raised a request for Constance she
 * heard nothing more about it — and she is the one who fixes it when it comes back. Shashank
 * caught it live in the outbox three times over; Gogan and Nikita then asked for exactly this
 * pair on the closing mail as well, and nobody else.
 *
 * The form-filler comes first, because they are the one who acts on a send-back.
 */
export function owners(store, request) {
  const out = [];
  const seen = new Set();
  const add = (email, name, role) => {
    const address = String(email || '').trim().toLowerCase();
    if (!address || seen.has(address)) return;
    seen.add(address);
    out.push({ email: address, name: name || address, role });
  };

  const requesterEmail = request.requester_email || request.created_by;
  const lookup = (email) => (typeof store?.findUser === 'function' ? store.findUser(email) : null);

  if (request.created_by && !same(request.created_by, requesterEmail)) {
    const creator = lookup(request.created_by);
    add(request.created_by, creator?.display_name || request.created_by_name, 'CREATOR');
  }
  const requester = lookup(requesterEmail);
  add(requesterEmail, requester?.display_name || request.requester_name, 'REQUESTER');

  return out;
}

/**
 * The customer-service people who should be mailed, which is not all of them.
 *
 * Nikita Butala is the `cs_admin` cell on all 68 rows of the sheet, so he was copied on
 * every hand-off and every acceptance: "if every e-mail will send to me, then my e-mail
 * works full, just because I'm processing so many, and because I am approving all NVF in SAP
 * as well." He asked to be taken off the mail and to see the queue when he opens the app
 * instead, and Gogan agreed. So `informed` keeps him — it is what puts a request in his queue
 * and what the round archive records — and the mail layer skips him.
 */
export function mailableInformed(request) {
  return (request.informed || []).filter((p) => p.email && p.role !== 'cs_admin');
}

/**
 * The desk that will punch this order.
 *
 * The `cs_rep` cell, found by name rather than by position. It used to be "the first informed
 * entry with an address", which is the rep on almost every row and silently the CS admin on a
 * row whose rep the directory could not resolve — publishing the manager as the rep.
 */
export function csContact(request) {
  const informed = request.informed || [];
  const contact = informed.find((p) => p.email && p.role === 'cs_rep')
    || informed.find((p) => p.email && p.role !== 'cs_admin')
    || null;
  return contact ? { name: contact.name, email: contact.email } : null;
}
