/**
 * A grinder: goes to a map that fits its level, fights the monsters there with its weapon, picks up what drops,
 * drinks potions as it goes, rests now and then, and goes back to town after a while.
 */
import { TownBrain, rand, chance, pick } from './brain.mjs';
import { trainingMaps } from '../world/training.mjs';
import { navFor } from '../world/nav.mjs';
import { line } from './chat.mjs';

/** Fighting, shared by every role that fights (the grinder, the party-quest helper). */
export const Fighting = (Base) => class extends Base {
  /** The monster to go for: the nearest one on a floor we can get to, from those `filter` allows. */
  pickMob(filter = () => true) {
    const b = this.body, nav = navFor(this.map), from = nav.platformAt(b.fh);
    if (from === undefined) return null;
    const reach = nav.reachable(from);
    let best = null, bd = Infinity;
    for (const m of this.bot.mobs.values()) {
      if (!filter(m)) continue;
      const f = m.fh || this.map.fh.below(m.x, m.y - 5, 60);
      if (!f || !reach.has(nav.platformAt(f))) continue;
      const d = Math.hypot(m.x - b.x, (m.y - b.y) * 2);
      if (d < bd) { bd = d; best = m; }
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

  /** Fights at a camp: monsters on its platform first; when none come for a while, the nearest anywhere. */
  *camp(spot, most = 30) {
    const nav = navFor(this.map);
    let t = 0, empty = 0;
    while (t < most) {
      const m = this.pickMob((q) => { const f = q.fh || this.map.fh.below(q.x, q.y - 5, 60); return !!f && nav.platformAt(f) === spot.platform; });
      if (m) { empty = 0; const t0 = this.body.now; yield* this.fight(m, 15); yield* this.loot(250); t += (this.body.now - t0) / 1000 + 0.1; continue; }
      if (this.bot.combat.drops(300).length) { yield* this.loot(300); t += 1; continue; }
      if (nav.platformAt(this.body.fh) !== spot.platform || Math.abs(this.body.x - spot.x) > 120) { const t0 = this.body.now; yield* this.walk(spot.x, spot.y, 30, 30); t += (this.body.now - t0) / 1000 + 0.1; continue; }
      yield* this.wait(1);
      empty += 1; t += 1;
      if (empty > 8) { const any = this.pickMob(); if (any) { yield* this.fight(any, 15); yield* this.loot(250); } empty = 0; }
    }
  }

  /** Goes at one monster until it is gone (or the time runs out): close in, face it, attack while it is in reach. */
  *fight(m, most = 40) {
    const bot = this.bot, c = bot.combat;
    let t = 0;
    while (t < most && bot.mobs.get(m.oid)) {
      const s = c.style();
      if (!s) return false;
      const ranged = s.kind === 'ranged' || s.kind === 'magic', want = ranged ? rand(120, 260) : rand(28, 50);
      // (in reach only standing on a floor: nobody swings from a rope)
      const dx = m.x - this.body.x, inReach = !!this.body.fh && !this.body.ladder && Math.abs(dx) <= (ranged ? 380 : 62) && Math.abs(m.y - this.body.y) < 60;
      if (!inReach) {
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

  /** Picks up what lies near that we may take. */
  *loot(range = 250, most = 6) {
    const c = this.bot.combat;
    let t = 0;
    for (const d of c.drops(range)) {
      if (t > most || (d.tried || 0) > 2) continue;
      if (!(yield* this.walk(d.x, d.y, 6, 4))) continue;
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
