/**
 * A bot's body on a map: walking, jumping, dropping through floors, falling and climbing by the game's own physics and
 * the rules a player's movement follows, driven by held keys rather than a keyboard.
 *
 * Its movement is recorded for the server the way the game records a player's: each step adds to the last element
 * (where you ended up, how fast you were then moving, in px/s) until the foothold, the stance or the way you are
 * moving changes; once half a second of movement has gathered it all goes out. Standing still sends nothing. Watchers
 * draw each element as a curve through those speeds, so the speeds are the physics' own.
 */
import { PHYS, Footholds, accelerate, approach, groundVelocity } from './physics.mjs';
import { stanceByte } from '../net/decode.mjs';

/** How much movement (ms) gathers before it goes to the server, as the client does. */
export const MOVE_FLUSH = 500;
/** How long after an attack (or a hit) you stand ready rather than at ease. */
const ALERT_MS = 5000;

/** A swimmer's speed (1 = 100%): its own, kept within 80% and 140%. */
const swimSpeed = (speed = 1) => Math.max(0.8, Math.min(1.4, speed || 1));

export class Body {
  /** `send(start, moves)` puts a movement packet on the wire. */
  constructor(map, send) {
    this.map = map;
    this.send = send;
    this.x = 0; this.y = 0; this.vx = 0; this.vy = 0;
    this.fh = null; this.ladder = null; this.seat = null;
    this.facingRight = true; this.zMass = 0;
    this.ignoreFh = null; this.ignoreT = 0;
    this.speed = 1; this.jump = 1;   // the speed and jump stats, 1 = 100%
    this.dead = false;
    this.alertUntil = 0;
    this.action = 'stand';
    this.moveBuf = []; this.moveTotal = 0; this.lastSent = null; this.movePos = null;
    this.moveEvent = null; this.wasAirborne = false; this.downOfh = 0;
    this.now = 0;   // the bot's clock, ms
  }

  /** Stands at (x, y): on the floor at most 400px under it, or (fall) in the air there, as the client places you. */
  placeAt(x, y, fall = false) {
    this.x = x; this.y = y; this.vx = 0; this.vy = 0; this.ladder = null; this.seat = null;
    this.fh = fall ? null : this.map.fh.below(x, y, 400);
    if (this.fh) { this.y = Footholds.yAt(this.fh, x); this.zMass = this.fh.zMass; }
    this.moveBuf = []; this.moveTotal = 0; this.lastSent = null; this.movePos = null; this.moveEvent = null;
    this.wasAirborne = fall; this.downOfh = 0;
    this.told = { x: Math.round(this.x), y: Math.round(this.y) };   // (where the server put us)
  }

  /** Arriving at a portal: 10px over it, falling onto the floor below, as the client does. */
  placeAtPortal(p) { this.placeAt(p.x, p.y - 10, true); }

  /**
   * Through a portal of this map to `p`, told to those watching as the client tells them, so they see a jump and not a
   * slide across the map: what was gathered goes out first, then the portal (4) where you stand, a tick there (0), and
   * the jump (3) to 10px over the other portal, which you fall from as after any move. These go out with the next
   * movement; the movement kept going from the new spot.
   */
  teleportTo(p) {
    this.flush();
    const from = this.pos, fhId = this.fh?.id || 0, stance = this.currentStance();
    this.moveBuf.push({ cmd: 4, ...from, fh: fhId, stance, duration: 0 }, { cmd: 0, ...from, vx: 0, vy: 0, fh: fhId, stance, duration: 30 });
    this.x = p.x; this.y = p.y - 10; this.vx = 0; this.vy = 0; this.fh = null; this.ladder = null; this.seat = null;
    this.moveBuf.push({ cmd: 3, x: Math.round(this.x), y: Math.round(this.y), fh: 0, stance, duration: 0 });
    this.moveTotal += 30; this.movePos = { x: this.x, y: this.y }; this.moveEvent = null;
    this.wasAirborne = true; this.downOfh = 0; this.ignoreFh = null; this.ignoreT = 0;
  }

  get onGround() { return !!this.fh && !this.ladder; }
  get swimming() { return this.map.swimming(this.x, this.y); }
  jumpAllowed() { return !(this.map.fieldLimit & 0x1); }
  /**
   * A down-jump from the floor you stand on, by the game's rule: not on a map that forbids it, nor in a spring portal,
   * nor from a floor marked forbidFallDown; and only with somewhere to land: the lowest floor at most 300px down, else
   * the nearest one 300-600px down, and not one at your own height (within 5px).
   */
  downJumpAllowed() {
    const own = this.fh, map = this.map;
    if (!own || (map.fieldLimit & 0x20000) || Number(own.forbidFallDown)) return false;
    const x = Math.trunc(this.x), y = Math.trunc(this.y);
    const at = (f) => f.y1 + Math.trunc(((f.y2 - f.y1) * (x - f.x1)) / (f.x2 - f.x1));
    let to = null, ty = -Infinity;
    for (const f of map.fh.floors) { if (x < f.x1 || x > f.x2) continue; const fy = at(f); if (fy <= y + 300 && fy > ty) { to = f; ty = fy; } }
    if (!to || to === own) {
      to = null; ty = y + 600;
      for (const f of map.fh.floors) { if (x < f.x1 || x > f.x2) continue; const fy = at(f); if (fy >= y + 300 && fy < ty) { to = f; ty = fy; } }
    }
    return !!to && !(ty > y - 5 && ty < y + 5);
  }

  /**
   * One step of dt seconds with these keys held: { dir: -1|0|1, up, down, jump (pressed this step), jumpHeld }.
   * Returns the action shown (stand, walk, prone, jump, ladder, rope, sit).
   */
  step(dt, inp = {}) {
    this.now += dt * 1000;
    const fh = this.map.fh, dir = inp.dir || 0;
    const JUMP = PHYS.jump * this.jump;
    const swim = this.swimming, WALK = PHYS.walk * this.speed * (swim ? PHYS.swimDec : 1);
    let action;
    if (this.ignoreT > 0 && (this.ignoreT -= dt) <= 0) this.ignoreFh = null;
    if (this.fh) this.zMass = this.fh.zMass;

    if (this.dead) { this.action = 'dead'; this.record(dt); return this.action; }

    if (this.ladder) {
      const l = this.ladder;
      const v = (inp.down ? 1 : 0) - (inp.up ? 1 : 0);
      this.vx = 0; this.vy = v * PHYS.climb;
      this.y += this.vy * dt;
      action = l.l ? 'ladder' : 'rope';
      const leaving = () => ({ fh: -(l.id || 0), stance: this.currentStance() });
      if (inp.jump && dir && this.jumpAllowed()) {
        const leave = leaving();
        this.ladder = null; this.vy = -JUMP * (swim ? 0.3 : 0.5); this.vx = dir * PHYS.walk * this.speed * 1.3; this.facingRight = dir > 0;
        this.moveEvent = { kind: 'jump', vx: this.vx, vy: this.vy, leave };
      } else if (v < 0 && this.y < l.y1) {
        if (l.uf) { this.moveEvent = { kind: 'leave', leave: leaving() }; this.ladder = null; this.vy = 0; this.y = l.y1 - 5; } else { this.y = l.y1; this.vy = 0; }
      } else if (v > 0 && this.y > l.y2) {
        this.moveEvent = { kind: 'leave', leave: leaving() };
        this.ladder = null; this.vx = 0; this.vy = 0; this.y = l.y2 + 1;
      }
      if (this.ladder) { this.action = action; this.record(dt); return action; }
    }

    if (this.seat) { this.action = 'sit'; this.record(dt); return 'sit'; }

    // on the floor, up grabs a ladder / rope whose bottom is at most 20px above your feet, down one whose top is at
    // most 10px below them
    if (this.fh) {
      const x = Math.round(this.x), y = Math.round(this.y);
      if (inp.up) {
        const l = this.map.ladderIn(x, y - 20, x, y);
        if (l) { this.grab(l); this.y = Math.min(y, l.y2); this.action = l.l ? 'ladder' : 'rope'; this.record(dt); return this.action; }
      } else if (inp.down) {
        const l = this.map.ladderIn(x, y, x, y + 10);
        if (l && l.y1 >= y && l.y1 <= y + 10) { this.grab(l); this.y = l.y1; this.action = l.l ? 'ladder' : 'rope'; this.record(dt); return this.action; }
      }
    }

    if (this.fh) {
      if (dir) this.facingRight = dir > 0;
      if ((inp.jump || (inp.jumpHeld && !inp.down)) && (inp.down || this.jumpAllowed())) {
        if (inp.down) {
          if (this.downJumpAllowed()) {
            this.moveEvent = { kind: 'down', ofh: this.fh.id, x: this.x, y: this.y };
            this.ignoreFh = this.fh; this.ignoreT = 0.45; this.fh = null; this.y = Math.floor(this.y - 1); this.vy = -JUMP * 0.35355339; this.vx = 0;
          } else if (!dir) action = 'prone';
        } else {
          // the game's jump: a direction adds 0.8 of the walk speed to what you already had, up to the walk speed
          const J = PHYS.walk * this.speed;
          if (dir * this.vx < J * 0.8) this.vx += dir * J * 0.8;
          if (dir * this.vx > J) this.vx = dir * J;
          this.fh = null; this.y = Math.floor(this.y - 1); this.vy = -JUMP * (swim ? 0.7 : 1);
          if (swim) this.strokeAt = this.now;
          this.moveEvent = { kind: 'jump', vx: this.vx, vy: this.vy };
        }
      } else {
        const v0 = this.vx;
        this.vx = groundVelocity(v0, dir, this.fh, fh.fs, WALK, swim, dt);
        const dx = ((v0 + this.vx) / 2) * dt;
        if (dx) { const r = fh.walk(this, dx); if (r === 'edge') this.vy = 0; else if (r === 'wall') this.vx = 0; }
        if (inp.down && !dir) action = 'prone';
        else if (dir) action = 'walk';
      }
    }
    if (!this.fh) {
      if (dir) this.facingRight = dir > 0;
      const x0 = this.x, y0 = this.y;
      // a stroke in water: the jump key off the floor lifts you (one each 300ms at most)
      if (swim && inp.jump && this.now - (this.strokeAt ?? -1e9) >= 300) {
        this.strokeAt = this.now;
        this.vy = -swimSpeed(this.speed) * PHYS.swimSpeed * PHYS.swimStroke;
        this.moveEvent = { kind: 'jump', vx: this.vx, vy: this.vy };
      }
      const v0 = { vx: this.vx, vy: this.vy };
      if (swim) this.swimStep(dt, inp, dir);
      else if (dir) this.vx = accelerate(this.vx, dir * PHYS.airAccel, PHYS.airLimit, dt);
      else this.vx = approach(this.vx, 0, (this.vy < PHYS.maxFall ? PHYS.airDrag : PHYS.airDrag * 100) * dt);
      fh.fall(this, dt, this.ignoreFh, swim, v0);
      // falling with up held catches a ladder / rope the step passed within 10px of
      if (!this.fh && this.vy > 0 && inp.up) {
        const l = this.map.ladderIn(Math.round(x0), Math.round(y0), Math.round(this.x), Math.round(this.y));
        if (l) { this.grab(l); this.action = l.l ? 'ladder' : 'rope'; this.record(dt); return this.action; }
      }
      // landing keeps half the speed when you hold the same way (or nothing) and stops you holding the other way
      if (this.fh) this.vx = dir * this.vx >= 0 ? this.vx * 0.5 : 0;
      action = this.fh ? 'stand' : 'jump';
    }
    action ??= 'stand';
    this.x = Math.max(fh.wallL, Math.min(fh.wallR, this.x));
    // fell out of the map: back at a spawn point, as the client does; and so from a place no one stays on (the Free
    // Market's tree), to the map's first one
    if (this.y > fh.bottom + 400) { this.placeAtPortal(this.map.spawnPortal(null)); this.respawned = true; }
    else if (this.fh && this.map.keptOff?.(this.x, this.y)) { this.placeAtPortal(this.map.portals.find((p) => p.pt === 0) || this.map.spawnPortal(null)); this.respawned = true; }
    this.action = action;
    this.record(dt);
    return action;
  }

  grab(l) {
    this.moveEvent = { kind: 'grab', fh: this.fh?.id || 0, stance: this.currentStance() };
    this.ladder = l; this.fh = null; this.x = l.x; this.vx = 0; this.vy = 0; this.zMass = 0;
  }

  alert() { this.alertUntil = this.now + ALERT_MS; }

  currentStance() {
    let st = 'stand';
    if (this.dead) st = 'dead';
    else if (this.seat) st = 'sit';
    else if (this.ladder) st = this.ladder.l ? 'ladder' : 'rope';
    else if (!this.fh) st = this.swimming ? 'fly' : 'jump';
    else if (this.action === 'prone') st = 'prone';
    else if (this.action === 'walk') st = 'walk';
    if (st === 'stand' && this.now < this.alertUntil) st = 'alert';
    return stanceByte(st, !this.facingRight);
  }

  /**
   * In water, off the floor, one step of the game's swimming: no gravity, it sinks to a steady speed; up slows the sink
   * to under a third, down dives at half again; left and right swim across. Faster than that (just after a stroke) the
   * water's drag slows it back.
   */
  swimStep(dt, inp, dir) {
    const fs = this.map.fh.fs || 1, D = fs * (PHYS.floatDrag / PHYS.swimMass) * dt;
    const max = swimSpeed(this.speed) * PHYS.swimSpeed, A = PHYS.swimForce / PHYS.swimMass;
    const over = (v) => (v > max ? Math.max(max, v - D) : v < -max ? Math.min(-max, v + D) : v);
    this.vx = over(this.vx);
    if (dir) { if (dir * this.vx < max) this.vx = dir > 0 ? Math.min(max, this.vx + A * dt) : Math.max(-max, this.vx - A * dt); }
    else this.vx = this.vx > 0 ? Math.max(0, this.vx - D) : Math.min(0, this.vx + D);
    this.vy = over(this.vy);
    if (inp.up) {
      const L = 0.3 * max;
      if (this.vy > L) this.vy = Math.max(L, this.vy - A * dt); else if (this.vy < L) this.vy = Math.min(L, this.vy + 0.5 * A * dt);
    } else if (inp.down) this.vy = 1.5 * max;
    else if (this.vy < max) this.vy = Math.min(max, this.vy + A * dt);
  }

  /** The step's movement, gathered as the client gathers yours (see the class note). */
  record(dt) {
    if (this.silent) { this.moveEvent = null; return; }
    if (!dt) return;
    const prev = this.movePos || { x: this.x, y: this.y };
    this.movePos = { x: this.x, y: this.y };
    if (Math.abs(this.x - prev.x) > 300 || Math.abs(this.y - prev.y) > 300) { this.flush(); this.moveBuf = []; this.moveTotal = 0; this.lastSent = null; this.downOfh = 0; return; }
    const ev = this.moveEvent, left = !this.facingRight;
    this.moveEvent = null;
    const air = this.swimming ? 'fly' : 'jump';
    const pair = (at, before, after) => { const s = { ...at, vx: 0, vy: 0, duration: 0 }; this.moveBuf.push({ ...s, ...before }, { ...s, ...after }); };
    const here = { cmd: 0, x: Math.round(this.x), y: Math.round(this.y) };
    if (ev?.leave) pair(here, ev.leave, { fh: 0, stance: stanceByte(air, left) });
    if (ev?.kind === 'jump') this.moveBuf.push({ cmd: 1, rx: Math.round(ev.vx), ry: Math.round(ev.vy), stance: stanceByte(air, left), duration: 0 });
    if (ev?.kind === 'down') {
      pair({ cmd: 15, x: Math.round(ev.x), y: Math.round(ev.y) - 1, ofh: ev.ofh }, { fh: ev.ofh, stance: stanceByte('prone', left) }, { fh: 0, stance: stanceByte(air, left) });
      this.downOfh = ev.ofh;
    }
    if (ev?.kind === 'grab' && this.ladder) pair(here, { fh: ev.fh, stance: ev.stance }, { fh: -(this.ladder.id || 0), stance: this.currentStance() });
    const landed = !!this.fh && this.wasAirborne && !this.dead;
    this.wasAirborne = !this.fh && !this.ladder;
    const el = { cmd: 0, x: Math.round(this.x), y: Math.round(this.y), vx: Math.round(this.vx || 0), vy: Math.round(this.fh ? 0 : this.vy || 0),
      fh: this.dead ? 0 : this.ladder ? -(this.ladder.id || 0) : this.fh?.id || 0, stance: this.currentStance(), duration: dt * 1000 };
    if (landed) Object.assign(el, { vy: 0, fh: 0, stance: stanceByte(air, left) });
    if (this.downOfh) Object.assign(el, { cmd: 15, ofh: this.downOfh });
    if (this.fh || this.ladder) this.downOfh = 0;
    const last = this.moveBuf[this.moveBuf.length - 1];
    if (last && (last.cmd === 0 || last.cmd === 15) && last.cmd === el.cmd && last.ofh === el.ofh && last.fh === el.fh && last.stance === el.stance && Math.sign(last.vx) === Math.sign(el.vx) && Math.sign(last.vy) === Math.sign(el.vy)) {
      Object.assign(last, { x: el.x, y: el.y, vx: el.vx, vy: el.vy }); last.duration += el.duration;
    } else this.moveBuf.push(el);
    this.moveTotal += el.duration;
    if (this.moveTotal >= MOVE_FLUSH) this.flush();
  }

  /** Sends everything gathered (also called on a stance change the server should hear at once, like sitting). */
  flush() {
    const send = this.moveBuf, lastSent = this.lastSent, first = send[0];
    if (!send.length) return;
    this.moveBuf = []; this.moveTotal = 0;
    if (send.length === 1 && first && lastSent && first.x === lastSent.x && first.y === lastSent.y && first.stance === lastSent.stance && !first.vx && !first.vy) return;
    const at = lastSent || first || { x: Math.round(this.x), y: Math.round(this.y) };
    this.send({ x: at.x, y: at.y }, send.map((m) => ({ ...m, duration: Math.round(m.duration) })));
    this.lastSent = send[send.length - 1];
    // where the server has us now: it takes a position only from a plain move (0, 5, 17), not a jump, a down-jump's
    // fall (15) or a teleport, so after a drop it still has us up where we jumped from until a plain move goes out
    for (let i = send.length - 1; i >= 0; i--) { const m = send[i]; if (m.cmd === 0 || m.cmd === 5 || m.cmd === 17) { this.told = { x: m.x, y: m.y }; break; } }
  }

  /** Where you stand, for packets that carry it. */
  get pos() { return { x: Math.round(this.x), y: Math.round(this.y) }; }
  distanceTo(x, y) { return Math.hypot(this.x - x, this.y - y); }
}

export { Footholds };
