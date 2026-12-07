/**
 * Fighting a field boss with a party: the small ones that crowd in first, then the boss, up close or from a shooting
 * distance as the weapon goes (potions early: care() drinks at 80% with a boss about); dead, a bot lies there while the
 * others fight on. When it falls, what it dropped is picked up (the party's for a while, then anyone's).
 */
import { rand, chance, pick } from './brain.mjs';
import { bossesOn } from '../world/bosses.mjs';

export const BossFighting = (Base) => class extends Base {
  /** That boss on this map (or any of the bosses that live here), or null. */
  bossHere(boss = null) {
    const ids = boss ? [boss.id] : bossesOn(this.map?.id).map((b) => b.id);
    for (const m of this.bot.mobs.values()) if (ids.includes(m.id)) return m;
    return null;
  }

  /** At the boss until it falls, it is gone, we leave the map or `most` seconds go by; true when it fell here. */
  *fightBoss(boss, most = 900) {
    const bot = this.bot, map = this.map.id, t0 = Date.now();
    let saw = false;
    while (Date.now() - t0 < most * 1000 && this.map.id === map) {
      const m = this.bossHere(boss);
      if (!m) break;
      saw = true;
      if (this.body.dead) { bot.setActivity(`down; ${boss.name} still up`); yield* this.wait(1); continue; }
      bot.setActivity(`fighting ${boss.name}`);
      const s0 = this.body.now;
      // (the small ones close by first: they would hit it from behind while it fights)
      const crowd = this.pickMob((q) => q.id !== boss.id && Math.abs(q.x - this.body.x) < 140 && Math.abs(q.y - this.body.y) < 60);
      if (crowd) yield* this.fight(crowd, 8);
      else if (bot.combat.deadly(m)) { bot.setActivity(`keeping clear of ${boss.name}`); yield* this.wait(1); }
      else yield* this.fight(m, 15);
      // (it couldn't get at it: a moment before trying again)
      if (this.body.now - s0 < 300) yield* this.wait(rand(0.4, 0.9));
    }
    const fell = saw && this.map.id === map && !this.bossHere(boss) && Date.now() - (bot.bossKilledAt || 0) < 15000;
    if (fell) {
      bot.log(`${boss.name} is down`);
      if (bot.party?.members?.length > 1 && chance(0.6)) this.speak(pick(['gg', 'gg!', 'nice', 'ez', 'yay', 'finally lol']), { party: true });
      yield* this.wait(rand(0.8, 1.6));
      // what it dropped: everything worth having, a few times over (it spreads wide)
      for (let i = 0; i < 4 && this.map.id === map; i++) { if (!bot.combat.drops(900, 300).length) break; yield* this.loot(900, 25, 300); }
    }
    return fell;
  }
};
