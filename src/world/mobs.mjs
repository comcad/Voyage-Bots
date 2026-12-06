/**
 * The monsters on a bot's map: where each is (from its spawn and every move the server passes on), its body box, its
 * stats from the assets; and, for those the server hands this bot to control, their walking, done as the game does it:
 * a path planned about a second ahead in 90ms steps (walk left, walk right or stand for 1-3 seconds, turning 20px
 * before a floor's end or a wall), sent with MOVE_LIFE, played out, and the next one planned only after the server has
 * answered the last.
 */
import { readAsset } from './maps.mjs';
import { PHYS, Footholds } from './physics.mjs';

const STEP = 90;                     // ms
const pad7 = (id) => String(id).padStart(7, '0');
const rnd = (n) => Math.floor(Math.random() * n);

const kinds = new Map();
/** A monster kind's stats and body, from Mob/<id>.img (through its link). */
export function mobKind(id) {
  id = Number(id);
  if (kinds.has(id)) return kinds.get(id);
  let src = readAsset(`Mob/${pad7(id)}.img.json`);
  const info = src?.info || {};
  if (info.link) src = readAsset(`Mob/${pad7(Number(info.link))}.img.json`) || src;
  const frame = src?.stand?.['0'] || src?.fly?.['0'] || src?.move?.['0'] || {};
  const lt = frame.lt || [-(frame.origin?.[0] || 20), -(frame.origin?.[1] || 40)];
  const rb = frame.rb || [(frame._w || 40) - (frame.origin?.[0] || 20), (frame._h || 40) - (frame.origin?.[1] || 40)];
  const k = {
    id, level: Number(info.level) || 1, maxHp: Number(info.maxHP) || 1, pad: Number(info.PADamage) || 0, pdd: Number(info.PDDamage) || 0, acc: Number(info.acc) || 0,
    exp: Number(info.exp) || 0, boss: !!Number(info.boss), bodyAttack: info.bodyAttack === undefined ? true : !!Number(info.bodyAttack),
    speed: Math.max(0, Math.min(140, (Number(info.speed) || 0) + 100)),
    canMove: !!src?.move || !!src?.fly, flying: !!src?.fly, lt, rb,
  };
  kinds.set(id, k);
  return k;
}

export class Mob {
  constructor(d, map) {
    this.oid = d.oid; this.id = d.id; this.kind = mobKind(d.id);
    this.x = d.x; this.y = d.y; this.facingRight = !!d.facingRight;
    this.map = map;
    this.fh = map.fh.get(d.fh) || map.fh.below(d.x, d.y - 5, 60);
    // (one that appears in the air - a boss a reactor calls up - falls to the floor under it, as in the game, unless it
    // flies; otherwise whoever controls it keeps it hanging there, out of reach)
    if (!this.fh && !this.kind.flying) { const f = map.fh.below(d.x, d.y - 5, 2000); if (f) { this.fh = f; this.y = Footholds.yAt(f, d.x); } }
    this.controlled = false;
    this.hpPct = 100;
    this.vx = 0; this.dir = 0; this.aiT = 0;
    this.moveWait = false; this.movedOnce = false; this.playUntil = 0;
    this.from = 'spawn'; this.fromAt = Date.now();   // how its position was last learned, and when
  }

  /** Its body as a box on the map. */
  box() {
    const { lt, rb } = this.kind;
    return this.facingRight
      ? { left: this.x - rb[0], right: this.x - lt[0], top: this.y + lt[1], bottom: this.y + rb[1] }
      : { left: this.x + lt[0], right: this.x + rb[0], top: this.y + lt[1], bottom: this.y + rb[1] };
  }

  /** Someone else's move for it: it is where the path ends (where it starts, for a path with no point in it). */
  moved(start, moves) {
    for (let i = moves.length - 1; i >= 0; i--) {
      const m = moves[i];
      if (m.x !== undefined) {
        this.x = m.x; this.y = m.y;
        if (m.stance !== undefined) this.facingRight = !(m.stance & 1);
        if (m.fh) this.fh = this.map.fh.get(m.fh) || this.fh;
        return;
      }
    }
    if (start && start.x !== undefined) this.placeAt(start.x, start.y);
  }
  /** Where the server says it is (a spawn, or its control handed over): there, on its floor. */
  placeAt(x, y, fh = 0, facingRight = undefined) {
    this.x = x; this.y = y;
    this.fh = (fh && this.map.fh.get(fh)) || this.map.fh.below(x, y - 5, 60) || this.fh;
    if (facingRight !== undefined) this.facingRight = !!facingRight;
  }

  get walkSpeed() { return (PHYS.walk * Math.max(10, this.kind.speed)) / 100; }
  get stance() { return ((this.dir && this.kind.canMove ? 1 : 2) << 1) | (this.facingRight ? 0 : 1); }

  /** One 90ms step of its walking AI (on the ground; a flyer here only turns and waits). */
  step() {
    if (this.aiT < 1) { this.aiT = Math.floor((1000 + rnd(2000)) / STEP); this.dir = rnd(3) - 1; if (this.dir) this.facingRight = this.dir > 0; }
    this.aiT--;
    if (!this.kind.canMove || this.kind.flying || !this.fh) { this.vx = 0; return; }
    const dt = STEP / 1000, v1 = this.dir * this.walkSpeed, dx = ((this.vx + v1) / 2) * dt;
    this.vx = v1;
    if (!dx) return;
    // along its floor chain; 20px before an end that doesn't go on (a drop or a wall), it stops and turns round
    let f = this.fh, x = this.x + dx;
    for (let guard = 0; guard < 16; guard++) {
      const right = dx > 0, nb = this.map.fh.get(right ? f.next : f.prev), onward = !!nb && nb.x1 < nb.x2;
      const edge = right ? f.x2 - 20 : f.x1 + 20;
      if (!onward && (right ? x > edge : x < edge)) { x = edge; this.vx = 0; this.dir = -this.dir; this.facingRight = this.dir > 0; break; }
      if (x >= f.x1 && x <= f.x2) break;
      if (!onward) break;
      f = nb;
    }
    if (x < this.map.fh.wallL + 20 || x > this.map.fh.wallR - 20) { x = Math.max(this.map.fh.wallL + 20, Math.min(this.map.fh.wallR - 20, x)); this.vx = 0; this.dir = -this.dir; this.facingRight = this.dir > 0; }
    this.fh = f; this.x = x; this.y = Footholds.yAt(f, x);
  }

  /** The next path: steps until at least a second is planned, each recorded as the game records a path point. */
  plan() {
    const start = { x: Math.trunc(this.x), y: Math.trunc(this.y) }, moves = [];
    for (let t = 0, n = 0; n < 55 && !(t >= 1000 && moves.some((m) => m.fh)); n++, t += STEP) {
      this.step();
      const f = this.fh, vy = f && f.x2 > f.x1 ? Math.trunc((this.vx * (f.y2 - f.y1)) / (f.x2 - f.x1)) : 0;
      const el = { cmd: 0, x: Math.trunc(this.x), y: Math.trunc(this.y), vx: Math.trunc(this.vx), vy, fh: f?.id || 0, stance: this.stance, duration: STEP };
      const last = moves[moves.length - 1];
      if (last && last.fh === el.fh && last.stance === el.stance && Math.sign(last.vx) === Math.sign(el.vx) && Math.sign(last.vy) === Math.sign(el.vy)) {
        Object.assign(last, { x: el.x, y: el.y, vx: el.vx, vy: el.vy }); last.duration += STEP;
      } else moves.push(el);
    }
    return { start, moves, ms: moves.reduce((s, m) => s + m.duration, 0) };
  }

  /** The bit the first move carries (0x10). */
  nibbles() { const first = !this.movedOnce; this.movedOnce = true; return first ? 0x10 : 0; }
}

/** A bot's monsters: kept from the server's packets; those it controls walk by their AI. */
export class MobField {
  constructor(bot) { this.bot = bot; this.list = new Map(); }
  clear() { this.list.clear(); }
  get(oid) { return this.list.get(oid); }
  values() { return this.list.values(); }
  get size() { return this.list.size; }

  /**
   * A monster as the server shows it: one it already knew is put where the server says it is (its own copy may have
   * gone astray, as one walked on a path the server never took).
   */
  spawn(d, how = 'spawn') {
    if (!this.bot.map) return;
    let m = this.list.get(d.oid);
    if (m) { this.astray(m, d.x, d.y, how); m.placeAt(d.x, d.y, d.fh, d.facingRight); }
    else { m = new Mob(d, this.bot.map); m.from = how; this.list.set(d.oid, m); }
    m.fromAt = Date.now();
    return m;
  }
  control(d) { const m = this.spawn(d, 'control'); if (!m) return; m.controlled = true; m.moveWait = false; m.movedOnce = false; m.playUntil = 0; }
  stopControl(oid) { const m = this.list.get(oid); if (m) m.controlled = false; }
  moved(oid, start, moves) {
    const m = this.list.get(oid);
    if (!m) return;
    // (the server tells everyone but a monster's controller where it goes: one told to us is someone else's)
    let end = null;
    for (let i = moves.length - 1; i >= 0 && !end; i--) if (moves[i].x !== undefined) end = moves[i];
    end ??= start;
    if (end) this.astray(m, end.x, end.y, m.controlled ? 'move (ours?)' : 'move');
    if (!m.controlled) { m.moved(start, moves); m.from = 'move'; m.fromAt = Date.now(); }
  }
  /**
   * A monster the server puts more than 300px from where we had it (a path covers a second's walk): our copy had gone
   * astray. Noted in the service's log with how we had come by it (at most one a bot each half minute, the rest
   * counted), to find where copies go wrong.
   */
  astray(m, x, y, how) {
    const d = Math.hypot(m.x - x, m.y - y);
    if (!(d > 300)) return;
    this.strays = (this.strays || 0) + 1;
    const now = Date.now(), bot = this.bot;
    if (now - (this.strayAt || 0) < 30000) return;
    this.strayAt = now;
    const since = (t) => (t ? `${((now - t) / 1000).toFixed(1)}s` : '?');
    console.log(`[astray] ${bot.def?.name || bot.name}: monster ${m.id} (oid ${m.oid}) had at ${Math.round(m.x)},${Math.round(m.y)}, server says ${x},${y} (${Math.round(d)}px) by ${how}; had it from ${m.from} ${since(m.fromAt)} ago, ours: ${m.controlled}${m.moveWait ? ' (waiting for an answer)' : ''}; on ${bot.map?.id} for ${since(bot.fieldAt)}; ${this.strays} so far`);
  }
  answered(oid) { const m = this.list.get(oid); if (m) m.moveWait = false; }
  killed(oid) { this.list.delete(oid); }

  /**
   * The bot's beat: each monster it controls plans its next path once the last has played and been answered. One whose
   * path goes unanswered for 3s is not ours (the server answers its controller's every path and drops anyone else's
   * without a word): it is taken as someone else's again, so their paths move it here, not the one we made up.
   */
  tick(now) {
    const ch = this.bot.ch;
    if (!ch) return;
    for (const m of this.list.values()) {
      if (m.controlled && m.moveWait && now - (m.sentAt || now) > 3000) {
        m.controlled = false; m.moveWait = false;
        this.lost = (this.lost || 0) + 1;
        continue;
      }
      if (!m.controlled || m.moveWait || now < m.playUntil || !m.kind.canMove || m.kind.flying) continue;
      const { start, moves, ms } = m.plan();
      ch.moveMob(m.oid, start, moves, { nibbles: m.nibbles() });
      m.moveWait = true; m.sentAt = now; m.from = 'own path'; m.fromAt = Date.now();
      m.playUntil = now + ms;
    }
  }
}
