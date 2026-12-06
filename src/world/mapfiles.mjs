/**
 * The map files as they are on the disk now: the assets' own, and the customs folder's (where the editor publishes). A
 * map's copy in the customs folder is the one read, and a map only it has is a map too, as the game reads them. Each
 * file has a stamp (which folder, when it was written, how big) that changes when the file does. The customs folder is
 * looked over again every half minute, the assets' own folders when a file is added or taken out, and a map's own file
 * whenever a bot comes onto it; whatever is kept from the maps (the maps themselves, the ways round them, the portals
 * between them, who stands where) is told which changed. So an edited map is read again and a new one found, with no
 * restart.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { writeWhole } from '../files.mjs';

const pad9 = (id) => String(id).padStart(9, '0');
/** A map's file within the assets (and within the customs folder). */
export const mapRel = (id) => `Map/Map/Map${Math.floor(id / 100000000)}/${pad9(id)}.img.json`;
const ownRoot = () => path.join(config.assets, 'Map', 'Map');
const customRoot = () => path.join(config.assets, 'customs', 'Map', 'Map');
const NAME = /^(\d{9})\.img\.json$/;
const stampOf = (custom, st) => `${custom ? 'c' : 'a'}${Math.round(st.mtimeMs).toString(36)}.${st.size.toString(36)}`;

const CUSTOMS_EVERY = 30000;   // how often the customs folder is looked over (ms): each of its map files' dates
const OWN_EVERY = 60000;       // how often the assets' own map folders' dates are looked at (ms): a file added or taken out

let own = null, customs = null;   // id -> { file, stamp }, of each folder
let files = null;                 // id -> { file, stamp }: the one read (the customs folder's first)
let rev = 0, lookedCustoms = 0, lookedOwn = 0, ownDates = '';
const listeners = [];
// The listing is asked for at every map looked up and every step of a route planned, thousands of times a second, so
// asking must cost nothing: not even the clock is read (a microsecond on some machines). A timer says every few
// seconds that it is time to see whether a look is due.
let due = true, beats = 0;
setInterval(() => { due = true; beats++; }, 3000).unref();
/** Goes up every few seconds: for others that look at a file now and then without reading the clock each time. */
export const mapBeats = () => beats;

function listInto(root, custom, into) {
  let dirs;
  try { dirs = fs.readdirSync(root); } catch { return into; }
  for (const dir of dirs) {
    if (!/^Map\d$/.test(dir)) continue;
    let names;
    try { names = fs.readdirSync(path.join(root, dir)); } catch { continue; }
    for (const n of names) {
      const m = NAME.exec(n);
      if (!m) continue;
      const file = path.join(root, dir, n);
      try { into.set(Number(m[1]), { file, stamp: stampOf(custom, fs.statSync(file)) }); } catch { /* gone meanwhile */ }
    }
  }
  return into;
}
/** The dates of the assets' own map folders: one changes when a file is added to it, taken out, or put in its place whole. */
function folderDates() {
  const root = ownRoot();
  let out = '';
  try { for (const dir of fs.readdirSync(root)) if (/^Map\d$/.test(dir)) out += `${dir}:${fs.statSync(path.join(root, dir)).mtimeMs};`; } catch { /* no assets */ }
  return out;
}

/** The file read for each of these maps worked out again; whoever listens is told the ones it changed for. */
function settle(ids) {
  const changed = [];
  for (const id of ids) {
    const f = customs.get(id) || own.get(id), had = files.get(id);
    if (f?.stamp === had?.stamp && f?.file === had?.file) continue;
    if (f) files.set(id, f); else files.delete(id);
    changed.push(id);
  }
  if (!changed.length) return changed;
  rev++;
  for (const fn of listeners) { try { fn(changed); } catch (e) { console.warn(`[maps] ${e.message}`); } }
  return changed;
}
const differing = (was, now, into) => {
  for (const [id, f] of now) if (was.get(id)?.stamp !== f.stamp) into.add(id);
  for (const id of was.keys()) if (!now.has(id)) into.add(id);
};

function look() {
  if (!due && files) return;
  due = false;
  const now = Date.now();
  if (!files) {
    own = listInto(ownRoot(), false, new Map());
    customs = listInto(customRoot(), true, new Map());
    files = new Map([...own, ...customs]);
    ownDates = folderDates();
    lookedCustoms = lookedOwn = now;
    return;
  }
  if (now - lookedCustoms < CUSTOMS_EVERY && now - lookedOwn < OWN_EVERY) return;
  const changed = new Set();
  if (now - lookedCustoms >= CUSTOMS_EVERY) {
    lookedCustoms = now;
    const next = listInto(customRoot(), true, new Map());
    differing(customs, next, changed);
    customs = next;
  }
  if (now - lookedOwn >= OWN_EVERY) {
    lookedOwn = now;
    const dates = folderDates();
    if (dates !== ownDates) {
      ownDates = dates;
      const next = listInto(ownRoot(), false, new Map());
      differing(own, next, changed);
      own = next;
    }
  }
  if (changed.size) settle(changed);
}

/** Every map there is: id -> { file, stamp } (the file read for it). Looked over again when that is due. */
export function mapFiles() { look(); return files; }
/** Goes up each time any map's file changed, came or went. */
export function mapsRev() { look(); return rev; }
/** The same without looking: for something asked so often that it only looks every few seconds itself (mapBeats). */
export const mapsRevNow = () => rev;
/** `fn(ids)` is called with the maps whose file changed, came or went, as that is found out. */
export function onMapsChanged(fn) { listeners.push(fn); }

/** One map's file looked at right now (a bot coming onto the map): whether it changed since it was last looked at. */
export function lookAt(id) {
  id = Number(id);
  look();
  const rel = mapRel(id);
  for (const [root, custom, into] of [[path.join(config.assets, 'customs'), true, customs], [config.assets, false, own]]) {
    const file = path.join(root, rel);
    try { into.set(id, { file, stamp: stampOf(custom, fs.statSync(file)) }); } catch { into.delete(id); }
  }
  return settle([id]).length > 0;
}

/**
 * Something kept for every map, made from its file by `read(data, id)` and made again only when the file changes: the
 * portals out of it, who stands on it. Kept on the disk too (data/cache/<name>.json) with each file's stamp, so a
 * start reads only the files that changed since.
 */
export function mapIndex(name, read) {
  let parts = null, stamps = null, at = -1, whole = false, seen = 0, looked = 0, changes = 0;
  const file = () => path.join(config.data, 'cache', `${name}.json`);
  const fromDisk = () => {
    parts = new Map(); stamps = new Map(); whole = false;
    try {
      seen = fs.statSync(file()).mtimeMs;
      for (const [id, stamp, part] of JSON.parse(fs.readFileSync(file(), 'utf8'))) { stamps.set(id, stamp); parts.set(id, part); }
    } catch { /* not made yet */ }
  };
  const make = (id, f) => {
    let part = null;
    try { part = read(JSON.parse(fs.readFileSync(f.file, 'utf8')), id) ?? null; } catch { /* a file that can't be read: nothing kept for it */ }
    stamps.set(id, f.stamp); parts.set(id, part);
    return part;
  };
  return {
    /** Every map's: id -> what is kept for it, as the files are now (left on the disk when any of it was made again). */
    all() {
      const now = mapFiles();
      if (parts && whole && at === rev) return parts;
      if (!parts) fromDisk();
      let made = 0;
      for (const [id, f] of now) if (stamps.get(id) !== f.stamp) { make(id, f); made++; }
      for (const id of [...stamps.keys()]) if (!now.has(id)) { stamps.delete(id); parts.delete(id); made++; }
      at = rev; whole = true;
      if (made) {
        changes++;
        try { writeWhole(file(), JSON.stringify([...stamps].map(([id, s]) => [id, s, parts.get(id)]))); seen = fs.statSync(file()).mtimeMs; } catch { /* kept in memory only */ }
      }
      return parts;
    },
    /**
     * One map's (undefined for a map there is none of), without making every other's: taken from what is kept when
     * that is of the file as it is now, else made from the file (and kept in memory only).
     */
    get(id) {
      id = Number(id);
      const f = mapFiles().get(id);
      if (!f) return undefined;
      if (!parts) fromDisk();
      if (stamps.get(id) === f.stamp) return parts.get(id);
      // (made by another thread meanwhile: taken from the disk then, looked at twice a minute at most)
      const now = Date.now();
      if (now - looked > 30000) {
        looked = now;
        let m = 0;
        try { m = fs.statSync(file()).mtimeMs; } catch { /* none yet */ }
        if (m && m !== seen) { fromDisk(); if (stamps.get(id) === f.stamp) return parts.get(id); }
      }
      changes++;
      return make(id, f);
    },
    /** Goes up each time any of it was made again. */
    get changes() { return changes; },
    /** Whether it is on the disk. */
    made: () => fs.existsSync(file()),
  };
}
