/**
 * A thread of its own that finds the ways round the maps it is given (nav.mjs warmNav) and leaves them on the disk,
 * where the bots' own thread takes them from without a wait.
 */
import { workerData } from 'node:worker_threads';
import { getMap, loadMap } from './maps.mjs';
import { navFor } from './nav.mjs';
import { makeMapInfo } from './mapinfo.mjs';

// (the maps summed up first, when that isn't on the disk yet: looking over many maps at once needs it - mapinfo.mjs)
if (workerData.infoIds?.length) makeMapInfo(workerData.infoIds, loadMap);

for (const id of workerData.ids) {
  try { const m = getMap(id); if (m) navFor(m); } catch { /* a map that can't be read: left for the bots' thread */ }
}
