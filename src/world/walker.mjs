/**
 * Walking a body to a place on its map: the route from the map's NavGraph, taken one way at a time by holding the keys
 * a player would (walk to the takeoff, jump holding the way, climb holding up...). A landing somewhere unexpected, or
 * no progress for a while, plans again from where the body is.
 */
import { PHYS } from './physics.mjs';
import { navFor } from './nav.mjs';

const BRAKE = PHYS.walkBrake;

export class Walker {
  constructor(body) {
    this.body = body;
    this.goal = null;      // { x, y, near, platform }
    this.path = null; this.i = 0; this.phase = null;
    this.state = 'idle';   // idle, walking, arrived, stuck
    this.lastProgress = 0; this.best = Infinity; this.replans = 0;
  }

  get nav() { return navFor(this.body.map); }

  /** Sets off for (x, y): the floor at or under it. `near`: how close counts as there. */
  goTo(x, y, near = 8) {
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

  plan() {
    const b = this.body, from = this.nav.platformAt(b.fh);
    this.path = this.nav.route(from, b.x, this.goal.platform, this.goal.x);
    this.i = 0; this.phase = 'approach';
    if (!this.path) { this.state = 'stuck'; return false; }
    return true;
  }

  /** Keys to walk toward x on the current floor; null once there. */
  walkTo(x, near = 3) {
    // (how far it goes before the next look, at the beat it is stepped by, counts as there already)
    const b = this.body, dx = x - b.x, lead = Math.abs(b.vx) * (this.dt || 1 / 30);
    near = Math.max(near, lead * 0.6);
    const stopAt = Math.max(near, (b.vx * b.vx) / (2 * BRAKE) + lead * 0.5);
    if (Math.abs(dx) <= stopAt && Math.sign(b.vx) === Math.sign(dx)) return Math.abs(dx) <= near + 2 && Math.abs(b.vx) < 20 ? null : {};
    if (Math.abs(dx) <= near) return Math.abs(b.vx) < 20 ? null : {};
    return { dir: Math.sign(dx) };
  }

  /** The keys for this step; dt: how long the steps are (the bot's beat). */
  tick(dt = 1 / 30) {
    this.dt = dt;
    const b = this.body;
    if (this.state !== 'walking' || !this.goal) return {};
    // progress: the distance to the goal shrinking; without any for 4s, plan again (three times, then give up)
    const d = Math.hypot(b.x - this.goal.x, b.y - this.goal.y);
    if (d < this.best - 10) { this.best = d; this.lastProgress = b.now; }
    if (b.now - this.lastProgress > 4000) {
      this.lastProgress = b.now; this.best = d;
      if (++this.replans > 3) { this.state = 'stuck'; return {}; }
      this.path = null;
    }
    // in the air or on a ladder with nothing to do: let it settle
    if (!this.path) {
      // on a rope with the plan to make again: on toward the goal's height (off the top or the bottom), then plan
      if (b.ladder) return this.goal.y < b.y - 20 ? { up: true } : { down: true };
      if (!b.fh) return {};
      if (!this.plan()) return {};
    }
    const e = this.path[this.i];
    if (!e) {
      // on the goal's platform: walk to the spot
      if (!b.fh) return {};
      if (this.nav.platformAt(b.fh) !== this.goal.platform) { this.path = null; return {}; }
      const k = this.walkTo(this.goal.x, this.goal.near);
      if (!k) { this.state = 'arrived'; return {}; }
      return k;
    }
    if (this.phase === 'approach') {
      if (!b.fh) return {};
      if (this.nav.platformAt(b.fh) !== e.from) { this.path = null; return {}; }
      if (e.kind === 'run') {
        // a run-up: from 24px back, then on through the takeoff point at full speed
        const back = e.fx - e.dir * 24;
        if (!this.runUp) {
          const k = this.walkTo(back, 4);
          if (k) return k;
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
    return this.act(e);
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
    switch (e.kind) {
      case 'jump': case 'run':
        if (first) return { jump: true, dir: e.dir };
        if (landed()) return {};
        return { dir: e.dir };
      case 'down':
        if (first) return { down: true, jump: true };
        if (landed()) return {};
        return {};
      case 'walkoff':
        if (b.fh && !first && this.nav.platformAt(b.fh) !== e.from) { landed(); return {}; }
        return { dir: e.dir };
      case 'ladderUp':
        if (!first && !b.ladder && b.fh) { landed(); return {}; }
        if (!first && !b.ladder && !b.fh) return {};
        return { up: true };
      case 'jumpLadder':
        if (first) return { jump: true, up: true };
        if (!b.ladder && b.fh && b.now - (this.actAt || 0) > 100) { landed(); return {}; }
        return { up: true };
      case 'ropeJump': {
        // on the rope (up, a jump holding up, or down from its top), up or down to the height, then off it sideways
        if (first) { this.rope = { stage: 'grab', t: 0 }; return e.entry === 'down' ? { down: true } : e.entry === 'jump' ? { jump: true, up: true } : { up: true }; }
        const r = this.rope;
        r.t += this.dt;
        if (r.stage === 'grab') {
          if (b.ladder) { r.stage = 'climb'; return {}; }
          if (b.fh && r.t > 0.4) { this.nav.failed(e); this.path = null; return {}; }
          return e.entry === 'down' ? { down: true } : { up: true };
        }
        if (r.stage === 'climb') {
          if (!b.ladder) { if (b.fh) landed(); return {}; }
          if (Math.abs(b.y - e.h) > 3) return b.y > e.h ? { up: true } : { down: true };
          r.stage = 'jump';
          return { jump: true, dir: e.dir };
        }
        if (b.ladder) return { jump: true, dir: e.dir };
        if (landed()) return {};
        return { dir: e.dir };
      }
      case 'portal':
        // up in the portal: the bot goes through it (Bot.tick), and is at the other end
        if (first) return { portal: e.portal };
        if (b.fh && b.now - (this.actAt || 0) > 300) { landed(); return {}; }
        return {};
      case 'ladderDown':
        if (!first && !b.ladder && b.fh) { landed(); return {}; }
        if (!first && !b.ladder && !b.fh) return {};
        return { down: true };
      default:
        this.path = null;
        return {};
    }
  }
}
