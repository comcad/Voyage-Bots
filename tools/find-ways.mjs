/**
 * Makes ahead of time what the service keeps from the maps, so a start doesn't have to: the portals between the maps,
 * who stands where, the maps' summaries, and the ways round the maps (the slow part: every jump, drop and rope tried
 * with the physics). The service makes all of it by itself when it is missing, the ways round a map the first time a
 * bot comes onto it, which holds that thread's bots up for a moment; after a big batch of map edits, or before a
 * first start, this does it for every map at once, over several threads.
 *
 *   node tools/find-ways.mjs                 the maps around the towns (what a start finds in the background)
 *   node tools/find-ways.mjs --all           every map there is
 *   node tools/find-ways.mjs --from <folder> the maps, speeds and jumps an older data/cache/nav-... folder has
 *   node tools/find-ways.mjs 100000000 ...   these maps
 *   --threads <n>                            how many threads (the machine's cores less one, by default)
 *
 * It writes into the data folder the service reads (VOYAGE_BOTS_DATA, data/ by default); maps whose ways are there
 * already for their ground as it is now are left alone.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { getMap } from '../src/world/maps.mjs';
import { mapFiles } from '../src/world/mapfiles.mjs';
import { navFor, navDir } from '../src/world/nav.mjs';
import { writeWhole } from '../src/files.mjs';
import { config } from '../src/config.mjs';

if (!isMainThread) {
  parentPort.on('message', ({ id, speed, jump }) => {
    let out = { id, speed, jump };
    try {
      const m = getMap(id);
      if (m) { const t0 = Date.now(); const g = navFor(m, { speed, jump }); out = { ...out, ground: m.navSig, link: m.link || 0, ways: g.edges.length, ms: Date.now() - t0 }; }
    } catch (e) { out.error = e.message; }
    parentPort.postMessage(out);
  });
} else {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1] ?? ''; };
  const threads = Math.max(1, Number(flag('--threads')) || Math.max(1, os.cpus().length - 1));
  const from = flag('--from');
  const all = args.includes('--all');
  const files = mapFiles();
  if (!files.size) { console.error(`No maps under ${config.assets}: point VOYAGE_ASSETS at the assets folder.`); process.exit(1); }
  // the indexes first, in this thread (each reads only the map files that changed since it was last made)
  const { portalIndex } = await import('../src/world/route.mjs');
  const { lifeIndex } = await import('../src/world/quests.mjs');
  const { makeMapInfo } = await import('../src/world/mapinfo.mjs');
  const { storeKeepers } = await import('../src/world/stores.mjs');
  const { TOWNS } = await import('../src/world/training.mjs');
  let t0 = Date.now();
  const idx = portalIndex(); lifeIndex(); makeMapInfo(); storeKeepers();
  console.log(`portals, who stands where and the summaries of ${idx.size} maps: ${Math.round((Date.now() - t0) / 1000)}s`);

  let jobs = [];
  if (from) {
    for (const n of fs.readdirSync(from)) {
      const m = /^(\d+)_([\d.]+)_([\d.]+)(?:_[0-9a-f]+)?\.json$/.exec(n);
      if (m && files.has(Number(m[1]))) jobs.push({ id: Number(m[1]), speed: Number(m[2]), jump: Number(m[3]) });
    }
  } else if (all) jobs = [...files.keys()].map((id) => ({ id, speed: 1, jump: 1 }));
  else if (args.some((a) => /^\d+$/.test(a))) jobs = args.filter((a) => /^\d+$/.test(a)).map((a) => ({ id: Number(a), speed: 1, jump: 1 }));
  else {
    // (as the service's start does: the towns and the maps up to five portals from one)
    const seen = new Set(TOWNS);
    let frontier = [...TOWNS];
    for (let d = 0; d < 5; d++) {
      const next = [];
      for (const m of frontier) for (const p of idx.get(m) || []) if (!seen.has(p.tm) && idx.has(p.tm)) { seen.add(p.tm); next.push(p.tm); }
      frontier = next;
    }
    jobs = [...seen].map((id) => ({ id, speed: 1, jump: 1 }));
  }
  // (the plain ways of a map first: the others are found against them)
  jobs.sort((a, b) => (a.speed === 1 && a.jump === 1 ? 0 : 1) - (b.speed === 1 && b.jump === 1 ? 0 : 1) || a.id - b.id);
  console.log(`the ways round ${new Set(jobs.map((j) => j.id)).size} maps (${jobs.length} with their speeds and jumps), in ${threads} thread${threads === 1 ? '' : 's'}, into ${navDir()}`);

  const noted = path.join(navDir(), 'grounds.json');
  let grounds = {};
  try { grounds = JSON.parse(fs.readFileSync(noted, 'utf8')); } catch { /* none noted yet */ }
  t0 = Date.now();
  let next = 0, done = 0, found = 0, failed = 0, slowest = { ms: 0 };
  await new Promise((resolve) => {
    let live = 0;
    for (let i = 0; i < Math.min(threads, jobs.length || 1); i++) {
      const w = new Worker(fileURLToPath(import.meta.url), { env: { ...process.env, VB_NAV_WORKER: '1' } });
      live++;
      const give = () => { if (next < jobs.length) w.postMessage(jobs[next++]); else { w.terminate(); if (--live === 0) resolve(); } };
      w.on('message', (m) => {
        done++;
        if (m.error || !m.ground) failed++;
        else {
          if (m.ms > 30) found++;
          if (m.ms > slowest.ms) slowest = m;
          grounds[m.id] = [files.get(m.id)?.stamp || '', m.ground, m.link, m.link ? files.get(m.link)?.stamp || '' : ''];
        }
        if (done % 200 === 0) console.log(`  ${done}/${jobs.length} in ${Math.round((Date.now() - t0) / 1000)}s`);
        give();
      });
      w.on('error', (e) => { console.warn(`a thread stopped: ${e.message}`); if (--live === 0) resolve(); });
      give();
    }
  });
  writeWhole(noted, JSON.stringify(grounds));
  console.log(`done: ${done} in ${Math.round((Date.now() - t0) / 1000)}s, ${found} found now, ${done - found - failed} there already, ${failed} that could not be read${slowest.ms ? `; the slowest, map ${slowest.id}, took ${slowest.ms} ms` : ''}`);
  process.exit(0);
}
