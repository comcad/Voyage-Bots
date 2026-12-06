/**
 * The quests a bot can take: the game data's quests (Quest/Check, Act, QuestInfo) whose start asks only for a level,
 * a job or earlier quests, and whose end asks for monsters killed, items they drop, other quests done, or nothing but
 * a word (a message or a parcel carried from one NPC to another), given and handed in to NPCs on Maple Island or
 * Victoria Island, started and finished as the game's own quest window does: a word with the NPC, then its Accept or
 * Complete. A quest with a script on either side only when the bots know it (SCRIPTED). Where each NPC and monster is
 * comes from the maps; which monster drops an item, from the server's drop data (read only, from its data folder).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { readAsset } from './maps.mjs';
import { mapIndex } from './mapfiles.mjs';

const list = (n) => (n ? Object.keys(n).filter((k) => /^\d+$/.test(k)).sort((a, b) => a - b).map((k) => n[k]) : []);
const num = (v) => Number(v?.value ?? v) || 0;
// quest-only monster ids the server counts for real ones
const ALIAS = { 9101000: [1110100, 1110130], 9101001: [2230101, 2230131], 9101002: [1140100, 1140130] };
const START_OK = new Set(['npc', 'lvmin', 'lvmax', 'job', 'quest', 'interval', 'dayByDay', 'start', 'end', 'startscript']);
const END_OK = new Set(['npc', 'mob', 'item', 'quest', 'endscript']);
const vic = (m) => m < 200000000;
/** Maple Island's maps (where a new character comes into the world; a ship is the only way off). */
export const onMapleIsland = (m) => Number(m) >= 0 && Number(m) < 2010000;
/**
 * The quests with a script the bots can play through (every page answered yes / next): what they use from the bag
 * after starting one. Roger's Apple takes HP away and gives the apple; eaten, the HP is back, as he wants to see.
 */
export const SCRIPTED = { 1021: { use: [2010007] } };
/**
 * Hunting rooms a quest's own door leads into: [the door's map, its portal, the room]. Mai's trainings: the Training
 * Center's door takes whoever has one of them started into that training's room (and nobody else).
 */
export const QUEST_DOORS = { 1041: [1010000, 'in00', 1010100], 1042: [1010000, 'in00', 1010200], 1043: [1010000, 'in00', 1010300], 1044: [1010000, 'in00', 1010400] };

/** Who stands on a map, from its file: { l: the map it takes its ground and life from, n: its NPCs, m: its monsters }. */
const lives = mapIndex('life-2', (data) => {
  const n = new Set(), m = new Set();
  for (const e of list(data.life)) {
    if (!e || num(e.hide) === 1) continue;
    if (e.type === 'n') n.add(Number(e.id)); else if (e.type === 'm') m.add(Number(e.id));
  }
  return { ...(data.info?.link ? { l: Number(data.info.link) } : {}), n: [...n], m: [...m] };
});
let life = null, lifeAt = -1;
/**
 * Where each NPC and monster stands: { npc: id -> [map], mob: id -> [map] }, from every map there is (the customs
 * folder's too), kept, and worked out again when a map's file changes (an NPC moved, a monster added, a new map).
 */
export function lifeIndex() {
  const parts = lives.all();
  if (life && lifeAt === lives.changes) return life;
  const npc = {}, mob = {};
  for (const id of [...parts.keys()].sort((x, y) => x - y)) {
    const own = parts.get(id);
    if (!own) continue;
    const p = own.l && parts.get(own.l) ? parts.get(own.l) : own;
    for (const i of p.n) (npc[i] ??= []).push(id);
    for (const i of p.m) (mob[i] ??= []).push(id);
  }
  lifeAt = lives.changes;
  life = { npc, mob };
  return life;
}
export const npcMaps = (id) => lifeIndex().npc[id] || [];
export function mobMaps(id) { const s = new Set(lifeIndex().mob[id] || []); for (const a of ALIAS[id] || []) for (const m of lifeIndex().mob[a] || []) s.add(m); return [...s]; }
/** The monster ids that count for a quest's monster id. */
export const countsFor = (id) => [id, ...(ALIAS[id] || [])];

let drops = null;
/** Which monsters drop an item: item id -> [{ mob, quest, chance }], from the server's drop data, or {} without it. */
export function dropIndex() {
  if (drops) return drops;
  drops = {};
  try {
    const sql = fs.readFileSync(path.join(config.serverData, '152-drop-data.sql'), 'utf8');
    for (const m of sql.matchAll(/\((\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(-?\d+),\s*(\d+)\)/g)) (drops[Number(m[2])] ??= []).push({ mob: Number(m[1]), quest: Number(m[5]), chance: Number(m[6]) });
  } catch { /* no drop data: collect quests are left out */ }
  return drops;
}

let all = null, allOf = null, anywhereOf = null;
/** Every quest a bot can do, worked out once: [{ id, name, lvmin, lvmax, jobs, pre, interval, start, end, mobs, items, choose, exp }]. */
/**
 * One quest's record, or null when a bot can't do it: `where` says which maps count (its NPCs, its monsters).
 */
function questRecord(id, where, check, act, info, now) {
  const vic = where;
  const c0 = check[id]?.['0'], c1 = check[id]?.['1'], qi = info[id] || {};
  if (!c0 || !c1 || !qi.name || id > 32767 || (id >= 1200 && id <= 1399)) return null;
  if (num(qi.autoStart) || num(qi.autoComplete) || num(qi.autoPreComplete)) return null;
  if (!c0.npc || !c1.npc) return null;
  if (Object.keys(c0).some((k) => !START_OK.has(k)) || Object.keys(c1).some((k) => !END_OK.has(k))) return null;
  if ((c0.startscript || c1.endscript) && !SCRIPTED[id]) return null;
  if ((c0.end && num(c0.end) < now) || (c0.start && num(c0.start) > now)) return null;
  const start = num(c0.npc), end = num(c1.npc);
  const sMaps = npcMaps(start).filter(vic), eMaps = npcMaps(end).filter(vic);
  if (!sMaps.length || !eMaps.length) return null;
  const given = new Set(list(act[id]?.['0']?.item).filter((i) => num(i.count) > 0).map((i) => num(i.id)));
  const mobs = list(c1.mob).map((m) => ({ id: num(m.id), count: num(m.count), maps: mobMaps(num(m.id)).filter(vic) }));
  const items = list(c1.item).filter((i) => num(i.count) > 0).map((i) => {
    const item = num(i.id), from = (dropIndex()[item] || []).filter((d) => mobMaps(d.mob).some(vic) && (!d.quest || d.quest === id)).sort((a, b) => b.chance - a.chance);
    return { id: item, count: num(i.count), given: given.has(item), mob: from[0]?.mob || 0, maps: from[0] ? mobMaps(from[0].mob).filter(vic) : [] };
  });
  // (one that asks only for a word, or for other quests done first, is taken too)
  const endQuests = list(c1.quest).map((q) => ({ id: num(q.id), state: num(q.state) }));
  if (mobs.some((m) => !m.maps.length) || items.some((i) => !i.given && !i.maps.length)) return null;
  const a1 = act[id]?.['1'] || {};
  return {
    id, name: String(qi.name), lvmin: num(c0.lvmin), lvmax: num(c0.lvmax), jobs: list(c0.job).map(Number),
    pre: list(c0.quest).map((q) => ({ id: num(q.id), state: num(q.state) })), interval: c0.interval !== undefined ? num(c0.interval) : null,
    start: { npc: start, maps: sMaps }, end: { npc: end, maps: eMaps }, mobs, items, endQuests,
    startScript: !!c0.startscript, endScript: !!c1.endscript, use: SCRIPTED[id]?.use || [],
    choose: list(a1.item).filter((i) => num(i.prop) < 0).map((i) => ({ id: num(i.id), job: num(i.job), gender: i.gender === undefined ? 2 : num(i.gender) })),
    rewardItems: list(a1.item).filter((i) => num(i.count) > 0).map((i) => num(i.id)),
    exp: num(a1.exp),
  };
}

export function botQuests() {
  // (worked out again when who stands where has changed: lifeIndex gives another index then)
  const where = lifeIndex();
  if (all && allOf === where) return all;
  allOf = where;
  all = [];
  const check = readAsset('Quest/Check.img.json') || {}, act = readAsset('Quest/Act.img.json') || {}, info = readAsset('Quest/QuestInfo.img.json') || {};
  const now = Number(new Date().toISOString().slice(0, 13).replace(/\D/g, ''));
  for (const id of Object.keys(check).filter((k) => /^\d+$/.test(k)).map(Number)) {
    const q = questRecord(id, vic, check, act, info, now);
    if (q) all.push(q);
  }
  return all;
}

const anywhere = new Map();
/** A quest's record wherever its NPCs are (over the sea too), for one that will sail for it: the job quests. */
export function questAnywhere(id) {
  const where = lifeIndex();
  if (anywhereOf !== where) { anywhere.clear(); anywhereOf = where; }
  if (anywhere.has(id)) return anywhere.get(id);
  const check = readAsset('Quest/Check.img.json') || {}, act = readAsset('Quest/Act.img.json') || {}, info = readAsset('Quest/QuestInfo.img.json') || {};
  const now = Number(new Date().toISOString().slice(0, 13).replace(/\D/g, ''));
  const q = questRecord(id, () => true, check, act, info, now);
  anywhere.set(id, q);
  return q;
}

/** The job bit Act's items name (1 beginner, 2 warrior, 4 magician, 8 bowman, 0x10 thief, 0x20 pirate). */
export const jobBit = (job) => (job < 100 ? 1 : [0, 2, 4, 8, 0x10, 0x20][Math.floor(job / 100) % 10] || 1);

/**
 * The quests a character can start now: its level and job fit, earlier quests are where they must be, it hasn't one
 * started, and it isn't done (or its wait to do it again is over). `records`: id -> { status 1 started | 2 done, at }.
 */
export function startable(level, job, records) {
  const now = Date.now();
  return botQuests().filter((q) => {
    if (level < q.lvmin || (q.lvmax && level > q.lvmax)) return false;
    if (q.jobs.length && !q.jobs.includes(job)) return false;
    const r = records[q.id];
    if (r?.status === 1) return false;
    if (r?.status === 2 && (q.interval === null || now - (r.at || 0) < q.interval * 60000)) return false;
    return q.pre.every((p) => (records[p.id]?.status || 0) === p.state);
  });
}
