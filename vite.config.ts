import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { handleApi, memoryStore } from './worker/api.js';
import { handleFeed, type FeedEntry, type FeedStore } from './worker/feed.js';
import { seedDevStore } from './worker/dev-seed.js';

const allowed = (process.env.VITE_ALLOWED_HOST ?? '')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

/**
 * Runs the deployed Worker's API in the dev server, backed by memory, so
 * `npm run dev` exercises the same handler and responses as production.
 */
/**
 * The dev server has no D1, so `/api/feed` gets this stand-in: one row per day
 * and competition in memory, with the same "only write what you fetched" rule.
 */
function devFeedStore(): FeedStore {
  const days = new Map<string, Map<string, FeedEntry>>();
  return {
    async read(day) {
      const rows = days.get(day) ?? new Map<string, FeedEntry>();
      const leagues: Record<string, FeedEntry> = {};
      let at = 0;
      for (const [slug, entry] of rows) {
        leagues[slug] = entry;
        at = Math.max(at, entry.at);
      }
      return { at, leagues };
    },
    async write(day, entries) {
      const rows = days.get(day) ?? new Map<string, FeedEntry>();
      for (const [slug, entry] of Object.entries(entries)) {
        const previous = rows.get(slug);
        if (!previous || entry.at >= previous.at) rows.set(slug, entry);
      }
      days.set(day, rows);
    },
  };
}

function syncApi(): Plugin {
  const store = memoryStore();
  const feedStore = devFeedStore();
  // Dev-only: BETBET_SEED=1 fills the in-memory board with players whose XP
  // differ, so the ranking order can be seen without waiting for real matches.
  const seeded = process.env.BETBET_SEED ? seedDevStore(store) : Promise.resolve();
  seeded.catch((error) => console.error('[betbet-seed]', error));
  return {
    name: 'betbet-sync-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/api/')) {
          next();
          return;
        }
        void (async () => {
          await seeded;
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
          const request = new Request(`http://127.0.0.1${url}`, {
            method: req.method,
            headers: req.headers as unknown as Record<string, string>,
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
          });
          const response = url.startsWith('/api/feed')
            ? await handleFeed(request, undefined, { store: feedStore })
            : await handleApi(request, store, { fetch });
          res.statusCode = response.status;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          res.end(await response.text());
        })().catch(next);
      });
    },
  };
}

/**
 * Vite's SPA fallback serves the app at `/divulgar/` in dev. Rewrite it to the
 * static promotion page, as the production asset server does for the directory.
 */
function divulgarIndex(): Plugin {
  return {
    name: 'betbet-divulgar-index',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const [path, query] = (req.url ?? '').split('?');
        if (path === '/divulgar' || path === '/divulgar/') {
          req.url = '/divulgar/index.html' + (query ? `?${query}` : '');
        }
        next();
      });
    },
  };
}

/**
 * Writes the built file list (hashed bundles included) into dist/sw.js, so the
 * service worker can precache the whole app instead of learning it as it goes.
 * The cache name follows the list, so every build gets a fresh cache.
 */
function pwaPrecache(): Plugin {
  return {
    name: 'betbet-pwa-precache',
    apply: 'build',
    closeBundle() {
      const outDir = resolve(process.cwd(), 'dist');
      const swPath = join(outDir, 'sw.js');
      if (!existsSync(swPath)) return;

      const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== 'sw.js' && !entry.name.endsWith('.map'))
        .map((entry) => '/' + relative(outDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .sort();

      const precache = ['/', ...files];
      // The cache name fingerprints every deployed byte, and it is written into
      // sw.js: any change at all re-installs the worker and refreshes the whole
      // precache, so unhashed files (manifest, icons) can never linger stale.
      // Bump the prefix when the worker's own caching rules change: the new name
      // makes activate drop the previous cache instead of reusing it.
      const hash = createHash('sha1');
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)));
      const cache = `betbet-v2-${hash.digest('hex').slice(0, 8)}`;
      const source = readFileSync(swPath, 'utf8')
        .replace("'__PRECACHE__'", JSON.stringify(precache))
        .replace("'__CACHE__'", JSON.stringify(cache));
      writeFileSync(swPath, source);
    },
  };
}

export default defineConfig({
  plugins: [react(), syncApi(), divulgarIndex(), pwaPrecache()],
  server: {
    host: true,
    port: Number(process.env.PORT ?? 3000),
    strictPort: true,
    allowedHosts: allowed.length ? allowed : undefined,
    // Gradle copies dist/ into android/app/build while it packages; following
    // those files made Vite's watcher crash with EBUSY on Windows.
    watch: { ignored: ['**/android/**', '**/dist/**'] },
  },
  preview: { host: true, port: Number(process.env.PORT ?? 3000) },
});
