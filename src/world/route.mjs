/**
 * Going from map to map: every map's portals to other maps (an index of them is built once from the assets and kept in
 * data/cache), and the shortest chain of portals between two maps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { assetPath } from './maps.mjs';
import { writeWhole } from '../files.mjs';

let index = null;   // map id -> [{ pn, tm, tn, x, y, pt }]

/**
 * Script doors that let anyone through, and where to: the Magic Library (Ellinia), the Bowman school (Henesys Park),
 * the Forest of the Priest (Leafre, the fourth job's instructors).
 */
const SCRIPT_DOORS = { enterMagiclibrar: 101000003, enterAchter: 100000201, minar_job4: 240010501 };

/** The portal index: built from every map file the first time (a few seconds), then read from the cache. */
export function portalIndex() {
  if (index) return index;
  const file = path.join(config.data, 'cache', 'portals-4.json');
  try { index = new Map(JSON.parse(fs.readFileSync(file, 'utf8'))); return index; } catch { /* build it */ }
  index = new Map();
  const root = path.join(config.assets, 'Map', 'Map');
  for (const dir of fs.readdirSync(root).filter((d) => /^Map\d$/.test(d))) {
    for (const f of fs.readdirSync(path.join(root, dir)).filter((n) => n.endsWith('.img.json'))) {
      const id = Number(f.slice(0, 9));
      let data;
      try { data = JSON.parse(fs.readFileSync(assetPath(`Map/Map/${dir}/${f}`), 'utf8')); } catch { continue; }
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
      index.set(id, out);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWhole(file, JSON.stringify([...index]));
  return index;
}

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
 * the Free Market lets out, for a bot in it (waysFrom).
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

export function routeBetween(from, to, avoid = [], most = 40, fmExit = null) {
  from = Number(from); to = Number(to);
  if (from === to) return [];
  const plain = findRoute(from, to, avoid, most, fmExit, false);
  // (round a portal that has let bots down lately, where another way is not much longer; through it where there is none)
  if (!plain || !BAD_WAYS.size) return plain;
  const now = Date.now();
  if (!plain.some((h) => badWay(h.map, h.portal, now))) return plain;
  const round = findRoute(from, to, avoid, most, fmExit, true);
  return round && round.length <= plain.length * 2 + 4 ? round : plain;
}
function findRoute(from, to, avoid, most, fmExit, roundBad) {
  const idx = portalIndex(), skip = new Set(avoid.map(Number)), now = Date.now();
  const prev = new Map([[from, null]]);
  let frontier = [from];
  for (let depth = 0; depth < most && frontier.length; depth++) {
    const next = [];
    for (const m of frontier) {
      for (const p of waysFrom(m, from, fmExit)) {
        if (prev.has(p.tm) || (skip.has(p.tm) && p.tm !== to) || !idx.has(p.tm) || (roundBad && badWay(m, p, now))) continue;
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
