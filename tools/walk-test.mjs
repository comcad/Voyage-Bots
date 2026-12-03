// Offline: walks a silent body between every pair of a map's portals (or random spots) at a given beat, the way a bot
// is stepped (physics in 1/30 s pieces, the walker deciding once a beat), and reports the failures.
// node tools/walk-test.mjs <mapId> [beat ms] [trips]
import { getMap } from '../src/world/maps.mjs';
import { navFor } from '../src/world/nav.mjs';
import { Body } from '../src/world/body.mjs';
import { Walker } from '../src/world/walker.mjs';

const [mapId, beatMs = '80', trips = '30'] = process.argv.slice(2);
const map = getMap(Number(mapId)), nav = navFor(map), beat = Number(beatMs) / 1000;
const portals = map.portals.filter((p) => p.pn && p.pt !== 0 && p.pt !== 6);
let ok = 0, bad = 0;
for (let k = 0; k < Number(trips); k++) {
  const a = portals[k % portals.length], b = portals[Math.floor(Math.random() * portals.length)];
  if (a === b) continue;
  const body = new Body(map, () => {}); body.silent = true;
  body.placeAtPortal(a);
  for (let i = 0; i < 40; i++) body.step(1 / 30, {});
  const w = new Walker(body);
  w.goTo(b.x, b.y, 6);
  let t = 0, lastEdge = null;
  while (w.state === 'walking' && t < 300) {
    const inp = w.tick(beat);
    let left = beat, first = true;
    while (left > 1e-6) { const s = Math.min(left, 1 / 30); body.step(s, first ? inp : { ...inp, jump: false }); first = false; left -= s; }
    if (w.path?.[w.i]) lastEdge = w.path[w.i];
    t += beat;
  }
  if (w.state === 'arrived') ok++;
  else { bad++; console.log(`  ${a.pn}(${a.x},${a.y}) -> ${b.pn}(${b.x},${b.y}): ${w.state} at ${Math.round(body.x)},${Math.round(body.y)} plat ${nav.platformAt(body.fh)} after ${t.toFixed(0)}s, edge ${lastEdge ? `${lastEdge.kind} ${lastEdge.from}@${lastEdge.fx} -> ${lastEdge.to}@${lastEdge.tx} dir ${lastEdge.dir}` : '-'}`); }
}
console.log(map.name, 'beat', beatMs, 'ms: arrived', ok, 'failed', bad);
