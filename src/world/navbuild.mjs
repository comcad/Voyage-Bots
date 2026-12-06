/**
 * A thread of its own, one for each bots' thread, that finds the ways round a map for a speed and jump none had yet
 * (nav.mjs navFor) and leaves them on the disk: finding them in the bots' own thread held every bot of it up.
 */
import { parentPort } from 'node:worker_threads';
import { getMap } from './maps.mjs';
import { navFor } from './nav.mjs';

parentPort.on('message', ({ id, speed, jump }) => {
  try { const m = getMap(id); if (m) navFor(m, { speed, jump }); } catch { /* a map that can't be read: the bots' thread finds out */ }
  parentPort.postMessage({ id, speed, jump });
});
