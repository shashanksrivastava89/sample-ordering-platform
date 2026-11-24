/**
 * Repository factory and boot-time hydration.
 *
 * `DATABASE_URL` selects the adapter. Everything else in the app depends only on
 * `getRepo()` and never on which one it got.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MemoryRepo } from './memory-repo.js';
import { PostgresRepo } from './postgres-repo.js';
import { DATABASE_URL, DEFAULT_REGION } from '../core/env.js';
import { buildNvfTemplate, templateFingerprint, currentFingerprint } from '../core/templates.js';
import { runSyncFromText } from '../core/sync.js';
import { seedDemoRequests } from '../core/demo-seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR = path.join(__dirname, '..', '..', 'seed');

let repo = null;

export function getRepo() {
  if (!repo) throw new Error('Repository used before bootstrap().');
  return repo;
}

/** Test seam: swap in a pre-built repo without touching disk. */
export function setRepo(next) { repo = next; }

async function readSeed(filename) {
  const raw = await fs.readFile(path.join(SEED_DIR, filename), 'utf8');
  return filename.endsWith('.json') ? JSON.parse(raw) : raw;
}

async function readSeedIfPresent(filename) {
  try {
    return await readSeed(filename);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Hydrate an empty store from /seed, in the order the data depends on itself.
 *
 * Products and customers deliberately load *through the sync pipeline* as run #1 rather
 * than being pushed straight into the maps. That means the reconciliation UI has real
 * history from first boot, and the import path everyone will use in anger is the one
 * exercised on every start.
 */
export async function hydrate(store, { region = DEFAULT_REGION, withDemoRequests = true } = {}) {
  store.regions = await readSeed('regions.json');
  store.loadUsers(await readSeed('users.json'));

  const purposes = await readSeed('purpose_config.json');
  store.setPurposes(region, purposes);


  const matrix = await readSeed('approval_matrix.json');
  store.setMatrix(region, matrix);

  // Divisions are loaded after the matrix, because a division's requester list is derived
  // from matrix rows rather than maintained separately.
  store.setDivisions(region, await readSeed('divisions.json'));

  const fxRates = await readSeed('fx_rates.json');
  for (const rate of fxRates) store.setFxRate(rate.region || region, rate);

  store.numberSeries = (await readSeedIfPresent('number_series.json'))
    || [{ region, type: 'NVF', pattern: '{region}-{type}-{year}-{seq:4}', next_seq: 1, year: new Date().getFullYear() }];

  store.flags = (await readSeedIfPresent('flags.json')) || [];
  store.syncSources = (await readSeedIfPresent('sync_sources.json')) || [];

  // Form template v1, generated from the purpose configuration so the two cannot drift.
  store.upsertTemplate(buildNvfTemplate({
    region,
    version: 1,
    purposes: store.listPurposes(region),
    approvalBasis: store.getRegion(region)?.approval_basis,
  }));

  const seedActor = { email: 'system@seed', display_name: 'Seed loader' };

  const productsCsv = await readSeedIfPresent('products_sample.csv');
  if (productsCsv) {
    await runSyncFromText(store, {
      sourceId: 'src_products_in',
      filename: 'products_sample.csv',
      text: productsCsv,
      actor: seedActor,
      autoApply: true,
      note: 'Seed load — sample product master',
    });
  }

  const customersCsv = await readSeedIfPresent('customers_sample.csv');
  if (customersCsv) {
    await runSyncFromText(store, {
      sourceId: 'src_customers_in',
      filename: 'customers_sample.csv',
      text: customersCsv,
      actor: seedActor,
      autoApply: true,
      note: 'Seed load — sample customer master',
    });
  }

  if (withDemoRequests && store.requests.size === 0) {
    await seedDemoRequests(store, { region });
  }

  store.hydratedAt = new Date().toISOString();
  return store;
}

/**
 * Say so, loudly, when the published form is not the form this code describes.
 *
 * Not fixed automatically. The purposes live in the database too, and a rebuild from a stale
 * purposes row would swap one wrong answer for another — so the honest move is to name the
 * difference and leave the republish to somebody who can also check the purposes. Admin ›
 * Configuration has the button, and a snapshot import carries both.
 */
function warnIfTemplateIsStale(store, region) {
  const published = store.getPublishedTemplate(region, 'NVF');
  if (!published) return;
  if (templateFingerprint(published.schema) === currentFingerprint()) return;

  const published_at = published.published_at || 'unknown';
  console.warn(
    `[template] The published NVF form for ${region} is version ${published.version}, `
    + `published ${published_at}, and its field set is not the one this build describes. `
    + 'Requests already submitted keep the version they pinned, but new ones are being '
    + 'filled in against the older form. Republish it from Admin › Configuration, or import '
    + 'a snapshot built from this build.'
  );
}

export async function bootstrap(options = {}) {
  if (repo) return repo;

  if (DATABASE_URL) {
    const store = await PostgresRepo.connect(DATABASE_URL);

    // First boot against an empty database: hydrate from /seed exactly as MemoryRepo does,
    // then write the whole projection down. After that the database is the record and the
    // seed files are only ever read again by a fresh environment — which is what keeps
    // "the seed is reference data" true rather than "the seed is the database".
    if (await store.isEmpty()) {
      await hydrate(store, options);
      await store.persistEverything(options.region);
    }

    warnIfTemplateIsStale(store, options.region || DEFAULT_REGION);

    repo = store;
    return repo;
  }

  const store = new MemoryRepo();
  await hydrate(store, options);
  repo = store;
  return repo;
}

/** Build a fully hydrated store without installing it globally — used by the tests. */
export async function buildTestRepo(options = {}) {
  const store = new MemoryRepo();
  await hydrate(store, options);
  return store;
}

export { MemoryRepo, PostgresRepo };
