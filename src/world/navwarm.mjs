/**
 * A thread of its own that brings what is kept from the maps up to date at the start (nav.mjs warmNav) and leaves it
 * on the disk, where the bots' threads take it from without a wait: the maps' summaries (mapinfo.mjs), and the ways
 * round the maps it is given and round every map that had its ways kept before. Which ground each map's ways were
 * found for is noted beside them (grounds.json: the file's stamp, the ground), so a map whose file hasn't changed
 * isn't read again to find out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { workerData, parentPort } from 'node:worker_threads';
import { getMap } from './maps.mjs';
import { mapFiles } from './mapfiles.mjs';
import { navFor, navDir, navKept } from './nav.mjs';
import { makeMapInfo } from './mapinfo.mjs';
import { writeWhole } from '../files.mjs';

// (the maps summed up first: looking over many maps at once needs it - mapinfo.mjs)
try { makeMapInfo(); } catch { /* summed up one by one where they are needed */ }

const dir = navDir(), noted = path.join(dir, 'grounds.json');
const FILE = /^(\d+)_[\d.]+_[\d.]+_([0-9a-f]+)\.json$/;
let grounds = {};   // id -> [the file's stamp, the ground, the map it links, that one's stamp]
try { grounds = JSON.parse(fs.readFileSync(noted, 'utf8')); } catch { /* none noted yet */ }
let kept = [];
try { kept = fs.readdirSync(dir).map((n) => FILE.exec(n)).filter(Boolean); } catch { /* none kept yet */ }

const files = mapFiles();
const ids = [...new Set([...workerData.ids.map(Number), ...kept.map((m) => Number(m[1]))])].filter((id) => files.has(id));
const current = (id) => { const g = grounds[id]; return !!g && g[0] === files.get(id).stamp && (!g[2] || files.get(g[2])?.stamp === g[3]); };
const todo = ids.filter((id) => !current(id) || !navKept(id, grounds[id][1]));
if (todo.length) parentPort?.postMessage({ todo: todo.length });
let changed = false;
for (const id of todo) {
  try {
    const m = getMap(id);
    if (!m) continue;
    grounds[id] = [files.get(id).stamp, m.navSig, m.link || 0, m.link ? files.get(m.link)?.stamp || '' : ''];
    changed = true;
    navFor(m);
  } catch { /* a map that can't be read: left for the bots' thread */ }
}
if (changed) { try { writeWhole(noted, JSON.stringify(grounds)); } catch { /* found out again next time */ } }
// the files of grounds that are no more (a map edited since) taken out, and those of maps that are gone
for (const [name, id, sig] of kept) {
  const g = grounds[Number(id)];
  if (!files.has(Number(id)) || (g && current(Number(id)) && g[1] !== sig)) { try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* next time */ } }
}
