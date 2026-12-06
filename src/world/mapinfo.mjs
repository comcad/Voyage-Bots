/**
 * A light summary of the maps, for looking over many at once without loading each whole (training spots, a route's
 * dangers): whether a town, where it sends you on logging in, how many monsters spawn there, their levels, and the
 * kinds that hurt to touch. Made once in a thread of its own (navwarm.mjs) and kept on the disk; a map it doesn't have
 * yet is summed up from the map itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { writeWhole } from '../files.mjs';
import { getMap } from './maps.mjs';
import { mobKind } from './mobs.mjs';

const file = () => path.join(config.data, 'cache', 'mapinfo-1.json');
let info = null, fromDisk = false, lookedAt = 0;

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

function load() {
  try {
    const all = JSON.parse(fs.readFileSync(file(), 'utf8'));
    for (const [k, v] of Object.entries(all)) info.set(Number(k), v);
    fromDisk = true;
  } catch { /* not made yet */ }
}

/** A map's summary (see summarize), or null for a map that doesn't exist. */
export function mapInfo(id) {
  id = Number(id);
  if (!info) { info = new Map(); load(); lookedAt = Date.now(); }
  // (made by its thread meanwhile: taken from the disk then)
  if (!fromDisk && !info.has(id) && Date.now() - lookedAt > 30000) { lookedAt = Date.now(); load(); }
  if (info.has(id)) return info.get(id);
  const m = getMap(id), i = m ? summarize(m) : null;
  info.set(id, i);
  return i;
}

/** Whether the summary is on the disk. */
export const mapInfoMade = () => fs.existsSync(file());

/** Sums up these maps (`load` reads one without keeping it) and leaves the summary on the disk. How many it summed up. */
export function makeMapInfo(ids, load) {
  const out = {};
  for (const id of ids) { try { const m = load(id); if (m) out[id] = summarize(m); } catch { /* a map that can't be read */ } }
  writeWhole(file(), JSON.stringify(out));
  return Object.keys(out).length;
}
