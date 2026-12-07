/**
 * A grinder: goes to a map that fits its level, fights the monsters there with its weapon, picks up what drops,
 * drinks potions as it goes, rests now and then, and goes back to town after a while.
 */
import { TownBrain, rand, chance, pick } from './brain.mjs';
import { trainingSpots, townOf } from '../world/training.mjs';
import { navFor } from '../world/nav.mjs';
import { reactorDone } from '../world/reactors.mjs';
import { Questing } from './questing.mjs';
import { Shopping } from './shop.mjs';
import { HiredMerchanting } from './hired.mjs';
import { pqFor } from '../pq/index.mjs';
import { skillName } from '../world/jobs.mjs';

/** Fighting, shared by every role that fights (the grinder, the party-quest helper). */
export const Fighting = (Base) => class extends Base {
  /**
   * The monster to go for: the nearest one on a floor we can get to, from those `filter` allows; for a bot that
   * shoots, also one on a ledge it can't walk to but can shoot from a floor it can (counted a little further).
   */
  pickMob(filter = () => true) {
    const b = this.body, nav = navFor(this.map, this.body), from = nav.platformAt(b.fh);
    if (from === undefined) return null;
    const reach = nav.reachable(from), shoots = this.shoots();
    let best = null, bd = Infinity;
    const now = Date.now();
    for (const m of this.bot.mobs.values()) {
      if (!filter(m) || this.bot.combat.deadly(m) || this.passOver?.get(m.oid) > now || this.taken(m, now)) continue;
      let d = Math.hypot(m.x - b.x, (m.y - b.y) * 2);
      if (!this.walkable(m, nav, reach)) { if (!shoots || !this.firingSpot(m)) continue; d += 150; }
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }

  /**
   * Whether a monster is someone else's just now: hit within the last few seconds by a player not of its party (a
   * person or another bot) who was at it first, as players leave each other's monsters alone. Not on a party quest's
   * maps, nor a boss: those are everyone's who came for them.
   */
  taken(m, now = Date.now()) {
    const f = m.foughtBy, bot = this.bot;
    if (!f || now - f.at > 5000 || m.kind.boss || this.settings.manners === false || pqFor(this.map.id)) return false;
    // (its own, when it was at it before they were and still is; and one that has just hurt it may be hit back)
    if (m.mineAt && now - m.mineAt < 6000 && m.mineSince <= f.since) return false;
    const c = bot.combat;
    if (c.hitBy?.oid === m.oid && this.body.now - c.hitBy.at < 3000) return false;
    if (bot.party?.members?.some((p) => p.id === f.id)) return false;
    return bot.others.has(f.id);
  }
  /** A swing of its own at a monster: its since then, while it keeps at it. */
  swingAt(m) {
    if (!this.bot.combat.swing()) return;
    const now = Date.now();
    if (!m.mineAt || now - m.mineAt > 6000) m.mineSince = now;
    m.mineAt = now;
  }
  /**
   * A drop that is someone else's (not this bot's, its party's or anyone's) with other players on the map: left for
   * them however long it lies, as players don't pick up after each other.
   */
  othersDrop(d) {
    const bot = this.bot;
    if (d.type >= 2 || d.owner === bot.charId || !bot.others.size || this.settings.manners === false) return false;
    if (d.type === 1) return d.owner !== bot.party?.id && !bot.party?.members?.some((p) => p.id === d.owner);
    return !bot.party?.members?.some((p) => p.id === d.owner) && bot.others.has(d.owner);
  }

  /** Is the monster on a floor we can get to? */
  walkable(m, nav = navFor(this.map, this.body), reach = null) {
    const f = m.fh || this.map.fh.below(m.x, m.y - 5, 60);
    if (!f) return false;
    reach ??= nav.reachable(nav.platformAt(this.body.fh));
    return reach.has(nav.platformAt(f));
  }

  /** Does it attack from a distance (a ranged weapon with something to shoot, or magic)? */
  shoots() { const s = this.bot.combat.style(); return !!s && (s.kind === 'ranged' || s.kind === 'magic'); }

  /**
   * Where a bot that shoots can hit a monster: a floor it can reach, level with the monster (an attack reaches 70px up
   * and 10 down), 60-380px to one side, with no ground or wall between (a shot stops at either); the nearest to it.
   * Or null.
   */
  firingSpot(m) {
    if (!this.shoots()) return null;
    const nav = navFor(this.map, this.body), from = nav.platformAt(this.body.fh);
    if (from === undefined) return null;
    const mb = m.box(), c = this.bot.combat;
    let best = null, bd = Infinity;
    for (const pid of nav.reachable(from)) {
      for (const f of nav.platforms[pid].floors) {
        if (f.x2 - f.x1 < 8) continue;
        for (let x = f.x1 + 4; x <= f.x2 - 4; x += 12) {
          const y = f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / (f.x2 - f.x1), dx = Math.abs(x - m.x);
          if (dx < 60 || dx > 380 || !(Math.max(mb.top, y - 70) < Math.min(mb.bottom, y + 10))) continue;
          const d = Math.hypot(x - this.body.x, y - this.body.y);
          if (d < bd && !c.blockedTo(m, x, y, f.zMass)) { bd = d; best = { x, y }; }
        }
      }
    }
    return best;
  }

  /**
   * Where monsters come back on this map: the platforms with the most spawn points (that we can get to), each with
   * its middle and how many. `pick` chooses one of the best few (so a party spreads out).
   */
  campSpots() {
    const nav = navFor(this.map, this.body), from = nav.platformAt(this.body.fh);
    const reach = from !== undefined ? nav.reachable(from) : null;
    const by = new Map();
    for (const s of this.map.mobSpawns) {
      const f = this.map.fh.below(s.x, s.y - 5, 60), p = f && nav.platformAt(f);
      if (p === undefined || p === null || (reach && !reach.has(p))) continue;
      const e = by.get(p) || { platform: p, n: 0, xs: [] };
      e.n++; e.xs.push(s.x); by.set(p, e);
    }
    return [...by.values()].sort((a, b) => b.n - a.n).map((e) => {
      const x = e.xs.reduce((a, b) => a + b, 0) / e.xs.length, pl = nav.platforms[e.platform];
      const f = pl.floors.find((q) => x >= q.x1 && x <= q.x2) || pl.floors[0];
      return { ...e, x, y: f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / ((f.x2 - f.x1) || 1) };
    });
  }

  /**
   * Fights at a camp: monsters on its platform first; when none come for a while, the nearest anywhere. Returns false
   * when it couldn't get there (twice running), so the caller can pick another.
   */
  *camp(spot, most = 30) {
    const nav = navFor(this.map, this.body);
    let t = 0, empty = 0;
    // (misses count across calls: a long walk that fails runs out one call's time on its own)
    if (this.campAt !== spot.platform) { this.campAt = spot.platform; this.campMiss = 0; }
    while (t < most) {
      const m = this.pickMob((q) => { const f = q.fh || this.map.fh.below(q.x, q.y - 5, 60); return !!f && nav.platformAt(f) === spot.platform; });
      if (m) { empty = 0; const t0 = this.body.now; yield* this.fight(m, 15); yield* this.loot(250); t += (this.body.now - t0) / 1000 + 0.1; continue; }
      if (this.bot.combat.drops(300).length) { yield* this.loot(300); t += 1; continue; }
      if (nav.platformAt(this.body.fh) !== spot.platform || Math.abs(this.body.x - spot.x) > 120) {
        const t0 = this.body.now;
        if ((yield* this.walk(spot.x, spot.y, 30, 30))) this.campMiss = 0; else if (++this.campMiss >= 2) { this.campMiss = 0; return false; }
        t += (this.body.now - t0) / 1000 + 0.1;
        continue;
      }
      yield* this.wait(1);
      empty += 1; t += 1;
      if (empty > 8) { const any = this.pickMob(); if (any) { yield* this.fight(any, 15); yield* this.loot(250); } empty = 0; }
    }
    return true;
  }

  /** A spot on this map well away from its monsters (by its portals or anywhere it can get to), or null. */
  quietSpot() {
    const mobs = [...this.bot.mobs.values()];
    const cands = [...this.map.portals.map((p) => ({ x: p.x, y: p.y })), ...Array.from({ length: 6 }, () => this.randomSpot(0)).filter(Boolean)];
    let best = null, far = 300;
    for (const c of cands) {
      const s = this.reachableNear(c.x, c.y);
      if (!s) continue;
      const d = mobs.reduce((m, q) => Math.min(m, Math.hypot(q.x - s.x, (q.y - s.y) * 2)), 9999);
      if (d > far) { far = d; best = s; }
    }
    return best;
  }
  /** Low on HP with no HP potions left: time to stop fighting and rest. */
  lowAndDry() { const s = this.bot.stats; return !!s.maxHp && s.hp < s.maxHp * 0.6 && this.bot.combat.potionCount() === 0; }

  /**
   * Out of potions and hurt: where players come into the map (monsters don't walk there), on its chair if it has one,
   * until it has most of its HP back (or four minutes), with a word to the party the first time.
   */
  *rest() {
    const bot = this.bot, s = bot.stats;
    // (one that can heal itself does that first, and goes on when that has it back on its feet)
    for (let n = 0; n < 3 && this.lowAndDry() && (yield* this.buffUp()); n++) yield* this.wait(0.4);
    if (!this.lowAndDry()) return;
    bot.setActivity('out of potions: resting');
    // (in a party: asking the others for some, now and then; a party member's potions are taken, dropped or traded)
    if (bot.party?.members?.length > 1 && Date.now() - (this.askedPots || 0) > 4 * 60000) {
      this.askedPots = Date.now();
      this.speak(pick(['anyone have pots? im out', 'out of pots, anyone got some?', 'no pots left, can someone spare some?', 'im out of pots, resting']), { party: true });
    }
    const sp = this.map.portals.find((p) => p.pt === 0);
    if (sp) yield* this.walk(sp.x, sp.y, 25, 40);
    const chair = bot.combat.find(3, (id) => Math.floor(id / 10000) === 301);
    let seated = !!(chair && this.body.fh && !this.body.vx);
    if (seated) bot.ch?.useChair(chair.id);
    // (standing still gives back little: up to fifteen minutes; a monster that comes at it fought off)
    for (let t = 0; t < 900 && s.hp < s.maxHp * 0.8 && bot.combat.potionCount() === 0 && !this.body.dead; t += 1) {
      const c = bot.combat, foe = c.hitBy && this.body.now - c.hitBy.at < 2000 ? bot.mobs.get(c.hitBy.oid) : null;
      // (each with a beat after it: a fight or a pick-up that came to nothing at once never spins)
      if (foe) { if (seated) { bot.ch?.cancelChair(-1); seated = false; } yield* this.fendOff(foe, 8); yield* this.wait(0.5); continue; }
      // (potions a party member dropped for it, picked up)
      if (bot.combat.drops(400).length) { if (seated) bot.ch?.cancelChair(-1); yield* this.loot(400); if (seated && bot.combat.potionCount() === 0) bot.ch?.useChair(chair.id); yield* this.wait(0.5); continue; }
      yield* this.wait(1);
    }
    if (seated) bot.ch?.cancelChair(-1);
  }

  /**
   * Its buffs seen to before it goes at a monster, as a player rebuffs between two: standing on a floor, each one's
   * pose played out, one after another (Buffs.due says which, if any).
   */
  *buffUp() {
    const bot = this.bot, bf = bot.buffs, b = this.body;
    if (!bf || !b || b.dead || !b.fh || b.ladder) return 0;
    let cast = 0;
    for (let n = 0; n < 4; n++) {
      // (one that heals, hurt: that first)
      const heal = bf.healDue(), due = heal ? null : bf.due();
      if (!heal && !due) return cast;
      while (b.now < bot.combat.busyUntil) yield {};
      if (!b.fh || b.ladder || b.dead) return cast;
      bot.walker?.stop();
      const ms = heal ? bf.heal(heal) : bf.cast(due), id = (heal || due).id;
      cast++;
      if (!this.buffSaid?.has(id)) { (this.buffSaid ??= new Set()).add(id); bot.log(heal ? `heals itself with ${skillName(id)} (level ${heal.level})` : `keeps ${skillName(id)} up (level ${due.level}, ${due.d.time} s)`); }
      yield* this.wait(ms / 1000 + rand(0.15, 0.4));
    }
    return cast;
  }
  /** Goes at one monster until it is gone (or the time runs out): close in, face it, attack while it is in reach. */
  /**
   * Fights a monster until it falls or `most` seconds pass. One it could do nothing about at once (no way to it, no
   * spot to shoot it from) is passed over a while (pickMob), with a beat before the next look: a loop that picks again
   * then never spins.
   */
  *fight(m, most = 40) {
    yield* this.buffUp();
    const t0 = this.body.now, r = yield* this.fightOn(m, most);
    if (this.body.now === t0) {
      const now = Date.now();
      this.passOver ??= new Map();
      for (const [oid, until] of this.passOver) if (until < now) this.passOver.delete(oid);
      this.passOver.set(m.oid, now + 20000);
      yield* this.wait(rand(0.5, 1));
    }
    return r;
  }
  *fightOn(m, most = 40) {
    const bot = this.bot, c = bot.combat;
    let t = 0, blockedGoes = 0;
    if (this.lowAndDry()) { yield* this.rest(); return false; }
    while (t < most && bot.mobs.get(m.oid)) {
      if (this.lowAndDry()) { yield* this.rest(); return false; }
      // (someone else got to it first: theirs, and another one for this bot)
      if (this.taken(m)) {
        // (noted now and then, for whoever reads its log)
        if (Date.now() - (this.leftAt || 0) > 5 * 60000) { this.leftAt = Date.now(); bot.log(`left a monster to ${bot.others.get(m.foughtBy.id)?.name || 'someone'}, who was at it first`); }
        if (!t) t += yield {};
        return false;
      }
      const s = c.style();
      if (!s) return false;
      // one on a ledge it can't walk to: shot at from a floor level with it
      if (!this.walkable(m)) {
        const spot = this.firingSpot(m);
        if (!spot) return false;
        if (Math.abs(this.body.x - spot.x) > 24 || Math.abs(this.body.y - spot.y) > 30 || !this.body.fh) {
          const t0 = this.body.now;
          if (!(yield* this.walk(spot.x, spot.y, 10, 20))) return false;
          t += (this.body.now - t0) / 1000;
          continue;
        }
        if ((m.x > this.body.x) !== this.body.facingRight) { yield* this.face(m.x); t += 0.07; }
        if (c.ready && c.targets(s.kind, 6).includes(m)) this.swingAt(m);
        t += yield {};
        continue;
      }
      const ranged = s.kind === 'ranged' || s.kind === 'magic', want = ranged ? rand(120, 260) : 0;
      // (a swing reaches 70px in front, a skill's own range when longer: one swinging stands with the monster's near side
      // toward the end of that, out of the way of its body, as a player hits from as far as the swing goes)
      const mb = m.box(), dx = m.x - this.body.x, swing = Math.max(70, s.data?.range || 0);
      const edge = dx > 0 ? mb.left - this.body.x : this.body.x - mb.right;
      // (in reach only standing on a floor: nobody swings from a rope)
      const inReach = !!this.body.fh && !this.body.ladder && (ranged ? Math.abs(dx) <= 380 : edge <= swing - 4) && Math.abs(m.y - this.body.y) < 60;
      // (within a shot of it but with the ground or a wall between: to a spot with a clear shot, or up to it)
      if (inReach && ranged && c.blockedTo(m)) {
        // (three goes at it, then another one: a spot that looked clear may not be from where it stops)
        if (++blockedGoes > 3) { (this.passOver ??= new Map()).set(m.oid, Date.now() + 20000); return false; }
        const spot = this.firingSpot(m), t0 = this.body.now;
        const ok = spot ? yield* this.walk(spot.x, spot.y, 10, 20) : yield* this.walk(m.x, m.y, 40, 20);
        if (this.body.now === t0) t += yield {};
        t += (this.body.now - t0) / 1000;
        if (!ok && bot.mobs.get(m.oid)) return false;
        continue;
      }
      if (!inReach) {
        // on another platform: there first, on one plan (re-aimed every second, a long way up ropes never gets done)
        const nav = navFor(this.map, this.body), mf = m.fh || this.map.fh.below(m.x, m.y - 5, 60);
        if (mf && this.body.fh && nav.platformAt(mf) !== nav.platformAt(this.body.fh) && Math.hypot(m.x - this.body.x, m.y - this.body.y) > 150) {
          const t0 = this.body.now, ok = yield* this.walk(m.x, m.y, 40, 30);
          t += (this.body.now - t0) / 1000;
          if (!ok && !bot.mobs.get(m.oid)) break;
          if (!ok && this.body.fh && nav.platformAt(this.body.fh) !== nav.platformAt(m.fh || mf)) return false;
          continue;
        }
        // to the side of it we are on, at swinging (or shooting) distance
        const side = Math.sign(this.body.x - m.x) || (chance(0.5) ? 1 : -1);
        const w = bot.walker;
        // (it looks again every second or so, but never half way up a rope or in the air: a climb is finished first)
        const gap = rand(swing - 30, swing - 12), tx = ranged ? m.x + side * want : side < 0 ? mb.left - gap : mb.right + gap;
        if (w.goTo(tx, m.y, 10)) { let u = 0, dt = 1 / 30; while (w.state === 'walking' && (u < 1.2 || !this.body.fh || this.body.ladder) && u < 20) { dt = yield w.tick(dt); u += dt; t += dt; } if (w.state === 'walking' && this.body.fh) w.stop(); }
        else { t += yield {}; }
        continue;
      }
      if ((dx > 0) !== this.body.facingRight) { yield* this.face(m.x); t += 0.07; }
      if (c.ready) {
        // a person's hand isn't a machine's: a little wait between swings now and then
        if (chance(0.15)) { const w = rand(0.1, 0.5); yield* this.wait(w); t += w; }
        this.swingAt(m);
      }
      t += yield {};
    }
    const killed = !bot.mobs.get(m.oid);
    // what it drops comes a moment after it falls: a player sees it land before going for it
    if (killed) yield* this.wait(rand(0.5, 0.9));
    return killed;
  }

  /**
   * Breaks a box (a reactor that is hit): beside it on its floor, facing it, an attack each time it can, the hit sent
   * with it as the game sends one for each reactor an attack reaches; until it has gone through its states.
   */
  *breakReactor(r, most = 30) {
    const bot = this.bot, c = bot.combat, b = this.body, k = r.kind;
    const box = { left: r.x + k.box.lt[0], right: r.x + k.box.rb[0], top: r.y + k.box.lt[1], bottom: r.y + k.box.rb[1] };
    // where to stand: on the floor under it (or the nearest one under it), beside it
    const floor = this.map.fh.below(r.x, r.y - 2, 160);
    const floorY = floor ? floor.y1 + ((floor.y2 - floor.y1) * (r.x - floor.x1)) / ((floor.x2 - floor.x1) || 1) : r.y;
    const jumpUp = (555 * (b.jump || 1)) ** 2 / 4000;
    // (one with no floor near enough under it for even a jump's attack to reach is not for it)
    if (!floor || box.bottom < floorY - 70 - jumpUp) return false;
    let t = 0, missed = 0, walks = 0;
    while (t < most && bot.reactors.get(r.oid) && !reactorDone(r)) {
      const side = b.x < r.x ? -1 : 1;
      if (Math.abs(b.x - r.x) > 55 || Math.abs(b.y - floorY) > 12 || !b.fh || b.ladder) {
        if (++walks > 4) return false;
        const spot = this.spotNear(r.x + side * 30, floorY, 20) || { x: r.x + side * 30, y: floorY };
        // (the walk there doesn't count against the time at the box: a far one takes as long as it takes)
        const ok = yield* this.walk(spot.x, spot.y, 8, 120);
        if (!ok && ++missed >= 2) return false;
        continue;
      }
      if ((r.x > b.x) !== b.facingRight) { yield* this.face(r.x); t += 0.1; }
      // within a standing attack's reach (70 up); else, no higher than a jump takes it, an attack at the jump's top
      const reach = c.reach(c.style()?.kind || 'melee');
      const standing = Math.max(box.left, reach.x1) < Math.min(box.right, reach.x2) && Math.max(box.top, reach.top) < Math.min(box.bottom, reach.bottom);
      if (!standing && box.bottom < b.y - 70 && box.bottom > b.y - 70 - jumpUp) {
        if (!c.ready) { t += yield {}; continue; }
        yield { jump: true };
        let u = 0; while (!b.fh && b.vy < -60 && u < 1) u += yield {};
        t += u;
        if (b.fh || !c.swing({ air: true })) continue;
        const was = r.state;
        bot.ch?.hitReactor(r.oid, b.x < r.x ? 0 : 1, c.lastStance ?? 5, 0);
        let w = 0; while ((r.state === was || !b.fh) && w < 1.5 && bot.reactors.get(r.oid)) w += yield {};
        t += w;
        if (process.env.VB_DEBUG) bot.log(`debug: hit reactor ${r.id} at ${r.x},${r.y} with a jump: state ${was} -> ${bot.reactors.get(r.oid) ? r.state : 'gone'} (of ${r.kind.hits})`);
        continue;
      }
      if (!standing) { if (++missed >= 3) return false; t += yield {}; continue; }
      if (c.ready && c.swing()) {
        const was = r.state;
        bot.ch?.hitReactor(r.oid, b.x < r.x ? 0 : 1, c.lastStance ?? 5, 0);
        // (its next state comes back from the server before the next swing)
        let w = 0; while (r.state === was && w < 1.2 && bot.reactors.get(r.oid)) w += yield {};
        t += w;
        if (process.env.VB_DEBUG) bot.log(`debug: hit reactor ${r.id} at ${r.x},${r.y} from ${Math.round(b.x)},${Math.round(b.y)}: state ${was} -> ${bot.reactors.get(r.oid) ? r.state : 'gone'} (of ${r.kind.hits})`);
      } else t += yield {};
    }
    return !bot.reactors.get(r.oid) || reactorDone(r);
  }

  /**
   * Takes a reactor through its states the way each asks: the item put down on it where a state waits for one, a hit
   * where a state has no event of its own (the server moves those on by hits); until `until()`, it is gone, or an
   * item it wants isn't to hand.
   */
  *workReactor(r, { until = () => false, most = 180 } = {}) {
    const bot = this.bot, c = bot.combat, b = this.body, t0 = b.now;
    while ((b.now - t0) / 1000 < most && bot.reactors.get(r.oid) && !until()) {
      const st = r.kind.states[r.state], before = r.state;
      if (st?.type === 100) {
        if (bot.count(st.item) < (st.qty || 1)) return false;
        yield* this.dropOnReactor(r, st.item, 30);
        let w = 0; while (r.state === before && w < 7 && !until()) w += yield {};
        if (process.env.VB_DEBUG) bot.log(`debug: put ${st.item} on reactor ${r.id}: state ${before} -> ${r.state}`);
        if (r.state === before) return false;
        continue;
      }
      if (Math.abs(b.x - r.x) > 50 || !b.fh) { if (!(yield* this.walk(r.x + (b.x < r.x ? -30 : 30), r.y, 8, 30))) return false; continue; }
      if ((r.x > b.x) !== b.facingRight) yield* this.face(r.x);
      let w = 0; while (!c.ready && w < 2) w += yield {};
      if (!c.swing()) { yield {}; continue; }
      bot.ch?.hitReactor(r.oid, b.x < r.x ? 0 : 1, c.lastStance ?? 5, 0);
      w = 0; while (r.state === before && w < 1.5) w += yield {};
      if (process.env.VB_DEBUG) bot.log(`debug: hit reactor ${r.id} to work it: state ${before} -> ${r.state}`);
    }
    return true;
  }

  /**
   * Puts an item down on a reactor that takes one: standing over the box of the state that wants it, as many as that
   * state names, dropped from the bag in one go.
   */
  *dropOnReactor(r, itemId, most = 30) {
    const bot = this.bot, b = this.body, k = r.kind, st = k.states[r.state];
    const lt = st?.lt || k.lt, rb = st?.rb || k.rb, qty = st?.item === itemId ? st.qty || 1 : 1;
    const x = r.x + Math.round(((lt?.[0] ?? -30) + (rb?.[0] ?? 30)) / 2);
    if (!(yield* this.walk(x, r.y, 6, most))) return false;
    const it = bot.combat.find(Math.floor(itemId / 1000000), (id) => id === itemId);
    if (!it || (it.qty || 1) < qty) return false;
    yield* this.wait(rand(0.3, 0.8));
    // (on its feet, and the server told where: an item falls from where the server last heard the player was)
    let u = 0; while ((!b.fh || b.ladder) && u < 1.5) u += yield {};
    b.flush();
    yield* this.wait(0.3);
    const before = r.state;
    bot.ch?.moveItem(Math.floor(itemId / 1000000), it.slot, 0, qty);
    bot.log(`put ${qty} of ${itemId} down on the reactor at ${r.x},${r.y}`);
    let w = 0; while (r.state === before && w < 3) w += yield {};
    return r.state !== before;
  }

  /** Picks up what lies near that we may take (`dy`: how far above or below; `only`: just what this test passes). */
  *loot(range = 250, most = 6, dy = 120, only = 0) {
    const c = this.bot.combat, b = this.body;
    let t = 0;
    for (const d of c.drops(range, dy)) {
      if (t > most || (d.tried || 0) > 2 || (only && !only(d)) || this.othersDrop(d)) continue;
      // (a far one gets the time a walk there takes; one it can't get to counts as a try)
      const far = Math.abs(d.x - b.x) + Math.abs(d.y - b.y) > 300, t0 = b.now;
      const there = yield* this.walk(d.x, d.y, 6, far ? 30 : 4);
      t += (b.now - t0) / 1000;
      if (!there) { d.tried = (d.tried || 0) + 1; continue; }
      yield* this.wait(rand(0.1, 0.35)); t += 0.5;
      c.pickup(d);
      yield* this.wait(rand(0.15, 0.3));
    }
  }

  /** A stretch of training on this map: fight, loot, a rest now and then. */
  *session(sec) {
    const bot = this.bot;
    let t = 0, restAt = rand(sec * 0.3, sec * 0.8), rested = !chance(0.35), lookAt = rand(5, 30);
    while (t < sec) {
      // (the map crowded on this channel: to one where it has room; full on all of them, somewhere else)
      if (t >= lookAt) {
        lookAt = t + rand(40, 70);
        const s = yield* this.spillOver();
        if (s === 'full') { bot.log(`${this.map.name} is crowded on every channel: training somewhere else`); return; }
      }
      if (!rested && t > restAt) {
        rested = true;
        bot.setActivity('resting');
        // (somewhere no monster is near first, as a player takes a break on a quiet ledge)
        const quiet = this.quietSpot();
        if (quiet) yield* this.walk(quiet.x, quiet.y, 20, 25);
        const chair = bot.combat.find(3, (id) => Math.floor(id / 10000) === 301);
        if (chair && this.body.fh && !this.body.vx) { bot.ch?.useChair(chair.id); yield* this.wait(rand(40, 90)); bot.ch?.cancelChair(-1); }
        else yield* this.wait(rand(30, 60));
        continue;
      }
      if (this.outOfSupplies?.() && this.needsShopping?.()) { bot.log('out of potions or ammunition: off to the store'); return; }
      const m = this.pickMob();
      if (!m) {
        bot.setActivity('waiting for monsters');
        // (monsters about, all of them someone else's: hurt with no potions, a rest; else out of their way while it
        // waits, as a player waits at the side for one of its own)
        if (this.lowAndDry()) { yield* this.rest(); continue; }
        const b = this.body;
        if ([...bot.mobs.values()].some((q) => Math.abs(q.x - b.x) < 160 && Math.abs(q.y - b.y) < 70)) { const quiet = this.quietSpot(); if (quiet) { const t0 = b.now; yield* this.walk(quiet.x, quiet.y, 20, 15); t += (b.now - t0) / 1000; } }
        const w = rand(2, 5); yield* this.wait(w); t += w; continue;
      }
      bot.setActivity(`fighting at ${this.map.name}`);
      const t0 = this.body.now;
      yield* this.fight(m);
      yield* this.loot();
      t += (this.body.now - t0) / 1000 + 0.1;
    }
  }
};

export class GrindBrain extends HiredMerchanting(Questing(Shopping(Fighting(TownBrain)))) {
  /** Out training it answers whoever talks to it but keeps at it (monsters don't wait); in town it stops to talk. */
  stopsToTalk() { return !this.onField() && super.stopsToTalk(); }

  *main() {
    const bot = this.bot;
    yield* this.wait(rand(2, 5));
    // the stretch of training it was in when it logged out, carried on (it is back on the map it left)
    const d = bot.def.doing, left = d?.kind === 'grind' ? (d.left ?? (d.until - Date.now())) / 1000 : 0;
    if (d?.kind === 'grind' && d.map === this.map.id && left > 60) {
      bot.log(`back in: training on at ${this.map.name}`);
      yield* this.grindHere(left);
      bot.setActivity('back to town');
      if (yield* this.travel(this.map.returnMap || townOf(bot))) yield* this.idle(rand(20, 90));
    } else if (d?.kind === 'grind') this.remember(null);
    for (;;) {
      if (this.lifeCheck()) return;
      if (yield* this.collectFredrick()) continue;   // (a merchant of its that has closed)
      // (a bag nearly full: the junk out of it first)
      if (bot.freeSlots(4) < 3 || bot.freeSlots(2) < 2) yield* this.dropJunk(4, 400);
      // (still full: its cheapest stacks dropped where it stands, as a player with a full bag does, rather than off to
      // sell them; the market's goods last)
      if (bot.freeSlots(4) < 2) yield* this.makeRoom(4, 2, 'its loot');
      // the store first when low on potions or ammunition, and a quest now and then when one fits
      if (this.needsShopping()) yield* this.restock();
      // the gear it works toward, when a store sells it and it has the mesos
      { const g = bot.wardrobe?.storeTrip(); if (g) yield* this.buyGear(g); }
      // (not one short of mesos: a quest sends it far off, and it is out to earn where it is)
      const poor = this.earning();
      if (!poor && chance(0.45)) { const q = this.pickQuest(); if (q) { yield* this.doQuest(q); continue; } }
      // where to train: anywhere it can walk to (staying on where it is, mostly, when that is one)
      // (broke with no potions: somewhere well under its level, earning its potion money back before going where it hurts)
      const maps = this.huntingSpots(poor);
      // (nowhere to train from here: about where it is a while, until its day moves it on)
      if (!maps.length) { bot.setActivity('no map fits its level'); yield* this.idle(rand(60, 180)); continue; }
      // (not one full on every channel, when there are others)
      const open = maps.filter((m) => !this.fullEverywhere(m.id));
      // (nor one it can only get to through monsters that would kill it in a few touches, when there are others)
      // (with too few potions for them, none of those at all: about where it is instead, as one short of potions keeps
      // off maps that would kill it)
      const pool0 = open.length ? open : maps, safe = pool0.slice(0, 10).filter((m) => this.safeTo(m.id));
      const pool = safe.length ? safe : (bot.combat?.potionCount?.() ?? 99) >= 20 ? pool0 : [];
      if (!pool.length) { bot.setActivity('no safe map to hunt from here'); yield* this.idle(rand(60, 180)); continue; }
      const here = pool.find((m) => m.id === this.map.id);
      const spot = here && chance(0.7) ? here : pick(pool.slice(0, 6));
      if (spot.id !== this.map.id) {
        // (crowded on this channel: over to one where it has room first, as players do before they set off)
        const to = this.roomierChannel(spot.id);
        if (to) yield* this.toChannel(to.c, `${spot.name} is crowded on channel ${bot.channel + 1} (${to.here - 1} there; ${to.n - 1} on channel ${to.c + 1})`);
        bot.setActivity(`going to ${spot.name}`);
        if (!(yield* this.travel(spot.id))) { yield* this.wait(10); continue; }
      }
      yield* this.grindHere(rand(600, 1200));
      // back to town for a while
      bot.setActivity('back to town');
      if (yield* this.travel(this.map.returnMap || townOf(bot))) yield* this.idle(rand(20, 90));
    }
  }

  /**
   * Where it could train from here, best first: maps of its level; broke with no potions, ones well under it (not a
   * map it was asked off a little while ago). One short of mesos with nowhere like that in reach tries easier still,
   * however far, and failing that what is near at its own level, taken slowly: anything it can earn at beats
   * standing about with nothing.
   */
  huntingSpots(poor = false) {
    const bot = this.bot, own = bot.stats.level || bot.def.level || 1;
    const broke = bot.combat.potionCount() === 0 && (bot.meso || 0) < 2000 + 200 * own;
    const spots = (lv) => trainingSpots(Math.max(1, lv), this.map.id, this.keepAway(), bot.def.fmFrom).filter((m) => !this.askedOffOf(m.id));
    let maps = spots(own - (broke ? 8 : 0));
    if (!maps.length && poor) for (const lv of [own - 12, own - 16, own - 4, own]) { maps = spots(lv); if (maps.length) break; }
    return maps;
  }
  /** A stretch of training on this map, kept as its task while it lasts. */
  *grindHere(sec) {
    this.remember({ kind: 'grind', map: this.map.id, until: Date.now() + sec * 1000 });
    yield* this.session(sec);
    if (this.bot.def.doing?.kind === 'grind') this.remember(null);
  }
}
