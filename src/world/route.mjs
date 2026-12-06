/**
 * Going from map to map: every map's portals to other maps (an index of them is built from the assets, kept in
 * data/cache and kept up with the map files), and the shortest chain of portals between two maps.
 */
import { mapIndex } from './mapfiles.mjs';

/**
 * Script doors that let anyone through, and where to: the Magic Library (Ellinia), the Bowman school (Henesys Park),
 * the Forest of the Priest (Leafre, the fourth job's instructors).
 */
const SCRIPT_DOORS = { enterMagiclibrar: 101000003, enterAchter: 100000201, minar_job4: 240010501 };

/** A map's portals to other maps, from its file: [{ pn, tm, tn, x, y, pt }]. */
function waysOut(data, id) {
  const out = [];
  for (const [k, p] of Object.entries(data.portal || {})) {
    if (k.startsWith('_') || !p) continue;
    let tm = Number(p.tm);
    // the Free Market's doors are scripts: a town's (market01 and on) into its Entrance; the Entrance's way out
    // (market00) back to where you came in from, Henesys Market as far as a route is planned (it is planned again
    // from wherever you come out)
    const script = String(p.script || '');
    if (tm === 999999999 && /^market(0[1-9]|[1-9]\d)$/.test(script)) tm = 910000000;
    else if (tm === 999999999 && script === 'market00' && id === 910000000) tm = 100000100;
    // (doors that are scripts and just let anyone in: the job instructors' rooms)
    else if (tm === 999999999 && SCRIPT_DOORS[script]) tm = SCRIPT_DOORS[script];
    if (tm === 999999999 || tm === id || !p.pn || Number(p.pt) === 0 || Number(p.pt) === 6) continue;
    out.push({ pn: p.pn, tm, tn: p.tn || '', x: Number(p.x), y: Number(p.y), pt: Number(p.pt), ...(script ? { script } : {}) });
  }
  return out;
}
const ways = mapIndex('portals-5', waysOut);

/**
 * The portal index: map id -> [{ pn, tm, tn, x, y, pt }], for every map there is (the customs folder's too). Made
 * from every map file the first time (a few seconds), then kept, and a map's part made again when its file changes: a
 * portal moved, added or taken out by an edit, a new map, is in the next route planned.
 */
export function portalIndex() { return ways.all(); }
/** Goes up each time the portal index changed (what was worked out from it is worked out again). */
export const portalsRev = () => { ways.all(); return ways.changes; };

const ENTRANCE = 910000000, HENESYS = 100000000;
export const inFm = (map) => map >= 910000000 && map <= 910000022;

/**
 * A map's ways to other maps, as a search that began on `start` can take them. The Free Market's way out (its
 * Entrance's exit) takes you back to the map you came in from: for a search that began outside it is no way on at
 * all (going in and out again only ends where you were), and for one that began inside it leads to `fmExit`, the map
 * the bot came in from (the server sends one it has no such map for to Henesys).
 */
export function waysFrom(m, start, fmExit = null) {
  const list = portalIndex().get(m) || [];
  if (m !== ENTRANCE) return list;
  const out = [];
  for (const p of list) {
    if (p.script !== 'market00') out.push(p);
    else if (inFm(start)) out.push({ ...p, tm: Number(fmExit) || HENESYS });
  }
  return out;
}

/**
 * The portals to take from one map to another, fewest first: [{ map, portal }] (portal is the one on `map` to go
 * through), or null when there is no way within `most` maps. `avoid`: maps never to pass through. `fmExit`: where
 * the Free Market lets out, for a bot in it (waysFrom). `shut`: portals never to take, a Set of "map:portal" (the
 * ones the ways round a map don't lead to from where the bot stands).
 */
/**
 * Portals that have let bots down lately (none could reach one, or it took nobody through): "map:portal" -> { fails,
 * at, until }. Three in ten minutes and the way is left for a quarter of an hour, where there is another not far
 * longer.
 */
const BAD_WAYS = new Map();
export function wayFailed(map, pn) {
  const k = `${map}:${pn}`, now = Date.now(), b = BAD_WAYS.get(k);
  const fails = b && now - b.at < 10 * 60000 ? b.fails + 1 : 1;
  BAD_WAYS.set(k, { fails, at: now, until: fails >= 3 ? now + 15 * 60000 : 0 });
}
export function wayWorked(map, pn) { BAD_WAYS.delete(`${map}:${pn}`); }
const badWay = (map, p, now) => (BAD_WAYS.get(`${map}:${p.pn}`)?.until || 0) > now;

export function routeBetween(from, to, avoid = [], most = 40, fmExit = null, shut = null) {
  from = Number(from); to = Number(to);
  if (from === to) return [];
  if (shut && !shut.size) shut = null;
  const plain = findRoute(from, to, avoid, most, fmExit, false, shut);
  // (round a portal that has let bots down lately, where another way is not much longer; through it where there is none)
  if (!plain || !BAD_WAYS.size) return plain;
  const now = Date.now();
  if (!plain.some((h) => badWay(h.map, h.portal, now))) return plain;
  const round = findRoute(from, to, avoid, most, fmExit, true, shut);
  return round && round.length <= plain.length * 2 + 4 ? round : plain;
}
function findRoute(from, to, avoid, most, fmExit, roundBad, shut) {
  const idx = portalIndex(), skip = new Set(avoid.map(Number)), now = Date.now();
  const prev = new Map([[from, null]]);
  let frontier = [from];
  for (let depth = 0; depth < most && frontier.length; depth++) {
    const next = [];
    for (const m of frontier) {
      for (const p of waysFrom(m, from, fmExit)) {
        if (prev.has(p.tm) || (skip.has(p.tm) && p.tm !== to) || !idx.has(p.tm) || (roundBad && badWay(m, p, now)) || shut?.has(`${m}:${p.pn}`)) continue;
        prev.set(p.tm, { map: m, portal: p });
        if (p.tm === to) {
          const path = [];
          for (let k = to; prev.get(k); k = prev.get(k).map) path.unshift(prev.get(k));
          return path;
        }
        next.push(p.tm);
      }
    }
    frontier = next;
  }
  return null;
}
