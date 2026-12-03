/**
 * Where a character of some level trains: maps a few portals from its home town whose monsters are near its level,
 * found from the assets (the portal index and each map's monster spawns), the user's own maps left out.
 */
import { portalIndex } from './route.mjs';
import { getMap } from './maps.mjs';
import { mobKind } from './mobs.mjs';

const cache = new Map();

/** Training maps for a level from a home map: [{ id, name, level, mobs, hops }], best first. */
export function trainingMaps(level, home, avoid = []) {
  const key = `${level}|${home}|${avoid.join(',')}`;
  if (cache.has(key)) return cache.get(key);
  const idx = portalIndex(), skip = new Set(avoid.map(Number));
  const seen = new Map([[Number(home), 0]]);
  let frontier = [Number(home)];
  for (let d = 1; d <= 7 && frontier.length; d++) {
    const next = [];
    // (never through a map left out: what lies only beyond it is out of reach too)
    for (const m of frontier) for (const p of idx.get(m) || []) if (!seen.has(p.tm) && idx.has(p.tm) && !skip.has(p.tm)) { seen.set(p.tm, d); next.push(p.tm); }
    frontier = next;
  }
  const out = [];
  for (const [id, hops] of seen) {
    if (skip.has(id) || hops === 0) continue;
    const map = getMap(id);
    // (a town, or a map that sends you back when you log in there: a quest's or an event's)
    if (!map || map.town || map.forcedReturn !== 999999999) continue;
    const spawns = map.mobSpawns.filter((s) => !s.hide);
    if (spawns.length < 5) continue;
    const kinds = spawns.map((s) => mobKind(s.id)).filter((k) => !k.boss);
    if (kinds.length < 5) continue;
    const avg = kinds.reduce((s, k) => s + k.level, 0) / kinds.length;
    if (avg < level - 6 || avg > level + 4) continue;
    out.push({ id, name: map.name, level: Math.round(avg), mobs: kinds.length, hops, score: Math.abs(avg - (level - 1)) * 2 + hops * 1.5 - Math.min(kinds.length, 25) * 0.2 });
  }
  out.sort((a, b) => a.score - b.score);
  cache.set(key, out);
  return out;
}
