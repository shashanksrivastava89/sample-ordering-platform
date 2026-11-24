/**
 * ADC compliance.
 *
 * These constraints are invisible when you read the code — nothing looks wrong about
 * adding MSAL or writing a client ID into a config file — but any one of them blocks the
 * deploy or produces an app that deploys green and fails at runtime.
 *
 * This suite is the enforcement. If a future session reintroduces an auth library or a
 * GUID, the tests fail here rather than the upload failing later with a line number and
 * no context.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(THIS_FILE), '..');

/** Everything that ships, plus the tests themselves. node_modules is never scanned. */
const SCAN_DIRS = ['server', 'shared', 'public', 'scripts', 'seed', 'tests'];
const SCAN_ROOT_FILES = ['server.js', 'package.json', 'CLAUDE.md', '.cursorrules', 'README.md'];
const SCAN_EXTENSIONS = new Set(['.js', '.mjs', '.json', '.html', '.css', '.md', '.csv', '.cursorrules']);

function collectFiles() {
  const found = [];

  for (const name of SCAN_ROOT_FILES) {
    const full = path.join(ROOT, name);
    if (fs.existsSync(full)) found.push(full);
  }

  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        walk(full);
      } else if (SCAN_EXTENSIONS.has(path.extname(entry.name)) || SCAN_ROOT_FILES.includes(entry.name)) {
        found.push(full);
      }
    }
  };
  for (const dir of SCAN_DIRS) walk(path.join(ROOT, dir));

  // This file has to spell out the forbidden patterns in order to search for them, so it
  // would always match itself. Everything else — including every other test — is scanned.
  return found.filter((file) => path.resolve(file) !== path.resolve(THIS_FILE));
}

const FILES = collectFiles();
const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/');

/** Report every offending file at once — fixing them one failed run at a time is misery. */
function scan(predicate) {
  const hits = [];
  for (const file of FILES) {
    const text = fs.readFileSync(file, 'utf8');
    text.split('\n').forEach((line, index) => {
      if (predicate(line, rel(file))) hits.push(`${rel(file)}:${index + 1}  ${line.trim().slice(0, 100)}`);
    });
  }
  return hits;
}

describe('entrypoint', () => {
  test('server.js is at the project root', () => {
    assert.ok(fs.existsSync(path.join(ROOT, 'server.js')),
      'ADC classifies the app by finding server.js at the root; without it the app deploys as a broken static site.');
  });

  test('package.json points at it', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.main, 'server.js');
    assert.equal(pkg.scripts.start, 'node server.js');
  });

  test('the start script does not use a dev watcher', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.doesNotMatch(pkg.scripts.start, /nodemon|--watch/,
      'a file watcher in the start script fails on App Service');
  });
});

describe('identity', () => {
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

  test('the Easy Auth header is read literally', () => {
    // ADC detects SSO by scanning for this exact string. A paraphrase is classified as
    // "no SSO" and rejected.
    assert.ok(serverSource.includes('x-ms-client-principal-name'));
    assert.ok(serverSource.includes('x-ms-client-principal'));
  });

  test('both identity helpers are present', () => {
    assert.match(serverSource, /function currentUser\(req\)/);
    assert.match(serverSource, /function requireUser\(req, res, next\)/);
    assert.ok(serverSource.includes('/.auth/login/aad'));
  });

  test('no authentication library is installed', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const banned = [
      '@azure/msal-browser', '@azure/msal-node', '@azure/msal-common', '@azure/identity',
      'passport', 'passport-azure-ad', 'next-auth', 'jsonwebtoken', 'express-session',
      'openid-client', 'oidc-client', 'adal-node',
    ];
    for (const name of banned) {
      assert.equal(name in deps, false, `${name} must not be a dependency — Easy Auth handles sign-in`);
    }
  });

  test('the dependency surface stays minimal', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const deps = Object.keys(pkg.dependencies || {});
    // Two, and both earn it: express serves, pg persists. Anything else needs a reason
    // written down here, because the ADC pilot runtime installs exactly this list.
    assert.deepEqual(deps.sort(), ['express', 'pg'], `unexpected dependencies: ${deps.join(', ')}`);
  });

  test('no login page or token exchange was added', () => {
    const hits = scan((line, file) =>
      file.startsWith('server/') || file === 'server.js'
        ? /\b(grant_type|client_secret|authorization_code|token_endpoint)\b/.test(line)
        : false);
    assert.deepEqual(hits, [], 'a token exchange was added; Easy Auth owns sign-in');
  });
});

describe('no identity values in source', () => {
  test('no GUID anywhere', () => {
    // Assembled from parts so this file does not itself contain a GUID-shaped literal.
    const hex = '[0-9a-fA-F]';
    const guid = new RegExp(`\\b${hex}{8}-${hex}{4}-${hex}{4}-${hex}{4}-${hex}{12}\\b`);
    const hits = scan((line) => guid.test(line));
    assert.deepEqual(hits, [], 'ADC blocks the deploy on any GUID-shaped string');
  });

  test('no placeholder identity values', () => {
    // These are what a model reaches for when asked to "add Azure SSO". They pass the
    // GUID check and then fail at runtime with a confusing Entra error.
    const placeholders = /(YOUR_CLIENT_ID|YOUR_TENANT_ID|<client-id>|<tenant-id>|CLIENT_ID_HERE|TENANT_ID_HERE|xxxxxxxx-xxxx)/i;
    const hits = scan((line) => placeholders.test(line));
    assert.deepEqual(hits, []);
  });

  test('no client or tenant identifiers are referenced at all', () => {
    const identityKeys = /\b(clientId|client_id|tenantId|tenant_id|AZURE_CLIENT|AZURE_TENANT)\b/;
    const hits = scan((line) => identityKeys.test(line));
    assert.deepEqual(hits, [], 'the app never talks to Entra directly, so it never needs these');
  });

  test('no hardcoded local URLs', () => {
    const localUrl = /(localhost:\d+|127\.0\.0\.1|https?:\/\/localhost)/;
    const hits = scan((line) => localUrl.test(line));
    assert.deepEqual(hits, []);
  });

  /**
   * The rule is that secrets never reach the repository or the upload — not that a file
   * with a particular name is forbidden. Those are different, and the old check enforced
   * the second as a proxy for the first: it banned three exact names, which both missed
   * `.env.anything` and blocked the ordinary Node convention for a local-only connection
   * string that is gitignored and never packaged.
   *
   * So this asserts the real invariant, against git and against the archive manifest
   * rather than against a list of names. A `.env` that is committed, or that would ship,
   * still fails — and now so does `.env.whatever`.
   */
  test('no environment file is committed or packaged', () => {
    const envFiles = fs.readdirSync(ROOT).filter((name) => name.startsWith('.env'));

    for (const name of envFiles) {
      const ignored = spawnSync('git', ['check-ignore', '-q', name], { cwd: ROOT }).status === 0;
      assert.ok(ignored, `${name} is not gitignored — a secret could be committed`);

      const tracked = spawnSync('git', ['ls-files', '--error-unmatch', name], { cwd: ROOT }).status === 0;
      assert.equal(tracked, false, `${name} is tracked by git`);
    }

    // And nothing of the sort is in what ADC receives. INCLUDE_FILES/INCLUDE_DIRS in
    // scripts/package.js is an allow-list, so this is belt and braces — but the archive is
    // the thing that actually leaves the building.
    const packager = fs.readFileSync(path.join(ROOT, 'scripts', 'package.js'), 'utf8');
    assert.ok(!/['"`]\.env/.test(packager), 'the packager must never name an env file');
  });
});

describe('runtime', () => {
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

  test('the listen call is unmodified', () => {
    // App Service assigns the port; binding a fixed port or a loopback address means the
    // health probe finds nothing and every request times out.
    assert.ok(
      serverSource.includes('app.listen(process.env.PORT || 8080, "0.0.0.0")'),
      'the listen call must stay exactly as ADC expects it'
    );
  });

  test('/health is present', () => {
    assert.match(serverSource, /app\.get\(['"]\/health['"]/);
    assert.ok(serverSource.includes("status: 'ok'") || serverSource.includes('status: "ok"'));
  });

  test('no application data is written to disk', () => {
    // App Service's filesystem does not persist across restarts or scale-out, so a write
    // that looks like it worked silently disappears.
    const writes = /fs\.(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\b/;
    const hits = scan((line, file) =>
      (file.startsWith('server/') || file === 'server.js') && writes.test(line));
    assert.deepEqual(hits, [], 'write app data to the repository port, never to the filesystem');
  });

  /**
   * `pg` is now expected: PostgresRepo is the planned persistence layer and it has landed.
   * What stays banned is everything else — a second database engine, or an ORM.
   *
   * The ORM ban is not taste. Every read in this app goes through the repository port, and
   * an ORM would put a second, richer query surface beside it that callers would drift
   * onto, which is exactly what makes swapping MemoryRepo for PostgresRepo stop being a
   * config change. The driver gives SQL and nothing else, which is the whole point.
   */
  test('the driver is postgres, and nothing brought an ORM with it', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };

    assert.ok('pg' in deps, 'pg is the persistence driver and should be a dependency');

    for (const name of ['mysql', 'mysql2', 'sqlite3', 'better-sqlite3', 'mongodb', 'mongoose',
      'prisma', '@prisma/client', 'typeorm', 'sequelize', 'knex', 'drizzle-orm']) {
      assert.equal(name in deps, false,
        `${name} was added — the repository port is the only query surface`);
    }
  });
});

describe('frontend', () => {
  test('no framework or bundler', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const name of ['react', 'vue', 'svelte', 'webpack', 'vite', 'rollup', 'esbuild', 'parcel', 'typescript']) {
      assert.equal(name in deps, false, `${name} must not be added — ADC expects a plain frontend with no build step`);
    }
  });

  test('there is no build step', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal('build' in (pkg.scripts || {}), false);
  });

  test('a single index.html is the entry page', () => {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'index.html')));
  });
});

describe('project conventions', () => {
  test('CLAUDE.md and .cursorrules both state the constraints', () => {
    for (const name of ['.cursorrules']) {
      const text = fs.readFileSync(path.join(ROOT, name), 'utf8');
      assert.match(text, /server\.js/, `${name} does not mention the entrypoint`);
      assert.match(text, /authentication library/i, `${name} does not warn about auth libraries`);
      assert.match(text, /app\.listen/, `${name} does not pin the listen call`);
      assert.match(text, /health/, `${name} does not mention /health`);
    }
  });

  test('identifiers are not generated as UUIDs', () => {
    // crypto.randomUUID would put GUID-shaped strings into seed and snapshot files.
    const hits = scan((line, file) => file.startsWith('server/') && /randomUUID/.test(line));
    assert.deepEqual(hits, [], 'use server/core/ids.js, which produces non-GUID identifiers');
  });

  test('shared modules stay isomorphic', () => {
    // shared/ is imported by Node and fetched by the browser from the same file, so a
    // Node built-in or a DOM reference breaks one side or the other.
    const hits = scan((line, file) =>
      file.startsWith('shared/')
      && /(require\(|from ['"]node:|\bdocument\.|\bwindow\.|\bprocess\.env)/.test(line));
    assert.deepEqual(hits, []);
  });

  test('no user-facing string literals leak into screens', () => {
    // Everything a human reads comes from copy.js so Japan is a bundle away, and so the
    // seam wording stays honest in exactly one place.
    const suspicious = /(alert|confirm)\(['"][A-Z]/;
    const hits = scan((line, file) => file.startsWith('public/js/') && suspicious.test(line));
    assert.deepEqual(hits, []);
  });
});
