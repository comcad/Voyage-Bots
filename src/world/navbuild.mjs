/**
 * A thread of its own, one for each bots' thread, that finds the ways round a map for a speed and jump none had yet
 * (nav.mjs navFor) and leaves them on the disk: finding them in the bots' own thread held every bot of it up.
 */
import { parentPort } from 'node:worker_threads';
import { getMap } from './maps.mjs';
import { navFor } from './nav.mjs';

parentPort.on('message', ({ id, sig, speed, jump }) => {
  let ok = false;
  // (the map as its file is now: when that is no longer the ground asked for, there is nothing to find for it)
  try { const m = getMap(id, true); ok = !!m && m.navSig === sig; if (ok) navFor(m, { speed, jump }); } catch { /* a map that can't be read: the bots' thread finds out */ }
  parentPort.postMessage({ id, sig, speed, jump, ok });
});
