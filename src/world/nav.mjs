/**
 * Finding the way round a map. The map's floors are split into platforms (floors you can walk between without
 * leaving the ground); the ways between platforms are found by trying them with the same physics the bots move by:
 * jumps (standing, running, straight up) from points along each platform, walking off its ends, down-jumps, and
 * every ladder and rope both ways (and from one rope across to the next), and in water a swim to the platforms near. A route is then the quickest chain of those, walking along platforms between them.
 * Built once per map and kept.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { config } from '../config.mjs';
import { writeWhole } from '../files.mjs';
import { PHYS } from './physics.mjs';
import { Body } from './body.mjs';
import { swimKeys } from './swim.mjs';

const STEP = 1 / 30;            // the physics step used to try the moves (s)
const SAMPLE = 30;              // how far apart takeoff points are tried along a platform (px)
const WALK = PHYS.walk;         // walking speed at 100% (px/s); times the graph's speed

/** The platform id of every floor: floors chained by prev/next that you walk between without leaving the ground. */
function platforms(fh) {
  const of = new Map();
  const list = [];
  const walkable = (a, b) => b && b.x1 < b.x2;   // the next one is a floor, not a wall or an underside
  for (const f of fh.floors) {
    if (of.has(f.id)) continue;
    const id = list.length, floors = [];
    // go to the left end of the chain first
    let start = f, guard = 0;
    while (guard++ < 2000) { const p = fh.get(start.prev); if (!walkable(start, p) || of.has(p.id) || p === f) break; start = p; }
    let cur = start; guard = 0;
    while (cur && guard++ < 2000 && !of.has(cur.id)) { of.set(cur.id, id); floors.push(cur); const n = fh.get(cur.next); cur = walkable(cur, n) ? n : null; }
    const x1 = Math.min(...floors.map((q) => q.x1)), x2 = Math.max(...floors.map((q) => q.x2));
    list.push({ id, floors, x1, x2, len: x2 - x1 });
  }
  return { of, list };
}

/** A binary heap of [cost, ...] entries: the least cost first, and of equal costs the one pushed first. */
class MinHeap {
  constructor() { this.a = []; this.n = 0; }
  get length() { return this.a.length; }
  less(i, j) { const x = this.a[i], y = this.a[j]; return x[0] < y[0] || (x[0] === y[0] && x.seq < y.seq); }
  push(v) {
    v.seq = this.n++;
    const a = this.a; a.push(v);
    for (let i = a.length - 1; i > 0;) { const p = (i - 1) >> 1; if (!this.less(i, p)) break; [a[i], a[p]] = [a[p], a[i]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && this.less(l, m)) m = l;
        if (r < a.length && this.less(r, m)) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top;
  }
}

export class NavGraph {
  /** `move`: the speed and jump (1 = 100%) of the body the ways are tried with: a higher jump finds more of them. */
  constructor(map, move = { speed: 1, jump: 1 }, edges = null) {
    this.map = map;
    this.move = move;
    const p = platforms(map.fh);
    this.platformOf = p.of;
    this.platforms = p.list;
    this.edges = [];      // { from, fx, to, tx, kind, dir, cost, ladder? }
    // (found before and kept: taken as they are)
    if (edges) { this.edges = edges; this.edges.forEach((e, i) => { e.idx = i; }); } else this.build();
    this.out = this.platforms.map(() => []);
    for (const e of this.edges) this.out[e.from].push(e);
  }

  platformAt(f) { return f ? this.platformOf.get(f.id) : undefined; }

  /** A silent body (nothing is sent) standing on the floor at x of platform p. */
  body() { const b = new Body(this.map, () => {}); b.silent = true; b.speed = this.move.speed; b.jump = this.move.jump; return b; }

  /** Runs a body from its state with these keys (the first step's extras once) until it lands; null if it never does. */
  fly(b, first, held, most = 4) {
    let t = 0, inp = { ...held, ...first };
    for (; t < most; t += STEP) {
      b.step(STEP, inp);
      inp = held;
      if (b.ladder || b.respawned) return null;
      if (b.fh && t > 0) return { f: b.fh, x: b.x, y: b.y, t: t + STEP };
    }
    return null;
  }

  /**
   * Whether a jump right now, from a body as it is (moving or not), holding the way's direction, lands where the way
   * leads; and still does 3px either side (the step it is taken at is never exact). What a jump on the move is
   * checked by: a player jumps without stopping first.
   */
  jumpLands(src, e) {
    const floors = this.platforms[e.from]?.floors || [];
    for (const dx of [0, -3, 3]) {
      const x = src.x + dx, f = floors.find((q) => x >= q.x1 && x <= q.x2);
      if (!f) return false;
      const b = this.body(); b.placeAt(x, this.map.fh.constructor.yAt(f, x)); b.fh = f; b.vx = src.vx;
      const l = this.fly(b, { jump: true, dir: e.dir }, { dir: e.dir });
      if (!l || this.platformAt(l.f) !== e.to) return false;
    }
    return true;
  }

  /**
   * From a rope at height h, a jump off it to the side holding up, caught on the way down by another rope (as players
   * cross from one rope to the next): { l, y, t } (the rope, where it was caught, how long it took), or null.
   */
  catchRope(l, h, dir) {
    const b = this.body(); b.ladder = l; b.fh = null; b.x = l.x; b.y = h; b.zMass = 0; b.facingRight = dir > 0;
    let inp = { jump: true, dir, up: true };
    for (let t = 0; t < 2; t += STEP) {
      b.step(STEP, inp);
      inp = { dir, up: true };
      // (still on its own rope: the jump didn't take)
      if (b.ladder) return b.ladder !== l ? { l: b.ladder, y: b.y, t: t + STEP } : null;
      if (b.fh || b.respawned) return null;
    }
    return null;
  }

  /**
   * Off a rope caught at height y: out at its top when that has a floor, or a jump off to either side at heights along
   * it. [{ land, cost, how }] (how: h2, the height it jumps from, with off2 its way; none for the top).
   */
  offRope(l, y) {
    const out = [];
    if (l.uf) {
      const b = this.body(); b.ladder = l; b.fh = null; b.x = l.x; b.y = y; b.zMass = 0;
      let u = 0; while (b.ladder && u < 30) { b.step(STEP, { up: true }); u += STEP; }
      if (!b.ladder && !b.respawned) { const land = b.fh ? { f: b.fh, x: b.x, y: b.y, t: 0 } : this.fly(b, {}, {}); if (land) out.push({ land, cost: u + land.t, how: {} }); }
    }
    for (let h = l.y1 + 12; h <= l.y2 - 8; h += 36) {
      for (const dir of [-1, 1]) {
        const b = this.body(); b.ladder = l; b.fh = null; b.x = l.x; b.y = h; b.zMass = 0; b.facingRight = dir > 0;
        const land = this.fly(b, { jump: true, dir }, { dir });
        if (land) out.push({ land, cost: Math.abs(h - y) / PHYS.climb + land.t, how: { h2: h, off2: dir } });
      }
    }
    return out;
  }

  /** A swim from (fx on floor f of platform a) toward (tx, ty), as the walker swims it: where it lands, or null. */
  swim(a, f, fx, tx, ty, most = 12) {
    const b = this.body(); b.placeAt(fx, this.map.fh.constructor.yAt(f, fx)); b.fh = f;
    let left = false;
    for (let t = 0; t < most; t += STEP) {
      b.step(STEP, swimKeys(b, tx, ty));
      if (b.respawned || b.ladder) return null;
      if (!b.fh) left = true;
      else if (left) return this.platformAt(b.fh) === a.id ? null : { f: b.fh, x: b.x, y: b.y, t: t + STEP };
    }
    return null;
  }

  add(from, fx, land, kind, dir, cost, extra = {}) {
    if (!land) return;
    const to = this.platformAt(land.f);
    if (to === undefined || to === from) return;
    // a takeoff that only works on its exact pixel is no use to something that walks there: tried again 5px either
    // side, it must land on the same platform
    if (extra.again && !extra.again(-5, to)) return;
    if (extra.again && !extra.again(5, to)) return;
    delete extra.again;
    this.edges.push({ from, fx: Math.round(fx), to, tx: Math.round(land.x), kind, dir, cost, ...extra });
  }

  build() {
    const map = this.map, fh = map.fh;
    for (const p of this.platforms) {
      // takeoff points along the platform (inside the map's side walls: nobody stands beyond them)
      const lo = Math.max(p.x1, fh.wallL), hi = Math.min(p.x2, fh.wallR);
      const xs = [];
      for (let x = lo + 4; x <= hi - 4; x += SAMPLE) xs.push(x);
      if (hi - 4 > (xs[xs.length - 1] ?? -Infinity) && hi - 4 >= lo + 4) xs.push(hi - 4);
      for (const x of xs) {
        const f = p.floors.find((q) => x >= q.x1 && x <= q.x2);
        if (!f) continue;
        const at = (vx, dx = 0) => {
          // (tried again a few pixels either side, but never past the platform's end: walking there stops before it)
          const bx = Math.max(lo + 1, Math.min(hi - 1, x + dx)), bf = p.floors.find((q) => bx >= q.x1 && bx <= q.x2) || f;
          const b = this.body(); b.placeAt(bx, fh.constructor.yAt(bf, bx)); b.fh = bf; b.vx = vx; return b;
        };
        const same = (vx, first, held) => (dx, to) => { const l = this.fly(at(vx, dx), first, held); return !!l && this.platformAt(l.f) === to; };
        // straight up, and standing and running jumps either way
        this.add(p.id, x, this.fly(at(0), { jump: true }, {}), 'jump', 0, 0.1, { again: same(0, { jump: true }, {}) });
        for (const dir of [-1, 1]) {
          this.add(p.id, x, this.fly(at(0), { jump: true, dir }, { dir }), 'jump', dir, 0.1, { again: same(0, { jump: true, dir }, { dir }) });
          // (only with room behind for a run-up)
          const back = x - dir * 30;
          if (back >= p.x1 + 2 && back <= p.x2 - 2) {
            const run = this.fly(at(dir * WALK * this.move.speed), { jump: true, dir }, { dir });
            if (run) this.add(p.id, x, run, 'run', dir, 0.15, { again: same(dir * WALK * this.move.speed, { jump: true, dir }, { dir }) });
          }
        }
        // a down-jump
        const b = at(0);
        const downAgain = (dx, to) => { const c = at(0, dx); if (!c.downJumpAllowed()) return false; const l = this.fly(c, { down: true, jump: true }, {}); return !!l && this.platformAt(l.f) === to; };
        if (b.downJumpAllowed()) this.add(p.id, x, this.fly(b, { down: true, jump: true }, {}), 'down', 0, 0.2, { again: downAgain });
      }
      // walking off either end (where it ends in a drop, not a wall)
      for (const dir of [-1, 1]) {
        const endX = dir < 0 ? p.x1 + 2 : p.x2 - 2;
        const f = p.floors.find((q) => endX >= q.x1 && endX <= q.x2);
        if (!f || endX < fh.wallL || endX > fh.wallR) continue;
        const b = this.body(); b.placeAt(endX, fh.constructor.yAt(f, endX)); b.fh = f; b.vx = dir * WALK * this.move.speed;
        // walk until off, then keep holding the way
        let left = 0.5;
        while (left > 0 && b.fh) { b.step(STEP, { dir }); left -= STEP; }
        if (!b.fh && !b.ladder) this.add(p.id, endX, this.fly(b, {}, { dir }), 'walkoff', dir, 0.2);
      }
    }
    // ladders and ropes, both ways
    for (const l of map.ladders) {
      // from below: the floor its bottom is at most 20px above (up grabs it), or one further down that a jump
      // holding up reaches (it is caught on the way down)
      const below = fh.below(l.x, l.y2 - 19, 200);
      if (below) {
        const from = this.platformAt(below);
        const b = this.body(); b.placeAt(l.x, fh.constructor.yAt(below, l.x)); b.fh = below;
        const reach = b.y - l.y2 <= 20;
        let t = 0, inp = reach ? { up: true } : { up: true, jump: true };
        for (; t < 2 && !b.ladder; t += STEP) { b.step(STEP, inp); inp = { up: true }; if (b.fh && t > 0.05) break; }
        if (b.ladder) {
          while (b.ladder && t < 20) { b.step(STEP, { up: true }); t += STEP; }
          if (!b.ladder && !b.respawned) {
            const land = b.fh ? { f: b.fh, x: b.x, y: b.y, t } : this.fly(b, {}, {});
            this.add(from, l.x, land, reach ? 'ladderUp' : 'jumpLadder', 0, t + (land?.t || 0), { ladder: l.id });
          }
        }
      }
      // from above: the floor its top is at most 10px below
      const above = fh.below(l.x, l.y1 - 10, 10);
      if (above) {
        const from = this.platformAt(above);
        const b = this.body(); b.placeAt(l.x, fh.constructor.yAt(above, l.x)); b.fh = above;
        let t = 0;
        b.step(STEP, { down: true });
        if (b.ladder) {
          while (b.ladder && t < 20) { b.step(STEP, { down: true }); t += STEP; }
          if (!b.ladder) {
            const land = b.fh ? { f: b.fh, x: b.x, y: b.y, t } : this.fly(b, {}, {});
            this.add(from, l.x, land, 'ladderDown', 0, t + (land?.t || 0), { ladder: l.id });
          }
        }
      }
    }
    // off a rope or ladder part way up: on it from below (up, or a jump holding up) or from above (down), climbed to a
    // height, then a jump to the left or right, as players get onto the platforms beside a long rope
    for (const l of map.ladders) {
      const entries = [];
      const below = fh.below(l.x, l.y2 - 19, 200);
      if (below) entries.push({ f: below, how: fh.constructor.yAt(below, l.x) - l.y2 <= 20 ? 'up' : 'jump' });
      const above = fh.below(l.x, l.y1 - 10, 10);
      if (above) entries.push({ f: above, how: 'down' });
      // from beside it: a jump toward it holding up from the end of a platform next to it (a rope hanging past a
      // platform's edge, with nothing under it to climb on from), caught on the way
      for (const p of this.platforms) {
        for (const end of [p.x1 + 4, p.x2 - 4]) {
          const dir = Math.sign(l.x - end);
          if (Math.abs(l.x - end) < 6 || Math.abs(l.x - end) > 130) continue;
          // the takeoff: from the end inward, the first point a standing jump (and the first a running one) catches it
          // from; too close to the end and the jump carries past it before rising to it
          let stand = null, run = null;
          for (let x = end; Math.abs(x - end) <= 60 && (!stand || !run) && x >= p.x1 + 2 && x <= p.x2 - 2; x -= dir * 6) {
            const f = p.floors.find((q) => x >= q.x1 && x <= q.x2);
            if (!f) continue;
            const y = fh.constructor.yAt(f, x);
            if (y < l.y1 - 10 || y > l.y2 + 90) continue;
            for (const running of stand ? [true] : run ? [false] : [false, true]) {
              if (running && !(x - dir * 30 >= p.x1 + 2 && x - dir * 30 <= p.x2 - 2)) continue;
              const g = this.body(); g.placeAt(x, y); g.fh = f; if (running) g.vx = dir * WALK * this.move.speed;
              let t = 0, inp = { up: true, jump: true, dir };
              for (; t < 1.5 && !g.ladder; t += STEP) { g.step(STEP, inp); inp = { up: true, dir }; if (g.fh && t > 0.05) break; }
              if (g.ladder !== l) continue;
              if (running) run = { f, how: 'side', fx: x, sdir: dir, run: true }; else stand = { f, how: 'side', fx: x, sdir: dir };
            }
          }
          if (stand) entries.push(stand);
          if (run && (!stand || Math.abs(run.fx - end) < Math.abs(stand.fx - end))) entries.push(run);
        }
      }
      for (const en of entries) {
        // can it get on at all?
        const side = en.how === 'side', x0 = side ? en.fx : l.x;
        const g = this.body(); g.placeAt(x0, fh.constructor.yAt(en.f, x0)); g.fh = en.f;
        if (en.run) g.vx = en.sdir * WALK * this.move.speed;
        let t = 0, inp = en.how === 'down' ? { down: true } : en.how === 'up' ? { up: true } : side ? { up: true, jump: true, dir: en.sdir } : { up: true, jump: true };
        for (; t < 2 && !g.ladder; t += STEP) { g.step(STEP, inp); inp = en.how === 'down' ? { down: true } : side ? { up: true, dir: en.sdir } : { up: true }; if (g.fh && t > 0.05 && en.how !== 'up') break; }
        if (g.ladder !== l) continue;
        const from = this.platformAt(en.f), entryY = g.y, extra = { ladder: l.id, entry: en.how, ...(side ? { sdir: en.sdir } : {}), ...(en.run ? { run: true, dir: en.sdir } : {}) };
        for (let h = l.y1 + 12; h <= l.y2 - 8; h += 36) {
          for (const dir of [-1, 1]) {
            const b = this.body(); b.ladder = l; b.fh = null; b.x = l.x; b.y = h; b.zMass = 0; b.facingRight = dir > 0;
            const land = this.fly(b, { jump: true, dir }, { dir });
            if (land) this.add(from, x0, land, 'ropeJump', en.run ? en.sdir : dir, Math.abs(h - entryY) / PHYS.climb + land.t + 0.5, { ...extra, h, off: dir });
            // (or held up on the way, onto the next rope over, and off that one)
            const c = this.catchRope(l, h, dir);
            if (c) for (const o of this.offRope(c.l, c.y)) this.add(from, x0, o.land, 'ropeJump', en.run ? en.sdir : dir, Math.abs(h - entryY) / PHYS.climb + c.t + o.cost + 1, { ...extra, h, off: dir, catch: c.l.id, ...o.how });
          }
        }
        // caught from beside, it can also be climbed out at its top (the ones from below have their own way up): off its
        // top the climber is a few px over the floor there, and comes down onto it
        if (side) {
          const b = this.body(); b.ladder = l; b.fh = null; b.x = l.x; b.y = entryY; b.zMass = 0;
          let u = 0; while (b.ladder && u < 30) { b.step(STEP, { up: true }); u += STEP; }
          const land = !b.ladder && !b.respawned ? (b.fh ? { f: b.fh, x: b.x, y: b.y, t: 0 } : this.fly(b, {}, {})) : null;
          if (land) this.add(from, x0, { ...land, t: u + (land.t || 0) }, 'ropeJump', 0, u + (land.t || 0) + 0.5, { ...extra, h: l.y1 - 40 });
        }
      }
    }
    // in water: swum from each platform to the others near it (strokes up, across, settling onto it), where the swim
    // ends being where it leads
    if (map.watery) {
      for (const a of this.platforms) {
        for (const c of this.platforms) {
          if (c === a) continue;
          const cy = Math.min(...c.floors.map((q) => Math.min(q.y1, q.y2))), ay = Math.min(...a.floors.map((q) => Math.min(q.y1, q.y2)));
          const gap = c.x1 > a.x2 ? c.x1 - a.x2 : a.x1 > c.x2 ? a.x1 - c.x2 : 0;
          if (gap > 500 || cy < ay - 900 || cy > ay + 400) continue;
          // (from the point of this platform nearest that one, to the point of that one nearest it, a little in)
          const fx = Math.max(Math.max(a.x1, fh.wallL) + 6, Math.min(Math.min(a.x2, fh.wallR) - 6, (c.x1 + c.x2) / 2));
          const tx = Math.max(c.x1 + 12, Math.min(c.x2 - 12, fx));
          const ff = a.floors.find((q) => fx >= q.x1 && fx <= q.x2), tf = c.floors.find((q) => tx >= q.x1 && tx <= q.x2);
          if (!ff || !tf || !map.swimming(fx, fh.constructor.yAt(ff, fx) - 5)) continue;
          const ty = fh.constructor.yAt(tf, tx);
          const land = this.swim(a, ff, fx, tx, ty);
          if (land) this.add(a.id, fx, land, 'swim', Math.sign(tx - fx), land.t + 0.3, { sx: Math.round(tx), sy: Math.round(ty) });
        }
      }
    }
    // a map's portals into itself: stand in one, press up, and you are at the one it names
    for (const p of map.portals) {
      if (p.tm !== map.id || !p.tn || p.pt === 0 || p.pt === 6) continue;
      const to = map.portalByName(p.tn);
      const a = fh.below(p.x, p.y - 5, 120), b = to && fh.below(to.x, to.y - 15, 400);
      if (!a || !b) continue;
      this.add(this.platformAt(a), p.x, { f: b, x: to.x, y: fh.constructor.yAt(b, to.x) }, 'portal', 0, 1, { portal: p.pn });
    }
    // keep the edges few: between two platforms, the quickest per 90px of takeoff
    const best = new Map();
    for (const e of this.edges) {
      const k = `${e.from}>${e.to}:${Math.floor(e.fx / 90)}:${e.ladder !== undefined ? e.ladder : ''}:${e.portal || ''}:${e.kind === 'ropeJump' ? e.kind : ''}`;
      const o = best.get(k);
      if (!o || e.cost < o.cost) best.set(k, e);
    }
    this.edges = [...best.values()];
    this.edges.forEach((e, i) => { e.idx = i; });
  }

  /**
   * The quickest way from where a body stands (platform `from`, x) to (platform `to`, x): a list of edges to take, in
   * order, each reached by walking along the platform; [] when already on it; null when there is no way.
   */
  route(from, fx, to, tx) {
    if (from === undefined || to === undefined) return null;
    if (from === to) return [];
    // Dijkstra over (edge landing points); walking costs distance over speed
    const dist = new Map(), prev = new Map();
    const startKey = `s`;
    // (a binary heap, nearest first and of equals the first pushed: as sorting the whole list each time did)
    const heap = new MinHeap();
    heap.push([0, startKey, from, fx, null]);
    dist.set(startKey, 0);
    let goal = null;
    while (heap.length) {
      const [d, key, p, x] = heap.pop();
      if (d > (dist.get(key) ?? Infinity)) continue;
      if (p === to) { goal = key; break; }
      for (const e of this.out[p]) {
        // (a minute on, a failure is forgotten: one bad try, by any of the bots sharing this graph, doesn't shut a
        // way for good)
        if (e.fails && Date.now() - e.failAt > 60000) e.fails = 0;
        if ((e.fails || 0) >= 3) continue;   // tried and failed too often: left out
        const nd = d + Math.abs(e.fx - x) / (WALK * this.move.speed) + e.cost + (e.fails || 0) * 5;
        const nk = `e${e.idx}`;
        if (nd < (dist.get(nk) ?? Infinity)) { dist.set(nk, nd); prev.set(nk, [key, e]); heap.push([nd, nk, e.to, e.tx]); }
      }
      if (heap.length > 20000) break;
    }
    if (!goal) return null;
    const path = [];
    for (let k = goal; prev.has(k); k = prev.get(k)[0]) path.unshift(prev.get(k)[1]);
    return path;
  }

  /** A way taken that didn't land where it should: it costs more from now on, and after three it is left out. */
  failed(e) { e.fails = (e.fails || 0) + 1; e.failAt = Date.now(); }
  /** One that worked takes a failure back. */
  worked(e) { if (e.fails) e.fails--; }

  /** Every platform you can get to from this one. */
  reachable(from) {
    // (the graph never changes once built, so each answer is kept)
    this.reachCache ??= new Map();
    let seen = this.reachCache.get(from);
    if (seen) return seen;
    seen = new Set([from]);
    const todo = [from];
    while (todo.length) { const p = todo.pop(); for (const e of this.out[p] || []) if (!seen.has(e.to)) { seen.add(e.to); todo.push(e.to); } }
    this.reachCache.set(from, seen);
    return seen;
  }
}

/**
 * The ways round a map are found by trying every move with the physics: up to a few seconds for a big map, and all
 * the bots stand still meanwhile (it runs where they all do). So they are kept on disk, in a folder of their own for
 * this code and the physics' (a change to either finds them again), each under the map's own ground (GameMap.navSig:
 * its floors, ropes, portals, water and edges), so a map that is edited gets its ways found again and one that isn't
 * keeps them; and the maps around the towns are found ahead in the background (warmNav).
 */
const CODE = (() => {
  const h = crypto.createHash('sha1');
  for (const f of ['nav.mjs', 'body.mjs', 'physics.mjs', 'swim.mjs', 'maps.mjs']) { try { h.update(fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)))); } catch { /* none */ } }
  return h.digest('hex').slice(0, 10);
})();
export const navDir = () => path.join(config.data, 'cache', `nav-${CODE}`);
const navFile = (map, speed, jump) => path.join(navDir(), `${map.id}_${speed}_${jump}_${map.navSig}.json`);
/** Whether a map's plain ways (100% speed and jump) are on the disk for this ground of it. */
export const navKept = (id, navSig) => fs.existsSync(navFile({ id, navSig }, 1, 1));
/** Speed and jump in tenths, down (a body a little faster than the one the ways were found for takes them as well). */
const tenth = (v) => Math.max(0.5, Math.floor((v ?? 1) * 10 + 1e-6) / 10);
const keyOf = (id, navSig, speed, jump) => `${id}:${navSig}:${speed}:${jump}`;

const graphs = new Map();
/**
 * The ways round a map for a body of this speed and jump (`who`: a Body, or { speed, jump }; 100% each when left out):
 * kept once found, from the disk when they were found before, else found now (and kept there too).
 */
export function navFor(map, who = null) {
  const speed = tenth(who?.speed), jump = tenth(who?.jump);
  const key = keyOf(map.id, map.navSig, speed, jump);
  let g = graphs.get(key);
  if (g) return g;
  // (being found in its own thread: the plain ways meanwhile, as below)
  if (building.has(key)) { const plain = plainFor(map); if (plain) return plain; }
  const file = navFile(map, speed, jump);
  const t1 = Date.now();
  try { g = new NavGraph(map, { speed, jump }, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { g = null; }
  if (g && Date.now() - t1 > 60 && !process.env.VB_NAV_WORKER) console.warn(`[nav] ${map.id} (${speed}/${jump}) read from the disk in ${Date.now() - t1} ms`);
  // (none yet for this speed and jump: found in a thread of its own, the map's plain ways - 100% speed and jump - used
  // meanwhile, as any jump those make a quicker or higher jumper makes too; found here only where there are none)
  if (!g && !process.env.VB_NAV_WORKER && (speed !== 1 || jump !== 1)) {
    const plain = plainFor(map);
    // (the finder has the map as its file is now, and this is the map as it was, still walked by those who came onto
    // it before: its plain ways go on serving)
    if (plain && passed.has(key)) { graphs.set(key, plain); return plain; }
    if (plain) { buildLater(map, speed, jump); return plain; }
  }
  if (!g) {
    const t0 = Date.now();
    g = new NavGraph(map, { speed, jump });
    const ms = Date.now() - t0;
    if (ms > 60 && !process.env.VB_NAV_WORKER) console.warn(`[nav] ${map.id} (${speed}/${jump}) found in ${ms} ms`);
    keep(file, g.edges);
  }
  graphs.set(key, g);
  return g;
}
/** The map's plain ways (100% speed and jump), when they are in memory or on the disk already; else null. */
function plainFor(map) {
  const g = graphs.get(keyOf(map.id, map.navSig, 1, 1));
  if (g) return g;
  return fs.existsSync(navFile(map, 1, 1)) ? navFor(map, null) : null;
}
/** Ways being found in this thread's own finder, and ones it couldn't find (the map's file had changed again). */
const building = new Set(), passed = new Set();
let finder = null;
function buildLater(map, speed, jump) {
  const key = keyOf(map.id, map.navSig, speed, jump);
  if (building.has(key)) return;
  if (!finder) {
    finder = new Worker(new URL('./navbuild.mjs', import.meta.url), { env: { ...process.env, VB_NAV_WORKER: '1' } });
    finder.on('message', (m) => { const k = keyOf(m.id, m.sig, m.speed, m.jump); building.delete(k); if (!m.ok) passed.add(k); });
    finder.on('error', (e) => { console.warn(`[nav] the finder stopped: ${e.message}`); building.clear(); finder = null; });
    finder.unref();
  }
  building.add(key);
  finder.postMessage({ id: map.id, sig: map.navSig, speed, jump });
}
function keep(file, edges) {
  try {
    writeWhole(file, JSON.stringify(edges.map(({ fails, failAt, idx, ...e }) => e)));
  } catch { /* kept in memory only */ }
}

/**
 * The ways round these maps (100% speed and jump), and round every map that had its ways kept before, brought up to
 * date in a thread of their own (navwarm.mjs): found for those with none on the disk for their ground as it is now (a
 * map edited since, a new one), and the files of grounds that are no more taken out. The folders older code left are
 * cleared. Done once at start; `found(n)` is called with how many maps it has to find the ways round, when any. The
 * thread it runs in is given back (it ends when it is done).
 */
export function warmNav(ids, found = null) {
  try {
    for (const d of fs.readdirSync(path.join(config.data, 'cache'))) if (/^nav-[0-9a-f]+$/.test(d) && d !== `nav-${CODE}`) fs.rmSync(path.join(config.data, 'cache', d), { recursive: true, force: true });
  } catch { /* no cache folder yet */ }
  const w = new Worker(new URL('./navwarm.mjs', import.meta.url), { workerData: { ids }, env: { ...process.env, VB_NAV_WORKER: '1' } });
  w.on('message', (m) => { if (m.todo && found) found(m.todo); });
  w.on('error', (e) => console.warn(`[nav] the background finding stopped: ${e.message}`));
  w.unref();
  return w;
}
