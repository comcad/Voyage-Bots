/**
 * Where a character of some level trains: maps a few portals from a town whose monsters are near its level, found
 * from the assets (the portal index and each map's monster spawns), the user's own maps left out. Bots have no home
 * town: they train around any town they can walk to, and come back to the nearest.
 */
import { portalIndex, waysFrom, inFm, onWaysChanged } from './route.mjs';
import { mapName } from './maps.mjs';
import { mapInfo } from './mapinfo.mjs';
import { onMapsChanged } from './mapfiles.mjs';

const cache = new Map();

/** The towns: where a bot can be made, and the ones it goes between. */
/** Where people hang out and socialize: the town townspeople go to most and stay longest in. */
export const HANGOUT = 100000000;   // Henesys
export const TOWNS = [100000000, 101000000, 102000000, 103000000, 104000000, 105040300, 120000000, 200000000, 211000000, 220000000, 221000000, 222000000,
  230000000, 240000000, 250000000, 251000000, 260000000, 261000000, 600000000, 800000000];
const TOWN_SET = new Set(TOWNS);
/**
 * Where a bot can be made: Maple Island's Mushroom Town first (where a new character comes into the world; one made
 * there does the island's quests and takes the ship to Victoria Island, island.mjs), then the towns.
 */
export const START_MAPS = [10000, ...TOWNS];

/** The town a bot is in, or was in last (where it came from, before any it has been to: where it was made). */
export const townOf = (bot) => bot.def.town || bot.def.startMap || bot.def.homeMap || 100000000;

const reach = new Map();
// (worked out from the maps' portals and monsters: again when a map's file changes)
onMapsChanged(() => { cache.clear(); reach.clear(); });
onWaysChanged(() => { cache.clear(); reach.clear(); });
/**
 * The towns it can walk to from a map, through portals only (no ships), never through a map left out:
 * [{ id, hops }], nearest first; the map itself first when it is a town. `fmExit`: where the Free Market lets out,
 * for a bot in it (route.mjs waysFrom).
 */
export function townsFrom(from, avoid = [], fmExit = null) {
  const key = `${from}|${avoid.join(',')}|${inFm(Number(from)) ? fmExit || '' : ''}`;
  if (reach.has(key)) return reach.get(key);
  const idx = portalIndex(), skip = new Set(avoid.map(Number));
  const seen = new Set([Number(from)]), out = TOWN_SET.has(Number(from)) ? [{ id: Number(from), hops: 0 }] : [];
  let frontier = [Number(from)];
  for (let d = 1; d <= 60 && frontier.length; d++) {
    const next = [];
    for (const m of frontier) for (const p of waysFrom(m, Number(from), fmExit)) {
      if (seen.has(p.tm) || !idx.has(p.tm) || skip.has(p.tm)) continue;
      seen.add(p.tm); next.push(p.tm);
      if (TOWN_SET.has(p.tm)) out.push({ id: p.tm, hops: d });
    }
    frontier = next;
  }
  if (reach.size > 500) reach.clear();
  reach.set(key, out);
  return out;
}

/**
 * Where a character of some level could go to train, anywhere it can walk to from where it is: the best maps around
 * here and around each town it can reach, the nearer a little ahead. [{ id, name, level, mobs, hops, score }], best first.
 */
export function trainingSpots(level, from, avoid = [], fmExit = null) {
  const best = new Map();
  for (const t of [{ id: Number(from), hops: 0 }, ...townsFrom(from, avoid, fmExit)]) {
    for (const m of trainingMaps(level, t.id, avoid, fmExit).slice(0, 4)) {
      const score = m.score + t.hops * 0.15;
      if (!best.has(m.id) || best.get(m.id).score > score) best.set(m.id, { ...m, score });
    }
  }
  return [...best.values()].sort((a, b) => a.score - b.score);
}

/** Training maps for a level around a map (a town, mostly): [{ id, name, level, mobs, hops }], best first. */
export function trainingMaps(level, home, avoid = [], fmExit = null) {
  const key = `${level}|${home}|${avoid.join(',')}|${inFm(Number(home)) ? fmExit || '' : ''}`;
  if (cache.has(key)) return cache.get(key);
  const idx = portalIndex(), skip = new Set(avoid.map(Number));
  const seen = new Map([[Number(home), 0]]);
  let frontier = [Number(home)];
  for (let d = 1; d <= 7 && frontier.length; d++) {
    const next = [];
    // (never through a map left out: what lies only beyond it is out of reach too)
    for (const m of frontier) for (const p of waysFrom(m, Number(home), fmExit)) if (!seen.has(p.tm) && idx.has(p.tm) && !skip.has(p.tm)) { seen.set(p.tm, d); next.push(p.tm); }
    frontier = next;
  }
  const out = [];
  for (const [id, hops] of seen) {
    if (skip.has(id) || hops === 0) continue;
    // (looked over from the maps' summary, not each map loaded whole)
    const map = mapInfo(id);
    // (a town, or a map that sends you back when you log in there: a quest's or an event's)
    if (!map || map.town || map.fr !== 999999999) continue;
    if (map.n < 5 || map.lv.length < 5) continue;
    const avg = map.lv.reduce((s, l) => s + l, 0) / map.lv.length;
    if (avg < level - 6 || avg > level + 4) continue;
    out.push({ id, name: mapName(id), level: Math.round(avg), mobs: map.lv.length, hops, score: Math.abs(avg - (level - 1)) * 2 + hops * 1.5 - Math.min(map.lv.length, 25) * 0.2 });
  }
  out.sort((a, b) => a.score - b.score);
  cache.set(key, out);
  return out;
}
