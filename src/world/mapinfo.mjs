/**
 * A light summary of the maps, for looking over many at once without loading each whole (training spots, a route's
 * dangers): whether a town, where it sends you on logging in, how many monsters spawn there, their levels, and the
 * kinds that hurt to touch. Made once in a thread of its own (navwarm.mjs) and kept on the disk with each map file's
 * stamp; a map it doesn't have yet, or whose file has changed since, is summed up from the file.
 */
import { mapFrom } from './maps.mjs';
import { mapIndex } from './mapfiles.mjs';
import { mobKind } from './mobs.mjs';

/**
 * A map summed up: { town, fr, n, lv, th }: fr, the map it sends you to on logging in (999999999: none); n, its
 * monster spawns; lv, the level of each spawn's monster, bosses left out; th, [level, touch damage] of each kind that
 * hurts to touch, bosses left out.
 */
export function summarize(m) {
  const spawns = m.mobSpawns.filter((s) => !s.hide), lv = [], th = new Map();
  for (const s of spawns) {
    const k = mobKind(s.id);
    if (k.boss) continue;
    lv.push(k.level);
    if (k.bodyAttack) th.set(k.id, [k.level, k.pad]);
  }
  return { town: m.town, fr: m.forcedReturn, n: spawns.length, lv, th: [...th.values()] };
}

const index = mapIndex('mapinfo-2', (data, id) => summarize(mapFrom(id, data)));

/** A map's summary (see summarize), or null for a map that doesn't exist. */
export function mapInfo(id) { return index.get(id) || null; }

/** Whether the summary is on the disk. */
export const mapInfoMade = () => index.made();

/** Sums up every map whose file changed since it was last summed up (all of them the first time) and leaves the summary on the disk. */
export function makeMapInfo() { return index.all().size; }
