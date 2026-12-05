/**
 * Going from map to map: every map's portals to other maps (an index of them is built once from the assets and kept in
 * data/cache), and the shortest chain of portals between two maps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { assetPath } from './maps.mjs';

let index = null;   // map id -> [{ pn, tm, tn, x, y, pt }]

/** The portal index: built from every map file the first time (a few seconds), then read from the cache. */
export function portalIndex() {
  if (index) return index;
  const file = path.join(config.data, 'cache', 'portals-2.json');
  try { index = new Map(JSON.parse(fs.readFileSync(file, 'utf8'))); return index; } catch { /* build it */ }
  index = new Map();
  const root = path.join(config.assets, 'Map', 'Map');
  for (const dir of fs.readdirSync(root).filter((d) => /^Map\d$/.test(d))) {
    for (const f of fs.readdirSync(path.join(root, dir)).filter((n) => n.endsWith('.img.json'))) {
      const id = Number(f.slice(0, 9));
      let data;
      try { data = JSON.parse(fs.readFileSync(assetPath(`Map/Map/${dir}/${f}`), 'utf8')); } catch { continue; }
      const out = [];
      for (const [k, p] of Object.entries(data.portal || {})) {
        if (k.startsWith('_') || !p) continue;
        let tm = Number(p.tm);
        // the Free Market's doors are scripts: a town's (market01 and on) into its Entrance; the Entrance's way out
        // (market00) back to where you came in from, Henesys Market as far as a route is planned (it is planned again
        // from wherever you come out)
        const script = String(p.script || '');
        if (tm === 999999999 && /^market(0[1-9]|[1-9]\d)$/.test(script)) tm = 910000000;
        else if (tm === 999999999 && script === 'market00' && id === 910000000) tm = 100000100;
        if (tm === 999999999 || tm === id || !p.pn || Number(p.pt) === 0 || Number(p.pt) === 6) continue;
        out.push({ pn: p.pn, tm, tn: p.tn || '', x: Number(p.x), y: Number(p.y), pt: Number(p.pt), ...(script ? { script } : {}) });
      }
      index.set(id, out);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...index]));
  return index;
}

/**
 * The portals to take from one map to another, fewest first: [{ map, portal }] (portal is the one on `map` to go
 * through), or null when there is no way within `most` maps. `avoid`: maps never to pass through.
 */
export function routeBetween(from, to, avoid = [], most = 40) {
  from = Number(from); to = Number(to);
  if (from === to) return [];
  const idx = portalIndex(), skip = new Set(avoid.map(Number));
  const prev = new Map([[from, null]]);
  let frontier = [from];
  for (let depth = 0; depth < most && frontier.length; depth++) {
    const next = [];
    for (const m of frontier) {
      for (const p of idx.get(m) || []) {
        if (prev.has(p.tm) || (skip.has(p.tm) && p.tm !== to) || !idx.has(p.tm)) continue;
        prev.set(p.tm, { map: m, portal: p });
        if (p.tm === to) {
          const path = [];
          for (let k = to; prev.get(k); k = prev.get(k).map) path.unshift(prev.get(k));
          return path;
        }
        next.push(p.tm);
      }
    }
    frontier = next;
  }
  return null;
}
