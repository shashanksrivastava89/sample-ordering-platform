/**
 * DirectoryPort — who someone is, and what they may do.
 *
 * Identity always comes from Easy Auth headers; this port only answers the second half:
 * roles. v1 reads them from the seeded user list, editable in Admin. When Security
 * approves group read, the Entra adapter maps group membership to the same role names and
 * nothing downstream changes.
 *
 * Group identifiers, when that day comes, live in the platform's config store — never in
 * this source tree.
 */

export class SeedDirectoryPort {
  constructor(store) {
    this.store = store;
    this.name = 'seed-users';
  }

  /** @returns {string[]} role names for this user in this region */
  rolesFor(email, region) {
    return this.store.rolesFor(email, region);
  }

  profile(email) {
    return this.store.findUser(email);
  }

  listByRole(region, role) {
    return this.store.listUsers({ region, role });
  }

  describe() {
    return {
      name: this.name,
      seam: 'directory',
      state: 'stub',
      copyKey: 'seam.directoryStub',
      bodyKey: 'seam.directoryStubBody',
    };
  }
}

/**
 * Entra group → role mapping. Dormant: needs Security sign-off on group read, and the
 * mapping itself is configured in Admin at runtime rather than written here.
 */
export class EntraDirectoryPort {
  constructor(store) {
    this.store = store;
    this.name = 'entra-groups';
  }

  rolesFor() {
    throw new Error(
      'Entra group mapping is not active. Security approval for group read is checkpoint H9; ' +
      'group-to-role mapping is configured in Admin, not in source.'
    );
  }

  describe() {
    return { name: this.name, seam: 'directory', state: 'not-connected' };
  }
}

export function createDirectoryPort(store) {
  return new SeedDirectoryPort(store);
}

/** Role capability map — what each role may reach. */
export const ROLE_CAPABILITIES = {
  REQUESTER: ['request.create', 'request.own'],
  DELEGATE: ['request.create', 'request.own', 'request.onBehalf'],
  APPROVER: ['request.approve', 'request.own', 'request.create'],
  // The first and most detailed reviewer. They approve or send back; correcting a request
  // in place was theirs until 8 Sep and is now nobody's, because the requester never learned
  // what had been changed for them.
  // Raises requests as well as reviewing them. The approval matrix's own footnote says NIB
  // requests are entered by the sales admin on a rep's behalf, and the chain then follows
  // that rep's row rather than the admin's - so `onBehalf` is what makes the routing right,
  // not a convenience. Where the admin is also the named reviewer, policy.js drops that step.
  SALES_ADMIN: [
    'request.approve', 'request.review', 'request.return',
    'request.own', 'request.create', 'request.onBehalf', 'request.viewAll',
  ],
  /*
    Super approver — the person who unsticks things.

    The approval path is pinned when a request is submitted, and that is what makes it
    trustworthy: an approver who reads a chain finds the same chain later. The cost is that a
    request can outlive its own path. Somebody leaves, a zone is reorganised, a name in the
    sheet turns out to be wrong — and a live request is sitting with an account that can no
    longer act, which no amount of editing the spreadsheet will move.

    So the escape hatch is a person, not a rule. Three powers, each recorded with a reason:

      request.override        decide a step in place of whoever holds it
      request.reassign        point a step at somebody else, invalidating the old mail
      request.forceComplete   declare a request approved without walking the rest

    The third is the one to be careful with. It is a way to approve something without the
    approvals, and it exists because a matrix broken badly enough leaves no other way out.
    It is audited as its own action, never as an approval, so it can never be mistaken for
    one when somebody reads the trail afterwards.
  */
  SUPER_APPROVER: [
    'request.approve', 'request.override', 'request.reassign', 'request.forceComplete',
    'request.viewAll', 'request.own',
  ],
  /*
    Customer service. They punch the order, and they are the last people to read the request
    before it becomes an SAP document.

    One capability, deliberately. Nikita Butala set both bounds on 3 Sep: his team never
    edits a request, because everybody signed what they read; and they never approve one in
    the portal, because they approve it in SAP and doing it twice is duplicate work. So
    `request.cs` opens the queue, the two actions on it — accept for processing, or send it
    back with a reason — and the one write they do need, replacing the invoice PDF with the
    authoritative copy out of SAP.

    The narrow correction power from August is gone with the rest of it. It existed because a
    send-back cost the whole approval round; now a send-back keeps the request's number and
    its history, and correcting somebody else's request behind their name is the worse trade.
  */
  CSR: ['request.cs', 'request.viewAll'],
  DATA_STEWARD: ['master.manage', 'master.sync', 'snapshot.manage'],
  REGION_ADMIN: [
    'admin.config', 'request.viewAll', 'request.approve', 'request.cs',
    'request.review', 'request.return',
    'master.manage', 'master.sync', 'snapshot.manage', 'request.create', 'request.onBehalf',
  ],
  PLATFORM_ADMIN: [
    'admin.config', 'admin.platform', 'admin.matrix', 'request.viewAll', 'request.approve', 'request.cs',
    'request.review', 'request.return',
    'master.manage', 'master.sync', 'snapshot.manage', 'request.create', 'request.onBehalf', 'dev.impersonate',
    // A platform admin can already change the matrix that decides who approves; withholding
    // the ability to unstick one request would be a boundary that only looked like one.
    'request.override', 'request.reassign', 'request.forceComplete',
  ],
};

export function capabilitiesFor(roles) {
  const caps = new Set();
  for (const role of roles) {
    for (const cap of ROLE_CAPABILITIES[role] || []) caps.add(cap);
  }
  return [...caps];
}

export function can(roles, capability) {
  return capabilitiesFor(roles).includes(capability);
}
