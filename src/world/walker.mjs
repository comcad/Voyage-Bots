/**
 * Walking a body to a place on its map: the route from the map's NavGraph, taken one way at a time by holding the keys
 * a player would (walk to the takeoff, jump holding the way, climb holding up...). A landing somewhere unexpected, or
 * no progress for a while, plans again from where the body is.
 */
import { PHYS, groundBrake, Footholds } from './physics.mjs';
import { trapsOf } from './traps.mjs';
import { navFor } from './nav.mjs';
import { swimKeys } from './swim.mjs';

export class Walker {
  constructor(body) {
    this.body = body;
    this.goal = null;      // { x, y, near, platform }
    this.path = null; this.i = 0; this.phase = null;
    this.state = 'idle';   // idle, walking, arrived, stuck
    this.lastProgress = 0; this.best = Infinity; this.replans = 0;
  }

  get nav() { return navFor(this.body.map, this.body); }

  /** Sets off for (x, y): the floor at or under it. `near`: how close counts as there. */
  goTo(x, y, near = 8) {
    x = this.clearOfTraps(x, y);
    // the same goal while already on the way: the plan in hand goes on
    if (this.state === 'walking' && this.goal && Math.abs(this.goal.x - x) < 12 && Math.abs(this.goal.y - y) < 12) return true;
    const f = this.body.map.fh.below(x, y - 5, 2000) || this.body.map.fh.below(x, y - 200, 2000);
    if (!f) { this.state = 'stuck'; return false; }
    this.goal = { x: Math.round(x), y: Math.round(y), near, platform: this.nav.platformAt(f) };
    this.path = null; this.replans = 0; this.best = Infinity; this.lastProgress = this.body.now;
    this.state = 'walking';
    return true;
  }

  stop() { this.goal = null; this.path = null; this.state = 'idle'; }

  /**
   * A spot to stand at that no trap reaches: one where the body would touch a trap's box is moved just past its
   * nearer side (the other side if the floor doesn't go on there), as a player stops short of spikes.
   */
  clearOfTraps(x, y) {
    const map = this.body.map, traps = trapsOf(map);
    if (!traps.length) return x;
    const f = map.fh.below(x, y - 60, 120);
    if (!f) return x;
    const fy = Footholds.yAt(f, x), level = (nx) => { const g = map.fh.below(nx, fy - 60, 120); return !!g && Math.abs(Footholds.yAt(g, nx) - fy) <= 30; };
    for (let guard = 0; guard < 4; guard++) {
      const t = traps.find((q) => q.span.top < fy && q.span.bottom > fy - 65 && x > q.span.left - 26 && x < q.span.right + 26);
      if (!t) return x;
      const l = t.span.left - 27, r = t.span.right + 27, first = x - l < r - x ? l : r, other = first === l ? r : l;
      if (level(first)) x = first; else if (level(other)) x = other; else return x;
    }
    return x;
  }

  plan() {
    const b = this.body, from = this.nav.platformAt(b.fh);
    this.path = this.nav.route(from, b.x, this.goal.platform, this.goal.x);
    this.i = 0; this.phase = 'approach';
    if (!this.path) { this.state = 'stuck'; return false; }
    return true;
  }

  /**
   * Keys to walk toward x on the current floor; null once there. It holds the key while, held one step more, braking
   * from there still stops it in time, then lets go once and glides to it, as a player does (no tapping the key on and
   * off, which shows as a twitch, and no sliding past the point and off a small platform). The floor's own braking
   * counts: a slippery map slides you further.
   */
  walkTo(x, near = 3) {
    const b = this.body, dx = x - b.x, dist = Math.abs(dx), s = Math.sign(dx), dt = this.dt || 1 / 30;
    if (dist <= near) return Math.abs(b.vx) < 20 ? null : {};
    const fs = b.map.fh.fs ?? 1, brake = groundBrake(b.fh, fs), top = PHYS.walk * (b.speed || 1);
    const v = b.vx * s;   // (its speed toward the point; below 0, going the other way)
    if (v <= 0) return { dir: s };
    const v1 = Math.min(top, v + PHYS.walkAccel * fs * dt);
    const reach = ((v + v1) / 2) * dt + (v1 * v1) / (2 * brake);
    return reach <= dist + near * 0.5 ? { dir: s } : {};
  }

  /**
   * Whether a hop on the way would do no harm just now: walking on a floor, a good way still to go before the next
   * jump, drop or rope (or the spot it is walking to), the floor going on level ahead for the length of a hop, and
   * nothing overhead to land on instead.
   */
  /**
   * Where a Teleport of `range` px would land it on its way, or null: from a floor, walking up to a turn of its way (or
   * the end) more than the range ahead on the same platform, the floor running on at the same height there, no wall in
   * between. { x, y }.
   */
  canBlink(range) {
    const b = this.body, f = b.fh;
    if (this.state !== 'walking' || !f || b.ladder || !this.goal || !this.path) return false;
    const e = this.path[this.i], stopX = e ? (this.phase === 'approach' ? e.fx : null) : this.goal.x;
    if (stopX === null || stopX === undefined || Math.abs(stopX - b.x) < range + 40) return null;
    const dir = Math.sign(stopX - b.x), x = Math.round(b.x + dir * range), fhs = b.map.fh;
    if (x <= fhs.wallL + 30 || x >= fhs.wallR - 30) return null;
    const under = fhs.below(x, b.y - 8, 40);
    if (!under || Math.abs(Footholds.yAt(under, x) - b.y) > 14 || this.nav.platformAt(under) !== this.nav.platformAt(f)) return null;
    return { x, y: Math.round(Footholds.yAt(under, x)) };
  }
  canHop() {
    const b = this.body, f = b.fh;
    if (this.state !== 'walking' || !f || b.ladder || !this.goal || !this.path || Math.abs(b.vx) < 60) return false;
    const e = this.path[this.i], dir = Math.sign(b.vx);
    if (e ? this.phase !== 'approach' || Math.abs(e.fx - b.x) < 300 || Math.sign(e.fx - b.x) !== dir : Math.abs(this.goal.x - b.x) < 240 || Math.sign(this.goal.x - b.x) !== dir) return false;
    const fhs = b.map.fh;
    if ((fhs.fs ?? 1) < 1) return false;
    for (const d of [0, 60, 120, 180]) {
      const x = b.x + dir * d;
      if (x <= fhs.wallL + 30 || x >= fhs.wallR - 30) return false;
      // (the same floor level under it there, and no ledge above within a jump's reach)
      const under = fhs.below(x, b.y - 8, 40);
      if (!under || Math.abs(Footholds.yAt(under, x) - b.y) > 14) return false;
      const over = fhs.below(x, b.y - 150, 135);
      if (over && Footholds.yAt(over, x) < b.y - 14) return false;
    }
    return true;
  }

  /**
   * The keys for this step; dt: how long the steps are (the bot's beat). A way just finished (landed) or a plan made
   * again goes straight on to the next keys in the same step, so the arrow key isn't let go of for a step in between
   * (a stutter on every landing).
   */
  tick(dt = 1 / 30) {
    let k = this.keys(dt);
    if (k === null) {
      this.again = true;
      try { k = this.keys(dt) || {}; } finally { this.again = false; }
    }
    return this.overTraps(k);
  }

  /**
   * Over a trap on the way, as a player hops spikes: walking along a floor toward one close ahead that a jump from
   * here clears (the body above its box all the way across, and the floor going on where it comes down), a jump at the
   * right moment, the way held through the air. Traps a few steps apart count as one; one too tall or too wide to clear
   * is walked through, as it is when it is noticed too late.
   */
  overTraps(k) {
    const b = this.body;
    if (this.hopping) {
      if (!b.fh && !b.ladder && b.now - this.hopAt < 1500) return { dir: this.hopping };
      this.hopping = 0;
    }
    if (!k.dir || k.jump || k.down || k.up || k.portal || !b.fh || b.ladder || this.state !== 'walking') return k;
    const map = b.map, traps = trapsOf(map);
    if (!traps.length || !b.jumpAllowed() || map.swimming(b.x, b.y)) return k;
    const dir = k.dir, front = b.x + dir * 22;
    // the traps ahead on this floor, nearest first, within the body's height over the floor where each is
    const ahead = [];
    for (const t of traps) {
      const r = t.span, cx = (r.left + r.right) / 2;
      const d = dir > 0 ? r.left - front : front - r.right;
      if (d <= 0 || d > 140) continue;
      const f = map.fh.below(cx, b.y - 60, 120), fy = f ? Footholds.yAt(f, cx) : b.y;
      if (Math.abs(fy - b.y) > 40 || r.top >= fy || r.bottom <= fy - 65) continue;
      ahead.push({ d, w: r.right - r.left, h: fy - r.top });
    }
    if (!ahead.length) return k;
    ahead.sort((p, q) => p.d - q.d);
    // (ones closer than a body's width apart are one stretch to clear)
    let { d, w, h } = ahead[0];
    for (const a of ahead.slice(1)) {
      if (a.d > d + w + 44) break;
      w = Math.max(w, a.d + a.w - d); h = Math.max(h, a.h);
    }
    // only walking along (not in the middle of a way), and not when where it is going, or the start of its next way,
    // comes first
    const e = this.path?.[this.i];
    if (e && this.phase !== 'approach') return k;
    const stopX = e ? e.fx : this.goal?.x;
    if (stopX !== undefined && (stopX - b.x) * dir < d + w + 44) return k;
    // the jump: the speed across it takes off with (a direction adds 0.8 of the walk speed, up to the walk speed),
    // its height over time, and when the body is above the trap (with a few px to spare)
    const J = PHYS.walk * (b.speed || 1), vx = b.vx * dir;
    const v = Math.min(J, vx < J * 0.8 ? vx + J * 0.8 : vx);
    const up = PHYS.jump * (b.jump || 1), g2 = PHYS.gravity, H = h + 3, disc = up * up - 2 * g2 * H;
    if (disc <= 0 || v <= 0) return k;
    const ta = (up - Math.sqrt(disc)) / g2, tb = (up + Math.sqrt(disc)) / g2;
    const lo = v * ta, hi = v * tb - (w + 44 + 4);
    if (lo > hi || d < lo || d > (lo + hi) / 2) return k;
    // where it comes down: the floor must go on there, about level, and before the next way's start
    const span = v * (2 * up / g2), lx = b.x + dir * span;
    const land = map.fh.below(lx, b.y - 60, 120);
    if (!land || Math.abs(Footholds.yAt(land, lx) - b.y) > 30) return k;
    this.hopping = dir; this.hopAt = b.now;
    return { ...k, jump: true };
  }
  /** The step's keys; null when a way has just finished or the plan was dropped (next keys at once: see tick). */
  keys(dt) {
    this.dt = dt;
    const on = () => (this.again ? {} : null);
    const b = this.body;
    if (this.state !== 'walking' || !this.goal) return {};
    // progress: the distance to the goal shrinking; without any for 4s, plan again (three times, then give up)
    const d = Math.hypot(b.x - this.goal.x, b.y - this.goal.y);
    if (d < this.best - 10) { this.best = d; this.lastProgress = b.now; }
    // (walking to a way's takeoff is progress too, though the way can lead off from the goal first, round the map)
    const next = this.path?.[this.i];
    if (this.phase === 'approach' && next) {
      const a = Math.abs(b.x - next.fx);
      if (this.toward !== next) { this.toward = next; this.towardBest = a; } else if (a < this.towardBest - 10) { this.towardBest = a; this.lastProgress = b.now; }
    }
    // (while a way is under way, moving at all is progress: a climb to a rope's jumping height can take it further first)
    if (this.phase === 'act' && this.path) {
      if (!this.mark || Math.hypot(b.x - this.mark.x, b.y - this.mark.y) > 12) { this.mark = { x: b.x, y: b.y }; this.lastProgress = b.now; }
    } else this.mark = null;
    if (b.now - this.lastProgress > 4000) {
      this.lastProgress = b.now; this.best = d;
      // (a takeoff it can't walk up to, past a wall on the same floor, counts against that way: after a few, another)
      const e = this.path?.[this.i];
      if (e) this.nav.failed(e);
      if (++this.replans > 3) { this.state = 'stuck'; return {}; }
      this.path = null;
    }
    // in the air or on a ladder with nothing to do: let it settle
    if (!this.path) {
      // on a rope with the plan to make again: up or down to the goal's height (or an end of it), then a jump off
      // toward the goal, as a player lets go of a long rope; the plan is made where it lands
      if (b.ladder) {
        const l = b.ladder;
        if (Math.abs(b.y - this.goal.y) <= 30 || b.y <= l.y1 + 2 || b.y >= l.y2 - 2) return { jump: true, dir: Math.sign(this.goal.x - b.x) || 1 };
        return this.goal.y < b.y ? { up: true } : { down: true };
      }
      if (!b.fh) return {};
      if (!this.plan()) return {};
    }
    const e = this.path[this.i];
    if (!e) {
      // on the goal's platform: walk to the spot
      if (!b.fh) return {};
      if (this.nav.platformAt(b.fh) !== this.goal.platform) { this.path = null; return on(); }
      const k = this.walkTo(this.goal.x, this.goal.near);
      if (!k) { this.state = 'arrived'; return {}; }
      return k;
    }
    if (this.phase === 'approach') {
      if (!b.fh) return {};
      // (off the platform before getting to the way's start: slid off a small icy ledge, say. That counts against the
      // way, so a route that keeps doing it gives way to another)
      if (this.nav.platformAt(b.fh) !== e.from) { this.nav.failed(e); this.path = null; return on(); }
      // a jump to the side on the move, as a player jumps without stopping: as soon as one from here, at this speed,
      // lands where the way leads (walking its way, or standing)
      if ((e.kind === 'jump' && e.dir) || e.kind === 'run') {
        if (Math.abs(e.fx - b.x) < 70 && (Math.sign(b.vx) === e.dir || Math.abs(b.vx) < 8) && this.nav.jumpLands(b, e)) {
          this.runUp = false; this.phase = 'act'; this.acted = false;
          return this.act(e);
        }
      }
      if (e.kind === 'run' || e.run) {
        // a run-up: back 20-30px (held the other way, no stopping on the spot), then on through the takeoff point at
        // full speed
        if (!this.runUp) {
          const behind = (e.fx - b.x) * e.dir;
          if (behind < 20) return { dir: -e.dir };
          this.runUp = true;
        }
        if ((b.x - e.fx) * e.dir >= -2) { this.runUp = false; this.phase = 'act'; this.acted = false; return this.act(e); }
        return { dir: e.dir };
      }
      const k = this.walkTo(e.fx, e.ladder !== undefined ? 2 : e.portal ? 6 : 4);
      if (k) return k;
      // a jump, a down-jump or a grab starts from standing still, as it was tried
      if (Math.abs(b.vx) > 8) return {};
      this.phase = 'act'; this.acted = false;
    }
    const k = this.act(e);
    return k === null ? on() : k;
  }

  /** Taking one way: the keys while it is under way, then on to the next once landed where it leads. */
  act(e) {
    const b = this.body;
    const first = !this.acted;
    if (first) this.actAt = b.now;
    this.acted = true;
    const landed = () => {
      if (!b.fh || b.ladder) return false;
      if (this.nav.platformAt(b.fh) === e.to) { this.nav.worked(e); this.i++; this.phase = 'approach'; } else { this.nav.failed(e); this.path = null; }
      return true;
    };
    // (landed: null, the next way's keys this same step)
    switch (e.kind) {
      case 'jump': case 'run':
        if (first) return { jump: true, dir: e.dir };
        if (landed()) return null;
        return { dir: e.dir };
      case 'down':
        if (first) return { down: true, jump: true };
        if (landed()) return null;
        return {};
      case 'walkoff':
        if (b.fh && !first && this.nav.platformAt(b.fh) !== e.from) { landed(); return null; }
        return { dir: e.dir };
      case 'ladderUp':
        if (!first && !b.ladder && b.fh) { landed(); return null; }
        if (!first && !b.ladder && !b.fh) return {};
        return { up: true };
      case 'jumpLadder':
        if (first) return { jump: true, up: true };
        if (!b.ladder && b.fh && b.now - (this.actAt || 0) > 100) { landed(); return null; }
        return { up: true };
      case 'ropeJump': {
        // on the rope (up, a jump holding up, or down from its top), up or down to the height, then off it sideways
        if (first) { this.rope = { stage: 'grab', t: 0 }; return e.entry === 'down' ? { down: true } : e.entry === 'jump' ? { jump: true, up: true } : e.entry === 'side' ? { jump: true, up: true, dir: e.sdir } : { up: true }; }
        const r = this.rope;
        r.t += this.dt;
        if (r.stage === 'grab') {
          if (b.ladder) { r.stage = 'climb'; return {}; }
          if (b.fh && r.t > 0.4) { this.nav.failed(e); this.path = null; return {}; }
          return e.entry === 'down' ? { down: true } : e.entry === 'side' ? { up: true, dir: e.sdir } : { up: true };
        }
        if (r.stage === 'climb') {
          if (!b.ladder) { if (b.fh) { landed(); return null; } return {}; }
          if (Math.abs(b.y - e.h) > 3) return b.y > e.h ? { up: true } : { down: true };
          r.stage = 'jump';
          return { jump: true, dir: e.off ?? e.dir };
        }
        const off = e.off ?? e.dir;
        if (r.stage === 'jump') {
          // (one across to the next rope: up held on the way, and on that one up and out at its top, or off it at a
          // height to the side)
          if (b.ladder && b.ladder.id !== e.catch) return { jump: true, dir: off };
          if (b.ladder) { r.stage = 'climb2'; return {}; }
          if (landed()) return null;
          return e.catch !== undefined ? { dir: off, up: true } : { dir: off };
        }
        if (r.stage === 'climb2') {
          if (!b.ladder) { if (b.fh) { landed(); return null; } return {}; }
          if (e.h2 === undefined) return { up: true };
          if (Math.abs(b.y - e.h2) > 3) return b.y > e.h2 ? { up: true } : { down: true };
          r.stage = 'jump2';
          return { jump: true, dir: e.off2 };
        }
        if (b.ladder) return { jump: true, dir: e.off2 };
        if (landed()) return null;
        return { dir: e.off2 };
      }
      case 'swim': {
        // off the floor, strokes up and across, and settled onto the platform it leads to (as nav.mjs tried it)
        if (first) this.swimming = { t: 0, left: false };
        const sw = this.swimming;
        sw.t += this.dt;
        if (!b.fh) sw.left = true;
        else if (sw.left && !b.ladder) { landed(); return null; }
        if (sw.t > 15) { this.nav.failed(e); this.path = null; return {}; }
        return swimKeys(b, e.sx, e.sy);
      }
      case 'portal':
        // up in the portal: the bot goes through it (Bot.tick), and is at the other end
        if (first) return { portal: e.portal };
        if (b.fh && b.now - (this.actAt || 0) > 300) { landed(); return null; }
        return {};
      case 'ladderDown':
        if (!first && !b.ladder && b.fh) { landed(); return null; }
        if (!first && !b.ladder && !b.fh) return {};
        return { down: true };
      default:
        this.path = null;
        return {};
    }
  }
}
