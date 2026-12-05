/**
 * Doing quests as a player does: a quest that fits its level and job, from an NPC not too far off; a word with the
 * NPC (reading its pages) and Accept; the monsters it asks for hunted where they live (and the items they drop picked
 * up); back to the NPC who takes it, and Complete. Kept as the bot's task, so one that logs out mid-quest carries on.
 */
import { startable, botQuests, countsFor, jobBit } from '../world/quests.mjs';
import { routeBetween } from '../world/route.mjs';
import { mobKind } from '../world/mobs.mjs';
import { mapName } from '../world/maps.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const QUEST_MINUTES = 45;   // gives up on one that takes longer

export const Questing = (Base) => class extends Base {
  /** Monster levels a quest asks it to hunt: none far above its own. */
  questFits(q, level) {
    const mobs = [...q.mobs.map((m) => m.id), ...q.items.filter((i) => !i.given).map((i) => i.mob)];
    return mobs.every((id) => (mobKind(id)?.level || 1) <= level + 5);
  }
  /** Maps away by the portals (Infinity when there is no way). */
  hops(to) {
    const r = routeBetween(this.map.id, to, this.settings.keepOut || []);
    return r ? r.length : Infinity;
  }
  /** The nearest of some maps. */
  nearest(maps) {
    let best = null, bd = Infinity;
    for (const m of maps) { const d = this.hops(m); if (d < bd) { bd = d; best = m; } }
    return best;
  }

  /** A quest to do now: one it can start, fits its level, and starts not far away; among the nearest few, any. */
  pickQuest() {
    const bot = this.bot, level = bot.stats.level || 1, job = bot.stats.job || 0;
    this.badQuests ??= new Set();
    const options = startable(level, job, bot.quests || {})
      .filter((q) => !this.badQuests.has(q.id) && q.lvmin >= level - 30 && this.questFits(q, level))
      .map((q) => ({ q, d: Math.min(...q.start.maps.map((m) => this.hops(m))) }))
      .filter((o) => o.d < 12)
      .sort((a, b) => a.d - b.d);
    if (!options.length) return null;
    return options[Math.floor(Math.random() * Math.min(3, options.length))].q;
  }

  /** Each monster's kills so far, from the quest's record (three digits a monster, in the order the quest lists them). */
  killsOf(q) {
    const p = this.bot.quests?.[q.id]?.progress || '';
    return q.mobs.map((_, i) => Number(p.substr(i * 3, 3)) || 0);
  }
  /** What the quest still needs: [{ kind: 'mob' | 'item', ids (monsters that count), maps, need }], none when done. */
  questLeft(q) {
    const kills = this.killsOf(q), left = [];
    q.mobs.forEach((m, i) => { if (kills[i] < m.count) left.push({ kind: 'mob', ids: countsFor(m.id), maps: m.maps, need: m.count - kills[i] }); });
    for (const it of q.items) if (!it.given && this.bot.count(it.id) < it.count) left.push({ kind: 'item', ids: countsFor(it.mob), item: it.id, maps: it.maps, need: it.count - this.bot.count(it.id) });
    return left;
  }

  /** Up to an NPC on one of its maps, close enough to talk, facing it; the NPC (its oid and place), or null. */
  *toNpc(npcId, maps) {
    const bot = this.bot;
    if (!maps.includes(this.map.id)) {
      const to = this.nearest(maps);
      if (!to || !(yield* this.travel(to))) return null;
    }
    yield* this.wait(0.5);
    const npc = [...bot.npcs.values()].find((n) => n.id === npcId);
    if (!npc) return null;
    const near = this.spotNear(npc.x, npc.y, 50) || { x: npc.x, y: npc.y };
    yield* this.walk(near.x, near.y, 14, 60);
    yield* this.face(npc.x);
    return npc;
  }

  /** A quest from start to hand-in (or from where it got to). True when it was handed in. */
  *doQuest(q) {
    const bot = this.bot, name = q.name;
    this.badQuests ??= new Set();
    this.remember({ kind: 'quest', id: q.id });
    const giveUp = (why) => { bot.log(`gave up on the quest "${name}": ${why}`, 'warn'); this.badQuests.add(q.id); this.remember(null); return false; };
    const ends = Date.now() + QUEST_MINUTES * 60000;

    // the start: a word with the NPC (its pages read), then Accept
    if (bot.quests?.[q.id]?.status !== 1) {
      bot.setActivity(`going to start the quest "${name}"`);
      const npc = yield* this.toNpc(q.start.npc, q.start.maps);
      if (!npc) return giveUp('could not get to the NPC');
      bot.setActivity(`talking to an NPC about "${name}"`);
      yield* this.wait(rand(3, 8));
      this.questAnswer = null;
      bot.ch?.questAction(1, q.id, q.start.npc, this.body.pos);
      for (let t = 0; !this.questAnswer && bot.quests?.[q.id]?.status !== 1 && t < 5;) t += yield {};
      if (bot.quests?.[q.id]?.status !== 1) return giveUp('the NPC did not give it');
      bot.log(`started the quest "${name}"`);
    }

    // the hunting
    let tries = 0;
    const emptyMaps = new Set();   // (maps where none of them turned up)
    for (let left = this.questLeft(q); left.length; left = this.questLeft(q)) {
      if (Date.now() > ends) return giveUp('taking too long');
      if (this.outOfSupplies?.() && this.needsShopping?.()) { yield* this.restock(); continue; }
      const job = left[0], maps = job.maps.filter((x) => !emptyMaps.has(x));
      if (!maps.length) return giveUp('none of those monsters about');
      if (!maps.includes(this.map.id)) {
        const to = this.nearest(maps);
        bot.setActivity(`going to hunt for "${name}"`);
        if (!to || !(yield* this.travel(to))) { if (++tries > 3) return giveUp('could not get to the hunting map'); continue; }
      }
      const m = this.pickMob((x) => job.ids.includes(x.id));
      if (!m) {
        bot.setActivity(`waiting for monsters for "${name}"`);
        yield* this.wait(rand(2, 4));
        if (++tries > 40) { tries = 0; emptyMaps.add(this.map.id); }
        continue;
      }
      tries = 0;
      bot.setActivity(`hunting for "${name}" (${job.need} to go)`);
      yield* this.fight(m);
      yield* this.loot();
    }

    // the hand-in: back to the NPC, Complete (a reward to pick: one for its job)
    bot.setActivity(`handing in "${name}"`);
    if (q.rewardItems.length && [2, 4].some((tab) => bot.freeSlots(tab) < 2)) yield* this.restock?.();
    const npc = yield* this.toNpc(q.end.npc, q.end.maps);
    if (!npc) return giveUp('could not get back to the NPC');
    yield* this.wait(rand(2, 5));
    const bit = jobBit(bot.stats.job || 0), gender = bot.def.gender ?? 0;
    const choices = q.choose.filter((c) => (!c.job || c.job & bit) && (c.gender === 2 || c.gender === gender));
    const choice = choices.length ? Math.floor(Math.random() * choices.length) : -1;
    this.questAnswer = null;
    bot.ch?.questAction(2, q.id, q.end.npc, this.body.pos, choice);
    for (let t = 0; bot.quests?.[q.id]?.status !== 2 && t < 6;) t += yield {};
    if (bot.quests?.[q.id]?.status !== 2) return giveUp('the NPC did not take it');
    bot.log(`finished the quest "${name}"${q.exp ? ` (+${q.exp} exp)` : ''}`);
    this.remember(null);
    if (bot.watched && Math.random() < 0.3) this.speak(['finally done', 'quest done :D', 'ez quest', 'done with that one'][Math.floor(Math.random() * 4)]);
    return true;
  }

  /** The quest it was on when it logged out, carried on (or null when it is gone or done). */
  questToResume(id) {
    const q = botQuests().find((x) => x.id === id);
    return q && this.bot.quests?.[id]?.status !== 2 ? this.doQuest(q) : null;
  }
};

export { mapName };
