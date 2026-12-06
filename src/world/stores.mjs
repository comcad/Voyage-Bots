/**
 * The towns' NPC stores: what each sells and for how much, from the game server's own shop data (its db/data folder,
 * read only), and where each keeper stands, from the map assets: the maps of each town (its own and the rooms off it,
 * a portal or two away). Built once and kept in data/cache.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { portalIndex } from './route.mjs';
import { getMap } from './maps.mjs';
import { mapFiles, mapsRev } from './mapfiles.mjs';
import { TOWNS } from './training.mjs';
import { writeWhole } from '../files.mjs';

let sold = null;
/** What each store keeper sells: npc id -> [{ id, price }]. */
export function storeItems() {
  if (sold) return sold;
  sold = new Map();
  try {
    const shops = fs.readFileSync(path.join(config.serverData, '101-shops-data.sql'), 'utf8');
    const items = fs.readFileSync(path.join(config.serverData, '102-shopitems-data.sql'), 'utf8');
    const npcOf = new Map();
    for (const m of shops.matchAll(/\((\d+),\s*(\d+)\)/g)) npcOf.set(Number(m[1]), Number(m[2]));
    for (const m of items.matchAll(/\((\d+),\s*(\d+),\s*(\d+),\s*\d+,\s*\d+\)/g)) {
      const npc = npcOf.get(Number(m[1])), price = Number(m[3]);
      if (npc === undefined || !price) continue;
      if (!sold.has(npc)) sold.set(npc, []);
      sold.get(npc).push({ id: Number(m[2]), price });
    }
  } catch { /* no server data: no stores known */ }
  return sold;
}

let keepers = null, keptFrom = null, keptAt = -1;
/**
 * Every store keeper standing in a town or a room off one: [{ npc, map, town }]. Kept with the stamps of the map files
 * it was made from, and made again when any of those changes (a keeper moved, a room added).
 */
export function storeKeepers() {
  const rev = mapsRev();
  if (keepers && keptAt === rev) return keepers;
  const files = mapFiles(), same = (maps) => maps.every(([id, stamp]) => (files.get(id)?.stamp || '') === stamp);
  const file = path.join(config.data, 'cache', 'stores-2.json');
  if (!keepers) { try { const k = JSON.parse(fs.readFileSync(file, 'utf8')); keepers = k.keepers; keptFrom = k.maps; } catch { /* build it */ } }
  if (keepers && keptFrom && same(keptFrom)) { keptAt = rev; return keepers; }
  const idx = portalIndex(), items = storeItems(), out = [], from = new Set();
  for (const town of TOWNS) {
    // the town and the rooms off it (their ids follow the town's), up to two portals in
    const seen = new Set([town]);
    let frontier = [town];
    for (let d = 0; d < 2; d++) {
      const next = [];
      for (const m of frontier) for (const p of idx.get(m) || []) if (!seen.has(p.tm) && p.tm >= town && p.tm < town + 1000) { seen.add(p.tm); next.push(p.tm); }
      frontier = next;
    }
    for (const id of seen) {
      from.add(id);
      const map = getMap(id);
      for (const n of map?.npcs || []) if (items.has(n.id) && !n.hide) out.push({ npc: n.id, map: id, town });
    }
  }
  keepers = out; keptAt = rev;
  keptFrom = [...from].map((id) => [id, files.get(id)?.stamp || '']);
  // (with no store data to go by there are no keepers to keep: found out again once there is)
  if (items.size) { try { writeWhole(file, JSON.stringify({ maps: keptFrom, keepers })); } catch { /* kept in memory only */ } }
  return out;
}

/** Where an item is sold: [{ npc, map, town, price }], cheapest first. */
export function soldAt(id) {
  const items = storeItems(), out = [];
  for (const k of storeKeepers()) {
    const row = items.get(k.npc)?.find((r) => r.id === id);
    if (row) out.push({ ...k, price: row.price });
  }
  return out.sort((a, b) => a.price - b.price);
}
