/**
 * api.js — the only place the client talks to the server.
 *
 * Errors are normalised into one shape so screens never have to branch on transport
 * details, and a 401 is turned into the Easy Auth sign-in redirect the platform expects
 * rather than a mysterious failure.
 */

export class ApiError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/*
  A sign-in that ran out while the page was open.

  Easy Auth stands in front of every request, so once its session ends the server never sees
  the call: Easy Auth answers it, with a redirect to Microsoft's sign-in page. A fetch that
  followed that redirect would be refused by the browser as a cross-origin read, and the
  person would be told the app "could not reach the server" in the middle of a form. So the
  redirect is not followed. It is recognised for what it is, and the shell offers to sign in
  again (app.js). A bare 401 from Easy Auth, without the app's own sign-in link, means the
  same thing.
*/
function sessionExpired() {
  window.dispatchEvent(new CustomEvent('nvf:session-expired'));
  return new ApiError('Your sign-in has expired.', { status: 401 });
}

async function request(method, path, body, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      redirect: 'manual',
    });
  } catch {
    throw new ApiError('The app could not reach the server. Check your connection.', { status: 0 });
  }

  // No API here ever redirects, so a redirect is the sign-in in front of it.
  if (response.type === 'opaqueredirect') throw sessionExpired();

  if (response.status === 401) {
    const payload = await response.json().catch(() => ({}));
    // Easy Auth owns sign-in. Sending the browser there is the whole recovery path.
    if (payload.loginUrl && !options.noRedirect) {
      window.location.href = payload.loginUrl;
      throw new ApiError('Sign-in required.', { status: 401, body: payload });
    }
    if (!payload.loginUrl) throw sessionExpired();
    throw new ApiError('Sign-in required.', { status: 401, body: payload });
  }

  if (response.status === 204) return null;

  const type = response.headers.get('content-type') || '';
  if (!type.includes('application/json')) {
    const text = await response.text();
    if (!response.ok) throw new ApiError(text || 'Something went wrong', { status: response.status });
    return text;
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Signed in, but no longer set up — access was taken away while the page was open. The
    // shell swaps itself for the page that says how to get it back (app.js).
    if (response.status === 403 && payload.code === 'NOT_SET_UP') {
      window.dispatchEvent(new CustomEvent('nvf:not-set-up'));
    }
    throw new ApiError(payload.error || 'Something went wrong', { status: response.status, body: payload });
  }
  return payload;
}

const qs = (params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const api = {
  me: () => request('GET', '/api/me'),
  setTheme: (theme_pref) => request('PUT', '/api/me/theme', { theme_pref }),
  /** Signed in, not set up: say so, so Admin › People can show who came by. */
  noteTurnedAway: () => request('POST', '/api/me/turned-away', {}),
  config: (region) => request('GET', `/api/config/${encodeURIComponent(region)}`),

  listRequests: (params) => request('GET', `/api/requests${qs(params)}`),
  getRequest: (id) => request('GET', `/api/requests/${encodeURIComponent(id)}`),
  createRequest: (body) => request('POST', '/api/requests', body),
  patchRequest: (id, body) => request('PUT', `/api/requests/${encodeURIComponent(id)}`, body),
  /** Same validator, nothing written — for keystroke-rate feedback. */
  validateRequest: (id, body) => request('POST', `/api/requests/${encodeURIComponent(id)}/validate`, body),
  deleteRequest: (id) => request('DELETE', `/api/requests/${encodeURIComponent(id)}`),
  reviewRequest: (id) => request('POST', `/api/requests/${encodeURIComponent(id)}/review`, {}),
  submitRequest: (id, confirmation_token) =>
    request('POST', `/api/requests/${encodeURIComponent(id)}/submit`, { confirmation_token }),
  recallRequest: (id, reason) => request('POST', `/api/requests/${encodeURIComponent(id)}/recall`, { reason }),
  returnRequest: (id, reason) => request('POST', `/api/requests/${encodeURIComponent(id)}/return`, { reason }),
  copyRequest: (id) => request('POST', `/api/requests/${encodeURIComponent(id)}/copy`, {}),

  decideStep: (id, seq, decision, comment) =>
    request('POST', `/api/requests/${encodeURIComponent(id)}/steps/${seq}/${decision}`, { comment }),
  reopenStep: (id, seq) => request('POST', `/api/requests/${encodeURIComponent(id)}/steps/${seq}/reopen`, {}),

  csAccept: (id) => request('POST', `/api/requests/${encodeURIComponent(id)}/cs-accept`, {}),

  addAttachment: (id, body) => request('POST', `/api/requests/${encodeURIComponent(id)}/attachments`, body),
  removeAttachment: (id, attachmentId) =>
    request('DELETE', `/api/requests/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`),

  searchProducts: (params) => request('GET', `/api/master/products${qs(params)}`),
  searchCustomers: (params) => request('GET', `/api/master/customers${qs(params)}`),
  searchUsers: (params) => request('GET', `/api/directory/users${qs(params)}`),

  syncSources: () => request('GET', '/api/sync/sources'),
  syncRuns: (params) => request('GET', `/api/sync/runs${qs(params)}`),
  syncRun: (id) => request('GET', `/api/sync/runs/${encodeURIComponent(id)}`),
  syncUpload: (body) => request('POST', '/api/sync/upload', body),
  syncApply: (id) => request('POST', `/api/sync/runs/${encodeURIComponent(id)}/apply`, {}),
  syncDiscard: (id) => request('POST', `/api/sync/runs/${encodeURIComponent(id)}/discard`, {}),
  setAuthority: (id, authority, confirm) =>
    request('PUT', `/api/sync/sources/${encodeURIComponent(id)}/authority`, { authority, confirm }),
  putMasterRecord: (dataset, record) =>
    request('POST', `/api/master/${encodeURIComponent(dataset)}`, { record }),

  importSnapshot: (snapshot) => request('POST', '/api/snapshot/import', { snapshot }),

  admin: () => request('GET', '/api/admin'),
  stageAdmin: (section, value) => request('PUT', `/api/admin/${encodeURIComponent(section)}`, { value }),
  discardStaged: () => request('DELETE', '/api/admin/staged'),
  publishAdmin: () => request('POST', '/api/admin/publish', {}),
  republishForm: () => request('POST', '/api/admin/form/republish', {}),

  // --- approval matrix, the system of record for who approves what ------------
  getMatrix: () => request('GET', '/api/admin/matrix'),

  // People, and the approval lanes they sit in. Keyed on the address, because that is what
  // the approval matrix carries.
  person: (email) => request('GET', `/api/admin/people/${encodeURIComponent(email)}`),
  turnedAway: () => request('GET', '/api/admin/people/turned-away'),
  addPerson: (body) => request('POST', '/api/admin/people', body),
  updatePerson: (email, body) => request('PUT', `/api/admin/people/${encodeURIComponent(email)}`, body),
  personLane: (email, body) => request('POST', `/api/admin/people/${encodeURIComponent(email)}/lanes`, body),

  // Unsticking a live request. Both need the super approver role server-side.
  reassignStep: (id, body) => request('POST', `/api/requests/${id}/reassign`, body),
  forceComplete: (id, body) => request('POST', `/api/requests/${id}/force-complete`, body),
  /** Parse an uploaded sheet and diff it. Pass stage:true to keep it. */
  previewMatrix: (body) => request('POST', '/api/admin/matrix/preview', body),
  replaceMatrixPerson: (body) => request('POST', '/api/admin/matrix/replace-person', body),
  matrixPerson: (name) => request('GET', `/api/admin/matrix/people/${encodeURIComponent(name)}`),
  setFlag: (key, value) => request('PUT', `/api/admin/flags/${encodeURIComponent(key)}`, { value }),
  adminAudit: (params) => request('GET', `/api/admin/audit${qs(params)}`),
  // A plain link, like the requests export: the browser downloads it with the session cookie.
  adminAuditCsvUrl: (params) => `/api/admin/audit.csv${qs(params)}`,

  reportSummary: () => request('GET', '/api/reports/summary'),

  devPersonas: () => request('GET', '/api/dev/personas'),
  devImpersonate: (email) => request('POST', '/api/dev/impersonate', { email }),
  devOutbox: () => request('GET', '/api/dev/outbox'),
};

/** Read a File into base64 for the JSON upload endpoints. */
export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });
}
