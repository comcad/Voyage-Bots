// Offline check of the navigation: builds a map's graph, then walks a silent body to random floor spots.
// node tools/nav-test.mjs [mapId] [trips]
import { getMap } from '../src/world/maps.mjs';
import { navFor } from '../src/world/nav.mjs';
import { Body } from '../src/world/body.mjs';
import { Walker } from '../src/world/walker.mjs';

const [mapId = '100000000', trips = '40'] = process.argv.slice(2);
const map = getMap(Number(mapId));
let t0 = performance.now();
const nav = navFor(map);
const kinds = {};
for (const e of nav.edges) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
console.log(map.name, 'platforms', nav.platforms.length, 'edges', nav.edges.length, JSON.stringify(kinds), 'built in', Math.round(performance.now() - t0), 'ms');
const sp = map.spawnPortal(null);
const body = new Body(map, () => {}); body.silent = true;
body.placeAtPortal(sp);
for (let i = 0; i < 30; i++) body.step(1 / 30, {});
const start = nav.platformAt(body.fh);
const reach = [...nav.reachable(start)];
console.log('start platform', start, 'reaches', reach.length, 'of', nav.platforms.length);
const walker = new Walker(body);
let ok = 0, stuck = 0, time = 0;
const rnd = (n) => Math.floor(Math.random() * n);
for (let k = 0; k < Number(trips); k++) {
  const p = nav.platforms[reach[rnd(reach.length)]];
  const x = p.x1 + 5 + rnd(Math.max(1, p.len - 10));
  const f = p.floors.find((q) => x >= q.x1 && x <= q.x2);
  const y = f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / (f.x2 - f.x1);
  walker.goTo(x, y);
  let t = 0;
  while (walker.state === 'walking' && t < 120) { body.step(1 / 30, walker.tick()); t += 1 / 30; }
  if (walker.state === 'arrived') { ok++; time += t; } else { stuck++; console.log('  trip', k, walker.state, 'to', Math.round(x), Math.round(y), 'p', p.id, 'from', Math.round(body.x), Math.round(body.y), 'p', nav.platformAt(body.fh)); }
}
console.log('arrived', ok, 'stuck', stuck, 'mean trip', (time / Math.max(1, ok)).toFixed(1), 's');
if (process.env.ROUTE) {
  const [fp, fx, tp, tx] = process.env.ROUTE.split(',').map(Number);
  console.log('out of', fp, nav.out[fp].map((e) => `${e.kind}@${e.fx}->${e.to}@${e.tx}`).join(' '));
  console.log('route', JSON.stringify(nav.route(fp, fx, tp, tx)?.map((e) => `${e.kind}@${e.fx}d${e.dir}->${e.to}@${e.tx}`)));
}
