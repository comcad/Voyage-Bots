/**
 * Ludibrium's party quest (the server's LudiPQ event and its stage scripts), from a helper's side. Passes go to the
 * leader, who hands them to each stage's sign.
 *
 * 1  25 passes, one from each of the stage's monsters.
 * 2  15 passes from boxes; one box is a trap that puts the whole party in a room with four more (so it is broken
 *    last), climbed to its top and left.
 * 3  32 passes: the boxes each bring three monsters, and every monster drops one.
 * 4  6 passes from the monsters of the five dark rooms the stage's portals lead to.
 * 5  24 passes from the boxes of the six tall rooms, climbed to their top and left there.
 * 6  Up the rows of numbered boxes: on each row one box's portal leads up, the others back down (the way up is the
 *    map's own, as players learned it).
 * 7  The Rombots drop an item; put down on one of the three stones it brings Rombard, who drops a pass: 3 passes.
 * 8  Five members on the right five of nine boxes; the leader checks (as Kerning's ropes, platforms and barrels).
 * 9  A pass put down on the stone brings Alishar; his key goes to the leader. Then the bonus: boxes for a minute, and
 *    the prize at the exit.
 */
import { registerPq } from './index.mjs';
import { rand, chance } from '../bot/brain.mjs';
import { line } from '../bot/chat.mjs';
import { reactorDone } from '../world/reactors.mjs';
import { helpersHere, giveItems, standOnSpots, clearedSince, collect, watchSpots } from './common.mjs';

const PASS = 4001022, KEY = 4001023, ROMBOT_DROP = 4001156;
const TRAP = 2200002, STONE7 = 2201002, STONE9 = 2201003;
const EXIT_NPC = 2040035, OUT_NPC = 2040047, ENTRY_NPC = 2040034;
/** Each stage's sign (the leader hands it the passes), and how many passes it wants. */
const SIGN = { 1: 2040036, 2: 2040037, 3: 2040038, 4: 2040039, 5: 2040040, 7: 2040042, 8: 2040043, 9: 2040044 };
const PASSES = { 1: 25, 2: 15, 3: 32, 4: 6, 5: 24, 7: 3 };
const FIRST = 922010100;
const ROOMS = { 4: ['in01', 'in02', 'in03', 'in04', 'in05'], 5: ['in01', 'in02', 'in03', 'in04', 'in05', 'in06'] };

function stageOf(id) {
  if (id === 922011000) return 'bonus';
  if (id === 922011100) return 'exit';
  if (id === 922010000) return 'out';
  if (id === 922010201) return 'trap';
  if (id >= 922010401 && id <= 922010405) return 'room4';
  if (id >= 922010501 && id <= 922010506) return 'room5';
  if (id >= FIRST && id <= 922010900 && id % 100 === 0) return (id - FIRST) / 100 + 1;
  return null;
}
const stageMap = (n) => FIRST + (n - 1) * 100;
/** The map's areas as the stage's sign counts who stands in them (java.awt.Rectangle: x, y, width, height). */
const areaRects = (map) => map.areas.map((a) => ({ x: a.x1, y: a.y1, w: a.x2 - a.x1, h: a.y2 - a.y1 }));

/** The boxes left to break here (those a hit breaks; not the trap unless asked, not the stones items go on). */
function boxes(bot, withTrap = false) {
  return [...bot.reactors.values()].filter((r) => !r.kind.item && r.kind.hits > 0 && !reactorDone(r) && (withTrap || r.id !== TRAP));
}
const nearest = (list, b) => list.sort((p, q) => Math.hypot(p.x - b.x, (p.y - b.y) * 1.5) - Math.hypot(q.x - b.x, (q.y - b.y) * 1.5))[0] || null;

const lpq = {
  name: 'Ludibrium PQ',
  stageOf(mapId) { const s = stageOf(mapId); return s ? { quest: 'lpq', stage: s } : null; },

  // (not got up by the bots themselves: stage 5's first room can't be climbed out of yet)
  // (gather: its helpers come by train from Orbis, or from all over Ludibrium; eight minutes was not enough for five)
  // (six: stage 8 wants five on its boxes while the leader checks)
  info: { key: 'lpq', name: 'Ludibrium PQ', short: 'LPQ', levels: [35, 50], party: [6, 6], recruit: 221024500, npc: ENTRY_NPC, auto: false, gather: { most: 900, settle: 300 } },

  /**
   * The leader's part: each stage's passes to its sign; stage 6 climbed; stage 8 the sign asked whenever the others
   * call for a check; stage 9 Alishar's key to the sign; then the bonus and the prize at the exit. { ok, reached, why }.
   */
  *lead(brain) {
    const bot = brain.bot;
    const sign = function* (n) { const p = yield* brain.talkTo(SIGN[n], 120); if (p) yield* brain.answer(p, 1); return p; };
    // (stage 2's trap takes everyone into its room: up and out at its top, as players do; the passes come after)
    const trap = function* () { if (brain.map.id !== 922010201) return 0; yield* brain.waitFor(rand(4, 8)); yield* brain.takePortal('out00'); return 30; };
    let reached = 0;
    for (let n = 1; n <= 9; n++) {
      for (let t = 0; brain.map.id !== stageMap(n); ) {
        if (brain.map.id >= 922011000 && brain.map.id <= 922011100) break;
        if (!stageOf(brain.map.id) || brain.map.id === 922010000) return { ok: false, reached, why: `out of the quest after stage ${reached}` };
        t += yield* brain.waitFor(1);
        if (t > 150) return { ok: false, reached, why: `stage ${n} didn't open` };
      }
      if (brain.map.id >= 922011000) break;
      reached = n;
      bot.setActivity(`leading the Ludibrium PQ: stage ${n}`);
      bot.log(`Ludibrium PQ stage ${n}`);
      if (PASSES[n]) {
        yield* sign(n);
        const ok = yield* collect(brain, PASS, PASSES[n], 1500, { reach: 300, roam: true, before: trap });
        bot.log(`stage ${n}: ${bot.count(PASS)}/${PASSES[n]} passes${ok ? '' : ' (not all)'}`);
        if (brain.map.id === 922010201) { yield* brain.takePortal('out00'); yield* brain.waitFor(2); }
        if (!ok) return { ok: false, reached, why: `stage ${n}: not all the passes` };
        yield* sign(n);
      } else if (n === 6) {
        for (let tries = 0; tries < 4 && brain.map.id === stageMap(6); tries++) yield* brain.takePortal('next00');
        continue;
      } else if (n === 8) {
        yield* sign(8);
        const ok = yield* watchSpots(brain, SIGN[8], stageMap(8), areaRects(brain.map), 5, { most: 1800, done: (text) => /hurry/i.test(text) });
        if (!ok) return { ok: false, reached, why: 'stage 8 not solved' };
      } else if (n === 9) {
        yield* sign(9);
        // (Alishar's: not roaming after him - the leader down ends the quest for everyone)
        const ok = yield* collect(brain, KEY, 1, 1500, { reach: 300 });
        if (!ok) return { ok: false, reached, why: "stage 9: no key from Alishar" };
        yield* sign(9);
        // (the quest is cleared: the bonus and the prize are left, and a run cut short there counts as done)
        if (brain.run) brain.run.cleared = true;
        for (let t = 0; t < 20 && brain.map.id === stageMap(9);) t += yield* brain.waitFor(1);
        break;
      }
      yield* brain.waitFor(rand(1.5, 3));
      for (let tries = 0; tries < 3 && brain.map.id === stageMap(n); tries++) yield* brain.takePortal('next00');
    }
    // the bonus (a minute of boxes), then the prize at the exit
    for (let t = 0; t < 150 && brain.map.id !== 922011100;) {
      if (brain.map.id === 922011000) { const box = boxes(bot)[0]; if (box) { yield* brain.breakReactor(box, 10); t += 10; continue; } if (bot.combat.drops(500).length) { yield* brain.loot(500); t += 3; continue; } }
      t += yield* brain.waitFor(1);
    }
    if (brain.map.id === 922011100) {
      yield* brain.waitFor(rand(3, 6));
      let p = yield* brain.talkTo(EXIT_NPC, 60);
      for (let i = 0; p && i < 3; i++) p = yield* brain.answer(p, 1);
      return { ok: true, reached: 9, why: 'cleared' };
    }
    return { ok: false, reached, why: `ended after stage ${reached}` };
  },

  *run(brain, lead, s) {
    const bot = brain.bot;
    brain.noLoot = null;
    bot.setActivity(`Ludibrium PQ ${typeof s.stage === 'number' ? `stage ${s.stage}` : s.stage}`);
    switch (s.stage) {
      case 1: case 3: yield* this.collect(brain, lead, stageMap(s.stage)); break;
      case 2: { const h = helpersHere(brain, lead); yield* this.collect(brain, lead, stageMap(2), { trap: h.length > 0 && h[h.length - 1].id === bot.charId }); break; }
      case 'trap': case 'room4': case 'room5': yield* this.room(brain, lead); break;
      case 4: case 5: yield* this.rooms(brain, lead, s.stage); break;
      case 6: yield* this.climb(brain, lead); break;
      case 7: yield* this.stage7(brain, lead); break;
      case 8: yield* this.stage8(brain, lead); break;
      case 9: yield* this.stage9(brain, lead); break;
      case 'bonus': yield* this.bonus(brain); break;
      case 'exit': yield* this.talkOut(brain, EXIT_NPC, 922011100); break;
      default: yield* this.talkOut(brain, OUT_NPC, 922010000);
    }
  },

  /**
   * The passes of a stage of monsters and boxes: the nearest box broken or monster fought, what drops picked up, and
   * the passes taken to the leader when it has a few or nothing is left to do; until the stage clears.
   */
  *collect(brain, lead, mapId, { trap = false } = {}) {
    const bot = brain.bot, since = Date.now();
    yield* brain.wait(rand(1, 2.5));
    while (brain.map.id === mapId && !clearedSince(brain, since)) {
      if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
      const box = nearest(boxes(bot), brain.body), m = brain.pickMob();
      const work = !!(box || m);
      if (bot.count(PASS) >= 5 || (bot.count(PASS) > 0 && !work)) { bot.setActivity('LPQ: passes to the leader'); yield* giveItems(brain, lead, PASS, 'pass'); continue; }
      if (m && (!box || Math.hypot(m.x - brain.body.x, m.y - brain.body.y) < Math.hypot(box.x - brain.body.x, box.y - brain.body.y))) {
        bot.setActivity('LPQ: fighting for passes'); yield* brain.fight(m, 20); yield* brain.loot(300); continue;
      }
      if (box) {
        bot.setActivity('LPQ: breaking boxes');
        if (!(yield* brain.breakReactor(box))) box.skip = (box.skip || 0) + 1;
        if (box.skip > 1) box.state = box.kind.hits;   // (one it can't get to is left to the others)
        yield* brain.wait(rand(0.3, 0.7));
        continue;
      }
      // the trap last of all (it takes the whole party into its room), by the one whose part it is
      const trapBox = trap && [...bot.reactors.values()].find((r) => r.id === TRAP && !reactorDone(r));
      if (trapBox) trapBox.tries ??= 0;
      if (trapBox && bot.count(PASS) === 0) {
        bot.setActivity('LPQ: the trap box, for the room behind it');
        brain.speak(chance(0.5) ? 'trap box now, everyone in' : 'breaking the trap', { party: true });
        if (!(yield* brain.breakReactor(trapBox)) && ++trapBox.tries >= 3) trapBox.state = trapBox.kind.hits;
        yield* brain.wait(2);
        continue;
      }
      // a pass lying anywhere it can get to (one that fell from a ledge, or far from whoever made it drop)
      if (bot.combat.drops(3000, 5000).some((d) => d.id === PASS)) { bot.setActivity('LPQ: fetching a pass'); yield* brain.loot(3000, 60, 5000, (d) => d.id === PASS); continue; }
      if (process.env.VB_DEBUG) bot.log(`debug: idle on stage; monsters ${bot.mobs.list.size} (${[...bot.mobs.values()].map((q) => `${q.id}@${Math.round(q.x)},${Math.round(q.y)}`).slice(0, 4).join(' ')}), boxes ${boxes(bot, true).length}, drops ${[...bot.drops.values()].map((d) => `${d.id}@${d.x},${d.y}`).slice(0, 4).join(' ')}`);
      // nothing left for it here: with the leader until the stage clears
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== mapId || clearedSince(brain, since) || !!brain.pickMob() || boxes(bot).length > 0 || bot.combat.drops(400).length > 0 || bot.combat.drops(3000, 5000).some((d) => d.id === PASS) });
    }
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== mapId });
  },

  /**
   * A room off a stage (the trap of stage 2, the dark rooms of 4, the tall rooms of 5): emptied, its passes to the
   * leader when the leader is in it too (the trap takes everyone), then left by its exit.
   */
  *room(brain, lead) {
    const bot = brain.bot, here = brain.map.id;
    brain.done ??= new Set();
    yield* brain.wait(rand(0.8, 1.5));
    // (what is in it shows a moment after arriving)
    for (let w = 0; w < 3 && !bot.mobs.list.size && !boxes(bot).length; w++) yield* brain.wait(1);
    for (let t = 0; brain.map.id === here && t < 60; t++) {
      if (bot.combat.drops(500, 300).length) { yield* brain.loot(500, 12, 300); continue; }
      const m = brain.pickMob();
      if (m) { bot.setActivity('LPQ: clearing a room'); yield* brain.fight(m, 25); yield* brain.loot(400); continue; }
      const box = nearest(boxes(bot), brain.body);
      if (box) { bot.setActivity('LPQ: boxes in a room'); if (!(yield* brain.breakReactor(box))) box.state = box.kind.hits; continue; }
      break;
    }
    if (brain.map.id !== here) return;
    if (bot.count(PASS) > 0 && [...bot.others.values()].some((o) => o.id === lead.id)) yield* giveItems(brain, lead, PASS, 'pass');
    // done (only with nothing left in it: one it couldn't finish is left for another go), out by the nearest way back
    const exits = brain.map.portals.filter((p) => /^out/.test(p.pn)).sort((p, q) => Math.hypot(p.x - brain.body.x, p.y - brain.body.y) - Math.hypot(q.x - brain.body.x, q.y - brain.body.y));
    if (!bot.mobs.list.size && !boxes(bot).length) brain.done.add(here);
    else bot.log(`left a room with ${bot.mobs.list.size} monsters (${[...bot.mobs.values()].map((q) => `${q.id}@${Math.round(q.x)},${Math.round(q.y)}`).join(' ')}) and ${boxes(bot).length} boxes; me at ${Math.round(brain.body.x)},${Math.round(brain.body.y)}`, 'warn');
    bot.setActivity('LPQ: back from a room');
    for (const p of exits) if (yield* brain.takePortal(p.pn)) return;
    yield* brain.wait(3);
  },

  /**
   * Stages 4 and 5: the rooms shared out by name (the first bot the first room, and so on round), each one entered,
   * emptied and left; the passes to the leader between rooms; then any room nobody has done.
   */
  *rooms(brain, lead, stage) {
    const bot = brain.bot, mapId = stageMap(stage), since = Date.now(), list = ROOMS[stage];
    brain.done ??= new Set();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === mapId && !clearedSince(brain, since)) {
      if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
      if (bot.count(PASS) > 0) { bot.setActivity('LPQ: passes to the leader'); yield* giveItems(brain, lead, PASS, 'pass'); continue; }
      const helpers = helpersHere(brain, lead), me = Math.max(0, helpers.findIndex((h) => h.id === bot.charId)), n = Math.max(1, helpers.length);
      // the rooms done by any of the party's bots, and the ones they are in
      const done = new Set(), busy = new Set();
      for (const o of bot.service?.bots?.values?.() || []) {
        if (o.party?.id !== bot.party?.id) continue;
        for (const id of o.brain?.done || []) done.add(id);
        if (o !== bot && stageOf(o.map?.id) === `room${stage}`) busy.add(o.map.id);
      }
      const roomOf = (pn) => brain.map.portalByName(pn)?.tm;
      const left = list.filter((pn) => !done.has(roomOf(pn)));
      const next = left.find((pn, i) => list.indexOf(pn) % n === me) || left.find((pn) => !busy.has(roomOf(pn)));
      if (!next) { yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== mapId || clearedSince(brain, since) || bot.count(PASS) > 0 }); continue; }
      bot.setActivity(`LPQ: to the room at ${next}`);
      if (!(yield* brain.takePortal(next))) { brain.done.add(roomOf(next)); continue; }
      return;   // (the room runs as its own stage; back here, this starts again)
    }
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== mapId });
  },

  /** Stage 6: up the boxes to the top by the portals that lead up, and through the way out there. */
  *climb(brain, lead) {
    const bot = brain.bot;
    bot.setActivity('LPQ: up the numbered boxes');
    yield* brain.wait(rand(1, 3));
    if (chance(0.4)) brain.speak(chance(0.5) ? '133 221 333 123 111' : 'follow me up', { party: true });
    for (let tries = 0; tries < 4 && brain.map.id === stageMap(6); tries++) if (yield* brain.takePortal('next00')) return;
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== stageMap(6) });
  },

  /**
   * Stage 7: the Rombots fought for what they drop; that put down on a stone not yet used brings Rombard, fought for
   * his pass; the passes to the leader.
   */
  *stage7(brain, lead) {
    const bot = brain.bot, mapId = stageMap(7), since = Date.now();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === mapId && !clearedSince(brain, since)) {
      if (bot.combat.drops(450, 200).length) { yield* brain.loot(450, 8, 200); continue; }
      if (bot.count(ROMBOT_DROP) > 0) {
        const stone = nearest([...bot.reactors.values()].filter((r) => r.id === STONE7 && r.state === 0 && !r.claimed), brain.body);
        if (stone) { stone.claimed = Date.now(); bot.setActivity('LPQ: the Rombot part on a stone'); yield* brain.dropOnReactor(stone, ROMBOT_DROP, 60); continue; }
      }
      if (bot.count(PASS) > 0) { yield* giveItems(brain, lead, PASS, 'pass'); continue; }
      const m = brain.pickMob();
      if (m) { bot.setActivity('LPQ: fighting the Rombots'); yield* brain.fight(m, 25); yield* brain.loot(400); continue; }
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== mapId || clearedSince(brain, since) || !!brain.pickMob() || bot.combat.drops(450, 200).length > 0 });
    }
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== mapId });
  },

  /** Stage 8: five on the right five of the nine boxes (the map's areas). */
  *stage8(brain, lead) {
    const map = brain.map;
    const spots = map.areas.map((a) => {
      const x = Math.round((a.x1 + a.x2) / 2), f = map.fh.below(x, a.y1, Math.max(40, a.y2 - a.y1 + 20));
      return { x, y: f ? Math.round(f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / ((f.x2 - f.x1) || 1)) : a.y2 };
    });
    yield* standOnSpots(brain, lead, { mapId: stageMap(8), spots, count: 5, word: 'box', stand: (spot) => brain.walk(spot.x, spot.y, 4, 40), rects: areaRects(map) });
  },

  /**
   * Stage 9: the monster's pass put down on the stone (whoever has it), then everyone on Alishar; his key to the
   * leader.
   */
  *stage9(brain, lead) {
    const bot = brain.bot, mapId = stageMap(9), since = Date.now();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === mapId && !clearedSince(brain, since)) {
      if (bot.combat.drops(500, 250).length) { yield* brain.loot(500, 8, 250); continue; }
      if (bot.count(KEY) > 0) { yield* giveItems(brain, lead, KEY, 'key'); continue; }
      const stone = [...bot.reactors.values()].find((r) => r.id === STONE9 && r.state === 0);
      if (stone && bot.count(PASS) > 0 && !stone.claimed) { stone.claimed = Date.now(); bot.setActivity('LPQ: the pass on the stone'); brain.speak(chance(0.5) ? 'summoning alishar' : 'get ready', { party: true }); yield* brain.dropOnReactor(stone, PASS, 60); continue; }
      const m = brain.pickMob();
      if (m) { bot.setActivity(m.kind.boss ? 'LPQ: fighting Alishar' : 'LPQ: fighting'); yield* brain.fight(m, 30); yield* brain.loot(450); continue; }
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== mapId || clearedSince(brain, since) || !!brain.pickMob() || bot.combat.drops(500, 250).length > 0 });
    }
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== mapId });
  },

  /** The bonus: its boxes broken and what they spill picked up, until the minute is over. */
  *bonus(brain) {
    const bot = brain.bot;
    if (chance(0.6)) brain.speak(line('pqDone', {}, bot.name), { party: true });
    while (brain.map.id === 922011000) {
      if (bot.combat.drops(350).length) { yield* brain.loot(350); continue; }
      const box = nearest(boxes(bot), brain.body);
      if (box) { bot.setActivity('LPQ: bonus boxes'); if (!(yield* brain.breakReactor(box, 15))) box.state = box.kind.hits; continue; }
      yield* brain.wait(1);
    }
  },

  /** The prize at the exit (or the way back after a failed run): the NPC, then the recruiting floor. */
  *talkOut(brain, npc, mapId) {
    yield* brain.wait(rand(2, 5));
    for (let tries = 0; tries < 3 && brain.map.id === mapId; tries++) {
      let page = yield* brain.talkTo(npc, 60);
      for (let i = 0; page && i < 3 && brain.map.id === mapId; i++) page = yield* brain.answer(page, 1);
      yield* brain.wait(3);
    }
  },
};

registerPq(lpq);
export default lpq;
