/**
 * A place someone names in chat ("henesys hunting ground", "kc", "the ant tunnel") as a map: the one whose name fits
 * the words best among those a bot can get to from where it is (on foot, or by ship), never through a map left out.
 */
import { allMapNames, getMap } from './maps.mjs';
import { routeBetween } from './route.mjs';
import { voyage } from './ships.mjs';

/** What players call places for short. */
const ALIASES = {
  hhg: 'henesys hunting ground', kc: 'kerning city', kpq: 'kerning city', lith: 'lith harbor', ellinia: 'ellinia', perion: 'perion',
  sw: 'sleepywood', sleepy: 'sleepywood', ant: 'ant tunnel', orbis: 'orbis', ludi: 'ludibrium', elnath: 'el nath', nath: 'el nath',
  aqua: 'aquarium', omega: 'omega sector', ms: 'mushroom', fm: 'free market',
};
const ROMAN = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v', 6: 'vi' };
const STOP = new Set(['the', 'at', 'in', 'to', 'map', 'a', 'of', 'near', 'by', 'place', 'area']);

const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w))
  .flatMap((w) => (ALIASES[w] ? ALIASES[w].split(' ') : [ROMAN[w] || w]));

/**
 * The map a place's name means, reached from `from` without passing a map in `avoid` (nor being one), or null. With
 * `training`, a map with monsters to hunt wins over one without (a town of the same name).
 */
export function findPlace(name, from, avoid = [], { training = false } = {}) {
  const want = words(name);
  if (!want.length) return null;
  const skip = new Set(avoid.map(Number));
  const scored = [];
  for (const [id, n] of allMapNames()) {
    if (skip.has(id) || !n.name) continue;
    const have = words(`${n.street} ${n.name}`), own = words(n.name);
    // (every word asked for: "henesys hunting ground" is no other hunting ground)
    const hit = want.filter((w) => have.includes(w)).length;
    if (hit < want.length) continue;
    // all the words in its own name (not just its street's), and no more of them than asked: "hunting ground" is the
    // first of them before the third
    const inName = want.filter((w) => own.includes(w)).length;
    scored.push({ id, score: hit * 2 + inName - (own.length - inName) * 0.3 - (id % 100) * 0.01 });
  }
  scored.sort((a, b) => b.score - a.score);
  let best = null;
  for (const c of scored.slice(0, 12)) {
    // (on foot, or over the sea by ship, a little behind one as good on this side)
    const route = routeBetween(from, c.id, [...skip]), over = !route && voyage(from, c.id, { avoid: [...skip] });
    if (!route && !over) continue;
    const map = training ? getMap(c.id) : null;
    const hunt = map && map.mobSpawns.filter((s) => !s.hide).length >= 5 ? 1.5 : 0;
    const score = c.score + hunt - (route ? route.length * 0.05 : 1 + over.length * 0.5);
    if (!best || score > best.score) best = { id: c.id, score };
  }
  return best?.id ?? null;
}
