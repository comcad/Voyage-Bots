/**
 * A grinder: goes to a map that fits its level, fights the monsters there with its weapon, picks up what drops,
 * drinks potions as it goes, rests now and then, and goes back to town after a while.
 */
import { TownBrain, rand, chance, pick } from './brain.mjs';
import { trainingMaps } from '../world/training.mjs';
import { navFor } from '../world/nav.mjs';
import { line } from './chat.mjs';
import { reactorDone } from '../world/reactors.mjs';

/** Fighting, shared by every role that fights (the grinder, the party-quest helper). */
export const Fighting = (Base) => class extends Base {
  /**
   * The monster to go for: the nearest one on a floor we can get to, from those `filter` allows; for a bot that
   * shoots, also one on a ledge it can't walk to but can shoot from a floor it can (counted a little further).
   */
  pickMob(filter = () => true) {
    const b = this.body, nav = navFor(this.map), from = nav.platformAt(b.fh);
    if (from === undefined) return null;
    const reach = nav.reachable(from), shoots = this.shoots();
    let best = null, bd = Infinity;
    for (const m of this.bot.mobs.values()) {
      if (!filter(m) || this.bot.combat.deadly(m)) continue;
      let d = Math.hypot(m.x - b.x, (m.y - b.y) * 2);
      if (!this.walkable(m, nav, reach)) { if (!shoots || !this.firingSpot(m)) continue; d += 150; }
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }

  /** Is the monster on a floor we can get to? */
  walkable(m, nav = navFor(this.map), reach = null) {
    const f = m.fh || this.map.fh.below(m.x, m.y - 5, 60);
    if (!f) return false;
    reach ??= nav.reachable(nav.platformAt(this.body.fh));
    return reach.has(nav.platformAt(f));
  }

  /** Does it attack from a distance (a ranged weapon with something to shoot, or magic)? */
  shoots() { const s = this.bot.combat.style(); return !!s && (s.kind === 'ranged' || s.kind === 'magic'); }

  /**
   * Where a bot that shoots can hit a monster it can't walk to: a floor it can reach, level with the monster (an
   * attack reaches 70px up and 10 down), 60-380px to one side; the nearest to it. Or null.
   */
  firingSpot(m) {
    if (!this.shoots()) return null;
    const nav = navFor(this.map), from = nav.platformAt(this.body.fh);
    if (from === undefined) return null;
    const mb = m.box();
    let best = null, bd = Infinity;
    for (const pid of nav.reachable(from)) {
      for (const f of nav.platforms[pid].floors) {
        if (f.x2 - f.x1 < 8) continue;
        for (let x = f.x1 + 4; x <= f.x2 - 4; x += 12) {
          const y = f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / (f.x2 - f.x1), dx = Math.abs(x - m.x);
          if (dx < 60 || dx > 380 || !(Math.max(mb.top, y - 70) < Math.min(mb.bottom, y + 10))) continue;
          const d = Math.hypot(x - this.body.x, y - this.body.y);
          if (d < bd) { bd = d; best = { x, y }; }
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
    const nav = navFor(this.map), from = nav.platformAt(this.body.fh);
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
    const nav = navFor(this.map);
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

  /** Low on HP with no HP potions left: time to stop fighting and rest. */
  lowAndDry() { const s = this.bot.stats; return !!s.maxHp && s.hp < s.maxHp * 0.4 && this.bot.combat.potionCount() === 0; }

  /**
   * Out of potions and hurt: where players come into the map (monsters don't walk there), on its chair if it has one,
   * until it has most of its HP back (or four minutes), with a word to the party the first time.
   */
  *rest() {
    const bot = this.bot, s = bot.stats;
    bot.setActivity('out of potions: resting');
    if (bot.party && !this.saidDry) { this.saidDry = true; this.speak(chance(0.5) ? 'out of pots' : 'no pots left, resting', { party: true }); }
    const sp = this.map.portals.find((p) => p.pt === 0);
    if (sp) yield* this.walk(sp.x, sp.y, 25, 40);
    const chair = bot.combat.find(3, (id) => Math.floor(id / 10000) === 301);
    const seated = !!(chair && this.body.fh && !this.body.vx);
    if (seated) bot.ch?.useChair(chair.id);
    for (let t = 0; t < 240 && s.hp < s.maxHp * 0.8 && bot.combat.potionCount() === 0 && !this.body.dead; t += 5) yield* this.wait(5);
    if (seated) bot.ch?.cancelChair(-1);
  }

  /** Goes at one monster until it is gone (or the time runs out): close in, face it, attack while it is in reach. */
  *fight(m, most = 40) {
    const bot = this.bot, c = bot.combat;
    let t = 0;
    if (this.lowAndDry()) { yield* this.rest(); return false; }
    while (t < most && bot.mobs.get(m.oid)) {
      if (this.lowAndDry()) { yield* this.rest(); return false; }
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
        if (c.ready && c.targets(s.kind, 6).includes(m)) c.swing();
        t += yield {};
        continue;
      }
      const ranged = s.kind === 'ranged' || s.kind === 'magic', want = ranged ? rand(120, 260) : rand(28, 50);
      // (in reach only standing on a floor: nobody swings from a rope)
      const dx = m.x - this.body.x, inReach = !!this.body.fh && !this.body.ladder && Math.abs(dx) <= (ranged ? 380 : 62) && Math.abs(m.y - this.body.y) < 60;
      if (!inReach) {
        // on another platform: there first, on one plan (re-aimed every second, a long way up ropes never gets done)
        const nav = navFor(this.map), mf = m.fh || this.map.fh.below(m.x, m.y - 5, 60);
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
        if (w.goTo(m.x + side * want, m.y, 10)) { let u = 0, dt = 1 / 30; while (w.state === 'walking' && (u < 1.2 || !this.body.fh || this.body.ladder) && u < 20) { dt = yield w.tick(dt); u += dt; t += dt; } if (w.state === 'walking' && this.body.fh) w.stop(); }
        else { t += yield {}; }
        continue;
      }
      if ((dx > 0) !== this.body.facingRight) { yield* this.face(m.x); t += 0.07; }
      if (c.ready) {
        // a person's hand isn't a machine's: a little wait between swings now and then
        if (chance(0.15)) { const w = rand(0.1, 0.5); yield* this.wait(w); t += w; }
        c.swing();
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
    const bot = this.bot, c = bot.combat, b = this.body;
    let t = 0, missed = 0;
    while (t < most && bot.reactors.get(r.oid) && !reactorDone(r)) {
      if (Math.abs(b.x - r.x) > 50 || Math.abs(b.y - r.y) > 45 || !b.fh || b.ladder) {
        const side = b.x < r.x ? -1 : 1, spot = this.spotNear(r.x + side * 32, r.y, 22) || { x: r.x + side * 32, y: r.y };
        // (the walk there doesn't count against the time at the box: a far one takes as long as it takes)
        const ok = yield* this.walk(spot.x, spot.y, 8, 120);
        if (!ok && ++missed >= 2) return false;
        continue;
      }
      if ((r.x > b.x) !== b.facingRight) { yield* this.face(r.x); t += 0.1; }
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

  /** Puts an item down on a reactor that takes one: standing over its box, dropped from the bag. */
  *dropOnReactor(r, itemId, most = 30) {
    const bot = this.bot, b = this.body, k = r.kind;
    const x = r.x + Math.round(((k.lt?.[0] ?? -30) + (k.rb?.[0] ?? 30)) / 2);
    if (!(yield* this.walk(x, r.y, 6, most))) return false;
    const it = bot.combat.find(Math.floor(itemId / 1000000), (id) => id === itemId);
    if (!it) return false;
    yield* this.wait(rand(0.3, 0.8));
    bot.ch?.moveItem(Math.floor(itemId / 1000000), it.slot, 0, 1);
    bot.log(`put ${itemId} down on the reactor at ${r.x},${r.y}`);
    let w = 0; while (r.state === 0 && w < 3) w += yield {};
    return r.state !== 0;
  }

  /** Picks up what lies near that we may take (`dy`: how far above or below; `only`: just what this test passes). */
  *loot(range = 250, most = 6, dy = 120, only = 0) {
    const c = this.bot.combat, b = this.body;
    let t = 0;
    for (const d of c.drops(range, dy)) {
      if (t > most || (d.tried || 0) > 2 || (only && !only(d))) continue;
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
};

export class GrindBrain extends Fighting(TownBrain) {
  *main() {
    const bot = this.bot;
    yield* this.wait(rand(2, 5));
    for (;;) {
      // where to train
      const level = bot.stats.level || bot.def.level || 1;
      let maps = trainingMaps(level, bot.def.homeMap || 100000000, this.settings.keepOut || []);
      if (!maps.length) maps = trainingMaps(level, this.map.returnMap || 100000000, this.settings.keepOut || []);
      if (!maps.length) { bot.setActivity('no map fits its level'); yield* super.main(); return; }
      const here = maps.find((m) => m.id === this.map.id);
      const spot = here && chance(0.7) ? here : pick(maps.slice(0, 4));
      if (spot.id !== this.map.id) {
        bot.setActivity(`going to ${spot.name}`);
        if (!(yield* this.travel(spot.id))) { yield* this.wait(10); continue; }
      }
      yield* this.session(rand(600, 1200));
      // back to town for a while
      bot.setActivity('back to town');
      if (yield* this.travel(this.map.returnMap || bot.def.homeMap)) yield* this.idle(rand(20, 90));
    }
  }

  /** A stretch of training on this map: fight, loot, a rest now and then. */
  *session(sec) {
    const bot = this.bot;
    let t = 0, restAt = rand(sec * 0.3, sec * 0.8), rested = !chance(0.35);
    if (bot.watched && chance(0.3)) bot.say(line('idle', {}, bot.name));
    while (t < sec) {
      if (!rested && t > restAt) {
        rested = true;
        bot.setActivity('resting');
        const chair = bot.combat.find(3, (id) => Math.floor(id / 10000) === 301);
        if (chair && this.body.fh && !this.body.vx) { bot.ch?.useChair(chair.id); yield* this.wait(rand(40, 90)); bot.ch?.cancelChair(-1); }
        else yield* this.wait(rand(30, 60));
        continue;
      }
      const m = this.pickMob();
      if (!m) { bot.setActivity('waiting for monsters'); const w = rand(2, 5); yield* this.wait(w); t += w; continue; }
      bot.setActivity(`fighting at ${this.map.name}`);
      const t0 = this.body.now;
      yield* this.fight(m);
      yield* this.loot();
      t += (this.body.now - t0) / 1000 + 0.1;
    }
  }
}
