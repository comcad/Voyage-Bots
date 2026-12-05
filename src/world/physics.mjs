/**
 * Foothold physics as the game has it: map footholds are line segments chained by prev/next. Floors run left to right
 * (x1 < x2), walls are vertical, segments with x1 > x2 are undersides and are never landed on. A foothold has a front
 * and a back: things in the air are stopped coming at it from the front and pass through it from the back (which is
 * how you jump up through a floor). The numbers are Map.wz/Physics.img's over a character's mass of 100.
 */
export const PHYS = {
  walk: 125, jump: 555, gravity: 2000, maxFall: 670, climb: 100,
  walkAccel: 1400, walkBrake: 800, airAccel: 200, airLimit: (125 / 140000) * 10000, airDrag: 1,
  minFriction: 0.05, maxFriction: 2,
  // in water: a swimmer's push (over the mass), top speed, the water's drag, a stroke's lift (times the top speed),
  // and walking's slow-down
  swimForce: 120000, swimMass: 100, swimSpeed: 140, floatDrag: 100000, swimStroke: 5, swimDec: 0.9,
};

/** Speed up toward the force's side of +-limit without passing it. */
export function accelerate(v, accel, limit, dt) {
  if (accel > 0 && v < limit) return Math.min(limit, v + accel * dt);
  if (accel < 0 && v > -limit) return Math.max(-limit, v + accel * dt);
  return v;
}
/** Brake toward a target without passing it. */
export function approach(v, target, amount) { return v > target ? Math.max(target, v - amount) : Math.min(target, v + amount); }

/**
 * Walking on a floor for one step: the speed along x after dt seconds holding dir (-1, 0, 1), up to `max`, on foothold
 * f of a map whose drag is fs. A floor's friction is its drag (x0.01) times the map's, kept to 0.05-2 and halved below 1
 * (ice); a foothold's force (a conveyor) carries you its way.
 */
export function groundVelocity(v, dir, f, fs, max, swim, dt) {
  const force = f?.force ? Number(f.force) / 100 : 0;
  const brake = groundBrake(f, fs) * dt;
  let accel = dir * PHYS.walkAccel * fs * (swim ? PHYS.swimDec : 1);
  if (force) {
    const k = Math.max(1, Math.abs(Math.trunc(force)));
    const by = !dir ? k : dir * force <= 0 ? 0.2 / k : 2 * k;
    accel = dir ? accel * by : force * PHYS.walkAccel * fs;
    max *= by;
  }
  if (v > max) v = Math.max(max, v - brake);
  else if (v < -max) v = Math.min(-max, v + brake);
  if (!dir && !force) return approach(v, 0, brake);
  return accelerate(v, accel, max, dt);
}

/** How hard letting go of the key brakes you on foothold f of a map whose drag is fs (px/s per s). */
export function groundBrake(f, fs) {
  let drag = (f?.drag ? Number(f.drag) / 100 : 1) * fs;
  drag = Math.min(PHYS.maxFriction, Math.max(PHYS.minFriction, drag));
  if (drag < 1) drag *= 0.5;
  return drag * PHYS.walkBrake;
}

const sideOf = (f, x, y) => (f.x2 - f.x1) * (y - f.y1) - (f.y2 - f.y1) * (x - f.x1);
/** A path exactly through the corner where a ends and b begins has met them when it ends up behind them. */
function cornered(a, b, x, y) {
  const turn = (b.y2 - a.y1) * (a.x2 - a.x1) - (a.y2 - a.y1) * (b.x2 - a.x1);
  return turn < 1 ? sideOf(a, x, y) > 0 || sideOf(b, x, y) > 0 : sideOf(a, x, y) > 0 && sideOf(b, x, y) > 0;
}

const COL = 128, NONE = [];

export class Footholds {
  /** layers -> groups -> { id: { x1, y1, x2, y2, prev, next, ... } } */
  constructor(layers) {
    this.byId = new Map();
    for (const [layer, groups] of Object.entries(layers || {})) {
      for (const [g, group] of Object.entries(groups)) {
        for (const [id, f] of Object.entries(group)) {
          this.byId.set(Number(id), { id: Number(id), layer: Number(layer), zMass: Number(g) || 0, ...f });
        }
      }
    }
    this.all = [...this.byId.values()];
    for (const f of this.all) { f.len = Math.hypot(f.x2 - f.x1, f.y2 - f.y1) || 1; f.ux = (f.x2 - f.x1) / f.len; f.uy = (f.y2 - f.y1) / f.len; }
    this.baseZ = this.all.reduce((m, f) => Math.min(m, f.zMass), Infinity);
    this.floors = this.all.filter((f) => f.x1 < f.x2);
    const xs = this.all.flatMap((f) => [f.x1, f.x2]), ys = this.all.flatMap((f) => [f.y1, f.y2]);
    this.left = Math.min(...xs); this.right = Math.max(...xs);
    this.top = Math.min(...ys); this.bottom = Math.max(...ys);
    this.ceiling = Number.isFinite(this.top) ? this.top - 300 : -Infinity;
    // the side walls: the outermost foothold ends, 30px in
    this.wallL = this.left + 30; this.wallR = this.right - 30;
    this.fs = 1;
    // the footholds by columns of the map, each column's in their order here, so that a search through the few a step
    // can meet goes through them as one through them all would (every body does it every step)
    this.cols = new Map();
    this.all.forEach((f, i) => {
      f.i = i;
      for (let c = Math.floor(Math.min(f.x1, f.x2) / COL), last = Math.floor(Math.max(f.x1, f.x2) / COL); c <= last; c++) {
        let a = this.cols.get(c);
        if (!a) this.cols.set(c, (a = []));
        a.push(f);
      }
    });
  }

  /** The footholds whose span across reaches into lx..hx (and maybe a few more), in their order. */
  near(lx, hx) {
    const c0 = Math.floor(lx / COL), c1 = Math.floor(hx / COL);
    if (c0 === c1) return this.cols.get(c0) || NONE;
    const seen = new Set(), out = [];
    for (let c = c0; c <= c1; c++) for (const f of this.cols.get(c) || NONE) if (!seen.has(f)) { seen.add(f); out.push(f); }
    return out.sort((a, b) => a.i - b.i);
  }

  get(id) { return this.byId.get(id); }
  static yAt(f, x) { return f.x1 === f.x2 ? f.y1 : f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / (f.x2 - f.x1); }
  swimming() { return false; }

  /** The floor at or below x,y within maxDrop px (not `ignore`). */
  below(x, y, maxDrop = Infinity, ignore = null) {
    let best = null, bestY = Infinity;
    for (const f of this.near(x, x)) {
      if (f.x1 >= f.x2 || f === ignore || x < f.x1 || x > f.x2) continue;
      const fy = Footholds.yAt(f, x);
      if (fy >= y - 1 && fy < bestY && fy - y <= maxDrop) { best = f; bestY = fy; }
    }
    return best;
  }

  /**
   * Moves something standing on ent.fh along the chain by dx: 'ok', 'wall' (blocked) or 'edge' (walked off). A
   * vertical neighbour rising above the floor's end is a wall; one dropping away, or an underside, is a ledge.
   */
  walk(ent, dx) {
    let f = ent.fh;
    let x = ent.x + dx;
    ent.zMass = f.zMass;
    for (let guard = 0; guard < 32; guard++) {
      if (x > f.x2) {
        const n = this.get(f.next);
        if (!n) { ent.x = x; ent.fh = null; return 'edge'; }
        if (n.x1 === n.x2) {
          if (n.y2 < n.y1) { ent.x = f.x2; ent.y = f.y2; return 'wall'; }
          ent.x = x; ent.fh = null; return 'edge';
        }
        if (n.x1 > n.x2) { ent.x = x; ent.fh = null; return 'edge'; }
        f = n;
      } else if (x < f.x1) {
        const p = this.get(f.prev);
        if (!p) { ent.x = x; ent.fh = null; return 'edge'; }
        if (p.x1 === p.x2) {
          if (p.y1 < p.y2) { ent.x = f.x1; ent.y = f.y1; return 'wall'; }
          ent.x = x; ent.fh = null; return 'edge';
        }
        if (p.x1 > p.x2) { ent.x = x; ent.fh = null; return 'edge'; }
        f = p;
      } else break;
    }
    ent.fh = f; ent.x = x; ent.y = Footholds.yAt(f, x); ent.zMass = f.zMass;
    return 'ok';
  }

  /**
   * What a step through the air from (ax, ay) to (bx, by) meets first: { f, x, y }, or null. Floors stop everything; a
   * wall or underside only what last stood on its own group's floor (and the map's first group stops all). Of two met
   * at a corner it rests against the one it moves along.
   */
  meets(ax, ay, bx, by, vx, vy, zMass, ignore = null) {
    const x0 = Math.floor(ax), y0 = Math.floor(ay), x1 = Math.floor(bx), y1 = Math.floor(by), dx = x1 - x0, dy = y1 - y0;
    if (!dx && !dy) return null;
    const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
    let num = 2, den = 1, first = null, second = null, hitX = 0, hitY = 0;
    for (const f of this.near(lx, hx)) {
      if ((f.x1 < lx && f.x2 < lx) || (f.x1 > hx && f.x2 > hx) || (f.y1 < ly && f.y2 < ly) || (f.y1 > hy && f.y2 > hy)) continue;
      const fdx = f.x2 - f.x1, fdy = f.y2 - f.y1;
      if (fdx <= 0 && f.zMass !== this.baseZ && f.zMass !== zMass) continue;
      let s0 = fdx * (y0 - f.y1) - fdy * (x0 - f.x1);
      const s1 = fdx * (y1 - f.y1) - fdy * (x1 - f.x1);
      if (s0 > 0 && fdx * (ay - f.y1) - fdy * (ax - f.x1) <= 0) s0 = 0;
      if (s0 > 0 || s1 < 0 || (s0 === 0 && s1 === 0)) continue;
      const c0 = (f.y1 - y0) * dx - (f.x1 - x0) * dy, c1 = (f.y2 - y0) * dx - (f.x2 - x0) * dy;
      if ((c0 < 0 && c1 < 0) || (c0 > 0 && c1 > 0)) continue;
      let a = f, b = f;
      if (c0 === 0) { const p = this.get(f.prev); if (!p || !cornered(p, f, x1, y1)) continue; b = p; }
      else if (c1 === 0) { const n = this.get(f.next); if (!n || !cornered(f, n, x1, y1)) continue; a = n; }
      const n = Math.abs(s0), d = Math.abs(fdy * dx - fdx * dy);
      if (d * num > n * den) {
        num = n; den = d; first = a; second = b;
        hitX = Math.trunc(((f.x2 * f.y1 - f.y2 * f.x1) * dx + (y1 * x0 - x1 * y0) * fdx) / (fdx * dy - fdy * dx));
        hitY = dx === 0 ? ((hitX - f.x1) * fdy) / fdx + f.y1 : ((hitX - x0) * dy) / dx + y0;
      } else if (first && d * num === n * den) {
        if ((first.x2 - first.x1) * (a.y1 - first.y1) - (a.x1 - first.x1) * (first.y2 - first.y1) < 0) first = a;
        if ((second.x2 - second.x1) * (b.y2 - second.y1) - (b.x2 - second.x1) * (second.y2 - second.y1) < 0) second = b;
      }
    }
    if (!first) return null;
    let f = first;
    if (first !== second) {
      const va = first.ux * vx + first.uy * vy, vb = second.ux * vx + second.uy * vy;
      if (!(va > 0.001 && vb > 0.001)) f = (va >= -0.001 || vb >= -0.001) && first.x1 < first.x2 ? first : second;
    }
    if (f === ignore) return null;
    const at = Math.min(f.len, Math.max(0, Math.abs(f.ux) <= 0.5 ? (hitY - f.y1) / f.uy : (hitX - f.x1) / f.ux));
    return { f, x: f.x1 + f.ux * at, y: f.y1 + f.uy * at };
  }

  /**
   * A step through the air (gravity, then what it meets): mutates ent.x/y/vx/vy/fh. old: the speeds before this step's
   * push; it moves by the average of before and after, so a jump peaks at v²/2g whatever the step. Landing, returns how
   * far through the step it touched down (0-1).
   */
  fall(ent, dt, ignore = null, swimming = false, old = null) {
    const vx0 = old ? old.vx : ent.vx, vy0 = old ? old.vy : ent.vy;
    if (!swimming) ent.vy = Math.min(ent.vy + PHYS.gravity * dt, PHYS.maxFall);
    let x0 = ent.x, y0 = ent.y, nx = ent.x + ((vx0 + ent.vx) / 2) * dt, ny = ent.y + ((vy0 + ent.vy) / 2) * dt;
    const sx = ent.x, sy = ent.y, way = Math.hypot(nx - sx, ny - sy) || 1;
    if (x0 >= this.wallL && nx < this.wallL) { nx = this.wallL; ent.vx = 0; }
    else if (x0 <= this.wallR && nx > this.wallR) { nx = this.wallR; ent.vx = 0; }
    for (let pass = 0; pass < 3; pass++) {
      const hit = this.meets(x0, y0, nx, ny, (vx0 + ent.vx) / 2, (vy0 + ent.vy) / 2, ent.zMass, ignore);
      if (!hit) break;
      const f = hit.f;
      if (f.x1 < f.x2) { ent.x = hit.x; ent.y = hit.y; ent.vy = 0; ent.fh = f; ent.zMass = f.zMass; return Math.min(1, Math.hypot(hit.x - sx, hit.y - sy) / way); }
      const along = f.ux * ent.vx + f.uy * ent.vy;
      ent.vx = f.ux * along; ent.vy = f.uy * along;
      x0 = hit.x; y0 = hit.y;
      if (f.x1 === f.x2) nx = hit.x; else { ny = hit.y; if (Math.abs(f.uy) > 0.001) nx = hit.x; }
    }
    ent.x = nx; ent.y = ny;
    if (ent.y < this.ceiling) { ent.y = this.ceiling; ent.vy = 0; }
    return undefined;
  }
}
