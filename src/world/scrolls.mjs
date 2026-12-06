/**
 * Return scrolls: where each takes you, and whether it can be read where you stand, as the game decides it. A map
 * whose fieldLimit has 0x20 takes none, and one with 0x100 none with a set place to go. One with a set place goes
 * only within its area (Map/Map/AreaCode.img), never to or from an event map, and the server also keeps it on its
 * own continent (Victoria Island and Nautilus aside). The Nearest Town one goes to the map's return map.
 */
import { itemSpec } from './items.mjs';
import { readAsset } from './maps.mjs';
import { portalIndex } from './route.mjs';

const NEAREST = 999999999;
/** The ones the stores sell (and monsters drop): Nearest Town, the towns of Victoria Island, Sleepywood, Nautilus, New Leaf City. */
export const TOWN_SCROLLS = [2030000, 2030001, 2030002, 2030003, 2030004, 2030005, 2030006, 2030019, 2030020];
const TOWN_SET = new Set(TOWN_SCROLLS);
export const isTownScroll = (id) => TOWN_SET.has(id);

let areas = null;
function areaOf(map) {
  if (!areas) {
    const n = readAsset('Map/Map/AreaCode.img.json') || {};
    areas = new Map(Object.entries(n).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [Number(k), Number(v?.value ?? v)]));
  }
  return areas.get(Math.floor(map / 10000000));
}
function sameArea(from, to) {
  if (Math.floor(from / 1000000) % 100 === 9 || Math.floor(to / 1000000) % 100 === 9) return false;
  if (Math.floor(from / 10000) === 20009 || Math.floor(to / 10000) === 20009) return false;
  const a = areaOf(from), b = areaOf(to);
  return a !== undefined && a === b;
}
function sameContinent(from, to) {
  const a = Math.floor(from / 10000000), b = Math.floor(to / 10000000);
  return a === b || [60, 21, 20, 12].includes(b) || [61, 10, 12].includes(a);
}

/** The town a scroll with a set place goes to (null for the Nearest Town one). */
export function scrollTown(id) {
  const to = Number(itemSpec(id).moveTo ?? NEAREST);
  return to === NEAREST ? null : to;
}

/** Where a scroll read on `map` (a GameMap) takes you; null where it can't be read there, or would leave you where you are. */
export function scrollTakes(id, map) {
  if (!map) return null;
  const spec = itemSpec(id), moveTo = Number(spec.moveTo ?? NEAREST), limit = map.fieldLimit || 0;
  if (limit & 0x20 || (moveTo !== NEAREST && limit & 0x100)) return null;
  if (moveTo === NEAREST) {
    const r = map.returnMap;
    return r && r !== NEAREST && r !== map.id && portalIndex().has(r) ? r : null;
  }
  if (moveTo === map.id) return null;
  if (!Number(spec.ignoreContinent) && !(sameArea(map.id, moveTo) && sameContinent(map.id, moveTo))) return null;
  return moveTo;
}
