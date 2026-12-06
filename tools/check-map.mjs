/**
 * Looks a map over as the bots will walk it, for whoever makes or edits maps: from each place a player comes onto the
 * map (each portal, each starting point), which of its portals and NPCs the ways round it lead to, and which they
 * don't. A portal out of reach from where bots come in is a place they will not get past; the page lists such places
 * as the bots run into them, and this finds them before anyone has to.
 *
 *   node tools/check-map.mjs 100000000 [more maps]     these maps, as their files are now (the customs folder's first)
 *   node tools/check-map.mjs --customs                 every map the customs folder has
 *
 * It reads the assets (VOYAGE_ASSETS) and keeps the ways it finds in the data folder, as the service does.
 */
import { getMap } from '../src/world/maps.mjs';
import { mapFiles } from '../src/world/mapfiles.mjs';
import { navFor } from '../src/world/nav.mjs';
import { config } from '../src/config.mjs';

const args = process.argv.slice(2);
const files = mapFiles();
if (!files.size) { console.error(`No maps under ${config.assets}: point VOYAGE_ASSETS at the assets folder.`); process.exit(1); }
const ids = args.includes('--customs') ? [...files].filter(([, f]) => f.stamp.startsWith('c')).map(([id]) => id) : args.filter((a) => /^\d+$/.test(a)).map(Number);
if (!ids.length) { console.log(args.includes('--customs') ? 'The customs folder has no maps.' : 'Which map? node tools/check-map.mjs <map id> [more], or --customs'); process.exit(0); }

let flawed = 0;
for (const id of ids) {
  const map = getMap(id);
  if (!map) { console.log(`${id}: no such map`); flawed++; continue; }
  const nav = navFor(map), fh = map.fh;
  const stand = (x, y) => { const f = fh.below(x, y - 5, 2000) || fh.below(x, y - 200, 2000); return f ? nav.platformAt(f) : undefined; };
  const ins = map.portals.filter((p) => p.pn && p.pt !== 6).map((p) => ({ p, at: stand(p.x, p.y) }));
  const outs = ins.filter((s) => s.p.pt !== 0 && (s.p.tm !== 999999999 || s.p.script) && s.p.tm !== map.id);
  const npcs = map.npcs.filter((n) => !n.hide).map((n) => ({ n, at: stand(n.x, n.y) }));
  const lines = [];
  for (const s of ins.filter((q) => q.at === undefined)) lines.push(`portal ${s.p.pn} at ${s.p.x}, ${s.p.y}: no floor under it`);
  // each portal out and each NPC: the ways in that don't lead to it
  const from = ins.filter((s) => s.at !== undefined), reach = new Map(from.map((s) => [s, nav.reachable(s.at)]));
  const cut = (at, but) => from.filter((s) => s !== but && !reach.get(s).has(at));
  const say = (what, lost) => lines.push(lost.length === from.length || lost.length >= from.length - 1 && from.length > 2 ? `${what}: no way to it from anywhere else on the map`
    : `${what}: no way to it coming in at ${lost.slice(0, 8).map((s) => s.p.pn).join(', ')}${lost.length > 8 ? ` and ${lost.length - 8} more` : ''}`);
  for (const o of outs) { if (o.at === undefined) continue; const lost = cut(o.at, o); if (lost.length) say(`portal ${o.p.pn} at ${o.p.x}, ${o.p.y} (to map ${o.p.tm})`, lost); }
  const seen = new Set();
  for (const o of npcs) {
    if (o.at === undefined) { lines.push(`NPC ${o.n.id} at ${o.n.x}, ${o.n.y}: no floor under it`); continue; }
    const lost = cut(o.at, null);
    if (lost.length && !seen.has(o.n.id)) { seen.add(o.n.id); say(`NPC ${o.n.id} at ${o.n.x}, ${o.n.y}`, lost); }
  }
  for (const s of from) if (outs.length && !outs.some((o) => o.at !== undefined && reach.get(s).has(o.at))) lines.push(`coming in at ${s.p.pn} (${s.p.x}, ${s.p.y}): no way out at all`);
  const lone = nav.platforms.filter((p) => p.len >= 60 && !nav.edges.some((e) => e.to === p.id)).length;
  console.log(`${map.name} (${id}): ${nav.platforms.length} stretches of floor, ${nav.edges.length} ways between them, ${outs.length} portal${outs.length === 1 ? '' : 's'} out, ${npcs.length} NPC${npcs.length === 1 ? '' : 's'}`
    + `${lone ? `; ${lone} stretch${lone === 1 ? '' : 'es'} of floor nothing leads onto` : ''}`);
  if (!lines.length) console.log('  every portal and NPC can be got to from every way in');
  else { flawed++; for (const l of [...new Set(lines)].slice(0, 40)) console.log(`  ${l}`); if (lines.length > 40) console.log(`  ... and ${lines.length - 40} more`); }
}
process.exit(flawed ? 2 : 0);
