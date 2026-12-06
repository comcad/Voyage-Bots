/**
 * Going from map to map: every map's portals to other maps (an index of them is built from the assets, kept in
 * data/cache and kept up with the map files), and the shortest chain of portals between two maps.
 */
import { mapIndex, onMapsChanged, mapBeats, mapsRevNow } from './mapfiles.mjs';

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
export function portalIndex() {
  // (asked for at every step of every route planned: brought up to date only when a map's file has changed or a few
  // seconds have passed, and handed over as it is in between)
  if (index && indexBeat === mapBeats() && indexRev === mapsRevNow()) return index;
  index = ways.all(); indexBeat = mapBeats(); indexRev = mapsRevNow();
  return index;
}
let index = null, indexBeat = -1, indexRev = -1;
/** Goes up each time the portal index changed (what was worked out from it is worked out again). */
export const portalsRev = () => { ways.all(); return ways.changes; };

/**
 * Portals a bot found the ways round their map lead to from none of the places one comes onto it (a ledge nothing
 * leads up to, on a map edited so): "map:portal" -> until when. No route is planned through one, and what lies only
 * beyond it is out of reach (no training there, no quests), until its map's file changes or half a day has passed;
 * then it is found out again.
 */
const DEAD_WAYS = new Map();
const waysListeners = [];
const deadWay = (map, pn) => { const k = `${map}:${pn}`, until = DEAD_WAYS.get(k); if (until === undefined) return false; if (until > Date.now()) return true; DEAD_WAYS.delete(k); return false; };
/** `fn()` is called when a portal is found dead, or one is taken up again: what was worked out from the ways between maps is worked out again. */
export function onWaysChanged(fn) { waysListeners.push(fn); }
const waysChanged = () => { for (const fn of waysListeners) { try { fn(); } catch { /* theirs */ } } };
export function wayDead(map, pn, ms = 12 * 3600000) {
  const k = `${map}:${pn}`, had = deadWay(map, pn);
  DEAD_WAYS.set(k, Date.now() + ms);
  if (!had) waysChanged();
}
/**
 * Portals a bot found the ways round their map don't lead to from some of the places one comes onto it (a map that
 * goes one way: in at the bottom, the door at the top out of reach): "map:portal" -> { from: the portals one comes in
 * by that don't lead to it, until }. A route that comes onto the map by one of those isn't planned on through that
 * portal: the bots go the way that does lead there, and stop walking into the dead end. Kept as DEAD_WAYS are.
 */
const CUT_WAYS = new Map();
export function wayCut(map, pn, arrivals, ms = 12 * 3600000) { if (arrivals.length) CUT_WAYS.set(`${map}:${pn}`, { from: new Set(arrivals), until: Date.now() + ms }); }
const cutWay = (map, pn, arrival, now) => { const c = CUT_WAYS.get(`${map}:${pn}`); return !!c && c.until > now && c.from.has(arrival); };
onMapsChanged((ids) => {
  let n = 0;
  for (const k of [...DEAD_WAYS.keys()]) if (ids.includes(Number(k.split(':')[0]))) { DEAD_WAYS.delete(k); n++; }
  for (const k of [...CUT_WAYS.keys()]) if (ids.includes(Number(k.split(':')[0]))) CUT_WAYS.delete(k);
  if (n) waysChanged();
});

const ENTRANCE = 910000000, HENESYS = 100000000;
export const inFm = (map) => map >= 910000000 && map <= 910000022;

/**
 * A map's ways to other maps, as a search that began on `start` can take them. The Free Market's way out (its
 * Entrance's exit) takes you back to the map you came in from: for a search that began outside it is no way on at
 * all (going in and out again only ends where you were), and for one that began inside it leads to `fmExit`, the map
 * the bot came in from (the server sends one it has no such map for to Henesys).
 */
export function waysFrom(m, start, fmExit = null, dead = false) {
  let list = portalIndex().get(m) || [];
  // (portals found dead are no way on, unless `dead` says to give them too: see DEAD_WAYS)
  if (!dead && DEAD_WAYS.size && list.some((p) => DEAD_WAYS.has(`${m}:${p.pn}`))) list = list.filter((p) => !deadWay(m, p.pn));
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
 * ones the ways round a map don't lead to from where the bot stands). `own`: the bot stands on `from` and sees for
 * itself which of its portals it can get to (`shut`), so the ones found dead there count too: one that came onto a
 * ledge through its only portal goes back through it.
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

export function routeBetween(from, to, avoid = [], most = 40, fmExit = null, shut = null, own = false) {
  from = Number(from); to = Number(to);
  if (from === to) return [];
  if (shut && !shut.size) shut = null;
  const plain = findRoute(from, to, avoid, most, fmExit, false, shut, own);
  // (round a portal that has let bots down lately, where another way is not much longer; through it where there is none)
  if (!plain || !BAD_WAYS.size) return plain;
  const now = Date.now();
  if (!plain.some((h) => badWay(h.map, h.portal, now))) return plain;
  const round = findRoute(from, to, avoid, most, fmExit, true, shut, own);
  return round && round.length <= plain.length * 2 + 4 ? round : plain;
}
function findRoute(from, to, avoid, most, fmExit, roundBad, shut, own) {
  const idx = portalIndex(), skip = new Set(avoid.map(Number)), now = Date.now();
  const prev = new Map([[from, null]]);
  let frontier = [from];
  for (let depth = 0; depth < most && frontier.length; depth++) {
    const next = [];
    for (const m of frontier) {
      // (the portal it comes onto this map by: some of the map's portals may be out of reach from there)
      const came = CUT_WAYS.size && m !== from ? prev.get(m)?.portal.tn : null;
      for (const p of waysFrom(m, from, fmExit, own && m === from)) {
        if (came && cutWay(m, p.pn, came, now)) continue;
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
