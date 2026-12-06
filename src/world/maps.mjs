/**
 * Maps as the bots need them, from the shared assets (the customs folder first, as the game reads it): footholds
 * (with the game's foothold physics, physics.mjs), ladders and ropes, portals, seats,
 * monsters and NPCs from the map's life, and the map's settings. Loaded once per map and kept, and read again when
 * its file changes (mapfiles.mjs): a map edited and published is the map the next bot onto it walks.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { Footholds } from './physics.mjs';
import { mapFiles, lookAt, onMapsChanged, mapRel, mapBeats } from './mapfiles.mjs';

export const mapFile = mapRel;
const sha = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

/** A file of the assets, the customs folder's copy first. */
export function assetPath(rel) {
  const custom = path.join(config.assets, 'customs', rel);
  return fs.existsSync(custom) ? custom : path.join(config.assets, rel);
}
export function readAsset(rel) {
  const p = assetPath(rel);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

const vals = (o) => Object.entries(o || {}).filter(([k, v]) => !k.startsWith('_') && v && typeof v === 'object');
/** The extractor's bookkeeping keys (_order and the like) taken out. */
const clean = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(vals(o).map(([k, v]) => [k, clean(v)])) : o);
/** Footholds keep their numbers: only the layers and groups are cleaned. */
const cleanFootholds = (o) => Object.fromEntries(vals(o).map(([layer, groups]) => [layer, Object.fromEntries(vals(groups).map(([g, list]) => [g, Object.fromEntries(vals(list))]))]));

let mapNames = null, namesOf = '', namesLooked = 0, namesBeat = -1;
/** Every map's names: id -> { street, name }, from String/Map.img (read again when that file changes: a new map's name). */
export function allMapNames() {
  // (asked for at every name: the clock is read only once in a few seconds)
  if (mapNames && namesBeat === mapBeats()) return mapNames;
  namesBeat = mapBeats();
  const now = Date.now();
  if (mapNames && now - namesLooked < 60000) return mapNames;
  namesLooked = now;
  const file = assetPath('String/Map.img.json');
  let of = file;
  try { const st = fs.statSync(file); of = `${file}:${st.mtimeMs}:${st.size}`; } catch { /* none */ }
  if (mapNames && of === namesOf) return mapNames;
  let s = null;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none, or half written: the names in hand stay */ }
  if (!s && mapNames) return mapNames;
  namesOf = of;
  mapNames = new Map();
  for (const [, region] of vals(s || {})) for (const [mid, m] of vals(region)) mapNames.set(Number(mid), { street: m.streetName || '', name: m.mapName || '' });
  return mapNames;
}
/** A map's name ("Henesys", "Henesys Hunting Ground I"). */
export function mapName(id) {
  const n = allMapNames().get(Number(id));
  return n ? n.name || n.street : String(id);
}

/**
 * Places no one stays on: stand there and you are put back at the map's first spawn point. The Free Market
 * Entrance's tree, where its keepers stand (Fredrick and Scrooge, Inkwell and Mr. Moneybags): they are talked to from
 * below.
 */
const KEEP_OFF = { 910000000: [{ x1: 0, x2: 360, y1: -340, y2: -160 }] };

/**
 * What the ways round a map come from: its floors, ladders and ropes, portals, water and edges. A map edited in
 * anything else (its looks, its monsters and NPCs) keeps the ways found for it (nav.mjs).
 */
function navSigOf(data) {
  const i = data.info || {};
  return sha(JSON.stringify([data.foothold, data.ladderRope, data.portal, data.swimArea ?? i.swimArea, [i.VRLimit, i.VRLeft, i.VRRight, i.VRTop, i.VRBottom, i.fs, i.swim]]) || '');
}

export class GameMap {
  constructor(id, data) {
    this.id = id;
    this.data = data;
    this.info = data.info || {};
    this.navSig = navSigOf(data);
    this.fh = new Footholds(cleanFootholds(data.foothold));
    // info/VRLimit keeps everyone inside the view range, as the client does
    if (Number(this.info.VRLimit)) {
      const vl = Number(this.info.VRLeft) || 0, vr = Number(this.info.VRRight) || 0, vt = Number(this.info.VRTop) || 0;
      if (vl) this.fh.wallL = Math.max(this.fh.wallL, vl + 20);
      if (vr) this.fh.wallR = Math.min(this.fh.wallR, vr - 20);
      if (vt) this.fh.ceiling = Math.max(this.fh.ceiling, vt + 65);
    }
    this.fh.fs = Number(this.info.fs) || 1;
    this.fh.swimming = (x, y) => this.swimming(x, y);
    this.ladders = vals(data.ladderRope).map(([id, l]) => ({ ...l, id: Number(id) }));
    this.portals = vals(data.portal).map(([idx, p]) => ({ ...p, idx: Number(idx), tm: Number(p.tm), pt: Number(p.pt), x: Number(p.x), y: Number(p.y) }));
    // the map's named rectangles (a party quest's spots to stand on), in the order the server counts them
    this.areas = Object.entries(data.area || {}).filter(([k]) => !k.startsWith('_')).sort((a, b) => Number(a[0]) - Number(b[0])).map(([id, a]) => ({ id: Number(id), x1: Number(a.x1), y1: Number(a.y1), x2: Number(a.x2), y2: Number(a.y2) }));
    this.seats = Object.entries(data.seat || {}).filter(([k]) => !k.startsWith('_')).map(([id, s]) => ({ id: Number(id), x: Number(s.x ?? s[0]), y: Number(s.y ?? s[1]) }));
    this.life = vals(data.life).map(([, l]) => ({ type: l.type, id: Number(l.id), x: Number(l.x), y: Number(l.cy ?? l.y), fh: Number(l.fh), rx0: Number(l.rx0), rx1: Number(l.rx1), hide: !!Number(l.hide) }));
    this.town = !!Number(this.info.town);
    this.returnMap = Number(this.info.returnMap) || id;
    this.forcedReturn = Number(this.info.forcedReturn) || 999999999;
    this.fieldLimit = Number(this.info.fieldLimit) || 0;
    this.name = mapName(id);
  }

  /** In water: everywhere on a swim map (info/swim not 0), else inside one of its swim areas (at the map's root). */
  swimming(x, y) {
    if (Number(this.info.swim)) return true;
    this.swimAreas ??= vals(this.data.swimArea || this.info.swimArea).map(([, r]) => ({ x1: Number(r.x1), y1: Number(r.y1), x2: Number(r.x2), y2: Number(r.y2) }));
    return this.swimAreas.some((r) => x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2);
  }

  /** Whether (x, y) is a place no one stays on (KEEP_OFF). */
  keptOff(x, y) { return !!KEEP_OFF[this.id]?.some((r) => x >= r.x1 && x <= r.x2 && y >= r.y1 && y <= r.y2); }

  /** Whether any of it is water (a swim map, or one with swim areas). */
  get watery() { return !!Number(this.info.swim) || vals(this.data.swimArea || this.info.swimArea).length > 0; }

  /** The first ladder / rope within 10px of the x span from (x1, y1) to (x2, y2) whose height overlaps the y span. */
  ladderIn(x1, y1, x2, y2) {
    const left = Math.min(x1, x2) - 10, right = Math.max(x1, x2) + 10, top = Math.min(y1, y2), bottom = Math.max(y1, y2);
    return this.ladders.find((l) => l.x >= left && l.x <= right && top <= l.y2 && l.y1 <= bottom);
  }

  spawnPortal(name) {
    return this.portals.find((p) => p.pn === name) || this.portals.find((p) => p.pt === 0) || this.portals[0] || { x: 0, y: 0 };
  }
  portalById(idx) { return this.portals.find((p) => p.idx === idx) || this.spawnPortal(null); }
  portalByName(name) { return this.portals.find((p) => p.pn === name); }

  /** The portal Up takes you through: [x-20, x+20) x [y-50, y+50) round your feet, last listed first. */
  portalAt(x, y) {
    x = Math.trunc(x); y = Math.trunc(y);
    return this.portals.findLast((p) => p.pt !== 0 && p.pt !== 6 && (p.tm !== 999999999 || p.script)
      && x >= p.x - 20 && x < p.x + 20 && y >= p.y - 50 && y < p.y + 50);
  }

  /** Portals that lead to another map: [{ portal, to, toPortal }]. */
  exits() {
    return this.portals.filter((p) => p.tm !== 999999999 && p.tm !== this.id && p.pn && p.pt !== 0 && p.pt !== 6).map((p) => ({ portal: p, to: p.tm, toPortal: p.tn }));
  }

  /** The floor at or below (x, y), and where on it. */
  floorBelow(x, y, maxDrop = Infinity) {
    const f = this.fh.below(x, y, maxDrop);
    return f ? { f, x, y: Footholds.yAt(f, x) } : null;
  }

  /** Monsters' spawn points and NPCs, as the map lists them. */
  get mobSpawns() { return this.life.filter((l) => l.type === 'm'); }
  get npcs() { return this.life.filter((l) => l.type === 'n'); }
}

const cache = new Map();   // id -> { map, stale, tryAt }
const users = new Map();   // a map others take their ground from (info/link) -> those maps
const outdated = (id) => { const e = cache.get(id); if (e) { e.stale = true; e.tryAt = 0; } };
onMapsChanged((ids) => { for (const id of ids) { outdated(id); for (const u of users.get(id) || []) outdated(u); } });

/**
 * A map by its id (null when the assets have none). A map that links another uses that one's ground. The one kept is
 * given until its file changes; then it is read again, and those already on it keep the map they came onto (as a
 * player's game keeps the map it loaded). `look`: the file is looked at right now (a bot coming onto the map).
 */
export function getMap(id, look = false) {
  id = Number(id);
  if (look) { lookAt(id); const l = cache.get(id)?.map?.link; if (l) lookAt(l); } else mapFiles();
  const e = cache.get(id);
  if (e && (!e.stale || Date.now() < e.tryAt)) return e.map;
  let m;
  try {
    // (a file that went or came since the folders were last looked over: looked at now, and read from where it is)
    try { m = loadMap(id); } catch (err) { if (look || !lookAt(id)) throw err; m = loadMap(id); }
  } catch (err) {
    // (a file caught half written, say: the map in hand, if any, until it reads; tried again in a few seconds)
    if (e) { e.tryAt = Date.now() + 5000; return e.map; }
    cache.set(id, { map: null, stale: true, tryAt: Date.now() + 5000 });
    console.warn(`[maps] map ${id} can't be read (${err.message})`);
    return null;
  }
  // (written again with nothing in it changed: the map in hand stays)
  if (e?.map && m && e.map.sig === m.sig) { e.stale = false; return e.map; }
  if (e?.map && m && !process.env.VB_NAV_WORKER) console.log(`[maps] ${m.name} (${id}) changed on the disk: read again${e.map.navSig !== m.navSig ? ', and the ways round it are found again' : ''}`);
  cache.set(id, { map: m, stale: false, tryAt: 0 });
  if (m?.link) { if (!users.has(m.link)) users.set(m.link, new Set()); users.get(m.link).add(id); }
  return m;
}
/** A map read from the assets, not kept (for a pass over many maps in a thread of its own). Throws on a file that doesn't read. */
export function loadMap(id) {
  id = Number(id);
  const f = mapFiles().get(id);
  if (!f) return null;
  const text = fs.readFileSync(f.file, 'utf8');
  return mapFrom(id, JSON.parse(text), sha(text));
}
/** A map made from its file's data (a map that links another takes that one's ground); `sig` stands for the file's content. */
export function mapFrom(id, data, sig = '') {
  let link = 0;
  if (data?.info?.link) {
    const lf = mapFiles().get(Number(data.info.link));
    if (lf) {
      const text = fs.readFileSync(lf.file, 'utf8');
      data = { ...JSON.parse(text), info: data.info };
      link = Number(data.info.link);
      sig = sha(sig + sha(text));
    }
  }
  const m = new GameMap(id, data);
  m.sig = sig;
  m.link = link;
  return m;
}
