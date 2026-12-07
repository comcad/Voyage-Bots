/**
 * Doing quests as a player does: a quest that fits its level and job, from an NPC not too far off; a word with the
 * NPC (reading its pages) and Accept; the monsters it asks for hunted where they live (and the items they drop picked
 * up); back to the NPC who takes it, and Complete. Kept as the bot's task, so one that logs out mid-quest carries on.
 */
import { startable, botQuests, countsFor, jobBit, QUEST_DOORS } from '../world/quests.mjs';
import { routeBetween } from '../world/route.mjs';
import { mobKind } from '../world/mobs.mjs';
import { mapName } from '../world/maps.mjs';
import { mapInfo } from '../world/mapinfo.mjs';
import { roomOn } from './brain.mjs';
import { TOWN_SCROLLS, scrollTakes } from '../world/scrolls.mjs';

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
  /** Whether it can get to a map without going through one whose monsters could kill it in a few touches (risky). */
  safeTo(to) {
    if (to === this.map.id) return true;
    const danger = this.dangerFor ? this.dangerFor() : (id) => this.risky(id);
    const keepOut = this.settings.keepOut || [], safe = (r) => !!r && r.every((h) => h.portal.tm === to || !danger(h.portal.tm));
    // (the plain way, or one round such maps, as travel takes it with few potions)
    if (safe(routeBetween(this.map.id, to, keepOut)) || (this.safeRoute && this.safeRoute(this.map.id, to, keepOut))) return true;
    // (or a return scroll it carries lands it where the rest of the way is safe: travel reads it on the way)
    return TOWN_SCROLLS.some((id) => {
      const at = this.bot.count(id) > 0 ? scrollTakes(id, this.map) : null;
      return at !== null && (at === to || safe(routeBetween(at, to, keepOut)));
    });
  }
  /** A quest whose NPCs and hunting maps it can get to that way (one of each kind's maps). */
  questSafe(q) {
    const any = (maps) => !maps.length || maps.some((m) => this.safeTo(m));
    return any(q.start.maps) && any(q.end.maps) && q.mobs.every((m) => any(m.maps)) && q.items.filter((i) => !i.given).every((i) => any(i.maps));
  }
  /** The nearest of some maps. */
  nearest(maps) {
    let best = null, bd = Infinity;
    for (const m of maps) { const d = this.hops(m); if (d < bd) { bd = d; best = m; } }
    return best;
  }
  /** How many are on a map on its channel now (bots and people), and how many its monsters make room for. */
  crowdAt(m) { const svc = this.bot.service; return svc?.crowdOn ? svc.crowdOn(m, this.bot.channel) : 0; }
  roomAt(m) { return roomOn({ mobSpawns: { length: mapInfo(m)?.n || 0 } }); }
  /**
   * Where to hunt a quest's monsters: the nearest of their maps with room for one more, as a player moves on from a
   * map others are already camping; with every one full, the nearest.
   */
  huntingMap(maps) {
    const open = maps.filter((m) => this.crowdAt(m) < this.roomAt(m));
    return this.nearest(open.length ? open : maps);
  }
  /** Whether the map it hunts on has more hunters than its monsters make room for, with another of `maps` that has room. */
  crowdedOut(maps) {
    const here = this.map.id;
    return this.crowdAt(here) > this.roomAt(here) + 1 && maps.some((m) => m !== here && this.crowdAt(m) < this.roomAt(m));
  }

  /**
   * A quest to do now: first one it has started that can be finished now (one that waited on others, or was left part
   * way); else one it can start, fits its level, and starts not far away; among the nearest few, any. `only(q)`: which
   * quests to think of at all. `inOrder`: strictly the nearest, and of those the one handed in nearest (a road that only
   * goes one way, as Maple Island's, leaves behind whatever it passes).
   */
  pickQuest(only = () => true, { inOrder = false } = {}) {
    const bot = this.bot, level = bot.stats.level || 1, job = bot.stats.job || 0;
    this.badQuests ??= new Set();
    const recs = bot.quests || {};
    const ready = botQuests().filter((q) => recs[q.id]?.status === 1 && only(q) && !this.badQuests.has(q.id) && !this.questLeft(q).some((l) => l.kind === 'quest')
      && q.end.maps.some((m) => this.hops(m) < Infinity));
    // (none it can only get to through monsters that would soon kill it: the low-level quests of a town past them)
    const safeReady = ready.find((q) => this.questSafe(q));
    if (safeReady) return safeReady;
    const options = startable(level, job, recs)
      // (not one asking for hundreds of kills: left to those who hunt there anyway)
      .filter((q) => only(q) && !this.badQuests.has(q.id) && q.lvmin >= level - 30 && this.questFits(q, level) && !q.mobs.some((m) => m.count > 300))
      .map((q) => ({ q, d: Math.min(...q.start.maps.map((m) => this.hops(m))) }))
      .filter((o) => o.d < 12)
      .sort((a, b) => a.d - b.d);
    // (the nearest dozen looked at for a safe way there, at most)
    let kept = 0;
    for (let n = 0; kept < options.length && n < 12; n++) { if (this.questSafe(options[kept].q)) kept++; else options.splice(kept, 1); }
    options.splice(kept);
    if (!options.length) return null;
    if (inOrder) {
      const endHops = (q) => Math.min(...q.end.maps.map((m) => this.hops(m)));
      return options.filter((o) => o.d === options[0].d).sort((a, b) => endHops(a.q) - endHops(b.q))[0].q;
    }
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
    // (other quests to be done first: not hunted here, it comes back to this one when they are)
    for (const e of q.endQuests || []) if ((this.bot.quests?.[e.id]?.status || 0) !== e.state) left.push({ kind: 'quest', id: e.id, maps: [], need: 1 });
    return left;
  }

  /**
   * A quest's script talked through, as its NPC's pages come: each answered yes / next / Accept, and a last page with
   * only a back button closed, as a player closes it (the server holds what the script did to the quest until the
   * talk is over, and an unfinished talk blocks the next). Sent with the quest window's scripted start (4) or end (5).
   */
  *questScript(action, q) {
    const bot = this.bot;
    this.talk = null;
    bot.ch?.questAction(action, q.id, action === 4 ? q.start.npc : q.end.npc, this.body.pos);
    let page = null;
    for (let t = 0; !this.talk && t < 5;) t += yield {};
    page = this.talk;
    for (let i = 0; page && i < 10; i++) {
      yield* this.wait(rand(1, 3));   // (reading it)
      const last = page.type === 0 && page.prev && !page.next;
      page = yield* this.answer(page, last ? -1 : 1, 0);
      if (last) break;
    }
  }
  /** What a quest's script asks it to use from the bag (Roger's Apple): used, and HP left to come back. */
  *useForQuest(q) {
    const bot = this.bot;
    for (const id of q.use || []) {
      const it = bot.combat.find(Math.floor(id / 1000000), (x) => x === id);
      if (!it) continue;
      yield* this.wait(rand(1.5, 4));
      bot.ch?.useItem(it.slot, it.id);
      bot.log(`used ${id} for the quest "${q.name}"`);
      yield* this.wait(rand(1, 2));
    }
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
    const near = this.npcSpot(npc);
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
      if (q.startScript) yield* this.questScript(4, q);
      else bot.ch?.questAction(1, q.id, q.start.npc, this.body.pos);
      for (let t = 0; !this.questAnswer && bot.quests?.[q.id]?.status !== 1 && t < 5;) t += yield {};
      if (bot.quests?.[q.id]?.status !== 1) return giveUp('the NPC did not give it');
      bot.log(`started the quest "${name}"`);
      yield* this.useForQuest(q);
    }
    // (one that waits on other quests: left started, and taken up again once they are done)
    if (this.questLeft(q).some((l) => l.kind === 'quest')) { bot.log(`the quest "${name}" waits on others first`); this.remember(null); return false; }

    // the hunting
    let tries = 0;
    const emptyMaps = new Set();   // (maps where none of them turned up)
    for (let left = this.questLeft(q).filter((l) => l.kind !== 'quest'); left.length; left = this.questLeft(q).filter((l) => l.kind !== 'quest')) {
      if (Date.now() > ends) return giveUp('taking too long');
      if (this.outOfSupplies?.() && this.needsShopping?.()) { yield* this.restock(); continue; }
      const job = left[0], maps = job.maps.filter((x) => !emptyMaps.has(x));
      if (!maps.length) return giveUp('none of those monsters about');
      // (a room the quest's own door leads into: through that door, the routes not knowing it)
      const door = QUEST_DOORS[q.id];
      if (door && maps.includes(door[2]) && this.map.id !== door[2]) {
        bot.setActivity(`going to hunt for "${name}"`);
        if ((this.map.id === door[0] || (yield* this.travel(door[0]))) && (yield* this.takePortal(door[1])) && this.map.id === door[2]) continue;
        if (++tries > 3) return giveUp('could not get through its door');
        continue;
      }
      // (on a map already full of hunters: on to one with room)
      const crowded = maps.includes(this.map.id) && this.crowdedOut(maps);
      if (crowded) bot.log(`too many hunting on ${this.map.name}: on to another map for "${name}"`);
      if (!maps.includes(this.map.id) || crowded) {
        const to = this.huntingMap(crowded ? maps.filter((x) => x !== this.map.id) : maps);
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
      const t0 = this.body.now;
      yield* this.fight(m);
      yield* this.loot();
      // (a fight that came to nothing at once, a monster it can't get at: a beat before the next look, not a spin)
      if (this.body.now === t0) yield* this.wait(rand(0.5, 1));
    }

    // (one handed in where it can't go yet - past a ship - is carried until it gets there)
    if (!q.end.maps.some((m) => this.hops(m) < Infinity)) { bot.log(`carrying the quest "${name}" on`); this.badQuests.add(q.id); this.remember(null); return false; }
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
    // (a script's end wants what it gave used, and its HP back: Roger's Apple)
    if (q.use?.length) yield* this.useForQuest(q);
    if (q.use?.length) for (let t = 0; (bot.stats.hp || 0) < Math.min(50, bot.stats.maxHp || 50) && t < 120; t += 2) yield* this.wait(2);
    if (q.endScript) yield* this.questScript(5, q);
    else bot.ch?.questAction(2, q.id, q.end.npc, this.body.pos, choice);
    for (let t = 0; bot.quests?.[q.id]?.status !== 2 && t < 6;) t += yield {};
    if (bot.quests?.[q.id]?.status !== 2) return giveUp('the NPC did not take it');
    bot.log(`finished the quest "${name}"${q.exp ? ` (+${q.exp} exp)` : ''}`);
    this.remember(null);
    return true;
  }

  /** The quest it was on when it logged out, carried on (or null when it is gone or done). */
  questToResume(id) {
    const q = botQuests().find((x) => x.id === id);
    return q && this.bot.quests?.[id]?.status !== 2 ? this.doQuest(q) : null;
  }
};

export { mapName };
