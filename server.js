/**
 * Sample Ordering Platform — entrypoint.
 *
 * Deployed by ADC to Azure App Service. Read CLAUDE.md before changing anything in this
 * file: the entrypoint name, the identity helpers, the listen call and /health are all
 * load-bearing for the deployment, not stylistic choices.
 */

import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { getRepo, bootstrap } from './server/repos/index.js';
import { getProviders } from './server/providers/index.js';
import { startSchedulers } from './server/jobs/schedulers.js';
import { mountRoutes, parsesOwnBody } from './server/routes/index.js';
import {
  DEV_MODE, DEV_IMPERSONATION_COOKIE, DEV_REFUSAL_COOKIE, DEFAULT_REGION,
} from './server/core/env.js';
import { resolveDevUser, devUserRefusal } from './server/core/dev-identity.js';
import { useMailAddress } from './server/core/signed-in.js';
import { setDisplayTimeZone } from './shared/format.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Identity. Sign-in happens in App Service Easy Auth before the request reaches us.
// These two helpers are copied verbatim from the ADC guidance — do not paraphrase them,
// do not add an auth library, do not add a login route.
// ---------------------------------------------------------------------------

function currentUser(req) {
  const name = req.headers["x-ms-client-principal-name"];
  if (!name) return null;
  let claims = [];
  const encoded = req.headers["x-ms-client-principal"];
  if (encoded) {
    try {
      claims = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")).claims || [];
    } catch { /* malformed header - treat as no claims */ }
  }
  const claim = (t) => (claims.find((c) => c.typ === t) || {}).val || "";
  return { email: name, displayName: claim("name") || name };
}

function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) {
    return res.status(401).json({ error: "Sign-in required.", loginUrl: "/.auth/login/aad" });
  }
  req.user = user;
  next();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

await bootstrap();
const repo = getRepo();
const providers = getProviders();

// Everything the server renders is read by somebody in the region, not on the App Service
// clock, which is UTC. The browser never calls this and shows the viewer's own time.
setDisplayTimeZone(repo.getRegion(DEFAULT_REGION)?.timezone);

const app = express();
app.disable('x-powered-by');
/*
  12 MB is plenty for every request body but the two that carry files.

  A snapshot import moves the whole product and customer master, and an attachment upload
  moves up to 50 MB of one file. Both routes parse their own body at their own limit, so the
  general parser steps aside for them — it runs first otherwise, and refuses the body before
  the route that would have accepted it is reached. Which routes those are is declared in
  routes/index.js, next to the routes themselves.

  The general limit stays where it is: nothing else has any business sending that much.
*/
const json = express.json({ limit: '12mb' });
app.use((req, res, next) => (parsesOwnBody(req.path) ? next() : json(req, res, next)));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

/**
 * Development identity stub.
 *
 * In production Easy Auth sets x-ms-client-principal-name and this middleware does
 * nothing. Locally there is no Easy Auth, so the "Viewing as" persona switcher writes a
 * cookie and we present it in the same header shape. currentUser() stays untouched and
 * still reads only the platform headers.
 *
 * `?devUser=<address>` is the same mechanism reached from a URL instead of the switcher, so
 * a tester can be sent a link that opens as them. It is honoured on the document request —
 * the SPA's own calls carry no query string — which is why it is written to the cookie here
 * rather than merely used for this one request. Who may be arrived at is decided in
 * core/dev-identity.js, and a refusal is put in a cookie of its own so the page can say what
 * happened instead of quietly opening as somebody else.
 */
app.use((req, res, next) => {
  if (!DEV_MODE) return next();
  if (req.headers['x-ms-client-principal-name']) return next();

  const cookie = req.headers.cookie || '';
  const match = cookie.match(new RegExp(`${DEV_IMPERSONATION_COOKIE}=([^;]+)`));
  let email = match ? decodeURIComponent(match[1]) : repo.getDefaultDevUserEmail();

  const asked = typeof req.query.devUser === 'string' ? req.query.devUser : '';
  if (asked) {
    const resolved = resolveDevUser(repo, DEFAULT_REGION, asked);
    if (resolved.ok) {
      email = resolved.email;
      // Express encodes the value itself; encoding here too would double-encode the '@'.
      res.cookie(DEV_IMPERSONATION_COOKIE, email, { httpOnly: false, sameSite: 'Lax', path: '/' });
    } else {
      res.cookie(DEV_REFUSAL_COOKIE, devUserRefusal(resolved.reason, asked),
        { httpOnly: false, sameSite: 'Lax', path: '/' });
    }
  }

  if (email) {
    const user = repo.findUser(email);
    req.headers['x-ms-client-principal-name'] = email;
    if (user) {
      const claims = { claims: [{ typ: 'name', val: user.display_name }] };
      req.headers['x-ms-client-principal'] = Buffer.from(JSON.stringify(claims)).toString('base64');
    }
  }
  next();
});

/**
 * The signed-in person, by their mail address.
 *
 * Acme sign-in names are u######@example.com; everything in this app knows people
 * by firstname_lastname@example.com. This swaps the one for the other, from the `email` claim
 * Easy Auth passes through, so that currentUser() above is handed the address it can match.
 * See server/core/signed-in.js.
 */
app.use(useMailAddress);

/** Health. ADC probes this after deploy; a degraded adapter must show up here. */
app.get('/health', (req, res) => {
  const critical = providers.criticalFailures();
  if (critical.length) {
    return res.status(503).json({ status: 'degraded', failing: critical });
  }
  res.json({ status: 'ok' });
});

/**
 * Which build is running.
 *
 * There is no bundler here and no content hashes in filenames, so a browser holding an old
 * copy of public/js has no way to find out it is old — it will happily run last week's UI
 * against this week's API and look, to the person using it, exactly like a deploy that did
 * not happen. That is precisely what it looked like after the August deploy.
 *
 * The stamp is the newest mtime across the served source, so it changes when and only when
 * something the browser runs has changed. The client polls it and offers a reload.
 */
const BUILD_STAMP = buildStamp();

function buildStamp() {
  const roots = ['public', 'shared'].map((dir) => path.join(__dirname, dir));
  let newest = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else newest = Math.max(newest, fs.statSync(full).mtimeMs);
    }
  };
  for (const root of roots) {
    try { walk(root); } catch { /* a missing directory is not worth failing boot over */ }
  }
  return String(Math.round(newest));
}

app.get('/version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ build: BUILD_STAMP });
});

/*
  Static assets. `shared/` is served as well as `public/` because status-map, format and
  copy are imported by the browser and by the server from the same source file.

  `no-cache` rather than a max-age: the browser may keep the file, but it has to ask before
  using it. Without that a deploy reaches the server and not the people looking at it, and
  the only advice anyone can give is "try a hard refresh", which is not advice.
*/
const staticOptions = {
  etag: true,
  setHeaders: (res) => res.set('Cache-Control', 'no-cache'),
};
app.use('/shared', express.static(path.join(__dirname, 'shared'), { ...staticOptions, extensions: [] }));
app.use(express.static(path.join(__dirname, 'public'), staticOptions));

/**
 * Durability boundary.
 *
 * PostgresRepo mutates its in-memory projection synchronously and queues the matching
 * database write. This is where the queue is drained: the response does not go out until
 * the transaction has committed, so a caller told their request was saved can reload and
 * find it. MemoryRepo has no flush and this is a no-op for it.
 *
 * On a write that cannot be persisted the client is told, rather than being handed a 200
 * for something that only ever existed in memory.
 */
app.use((req, res, next) => {
  if (typeof repo.flush !== 'function') return next();
  if (req.method === 'GET' || req.method === 'HEAD') return next();

  let settled = false;
  const send = res.json.bind(res);
  res.json = (body) => {
    if (settled) return send(body);
    settled = true;
    repo.flush().then(
      () => send(body),
      (err) => {
        console.error('[persist] flush failed:', err.message);
        res.status(503);
        send({ error: 'The change could not be saved. Nothing was recorded.' });
      }
    );
    return res;
  };
  next();
});

mountRoutes(app, { currentUser, requireUser });

// SPA fallback — anything that is not an API, an action link or a file is a client route.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/a/') || req.path.startsWith('/dev/')) {
    return next();
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({ error: err.expose ? err.message : 'Something went wrong' });
});

startSchedulers();

app.listen(process.env.PORT || 8080, "0.0.0.0");

console.log(`${'='.repeat(64)}
 Sample Ordering Platform — region IN
 Listening on port ${process.env.PORT || 8080}
 Data: ${repo.kind()}  ·  Mail: ${providers.mail.name}  ·  Assistant: ${providers.model.enabled ? 'on' : 'off'}
 ${DEV_MODE ? 'Dev mode: identity stub active, /dev/outbox enabled' : 'Production mode: Easy Auth identity'}
${'='.repeat(64)}`);

export { app, currentUser, requireUser };
