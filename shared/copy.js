/**
 * copy.js — every user-facing string in the product.
 *
 * No screen, component or mail template may contain a string literal shown to a human.
 * Two reasons: Japan is next (§ region roadmap) and the seam wording in § 5 has to stay
 * honest in exactly one place — when SAP connects, one string changes, not twelve.
 *
 * Usage:  t('nav.home')            → "Home"
 *         t('chain.routesTo', {names: 'Ranbir → Feargal'})
 *
 * Isomorphic: no Node built-ins, no DOM.
 */

export const LOCALES = ['en'];
export const DEFAULT_LOCALE = 'en';

const en = {
  app: {
    newBuild: 'A newer version of this app is available.',
    newBuildReload: 'Reload to get it',
    name: 'Sample Ordering',
    longName: 'Global Sample Ordering Platform',
    formName: 'Non-Valued Form',
    formAbbrev: 'NVF',
    region: 'India',
    tagline: 'Raise, approve and track non-valued sample orders.',
  },

  nav: {
    home: 'Home',
    newRequest: 'New request',
    myRequests: 'My requests',
    inbox: 'Approvals',
    csQueue: 'CS queue',
    steward: 'Master data',
    admin: 'Admin',
    reports: 'Reports',
    outbox: 'Dev outbox',
    signedInAs: 'Signed in as',
    signOut: 'Sign out',
    viewingAs: 'Viewing as',
    // The phone-only button that opens the navigation drawer.
    menu: 'Menu',
    viewingAsSearch: 'Search by address, name, role or division',
    viewingAsCount_one: '1 person',
    viewingAsCount_other: '{n} people',
    viewingAsNone: 'Nobody matches that.',
    viewingAsNotInSheet: 'not in the approval matrix',
    viewingAsHint: 'Development tool — switches the identity the app sees.',
    theme: 'Theme',
    themeSystem: 'System',
    themeLight: 'Light',
    themeDark: 'Dark',
    themeCycle: 'Theme: {mode} — click to change',
    skipToContent: 'Skip to content',
  },

  common: {
    save: 'Save',
    saved: 'Saved',
    saving: 'Saving…',
    cancel: 'Cancel',
    close: 'Close',
    back: 'Back',
    next: 'Next',
    edit: 'Edit',
    remove: 'Remove',
    cannotBeUndone: 'This cannot be undone.',
    add: 'Add',
    search: 'Search',
    searchPlaceholder: 'Search…',
    loading: 'Loading…',
    none: 'None',
    optional: 'optional',
    required: 'required',
    yes: 'Yes',
    no: 'No',
    confirm: 'Confirm',
    copy: 'Copy',
    copied: 'Copied',
    print: 'Print',
    export: 'Export',
    download: 'Download',
    upload: 'Upload',
    apply: 'Apply',
    discard: 'Discard',
    retry: 'Try again',
    viewAll: 'View all',
    of: 'of',
    density: 'Density',
    densityComfortable: 'Comfortable',
    densityCompact: 'Compact',
    all: 'All',
    filter: 'Filter',
    clearFilters: 'Clear filters',
    unknown: 'Unknown',
    notSet: 'Not set',
    error: 'Something went wrong',
    errorBody: 'The action did not complete. Nothing was changed.',
    offline: 'You appear to be offline. Changes are not being saved.',
  },

  home: {
    greeting: 'Good {partOfDay}, {name}',
    subtitle: 'Here is where things stand today.',
    cardNew: 'Raise a new request',
    cardNewBody: 'Pick a purpose, add lines, review, submit.',
    cardMine: 'My requests',
    cardMineBody: '{n} open · {drafts} draft',
    cardInbox: 'Waiting for you',
    cardInboxBody: '{n} to approve',
    cardCs: 'CS queue',
    cardCsBody: '{n} assigned to you · {all} in the queue',
    cardCsBodyNone: 'Nothing assigned to you · {all} in the queue',
    cardSteward: 'Master data',
    cardStewardBody: 'Products and customers · last sync {when}',
    cardAdmin: 'Admin',
    cardAdminBody: 'Purposes, matrix, FX, flags, users, templates',
    cardReports: 'Reports',
    cardReportsBody: 'Volume, cycle time, purpose mix',
    recent: 'Recent activity',
    nothingRecent: 'Nothing has happened yet.',
  },

  /**
   * Row actions.
   *
   * Every list row carries the one thing the viewer can do with it, named as a verb so the
   * destination is never a surprise. See public/js/primary-action.js.
   */
  action: {
    review: 'Review',
    decide: 'Approve or reject',
    continueDraft: 'Continue',
    fixAndResubmit: 'Fix and submit again',
    openInCs: 'Open',
    csDecide: 'Process or send back',
    track: 'Track',
    waitingOnYou: 'Waiting on you',
  },

  /**
   * What people are called, in a sentence.
   *
   * Lower case: these are dropped into "Sent back by Gogan Boylan (reviewer)", not used as
   * headings. "Reviewer", never "sales admin" — the role is being dissolved in October and
   * the job outlives the job title.
   */
  role: {
    requester: 'requester',
    raisedBy: 'raised it',
    reviewer: 'reviewer',
    approver: 'approver',
    cs: 'customer service',
    csRep: 'customer service contact',
  },

  request: {
    newTitle: 'New request',
    editTitle: 'Edit {ref}',
    // Division comes before purpose: purposes belong to a division, so the list means
    // nothing until it is settled. Usually derived, occasionally asked.
    divisionLabel: 'Division',
    divisionDerived: '(from your approval matrix row)',
    // When somebody raises for a rep, the division came from *the rep's* row, not from a
    // choice the person made. Saying "your choice" there would credit them with a decision
    // they did not make, and hide where it actually came from.
    divisionFromRequester: "(from {name}'s approval matrix row)",
    divisionAsked: '(your choice)',
    divisionChoose: 'Choose which part of the business this order is for.',
    divisionQuestion: 'Which part of the business is this for?',
    divisionWhy: 'The division decides which approval matrix is read — so it comes before the purpose.',
    divisionUnavailable: '{code} · not available',
    // Why an option is greyed: the sheet has no row for this person there, so nothing raised
    // in it could ever route. Said on the button rather than discovered after the form.
    divisionNotYours: 'You have no row in the {division} approval matrix, so a request there cannot route.',
    divisionNotTheirs: '{name} has no row in the {division} approval matrix, so a request there cannot route.',
    divisionNoPurposes: 'No purposes are configured for {name} yet.',
    purposeQuestion: 'What is this order for?',
    purposeHint: 'The purpose decides the order type, the sales office and who approves.',
    purposeLocked: 'Purpose is fixed once the request is submitted.',
    sectionHeader: 'Order details',
    // "Details for Local Warranty", not "Local Warranty — required": the block now mixes
    // required and optional fields, so calling the whole of it required was a lie the form
    // told on every purpose.
    sectionPurpose: 'Details for {purpose}',
    sectionSoldTo: 'Sold to',
    sectionShipTo: 'Ship to',
    // Under the ship-to picker. The five boxes below it are filled from this account and
    // locked (23 Sep): a different address is a new ship-to in SAP, chosen here after.
    shipToFromMaster: 'The address comes from this account in SAP and cannot be changed here. For a different address, create the ship-to in SAP first, then choose it.',
    sectionLines: 'Items',
    sectionAttachments: 'Attachments',
    attachmentsHint: 'Optional. Anything you attach is sent with the approval email.',
    addAttachment: 'Attach a file',
    attachmentEmpty: 'Nothing attached',
    attachmentEmptyBody:
      'Quotations, the customer’s written request, a photo of the damaged goods — whatever the approvers will ask for.',
    attachmentLimits: 'Up to {max} files, {size} each.',
    attachmentAccept: 'PDFs, images, Office files and Outlook emails (.msg, .eml).',
    attachmentUploading: 'Attaching {name}…',
    attachmentAdded: '{name} attached',
    attachmentRemoved: '{name} removed',
    removeAttachment: 'Remove {name}',
    // What the app read out of an attached invoice. Shown because a silent check is one
    // nobody trusts — and because 'nothing was checked' has to be sayable out loud.
    invoiceReadTitle: 'Invoice {number} read from the attachment',
    invoiceReadBody: 'Dated {date}. {n} items on it are being checked against this request.',
    invoiceMadeOutTo: 'Made out to {party}.',
    invoiceUnreadTitle: 'This invoice could not be read',
    invoiceUnreadBody:
      'Nothing on it has been checked against this request. Customer service will check it by eye.',
    invoiceScanBody:
      'There is no text in it to read — a scan, or a damaged file. Nothing on it has been '
      + 'checked against this request; attach the PDF from SAP if you have it.',
    attachmentInMail: 'Sent with the approval email',
    // Sent back for edits — the requester's view of it. Anyone can send a request back
    // now, so the banner names who and in what capacity rather than assuming the reviewer.
    returnedTitle: 'Sent back for edits',
    returnedBy: '{name} sent this back on {when}',
    returnedByLine: 'Sent back by {name} ({role}) on {when}',
    returnedFixHint:
      'Fix what is asked, say what you changed in the note below, then submit it again. It '
      + 'keeps its number, {ref}, and goes through review and approval again as round {next}.',
    resubmit: 'Submit',
    resubmitting: 'Submitting…',
    returnCount_one: 'Sent back once',
    returnCount_other: 'Sent back {n} times',
    inReviewTitle: 'With {name} for review',
    inReviewBody: 'The first pass is the detailed one. {name} will approve it or send it back to you.',
    staleFormTitle: 'This form is out of date',
    staleFormBody:
      'It was published {when} and is not the one this version of the app describes, so some '
      + 'fields may be missing or wrong. A platform admin can put it right from Admin › Form '
      + 'templates. Anything you submit still routes and is still recorded.',
    staleFormDropped_one: 'One field this version no longer uses has been left off.',
    staleFormDropped_other: '{n} fields this version no longer uses have been left off.',
    forWhom: 'Who is this request for?',
    forWhomHint:
      'You raise requests for the sales team rather than for yourself, so the approval path '
      + 'follows whoever this is for. Start typing a name.',
    forWhomNoRowTitle: '{name} is not in the approval matrix',
    forWhomNoRowBody:
      'Nobody has been named to approve their requests, so one cannot be raised for them yet. '
      + 'A platform admin can add them in Admin › People and lanes.',
    onBehalfPlaceholder: 'Search the sales team by name',
    onBehalf: 'Raising on behalf of',
    onBehalfHint: 'Approvals route from this person’s matrix row, not yours.',
    orderType: 'Order type',
    salesOffice: 'Sales office',
    fromPurpose: 'from purpose',
    addLine: 'Add item',
    editLine: 'Edit item {n}',
    saveAndAdd: 'Add and start another',
    addLineHint: 'Each item opens in its own panel',
    // Two ways to work the items list, named for what they do. See line-grid.js.
    gridModeLabel: 'How items are edited',
    gridModePanel: 'One at a time',
    gridModeInline: 'In the grid',
    gridModeInlineHint: 'Edit cells in place. Click a product code to change the product.',
    itemDetails: 'Item details',
    descriptionSearch: 'Search by description',
    findEitherWay: 'Search by catalogue number or by description — both find the same product.',
    emptyGridTitle: 'No items yet',
    emptyGridBody: 'Add the products this request covers.',
    removeLine: 'Remove item {n}',
    lineNo: '#',
    productCode: 'Product',
    description: 'Description',
    quantity: 'Qty',
    unitPrice: 'Unit price',
    extPrice: 'Value',
    lotNumber: 'Lot/Batch No',
    standardCost: 'Std cost',
    extStandardCost: 'Ext. std cost',
    // Lot/batch is free text on every product and every purpose — no master list can hold
    // it, because it comes off inventory that turns over every fortnight.
    lotPlaceholder: 'e.g. 6D1750',
    lotHint: 'Type it or paste it from SAP.',
    productSearchAny: 'Search by code or description',
    mfgDate: 'Mfg date',
    expiry: 'Expiry',
    packSize: 'Pack size',
    nibTestingCode: 'NIB code',
    invoiceNumber: 'Invoice #',
    noLines: 'No items yet',
    noLinesBody: 'Add the products this request covers.',
    total: 'Total',
    totalHint: 'INR is the order value. USD decides the approval band.',
    lineCount_one: '{n} item',
    lineCount_other: '{n} items',
    productNotFound: 'No product matches “{q}”',
    productSearch: 'Search product code or description',
    customerSearch: 'Search customer code or name',
    priceFromMaster: 'Price from master list',
    priceTyped: 'Price typed by hand — it will be flagged to approvers',
    deactivatedProduct: 'This product is deactivated in the master list',
    draftSaved: 'Draft saved {when}',
    savingDraft: 'Saving…',
    // Said plainly, because the app no longer saves as you type: the user needs to know
    // the difference between "typed" and "stored".
    unsavedChanges: 'Not saved yet — saves when you leave this form',
    reviewCta: 'Review and submit',
    recall: 'Recall request',
    // States what happens, rather than asking whether you are sure. The dialog's own
    // buttons are the question; the body's job is to say what saying yes does.
    recallConsequence: 'Recalling {ref} withdraws it. {name} is told, and it stops there.',
    recalled: '{ref} recalled',
    copyRequest: 'Copy to new request',
    copied: 'Copied into a new draft — {ref}',
    deleteDraft: 'Delete draft',
    deleteDraftConfirm: 'Delete this draft? It cannot be recovered.',
  },

  fields: {
    shipToName: 'Ship-to name',
    shipToCustomer: 'Ship-to customer',
    soldToCustomer: 'Sold-to customer',
    soldToCustomerHint: 'Who is billed. Often the same account as the ship-to, and often not.',
    soldToName: 'Sold-to name',
    address: 'Address',
    city: 'City',
    state: 'State',
    postalCode: 'PIN code',
    contactPerson: 'Contact person',
    contactPhone: 'Contact phone',
    shipVia: 'Ship via',
    requiredBy: 'Required by',
    functionName: 'Function',
    fromMaster: 'master',
    suggested: 'suggested',
    caseNumber: 'Case number',
    caseNumberHint: 'The SFDC case this request answers.',
    rrContractNumber: 'RR contract number',
    /*
      Renamed from "FOC justification". Not every purpose is free of charge, and "FOC" is
      jargon to anyone raising their first request. The stored key stays `foc_justification`
      so existing requests and the purpose config keep working — this is what it is called on
      screen, which is a different question.

      It is now asked on every purpose and Remarks is gone. Two free-text boxes on one form
      is one too many: people put the reason in whichever they met first, and approvers read
      whichever they looked at first.
    */
    justification: 'Reason / justification',
    justificationHint:
      'Why this sample or replacement is being issued — the approvers read this first.',
    nibTestingCode: 'What NIB is testing',
    nibTestingCodeHint: 'For example, batch release.',
    nibAwbNumber: 'Airway bill number',
    nibAwbNumberHint: 'The airway bill the kit landed under. Add it when you have it.',
    nibInboundInvoiceNumber: 'Inbound invoice number',
    nibInboundInvoiceNumberHint: 'The invoice the kit landed under, so the wait for NIB\'s report can be measured.',
    originalInvoiceNumber: 'Original invoice number',
    originalInvoiceNumberHint: 'The invoice the goods went out on.',
    originalInvoiceDate: 'Original invoice date',
  },

  /**
   * Validation copy.
   *
   * These are read by someone in the middle of doing their job, so they say what to do
   * rather than what is wrong: "Add the ship-to name", not "Ship-to name is invalid".
   * No blame ("you forgot"), no jargon ("required field"), no shouting. Where a fix is
   * not in the requester's hands, the message says who can do it instead of leaving
   * them stuck.
   */
  validation: {
    railTitle: 'One thing left',
    railTitlePlural: '{n} things left',
    railClear: 'All done',
    ready: 'Ready to review',
    railClearBody: 'This request is ready to review.',
    jumpTo: 'Go to',

    required: '{field} is still needed',
    requiredPurpose: 'Start by choosing what this order is for',
    requiredLines: 'Add at least one item',
    invalidNumber: '{field} should be a number',
    mustBePositive: '{field} should be more than zero',
    tooLong: '{field} is longer than {max} characters',

    lineIncomplete: '{field} is still needed on item {n}',
    lineNoProduct: 'Choose a product for item {n}',
    unknownProduct: 'We could not find “{code}” in the product list',
    unknownProductFix: 'Search by code or description, or ask the steward to upload a newer file.',
    priceMissing: 'Item {n} needs a unit price',
    priceMissingFix: 'Picking a product from the list fills the list price for you.',
    dateOrder: 'Expiry should come after the manufacturing date',
    lineNeedsSomething: 'Search for a product, or type a description',

    /*
      Chain problems say their own piece.

      Four keys used to sit here restating what server/core/policy.js already says about a
      missing matrix row and an order above the top band. Nothing referenced them: the policy
      builds the sentence, because only it knows the actual value and the actual ceiling, and
      a second shorter version drifting alongside was a liability rather than a fallback.
    */

    attachmentTooLarge: '{name} is {size} — the limit is {max}',
    attachmentTooMany: 'You can attach up to {max} files',
    staleDraft: 'This request changed while you had it open. Reload before submitting.',
    // Asked only on a resubmission. The reviewer and every approver read this note before
    // the form, so a blank one costs each of them a diff they have to do by eye.
    changeNoteMissing: 'Say what you changed, so the approvers know what to look at.',
    // The customer fields are SAP's and cannot be typed here (23 Sep), so a gap in the
    // record is fixed in SAP or by choosing another account — and the message says so.
    masterFieldMissing: '{field} is missing from {account} in the SAP customer master. Correct it in SAP, or choose a different ship-to.',
    customerNotInMaster: '{code} is no longer in the customer master. Choose the customer again from the list.',
  },

  review: {
    title: 'Review before submitting',
    subtitle: 'This is exactly what approvers will see.',
    submit: 'Submit request',
    submitting: 'Submitting…',
    backToEdit: 'Back to edit',
    routesTo: 'Submitting will route to:',
    routesToNobody: 'No approvers resolved — this cannot be submitted yet.',
    chainTitle: 'Approval path',
    chainBand: '{band} band · {basis}',
    chainStep: 'Step {seq}',
    chainPurposeStep: 'Purpose approver',
    chainSkipped: 'Skipped — same person as step {seq}',
    submittedTitle: 'Submitted',
    submittedBody: '{ref} is with {name}. You will get an email at each step.',
    viewRequest: 'View request',
    newAnother: 'Raise another',
    printTitle: 'Non-Valued Form · {ref}',
    fixFirst: 'Fix what is left before submitting',
    toastSubmitted: '{ref} submitted',
  },

  list: {
    myRequestsTitle: 'My requests',
    inboxTitle: 'Waiting for your approval',
    filterInReview: 'In review',
    inboxTab: 'Waiting on you',
    decidedTab: 'Decided by you',
    decidedHint: 'Everything you have approved, rejected or sent back — newest first.',
    emptyDecided: 'You have not decided on anything yet',
    emptyDecidedBody: 'Requests you approve, reject or send back are kept here so you can look them up later.',
    filterReturned: 'Sent back',
    csTitle: 'Customer service queue',
    allTitle: 'All requests',
    columnRef: 'Reference',
    columnPurpose: 'Purpose',
    columnRequester: 'Requester',
    columnValue: 'Value',
    columnStatus: 'Status',
    columnUpdated: 'Updated',
    columnSubmitted: 'Submitted',
    columnApproved: 'Approved',
    columnInvoiceCheck: 'Invoice check',
    columnAge: 'Age',
    progress: '{done} of {total} approved',
    roundProgress: '{done} of {total} approved · round {round}',
    emptyMine: 'You have not raised anything yet',
    emptyMineBody: 'Your requests and drafts will appear here.',
    emptyInbox: 'Nothing waiting on you',
    emptyInboxBody: 'Approvals you need to act on will appear here.',
    emptyCs: 'The queue is clear',
    emptyCsBody: 'Approved requests waiting to be punched will appear here.',
    emptySearch: 'No requests match “{q}”',
    emptySearchBody: 'Try a different reference, name or product.',
    filterStatus: 'Status',
    filterPurpose: 'Purpose',
    resultCount_one: '{n} request',
    resultCount_other: '{n} requests',
  },

  detail: {
    timeline: 'Timeline',
    audit: 'Audit trail',
    lines: 'Items',
    header: 'Order details',
    attachments: 'Attachments',
    mails: 'Notifications',
    raisedBy: 'Raised by {name}',
    onBehalfOf: 'on behalf of {name}',
    submittedOn: 'Submitted {when}',
    updatedOn: 'Updated',
    noAudit: 'No audit events yet',
    noMails: 'No notifications sent yet',
    noAttachments: 'No attachments',
    yourTurnTitle: 'This one is with you',
    yourTurnBody: 'You are the {step} on this request. Nothing moves until you decide.',
    auditAction: 'Action',
    auditActor: 'Who',
    auditWhen: 'When',
    auditDetail: 'Detail',
  },

  approval: {
    approve: 'Approve',
    reject: 'Reject',
    approving: 'Approving…',
    rejecting: 'Rejecting…',
    comment: 'Comment',
    commentOptional: 'Comment (optional)',
    commentRequired: 'Reason for rejection',
    commentRequiredHint: 'The requester sees this. Say what needs to change.',
    commentMissing: 'A reason is needed to reject.',
    approveConfirm: 'Approve {ref} for {total}?',
    approveConsequence: 'Approving sends this to {next}.',
    approveConsequenceLast: 'Approving completes the chain and hands off to customer service.',
    rejectConsequence: 'Rejecting ends this request. {requester} would have to raise a new one.',
    // The reviewer's third option, and usually the right one. Named as an action on the
    // request rather than a verdict on it.
    sendBack: 'Send back for edits',
    sendingBack: 'Sending back…',
    sendBackReason: 'What needs changing',
    sendBackReasonHint: '{requester} sees this. Be specific — it is the whole message.',
    sendBackMissing: 'Say what needs changing, so {requester} knows what to fix.',
    /*
      What sending back now costs, said out loud.

      In August it returned to the reviewer alone and resumed where it stopped. It now starts
      the whole chain again, which is what the business asked for and is also a real cost to
      the person reading this sentence — they will be asked a second time. Saying so is how
      an approver decides between a send-back and a phone call.
    */
    sendBackConsequence:
      'Sending back returns {ref} to {requester} to fix and submit again. It keeps its number '
      + 'and comes back through the whole approval chain as round {next} — including you.',
    sendBackDone: 'Sent back to {requester}. It comes back to you as round {next} once they resubmit.',
    reviewTitle: 'Your review of {ref}',
    reviewLead: 'You are the first reader on this request.',
    reviewLeadBody:
      'Requests can be raised by anyone, so this pass is the detailed one. Check the lines and the ship-to, '
      + 'fix what you can yourself, and send it back only when you cannot.',
    // The reviewer's yes. Not "approve": they are not approving the spend, they are saying
    // the form is right and it can go to the people who will.
    reviewPassOn: 'OK to proceed',
    reviewPassOnConsequence: 'OK sends {ref} to {next} for approval.',
    reviewPassOnLast: 'OK completes the chain and hands {ref} to customer service.',
    skimTitle: 'Summary',
    skimHint: 'Already reviewed in detail by {name}. Open the full request if you need it.',
    skimShowAll: 'Show every line',
    decisionTitle: 'Your decision on {ref}',
    // Name the choice being asked for. "Your decision on X" describes the ceremony, not
    // the question, and leaves someone opening it from an email none the wiser.
    decisionTitleClear: 'Approve or reject {ref}',
    reviewTitleClear: 'Review {ref} before it goes to the approvers',
    commentHintReviewer:
      'The requester sees this. Needed if you send it back; optional if you OK it.',
    commentHintApprover:
      'The requester sees this. Needed if you send it back or reject; optional if you approve.',
    actingAsAdmin: 'You are acting on somebody else’s step. It is recorded as an override.',
    confirmComment: 'Your comment',
    confirmNoComment: 'You have not written a comment. That is fine here — nothing will be sent with it.',
    doneApproved: 'Approved. Thank you.',
    doneRejected: 'Rejected. {requester} has been told.',
    alreadyActioned: 'This step was already {status}.',
    // Read by a colleague who was offered the same step, after someone else took it — so it
    // names who, rather than leaving them to wonder whether the link is broken.
    alreadyActionedBody: '{name} did this on {when}. Nothing more is needed from you.',
    // The word for what a decided step did, inside alreadyActioned. Not doneApproved and
    // friends above, which are the whole thank-you line after deciding.
    stateApproved: 'approved',
    stateRejected: 'rejected',
    stateReturned: 'sent back',
    stateOther: 'handled',
    notYours: 'This action belongs to {name}',
    notYoursBody: 'You are signed in as {you}. Ask {name} to act, or an admin to reassign.',
    expired: 'This approval link has expired',
    expiredBody: 'Open the request in the app to act on it.',
    changed: 'This request changed after the email was sent',
    changedBody: 'Open the request to see the current version before deciding.',
    reopen: 'Reopen step',
    reopenConfirm: 'Reopen this step? The approver will be asked again.',
    waitingOn: 'Waiting on {name}',
    waitingSince: 'since {when}',
    reminderSent: 'Reminder sent {when}',
  },

  /**
   * Customer service.
   *
   * Two actions, and no third. Nikita Butala, 3 Sep: his team never edits a request, because
   * everybody signed what they read; and they never approve one here, because they approve it
   * in SAP and doing it twice is duplicate work. So the queue offers "it is fine, I am
   * punching it" and "I cannot punch it, here is why", and nothing else.
   */
  cs: {
    title: 'Customer service queue',
    subtitle: 'Fully approved and waiting to be punched in SAP.',

    tabMine: 'Assigned to me · {n}',
    tabAll: 'All · {n}',

    emptyMine: 'Nothing assigned to you',
    emptyMineBody: 'Requests where the approval matrix names you as the customer-service contact land here.',
    emptyMineOthers_one: 'There is 1 request in the wider queue.',
    emptyMineOthers_other: 'There are {n} requests in the wider queue.',
    showAll: 'Show the whole queue',
    emptyAll: 'The queue is clear',
    emptyAllBody: 'Approved requests waiting to be punched will appear here.',
    // Everything that has passed through this desk: accepted, or sent back by it. Not "all
    // requests" — customer service has no interest in a request that never reached them.
    tabHandled: 'Handled · {n}',
    emptyHandled: 'Nothing handled yet',
    emptyHandledBody: 'Requests you have accepted or sent back stay here as the record.',

    // --- OK to process ------------------------------------------------------
    accept: 'OK to process',
    accepting: 'Recording…',
    acceptTitle: 'OK to process {ref}',
    acceptConsequence:
      'This ends {ref} in the app. You punch it in SAP as usual — the app does not record the '
      + 'SAP number.',
    acceptTells: 'One email goes to:',
    acceptDone_one: '{ref} accepted — 1 person told.',
    acceptDone_other: '{ref} accepted — {n} people told.',
    acceptedTitle: 'Accepted by customer service on {when} by {name}',
    acceptedBody: 'Punched in SAP outside this app. Nothing more happens here.',

    // --- send back ----------------------------------------------------------
    sendBack: 'Send back for edits',
    sendingBack: 'Sending back…',
    sendBackTitle: 'Send {ref} back for edits',
    sendBackConsequence:
      'Sending back returns {ref} to {requester} to fix. After the fix it goes through review '
      + 'and the whole approval chain again as round {next}. It keeps its number.',
    sendBackReason: 'What needs fixing',
    sendBackReasonHint:
      '{requester} and the reviewer see this word for word. Say what to change — they cannot '
      + 'see your SAP screen.',
    sendBackTooShort: 'Please say what is wrong, in enough detail to act on.',
    sendBackDone: '{ref} sent back to {requester}',

    // --- the invoice check, on the row and on the tracker -------------------
    invoiceBannerTitle: 'Invoice check — worth a look before SAP',
    invoiceOk: 'Invoice checked',
    invoiceNone: 'No invoice',
    invoiceUnread: 'Invoice not read',
    invoiceItemMissing: 'Item not on invoice',
    invoicePartyDiffers: 'Invoice party differs',
    invoiceWorthALook: 'Worth a look',

    // --- acting from the email ---------------------------------------------
    emailTitle: 'Process or send back {ref}',
    notYours: 'This is for customer service',
    notYoursBody: 'You are signed in as {you}, who is not in customer service for this region.',
    alreadyHandled: 'This request has already been handled',
    alreadyHandledBody: 'It is now {status}. Nothing further is needed from this link.',
  },

  /**
   * Rounds — a request that has been sent back and fixed.
   *
   * The vocabulary is "round", not "version" or "revision": what repeats is the trip through
   * the chain, and the people reading these words are being asked to do the same thing a
   * second time. Naming that plainly is the difference between "again?" and "why again?".
   */
  round: {
    chip: 'Round {n}',
    noteTitle: 'What you changed',
    noteHint:
      'The reviewer and every approver read this before the form — say what you changed and '
      + 'why, in a sentence or two.',
    notePlaceholder: 'Changed the ship-to city to Pune and dropped the second item.',
    editNote: 'Edit the note',

    resubmittedTitle: 'Resubmitted — what changed',
    resubmittedMeta: 'Round {n} · resubmitted {when} by {name}',
    previousReturn: 'Round {prev} was sent back by {name} ({role}):',

    diffKind: 'Kind of change',
    diffWhat: 'What',
    diffBefore: 'Before',
    diffAfter: 'After',
    diffLine: 'Item {n} · {code}',
    diffLineAdded: 'Item added · {code}',
    diffLineRemoved: 'Item removed · {code}',
    diffAttachment: 'Attachment · {name}',
    diffTotal: 'Order value',
    diffPurpose: 'Purpose',
    diffEmpty: '(empty)',
    diffNone: 'Nothing on the form changed — see the note above.',
    diffShowAll: 'Show all {n} changes',
    diffShowFewer: 'Show fewer',
    diffCount_one: '1 change',
    diffCount_other: '{n} changes',

    reviewTitleAgain: 'Review before submitting again',
    reviewSubtitleAgain: 'This is exactly what the reviewer and the approvers will see.',
    routesToAgain: 'Submitting again starts round {n} and routes to:',
    chainTitleRound: 'Approval path · round {n}',

    earlierTitle: 'Earlier rounds',
    earlierSummary: 'Round {n} · submitted {when} · sent back by {name} ({role})',
    earlierOpenedWith: 'Opened with this note:',

    // The conversation between the people who sent it back and the person who fixed it.
    threadTitle: 'Round {n} — what was said',
    threadSentBack: 'sent back round {n}',
    threadNote: 'what changed for round {n}',
    threadNotSentYet: 'not sent yet',
    diffSummary: 'on the form',
    youApproved:
      'You approved round {prev} on {when}. Approving again records a fresh decision on round {n}.',
  },

  steward: {
    exportSheet: 'Download the sheet',
    exportCsv: 'CSV',
    title: 'Master data',
    subtitle: 'Products and customers used by every request.',
    datasets: 'Datasets',
    products: 'Products',
    customers: 'Customers',
    recordCount: '{n} records',
    unclaimed_one: '1 row from before this feed',
    unclaimed_other: '{n} rows from before this feed',
    lastSync: 'Last sync {when}',
    syncedOn: 'Master data · synced {when}',
    overdueOn: 'Product list overdue · synced {when}',
    neverSynced: 'Never synced',
    authority: 'Source of truth',
    authorityExcel: 'Excel upload',
    authorityPlatform: 'This platform',
    authorityExcelBody:
      'Records are read-only here. Changes come from the next upload.',
    authorityPlatformBody:
      'Stewards edit records here. Sync runs are paused; export to Excel keeps downstream consumers working.',
    authoritySwitch: 'Change source of truth',
    authoritySwitchWarn:
      'This changes where {dataset} records may be edited. Every steward and requester sees the change immediately.',
    authoritySwitchType: 'Type {word} to confirm',
    uploadTitle: 'Upload a file',
    uploadHint: 'Excel (.xlsx) or CSV, using the agreed column headers.',
    uploadPick: 'Choose file',
    uploadRun: 'Stage upload',
    staging: 'Reading file…',
    runsTitle: 'Sync history',
    runNo: 'Run',
    runWhen: 'When',
    runFile: 'File',
    runBy: 'By',
    runStats: 'Result',
    runStatus: 'Status',
    reconcileTitle: 'Reconciliation · run {id}',
    reconcileSubtitle: 'What this file would change. Nothing is applied until you say so.',
    statAdded: 'Added',
    statUpdated: 'Updated',
    statUnchanged: 'Unchanged',
    statDeactivated: 'Deactivated',
    statRejected: 'Rejected',
    applyRun: 'Apply {n} changes',
    applyRunConfirm: 'Apply this run? Deactivations hide records from new requests.',
    applied: 'Applied {when}',
    discardRun: 'Discard run',
    rejectedRows: 'Rows that could not be read',
    rowCount_one: '{n} row',
    rowCount_other: '{n} rows',
    rowsShown: 'showing {shown} of {total}',
    rowNo: 'Row',
    rowProblem: 'Problem',
    deactivateNeverDelete: 'Records are deactivated, never deleted.',
    snapshotTitle: 'Backup',
    snapshotBody:
      'The app keeps data in memory, so a restart empties it. Download a snapshot to keep your demo data.',
    snapshotExport: 'Download snapshot',
    snapshotImport: 'Restore snapshot',
    snapshotImportConfirm: 'Restore this snapshot? Everything currently in the app is replaced.',
    snapshotRestored: 'Snapshot restored — {n} requests, {p} products, {c} customers.',
    mappingTitle: 'Column mapping',
    mappingBody: 'Which column in the file feeds which field.',
  },

  /**
   * Approval matrix console. Its own block because the matrix is a system of record with its
   * own vocabulary — levels, bands, blanks that shorten a chain, people who are informed
   * rather than asked — and mixing that into the generic admin strings blurred all of it.
   */
  people: {
    intro:
      'Search for somebody by their Acme address. If they are not here you can add them; '
      + 'if they are, you can see and change every approval path they sit in.',
    searchLabel: 'Search for a person by address',
    searchPlaceholder: 'name@example.com',
    searchCta: 'Find',
    needAddress: 'Search by address, not by name',
    needAddressBody:
      'The approval matrix identifies people by their Acme address, so that two people '
      + 'with the same name can never be confused for one another.',

    addTitle: 'No account for {email}',
    addBody:
      'Nobody with that address is set up yet. Adding them creates the account; giving them '
      + 'an approval lane is the next step, and it is what lets requests actually route.',
    name: 'Name',
    nameNeeded: 'A name is needed.',
    roles: 'What they can do',
    rolesHint:
      'Requester raises requests. Approver can hold an approval step. Reviewer does the '
      + 'first detailed pass. Super approver can unstick a request that has outlived its '
      + 'approval path.',
    addCta: 'Add this person',
    added: '{name} was added.',

    cannotApproveTitle: 'The matrix names them as an approver, but they cannot approve',
    cannotApproveBody:
      'They are named on {n} rows and hold no role that can take an approval step, so a '
      + 'request reaching any of those rows cannot move. Give them Approver or Sales admin, '
      + 'or take them off those rows.',
    approvesOn: 'Named as an approver on {n} rows elsewhere in the matrix.',

    lanesTitle: 'Their approval lanes',
    laneAdd: 'Add a lane',
    laneTitle: 'Lane {n}',
    laneSave: 'Save lane',
    laneDelete: 'Delete lane',
    laneDeleteTitle: 'Delete lane {n}?',
    laneDeleteBody: 'Staged like any other matrix change, and visible in the diff before it goes live.',
    laneLastTitle: 'This is their only lane',
    laneLastBody:
      'Without a lane they cannot raise a request at all — there would be no approval path '
      + 'for one. Delete it only if they are leaving or moving division.',
    lanePlaceholder: 'address, or leave empty to skip',
    laneSkipped: 'Skipped — this lane has no such step',
    noLanesTitle: 'No approval lanes yet',
    noLanesBody:
      'They have an account but no path through the matrix, so they cannot raise a request. '
      + 'Add a lane to say who approves for them.',

    // People who signed in with their Acme account and found the app does not know them.
    turnedAwayTitle_one: '1 person signed in without access',
    turnedAwayTitle_other: '{n} people signed in without access',
    turnedAwayBody:
      'In the last {days} days, by the address their account actually has. Most are people '
      + 'the approval matrix lists under an address spelt differently. Look them up, add them, '
      + 'and correct the address in the matrix to match.',
    turnedAwayWhen: 'Last tried {when}',
    turnedAwayCta: 'Look up',
  },

  matrix: {
    sourceTitle: 'Where this came from',
    sourceFrom: 'Imported from {file}',
    sourceUnknown: 'No source file recorded — this is the seeded matrix.',
    exportSheet: 'Download the sheet',
    exportHint:
      'Download it, change what needs changing, and upload it back. The file that comes out '
      + 'is the file that goes in — same columns, same order.',
    upload: 'Upload the changed sheet',

    removalsTitle: 'This file would remove {n} rows',
    removalsBody:
      'Anyone removed keeps their submitted requests but cannot raise a new one. Check this '
      + 'is the whole sheet and not a partial export before applying it.',
    stageAnyway: 'I have checked — stage it',
    headerAlias: 'Column headings the platform matched to its own',
    informedTag: 'informed, not asked',
    bandNote:
      'A level applies from its own threshold upwards, so a larger order adds approvers rather '
      + 'than swapping them. Blank means that row skips the level; N/A means the row has no such level.',

    searchPlaceholder: 'Search anyone or anything — name, group, zone…',
    searchLabel: 'Search the approval matrix',
    allGroups: 'All groups',
    allZones: 'All zones',
    showing: 'Showing {shown} of {total}',
    noMatch: 'Nothing matches “{q}”',
    noMatchBody: 'Try a person’s name, a zone, or a group.',
    tableCaption: 'Approval matrix',

    colGroup: 'Group',
    colSub: 'Sub group',
    colZone: 'Zone',
    colRequester: 'Requester',
    colLevel: 'Level',
    colFrom: 'Was',
    colTo: 'Becomes',

    blank: '— none —',
    blankHint: 'Blank in the sheet: this row skips this level, so its chain is one step shorter.',
    naHint: 'N/A in the sheet: this row has no such level at all.',
    unknownPersonHint: '{name} is not in the user directory, so requests routing to them will be blocked.',

    previewTitle: 'What this sheet would change',
    previewOf: '{file} · {rows} rows read.',
    diffNone: 'Nothing would change',
    diffNoneBody: 'This sheet matches what is already live, cell for cell.',
    diffChanged: '{cells} cells on {rows} rows',
    diffAdded: '{n} new rows',
    diffRemoved: '{n} rows removed',
    diffStructural: 'This changes the shape of the chain, not just who is in it',
    levelsAdded: 'New level(s): {list}.',
    levelsRemoved: 'Level(s) gone: {list}.',
    addedList: 'New: {list}',
    removedList: 'Gone: {list}',
    unknownTitle: '{n} named people are not in the user directory',
    unknownBody:
      'Requests routing to them will be blocked at submit rather than sent to the wrong person: {list}. '
      + 'Add them under Users and roles.',
    warnings_one: '1 row could not be read',
    warnings_other: '{n} rows could not be read',
    stageUpload: 'Stage this sheet',
    staged: 'Sheet staged — publish to make it live',

    stagedTitle: 'There are staged matrix changes',
    stagedBody: 'You are looking at the staged version. Nothing routes differently until it is published.',
    stagedSummary: '{cells} cells on {rows} rows · {added} added · {removed} removed',

    replaceTitle: 'Replace a person',
    replaceCta: 'Replace a person',
    replaceHint:
      'Swaps one person for another everywhere they appear — every level, every row, including '
      + 'as a requester. This is the usual job when somebody leaves.',
    replaceFrom: 'Who is leaving',
    replaceTo: 'Who takes over',
    replaceToHint: 'They need a directory account to receive approvals. If they have none yet, this still stages.',
    replaceFound: 'Named in {n} place(s): {list}',
    replaceNotFound: '{name} is not named anywhere in the matrix.',
    replaceNeedBoth: 'Name both the person leaving and the person taking over.',
    replaceThis: 'Replace {name} throughout',
    replaced_one: '{from} → {to} in 1 place. Publish to make it live.',
    replaced_other: '{from} → {to} in {n} places. Publish to make it live.',
    replaceUnknownUser: '{name} has no directory account yet, so requests will block until one exists.',
  },

  admin: {
    title: 'Admin',
    subtitle: 'Configuration. Changes are staged, then published, and always audited.',
    approvalBasis: 'Approved on',
    approvalBasisHint:
      'Which value decides how far up the chain a request goes, for every request in this '
      + 'region. List price is what it would have sold for; standard cost is what it costs '
      + 'Acme. One setting, not one per purpose — what a request is for does not change '
      + 'who approves it.',
    basisListPrice: 'List price',
    basisStandardCost: 'Standard cost',
    tabPeople: 'People and lanes',
    tabPurposes: 'Purposes',
    tabMatrix: 'Approval matrix',

    // --- approval matrix editor -------------------------------------------
    matrixReviewer: 'Sales admin — reviews first',
    matrixReviewerHint:
      'Every request in this region goes to this person before it reaches any approver. They see the full detail, '
      + 'can correct it themselves, and can send it back to the requester.',
    matrixNoReviewer: 'Nobody set — requests go straight to the approvers',
    matrixBands: 'Value bands',
    matrixBandsHint:
      'The order value in USD decides how far up the chain a request goes. Change a ceiling here; which levels a band '
      + 'uses is set in the policy engine.',
    matrixBandCeiling: 'Up to (USD)',
    matrixBandNoCeiling: 'no ceiling',
    matrixBandOpen: 'No agreed approval path yet — requests in this band cannot be submitted',
    matrixRows: 'Who approves for whom',
    matrixRequester: 'Requester',
    matrixGroup: 'Group',
    matrixZone: 'Zone',
    matrixL1: 'L1 Sales manager',
    matrixL2: 'L2 Divisional head',
    matrixL3: 'L3 Director',
    matrixL3F: 'L3 Finance',
    matrixRowReviewer: 'Reviewer (if not the region default)',
    matrixAddRow: 'Add a requester',
    matrixRemoveRow: 'Remove {name} from the matrix',
    matrixRemoveRowBody: 'They will not be able to submit requests until they are added again.',
    matrixUnset: 'not set',
    matrixUnknownUser: 'not in the directory',
    matrixUnknownTitle: 'Some named approvers are not in the user directory',
    matrixUnknownBody:
      'Requests routing to them will be blocked at submit rather than sent to the wrong person: {names}. '
      + 'Add them under Users and roles, or pick someone else here.',
    matrixReadOnly: 'You can read the matrix. Changing it needs platform admin.',
    tabFx: 'FX rate',
    tabFlags: 'Feature flags',
    tabUsers: 'Users and roles',
    formCurrent: 'The form is version {n}, and it matches this build',
    formCurrentBody: 'Published {when}. Anyone filling a request in now sees the fields this code describes.',
    formStale: 'The form is version {n}, and it is not the one this build describes',
    formStaleBody:
      'Published {when}. The form lives in the database, so deploying code does not replace it — '
      + 'requests being filled in now are using the older field rules.',
    formRepublishHint:
      'Republishing rebuilds it from this build and the purposes now configured. Requests already '
      + 'submitted keep the version they were approved against, so nothing in flight moves.',
    formRepublish: 'Republish the form',
    formRepublished: 'The form is now version {n}.',
    tabAudit: 'Audit trail',
    auditIntro: 'Every change to every request, and to the configuration, newest first. Filter to one NVF number and download it as the evidence for that request — its steps and the notifications it sent.',
    auditRef: 'NVF number',
    auditRefPlaceholder: 'IN-NVF-2026-0008',
    auditActor: 'Person',
    auditActorPlaceholder: 'Name or address',
    auditAction: 'What happened',
    auditActionAll: 'Anything',
    auditFrom: 'From',
    auditTo: 'To',
    auditCsv: 'Download CSV',
    auditShowing: 'Showing {from}–{to} of {total}',
    auditNone: 'Nothing matches.',
    auditNoneBody: 'Try a wider date range, or clear a filter.',
    auditNewer: '← Newer',
    auditOlder: 'Older →',
    auditDraft: 'Draft',
    auditColWhen: 'When',
    auditColWhat: 'What',
    auditColRequest: 'Request',
    auditColWho: 'Who',
    auditColDetail: 'Detail',
    tabTemplates: 'Form templates',
    staged: 'Staged — not live yet',
    publish: 'Publish changes',
    publishConfirm: 'Publish {n} changes? New requests use them immediately.',
    published: 'Published {when} by {name}',
    discardStaged: 'Discard staged changes',
    noStaged: 'No staged changes',
    fxRate: 'INR → USD rate',
    fxEffective: 'Effective from',
    fxSource: 'Source',
    fxPlaceholderWarn:
      'The seeded rate is a placeholder. Confirm the official source before go-live.',
    flagOn: 'On',
    flagOff: 'Off',
    flagLocked: 'Cannot be turned on yet',
    templateVersion: 'Version {n}',
    templateStatus: 'Status',
    templateNewVersion: 'New draft version',
  },

  reports: {
    title: 'Reports',
    subtitle: 'Volume and flow across the region.',
    byStatus: 'By status',
    byPurpose: 'By purpose',
    byZone: 'By zone',
    tileTotal: 'Requests',
    tileOpen: 'In approval',
    tileValue: 'Approved value',
    tileCycle: 'Median approval time',
    cycleDays_one: '{n} day',
    cycleDays_other: '{n} days',
    exportCsv: 'Download CSV',
    noData: 'No requests in this range yet',
    noDataBody: 'Numbers appear once requests are submitted.',
  },

  mail: {
    /*
      The reference first, every time.

      Nikita, 8 Sep: "can it possible that we should start the NVF number first, then
      submitted and rejected after the NVF number in subject line". He files and sorts on it
      and writes mailbox rules against it, and a "[NVF]" prefix in front of every one of them
      pushed the part that differs towards where Outlook truncates. The reference already
      says NVF, so the prefix was paying for nothing.
    */
    subjectApproval: '{ref} · Approval needed · {total} · {purpose}',
    subjectSubmitted: '{ref} · Submitted',
    subjectApproved: '{ref} · Approved — ready for customer service',
    subjectRejected: '{ref} · Rejected',
    subjectHandoff: '{ref} · For processing · {purpose}',
    subjectReminder: '{ref} · Reminder — waiting on you ({days} days)',
    subjectReview: '{ref} · Review needed · {total} · {purpose}',
    subjectReturned: '{ref} · Sent back for edits',
    subjectRecalled: '{ref} · Withdrawn',
    // A resubmission says so in the subject line. An approver scanning an inbox needs to
    // know before opening it that this is the same request coming round again.
    subjectResubmitted: '{ref} · Resubmitted · {total} · {purpose}',
    subjectResubmittedReview: '{ref} · Resubmitted for review · {total} · {purpose}',
    subjectCsAccepted: '{ref} · Being processed by customer service',
    greeting: 'Hello {name},',
    approvalBody: '{requester} has raised a non-valued form that needs your approval.',
    approvalAction: 'Approve or reject from here — you do not need to open the app.',
    submittedBody: 'Your request {ref} is now with {name}. You will get an email at each step.',
    submittedBodyAgain:
      'Your request {ref} is back with {name} as round {n}. You will get an email at each step.',
    approvedBody: 'All approvals are complete. Customer service has been notified.',
    rejectedBody: '{name} rejected this request.',
    rejectedReason: 'Reason',

    // --- resubmitted, round 2 and beyond -----------------------------------
    resubmittedBody:
      '{requester} has fixed and resubmitted {ref}. This is round {n}, and it goes through the '
      + 'whole chain again.',
    resubmittedYouApproved: 'You approved round {prev} of this request on {when}.',
    resubmittedNote: 'What changed, in their words',
    resubmittedDiff: 'What changed on the form',
    resubmittedMore: '…and {n} more changes. Open the request for the full list.',
    resubmittedPrevious: 'Round {prev} was sent back by {name} ({role}): “{reason}”',

    // --- accepted by customer service --------------------------------------
    csAcceptedBody: '{name} in customer service accepted {ref} on {when} and is punching it in SAP.',
    csAcceptedWhy: 'You are getting this as the {role} on {ref}.',
    csAcceptedLast:
      'This is the last you will hear from this app about {ref} — from here the order is '
      + 'handled in SAP.',
    reviewBody: '{requester} has raised a non-valued form that needs your review.',
    reviewAction: 'You are the first reader — check the detail, fix what you can, or send it back.',
    reviewCta: 'Open the review',
    reviewCtaHint: 'Editing and sending back need the full request, so this one opens in the app.',
    // The email route stays open for them too — the confirm page shows the whole request
    // before anything is recorded, so acting from a phone is still a considered act.
    reviewOrDecide: 'Or, if it already looks right:',
    returnedBody: '{name} ({role}) has sent {ref} back to you for edits.',
    returnedReason: 'What needs changing',
    returnedCta: 'Open and edit',
    returnedKeepsRef:
      'Nothing is lost — {ref} keeps its number and its history. Fix it, add a note on what '
      + 'changed, and submit it again; it then goes through review and approval again.',
    attachmentsTitle: 'Attached',
    attachmentsTooLarge: 'Too large to attach — open the request to read it:',
    handoffBody: 'This request is fully approved and is waiting in your queue.',
    handoffCta: 'Open the queue',
    handoffAction: 'Say it is fine to process, or send it back — you do not need to open the app.',
    handoffGreeting: 'Customer service,',
    handoffFiles_one: 'One file is attached.',
    handoffFiles_other: '{n} files are attached.',
    csAcceptedGreeting: 'This is the last word on {ref}.',
    handoffHint: 'Keep the NVF reference in the PO field.',
    reminderBody: 'This request has been waiting {days} business days for your decision.',
    viewInApp: 'Open in the app',
    printableCopy: 'Printable copy',
    footer: 'Sent by {app} · {region}',
    footerAuto: 'This is an automated message. Replies are not monitored.',
    outboxTitle: 'Dev outbox',
    outboxSubtitle:
      'Mail is not connected yet. Everything the app would send lands here, with working action links.',
    outboxEmpty: 'No mail yet',
    outboxEmptyBody: 'Submit a request to see the approval mail.',
    outboxTo: 'To',
    outboxSubject: 'Subject',
    outboxWhen: 'When',
    outboxOpen: 'Open',
  },

  seam: {
    aiOff: 'Assistant unavailable',
    aiOffBody:
      'The assistant is switched off until a model key is provisioned. Everything in this app works without it.',
    mailDev: 'Mail is not connected — messages go to the dev outbox',
    mailDevBody: 'Action links in the outbox work exactly like the real emails will.',
    sapOff: 'SAP not connected',
    sapOffBody: 'Orders are punched in SAP outside this app, and the app does not read them back.',
    invoiceFileOnly: 'Invoices are read from the attached file',
    invoiceFileOnlyBody:
      'An attached invoice PDF is read and checked against this request. Looking one up by '
      + 'number needs SAP, which is not connected — so an invoice nobody attaches is still '
      + 'checked by eye at the customer service desk.',
    directoryStub: 'Roles come from the seeded user list',
    directoryStubBody: 'Entra group mapping replaces this once security approves group read.',
    dbPostgres: 'Data is stored in PostgreSQL',
    dbPostgresBody:
      'Requests, approvals and history survive a restart. Master data is refreshed by sync runs.',
    dbMemory: 'Data is held in memory',
    dbMemoryBody:
      'A restart clears everything. Download a snapshot from Master data to keep your work.',
    syncManual: 'Master data is synced from file uploads',
    syncManualBody: 'The scheduled OneDrive watcher activates once file access is granted.',
    pendingCheckpoint: 'Pending confirmation ({id})',
  },

  chain: {
    previewTitle: 'Who will approve this',
    // Deliberately "or", not "and": any one of them can take it, and whoever does decides
    // who is asked next.
    orOneOf: '{first} or {rest}',
    branches: 'This request can travel {n} different paths — whoever acts first decides which.',
    previewEmpty: 'Pick a purpose and add a value to see the approval path.',
    stripSkipped_one: '1 level not needed',
    stripSkipped_other: '{n} levels not needed',
    // Why a level the sheet declares is not on this particular request. Said out loud,
    // because a chain with one step missing and no reason reads as a bug or a loophole.
    skippedBelowBand: 'not needed below {band}',
    skippedOwnRequest: 'skipped — you are the named reviewer for this requester',
    skippedNotApplicable: 'the sheet says N/A for this requester',
    skippedBlank: 'no one named for this requester',
    band: 'Approval band',
    basis: 'Based on {usd} ({inr})',
    levelL1: 'Sales manager',
    levelL2: 'Divisional head',
    levelL3: 'Director',
    levelFin: 'Finance partner',
    levelPurpose: '{role}',
    unresolved: 'Not configured',
    dedupe: 'Same person as an earlier step — will be asked once',
  },

  /*
    What a phone says that a desk does not. Short on purpose: these sit under icons, in a
    strip five or six across a 390px screen, and in the bar along the bottom.
  */
  phone: {
    // The steps of a request — the form's own sections, named in a word or two. Seven of
    // them share a 360px screen when a request has come back, so "Changes" did not fit.
    stepChanges: 'Fix',
    stepRequester: 'Order',
    stepSoldTo: 'Sold to',
    stepShipTo: 'Ship to',
    stepPurpose: 'Details',
    stepItems: 'Items',
    stepReview: 'Review',
    stepsLabel: 'Steps of this request',
    stepOf: 'Step {n} of {total}',
    stepLeft_one: '{n} thing left',
    stepLeft_other: '{n} things left',
    stepClear: 'nothing left',
    thingsLeft_one: '{n} left',
    thingsLeft_other: '{n} left',
    changePurpose: 'Change what this order is for',
    // The full-screen search a picker opens on a phone.
    // The box above says what can be searched for; this only says to start.
    pickerPrompt: 'Start typing to see matches.',
    pickerUseTyped: 'Use “{q}”',
    // The way back to the decision, once an approver has scrolled down into the request.
    decide: 'Decide',
    takePhoto: 'Take a photo',
  },

  /*
    Signed in with a Acme account, but not part of the app (server/core/access.js).

    Written for the likeliest reader: somebody the approval matrix already names under a
    differently spelt address. They need the address they signed in with, the people who can
    fix it, and the one sentence that says the two have to match.
  */
  access: {
    title: 'You do not have access to Sample Ordering yet',
    signedInAs: 'You are signed in as',
    whoFor:
      'Sample Ordering is for the people in the India approval matrix: the sales teams who '
      + 'raise sample requests, the managers who approve them, and customer service.',
    howTitle: 'How to get access',
    stepAsk:
      'Ask an admin to add you, and say what you need to do: raise requests, approve them, or '
      + 'process them for customer service.',
    stepMatrix:
      'Already in the approval matrix? It may list you under an address spelt differently. Ask '
      + 'the admin to change it to {email}, exactly as it is shown here.',
    adminsLabel: 'Admins who can add you',
    emailAdmin: 'Email {name}',
    noAdmins: 'Nobody is set up as an admin for India yet. Ask the Sample Ordering team to add you.',
    adminsCanSee: 'Admins can also see that you signed in, under this address.',
    copyAddress: 'Copy my address',
    copied: 'Your address is copied.',
    copyFailed: 'Copying did not work here. Your address is {email}.',
    otherAccount: 'Use a different account',
    noMailTitle: 'Your sign-in did not include a mail address',
    noMailBody:
      'The app could only see {name}. Tell the admin that as well: the app registration may be '
      + 'missing its "email" claim.',
    mailSubject: 'Access to Sample Ordering (NVF)',
    mailBody:
      'Hi {admin},\n\nPlease give me access to Sample Ordering (NVF). I signed in as {name}, '
      + '{email}.\n\nI need to: \n\nThanks',
    // What every API answers somebody signed in but not set up.
    gateRefusal: 'You are signed in, but you are not set up in Sample Ordering yet.',
    viewingAsOff: 'Viewing as is off here: people sign in with their own Acme accounts.',
  },

  // The sign-in in front of the app ran out while the page was open (public/js/sign-in.js).
  session: {
    expiredTitle: 'Your sign-in has expired',
    expiredBody:
      'Sign in again to carry on. The change you made just now may not have been saved, so '
      + 'check it once you are back.',
    signInAgain: 'Sign in again',
  },

  errors: {
    notFoundTitle: 'That page does not exist',
    notFoundBody: 'The link may be old, or the request may have been removed.',
    notFoundCta: 'Go home',
    forbiddenTitle: 'You do not have access to this',
    forbiddenBody: 'Your roles in {region} do not cover this screen.',
    forbiddenCta: 'Go home',
    signInTitle: 'Sign in required',
    signInBody: 'Sign in with your Acme account to continue.',
    signInCta: 'Sign in',
    serverTitle: 'The app could not load',
    serverBody: 'Reload the page. If it keeps happening, tell IT what you were doing.',
    conflictTitle: 'Someone changed this first',
    conflictBody: 'Reload to see the current version before acting.',
  },

  a11y: {
    statusLabel: 'Status: {label}',
    sortBy: 'Sort by {column}',
    rowEmpty: 'Item {n} is empty',
    rowChecking: 'Item {n} is being checked',
    rowValid: 'Item {n} is complete',
    rowInvalid: 'Item {n} needs attention',
    validationRegion: 'Validation messages',
    toastRegion: 'Notifications',
    themeToggle: 'Change colour theme',
    personaSwitcher: 'Change the user being viewed',
  },
};

const BUNDLES = { en };

/**
 * Resolve a dotted key against a locale bundle and interpolate {placeholders}.
 * Missing keys return the key itself — loudly wrong in the UI rather than silently blank.
 */
/**
 * Is this key in the bundle?
 *
 * The precise question, for the two callers that need to tell "missing" from "text": the
 * copy-key scan in tests/unit.test.js, and any renderer deciding whether to show a hint at
 * all. Everything else should call `t` and get something readable.
 */
export function has(key, locale = DEFAULT_LOCALE) {
  const bundle = BUNDLES[locale] || BUNDLES[DEFAULT_LOCALE];
  return typeof String(key).split('.')
    .reduce((acc, part) => (acc == null ? acc : acc[part]), bundle) === 'string';
}

/**
 * Something readable from a key nobody defined. "fields.remarks" → "Remarks".
 *
 * Never pretty, and never meant to be reached. It exists because a missing key used to be
 * rendered as itself — loud, which was the right instinct for a developer and the wrong
 * outcome for the person filling in the form. On 8 Sep a UAT requester was looking at a
 * field labelled FIELDS.REMARKS with the placeholder "fields.remarksHint", because the form
 * template is data and still described a field the code had deleted along with its copy.
 *
 * Loudness moved to where it belongs: the scan in tests/unit.test.js fails the build on any
 * key the source asks for and copy.js does not define. Keys that come from *data* cannot be
 * caught that way, and those are exactly the ones a person ends up reading.
 */
function humanise(key) {
  const last = String(key).split('.').pop() || '';
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : String(key);
}

export function t(key, vars, locale = DEFAULT_LOCALE) {
  const bundle = BUNDLES[locale] || BUNDLES[DEFAULT_LOCALE];
  const value = key.split('.').reduce((acc, part) => (acc == null ? acc : acc[part]), bundle);
  if (typeof value !== 'string') return humanise(key);
  if (!vars) return value;
  return value.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  );
}

/**
 * Count-aware lookup: `tn('request.lineCount', 1)` → "1 item", `tn(…, 4)` → "4 items".
 *
 * Resolves `<key>_one` / `<key>_other`, falling back to the bare key. English only needs
 * two forms; a locale with more (or with none, like Japanese) adds or drops suffixes here
 * without a single call site changing.
 */
export function tn(key, count, vars, locale = DEFAULT_LOCALE) {
  const suffix = Math.abs(Number(count)) === 1 ? '_one' : '_other';
  const merged = { n: count, ...(vars || {}) };
  // `has` rather than comparing the result to the key: t() no longer returns the key.
  if (has(`${key}${suffix}`, locale)) return t(`${key}${suffix}`, merged, locale);
  return t(key, merged, locale);
}

/** Whole sub-tree, for screens that need many strings at once. */
export function section(name, locale = DEFAULT_LOCALE) {
  const bundle = BUNDLES[locale] || BUNDLES[DEFAULT_LOCALE];
  return bundle[name] || {};
}

export default { t, tn, has, section, LOCALES, DEFAULT_LOCALE };
