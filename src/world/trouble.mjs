/**
 * Places the bots could not get through, for whoever makes or edits the maps: a portal the ways round its map don't
 * lead to, one a bot couldn't walk to though there is a way, one the server let nobody through, a spot with no way
 * out. Counted here as they happen (in each thread of bots) and shown on the page, each with the map, the portal, how
 * many bots and when last. One is forgotten a day after it last happened, and at once when its map's file changes
 * (it may be mended: it is counted again if not).
 */
import { mapName } from './maps.mjs';
import { onMapsChanged } from './mapfiles.mjs';

/** What went wrong, as the page says it. */
export const TROUBLE = {
  none: 'no way to the portal from where the bot stood',
  walk: 'a way to the portal, but the bot could not walk it',
  refused: 'the server let the bot through the portal none of the times it tried',
  boxed: 'no way out of where the bot stood',
};
const KEEP = 24 * 3600000;
const spots = new Map();   // "map:kind:portal" -> { map, kind, portal, n, bots, first, last, x, y }
onMapsChanged((ids) => { for (const [k, s] of spots) if (ids.includes(s.map)) spots.delete(k); });

/** A bot in trouble: on `map` (a GameMap), of a `kind` of TROUBLE, at a portal (its name, or '' for none), where it stood. */
export function noteTrouble(map, kind, portal, bot) {
  if (!map) return;
  const k = `${map.id}:${kind}:${portal || ''}`, now = Date.now();
  let s = spots.get(k);
  if (!s) { s = { map: map.id, kind, portal: portal || '', n: 0, bots: new Set(), first: now, last: now }; spots.set(k, s); }
  s.n++; s.last = now;
  if (bot?.name) s.bots.add(bot.name);
  if (bot?.body) { s.x = Math.round(bot.body.x); s.y = Math.round(bot.body.y); }
  if (spots.size > 500) for (const [key, o] of spots) if (now - o.last > KEEP) spots.delete(key);
}

/** This thread's: [{ map, name, kind, what, portal, n, bots: [names], first, last, x, y }]. */
export function troubleList() {
  const now = Date.now(), out = [];
  for (const [k, s] of spots) {
    if (now - s.last > KEEP) { spots.delete(k); continue; }
    out.push({ ...s, bots: [...s.bots], name: mapName(s.map), what: TROUBLE[s.kind] || s.kind });
  }
  return out;
}

/** Several threads' lists as one, the latest first. */
export function mergeTrouble(lists) {
  const by = new Map();
  for (const s of lists.flat()) {
    const k = `${s.map}:${s.kind}:${s.portal}`, o = by.get(k);
    if (!o) { by.set(k, { ...s, bots: [...s.bots] }); continue; }
    o.n += s.n; o.first = Math.min(o.first, s.first);
    if (s.last > o.last) { o.last = s.last; o.x = s.x; o.y = s.y; }
    o.bots = [...new Set([...o.bots, ...s.bots])];
  }
  return [...by.values()].sort((a, b) => b.last - a.last);
}
