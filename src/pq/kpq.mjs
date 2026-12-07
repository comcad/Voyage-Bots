/**
 * Kerning City's party quest (the server's KerningPQ event, Cloto's and Lakelis' scripts), from a helper's side: the
 * leader is the player who asked the bots along; the bots do what each stage needs of the other members.
 *
 * 1  Cloto asks each member a question; the answer is how many coupons to bring. Coupons drop from the stage's
 *    monsters. The right number gets a pass, which goes to the leader (dropped at their feet).
 * 2-4  Three members on the right three of the ropes (2), platforms (3) or barrels (4); the leader asks Cloto whether
 *    it is right. Nobody knows the answer: the bots work through the combinations in one order they all share,
 *    going on to the next each time the stage shows it was wrong, and tell the leader when to check.
 * 5  The monsters drop passes; they go to the leader, who needs ten. Then Cloto's prize and the bonus stage.
 */
import { registerPq } from './index.mjs';
import { rand, chance } from '../bot/brain.mjs';
import { line } from '../bot/chat.mjs';
import { membersHere, giveItems, standOnSpots, collect, watchSpots } from './common.mjs';

const LAKELIS = 9020000, CLOTO = 9020001, NELLA = 9020002, COUPON = 4001007, PASS = 4001008;
const STAGES = { 103000800: 1, 103000801: 2, 103000802: 3, 103000803: 4, 103000804: 5, 103000805: 'bonus', 103000890: 'exit' };
/** Stage 1's questions, by words in them, and their answers. */
const QUESTIONS = [
  [/STR.*warrior/i, 35], [/INT.*magician/i, 20], [/DEX.*bowman/i, 25], [/DEX.*thief/i, 25],
  [/2nd job/i, 30], [/level.*magician/i, 8], [/level.*warrior/i, 10],
];
/** Where to stand for each answer spot (Cloto's rectangles): ropes [x, top, bottom], platforms and barrels [x, y]. */
const SPOTS = {
  2: [{ rope: -753, top: -132, bottom: 86 }, { rope: -719, top: -340, bottom: -174 }, { rope: -584, top: -326, bottom: -176 }, { rope: -481, top: -181, bottom: 41 }],
  // (each the middle of its rectangle, at its top: the floor found under that is the platform's or barrel's own)
  3: [{ x: 678, y: -180 }, { x: 861, y: -117 }, { x: 1028, y: -180 }, { x: 946, y: -238 }, { x: 772, y: -238 }],
  4: [{ x: 927, y: -236 }, { x: 894, y: -184 }, { x: 963, y: -184 }, { x: 862, y: -132 }, { x: 927, y: -132 }, { x: 998, y: -132 }],
};
const SPOT_WORDS = { 2: 'rope', 3: 'platform', 4: 'barrel' };
/** Cloto's rectangles for the same spots, as its script counts who stands where: { x, y, w, h }. */
const RECTS = {
  2: [[-755, -132, 4, 218], [-721, -340, 4, 166], [-586, -326, 4, 150], [-483, -181, 4, 222]],
  3: [[608, -180, 140, 50], [791, -117, 140, 45], [958, -180, 140, 50], [876, -238, 140, 45], [702, -238, 140, 45]],
  4: [[910, -236, 35, 5], [877, -184, 35, 5], [946, -184, 35, 5], [845, -132, 35, 5], [910, -132, 35, 5], [981, -132, 35, 5]],
};
for (const k of Object.keys(RECTS)) RECTS[k] = RECTS[k].map(([x, y, w, h]) => ({ x, y, w, h }));

const kpq = {
  name: 'Kerning PQ',
  // (bots get four together, though three may go in: with three the leader would have to hold a rope or a platform
  // too, and check with Cloto from there)
  // (waitAt: the floor in front of the sewer pipes, below Lakelis, where those looking for a party wait about)
  info: { key: 'kpq', name: 'Kerning PQ', short: 'KPQ', levels: [21, 30], party: [4, 4], recruit: 103000000, npc: LAKELIS, auto: true, waitAt: { x1: -1020, x2: -690, y: 486 } },
  stageOf(mapId) { const s = STAGES[mapId]; return s ? { quest: 'kpq', stage: s } : null; },

  /**
   * The leader's part: stage 1 a pass from each of the others, handed to Cloto; stages 2-4 Cloto asked whenever the
   * others call for a check; stage 5 ten passes to Cloto. Then the prize (Cloto again, as everyone does), a few
   * minutes of the bonus stage, and out through Nella. Returns { ok, reached, why }.
   */
  *lead(brain) {
    const bot = brain.bot;
    let reached = 0;
    for (const s of [1, 2, 3, 4, 5]) {
      const mapId = 103000800 + s - 1;
      for (let t = 0; brain.map.id !== mapId; ) {
        if (!STAGES[brain.map.id] || brain.map.id === 103000890) return { ok: false, reached, why: `out of the quest after stage ${reached}` };
        t += yield* brain.waitFor(1);
        if (t > 150) return { ok: false, reached, why: `stage ${s} didn't open` };
      }
      reached = s;
      bot.setActivity(`leading the Kerning PQ: stage ${s}`);
      bot.log(`Kerning PQ stage ${s}`);
      if (s === 1) {
        // (a pass from each of the others; meanwhile it fights near where it stands: its kills drop coupons too)
        const ok = yield* this.leadStage1(brain);
        bot.log(`stage 1: ${bot.count(PASS)} passes${ok ? '' : ' (not all)'}`);
        const p = yield* brain.talkTo(CLOTO, 120);
        if (p) yield* brain.answer(p, 1);
      } else if (s <= 4) {
        const p = yield* brain.talkTo(CLOTO, 120);
        if (p) yield* brain.answer(p, 1);
        const ok = yield* watchSpots(brain, CLOTO, mapId, RECTS[s], 3, { most: 900, done: (text) => /hurry on to the next stage/i.test(text) });
        if (!ok) return { ok: false, reached, why: `stage ${s} not solved` };
      } else {
        if (bot.count(PASS) === 0 && bot.freeSlots(4) < 1) yield* brain.makeRoom?.(4, 1, 'the passes', [PASS]);
        const ok = yield* collect(brain, PASS, 10, 900, { reach: 500, roam: true });
        bot.log(`stage 5: ${bot.count(PASS)} passes${ok ? '' : ' (not all)'}`);
        if (!ok) return { ok: false, reached, why: 'stage 5: not ten passes' };
        let p = yield* brain.talkTo(CLOTO, 120);
        if (p) yield* brain.answer(p, 1);
        yield* brain.waitFor(rand(2, 4));
        // the prize, and on to the bonus stage
        p = yield* brain.talkTo(CLOTO, 60);
        if (p) { bot.log('the prize from Cloto'); yield* brain.answer(p, 1); }
        // (the quest is cleared: what is left is the bonus stage, and a run cut short there counts as done)
        if (brain.run) brain.run.cleared = true;
        continue;
      }
      yield* brain.waitFor(rand(1.5, 3));
      for (let tries = 0; tries < 3 && brain.map.id === mapId; tries++) yield* brain.takePortal('next00');
    }
    for (let t = 0; brain.map.id !== 103000805 && brain.map.id === 103000804 && t < 30; ) t += yield* brain.waitFor(1);
    if (brain.map.id === 103000805) {
      // the bonus stage: a few minutes' hunting, then Nella
      bot.setActivity('Kerning PQ: the bonus stage');
      if (chance(0.5)) brain.speak(line('pqDone', {}, bot.name), { party: true });
      const until = Date.now() + rand(150, 270) * 1000;
      while (brain.map.id === 103000805 && Date.now() < until) {
        const m = brain.pickMob();
        if (m) { yield* brain.fight(m, 20); yield* brain.loot(300); } else yield* brain.wait(2);
      }
      for (let tries = 0; tries < 3 && brain.map.id === 103000805; tries++) { const page = yield* brain.talkTo(NELLA, 60); if (page) yield* brain.answer(page, 1); yield* brain.wait(3); }
    }
    if (brain.map.id === 103000890) yield* this.leave(brain);
    return { ok: true, reached: 5, why: 'cleared' };
  },

  /**
   * The leader's stage 1: a pass from each of the others, picked up wherever it lies (dropped at its feet by a bot, or
   * by a person anywhere about); meanwhile it hunts the stage's monsters as the others do, at a spawn spot of its own,
   * leaving the coupons to them. (It stood where it came in, fighting only what came within reach of it there: the
   * monsters are all up the map.) True when it has the passes.
   */
  *leadStage1(brain) {
    // (how many: the party on the stage less the leader, until Cloto says otherwise - a member who died or left
    // changes it)
    const bot = brain.bot, b = brain.body, since = Date.now(), need = () => brain.kpqPasses || membersHere(brain).length - 1;
    let logged = Date.now();
    brain.noLoot = new Set([COUPON]); brain.kpqPasses = 0; brain.clotoAt = Date.now();
    try {
      while (brain.map.id === 103000800 && Date.now() - since < 900000) {
        if (bot.count(PASS) >= need()) return true;
        if (bot.count(PASS) === 0 && bot.freeSlots(4) < 1) yield* brain.makeRoom?.(4, 1, 'the passes', [PASS, COUPON]);
        if (Date.now() - logged > 60000) { logged = Date.now(); bot.log(`stage 1: ${bot.count(PASS)} of ${need()} passes; ${bot.freeSlots(4)} etc slots free`); }
        // a pass lying about, the nearest first
        const d = [...bot.drops.values()].filter((x) => x.id === PASS && (x.tried || 0) < 6).sort((x, y) => Math.hypot(x.x - b.x, x.y - b.y) - Math.hypot(y.x - b.x, y.y - b.y))[0];
        if (d) {
          const had = bot.count(PASS);
          if (!(yield* brain.walk(d.x, d.y, 6, 30))) { d.tried = (d.tried || 0) + 1; yield* brain.wait(0.5); continue; }
          b.flush();
          yield* brain.wait(rand(0.4, 0.7));
          bot.combat.pickup(d);
          for (let t = 0; t < 1.5 && bot.count(PASS) === had; ) t += yield* brain.waitFor(0.25);
          if (bot.count(PASS) > had) bot.log(`picked up a pass (${bot.count(PASS)} of ${need()})`);
          continue;
        }
        // passes in hand and none lying about: handed in to see, now and then, as a leader does - Cloto clears the
        // stage, or says how many it takes (one held them for the stage's full quarter of an hour, sure it was short)
        if (bot.count(PASS) > 0 && Date.now() - brain.clotoAt > 75000) {
          brain.clotoAt = Date.now();
          const p = yield* brain.talkTo(CLOTO, 90), text = (p?.text || '').replace(/#\w/g, '');
          if (p) yield* brain.answer(p, 1);
          if (/gathered up|congratulations|hurry on to the next stage/i.test(text)) { bot.log(`stage 1: Cloto took the passes`); return true; }
          const m = /total of (\d+)/i.exec(text);
          if (m) brain.kpqPasses = Number(m[1]);
          bot.log(`stage 1: Cloto wants ${m ? m[1] : 'more'} passes; it has ${bot.count(PASS)}`);
          continue;
        }
        // the monsters meanwhile, a short while at a time: back for a pass soon after one is dropped
        const spots = brain.campSpots();
        if (spots.length) {
          brain.leadSpot ??= Math.floor(Math.random() * Math.min(3, spots.length));
          if (!(yield* brain.camp(spots[brain.leadSpot % spots.length], 8))) brain.leadSpot++;
        } else { const m = brain.pickMob(); if (m) { yield* brain.fight(m, 8); yield* brain.loot(300); } else yield* brain.wait(1.5); }
      }
      return bot.count(PASS) >= need();
    } finally { brain.noLoot = null; }
  },

  *run(brain, lead, s) {
    const bot = brain.bot;
    // (on stage 1 the passes come from Cloto and lie on the floor only on their way to the leader: nobody else takes them)
    brain.noLoot = s.stage === 1 ? new Set([PASS]) : null;
    bot.setActivity(`Kerning PQ stage ${s.stage}`);
    if (s.stage === 1) yield* this.stage1(brain, lead);
    else if (s.stage === 2 || s.stage === 3 || s.stage === 4) yield* this.spots(brain, lead, s.stage);
    else if (s.stage === 5) yield* this.stage5(brain, lead);
    else if (s.stage === 'bonus') yield* this.bonus(brain, lead);
    else yield* this.leave(brain);
  },

  /** The exit map has no portals: Nella takes you back to Kerning City. */
  *leave(brain) {
    yield* brain.wait(rand(2, 5));
    for (let tries = 0; tries < 3 && brain.map.id === 103000890; tries++) {
      const page = yield* brain.talkTo(NELLA, 60);
      if (page) yield* brain.answer(page, 1);
      yield* brain.wait(3);
    }
  },

  /** Hands passes to the leader (dropped at their feet). */
  *givePasses(brain, lead) { yield* giveItems(brain, lead, PASS, 'pass'); },

  *stage1(brain, lead) {
    const bot = brain.bot;
    let answer = null, passed = bot.count(PASS) > 0;
    brain.roomTried = false; brain.kpqSaid = Date.now();
    yield* brain.wait(rand(1, 3));
    while (!passed && brain.map.id === 103000800) {
      // Cloto's question (asked again if the first talk got nothing)
      if (answer === null) {
        const page = yield* brain.talkTo(CLOTO);
        if (page) {
          if (/hand the pass to your party leader/i.test(page.text)) { passed = true; break; }
          const q = QUESTIONS.find(([re]) => re.test(page.text));
          if (q) {
            answer = q[1]; brain.kpqNeed = answer; bot.log(`Cloto wants ${answer} coupons`); brain.speak(`i need ${answer}`, { party: true });
            // (what it needs, known to the party's other bots whatever their thread; their coupons dropped for it taken)
            const need = answer;
            brain.partyNeed = { item: COUPON, need };
            brain.wantsFromParty = (id) => id === COUPON && bot.count(PASS) === 0 && bot.count(COUPON) < need;
          }
          yield* brain.answer(page, 1);
        }
        if (answer === null) { yield* brain.wait(3); continue; }
      }
      const have = bot.count(COUPON);
      if (have < answer) {
        bot.setActivity(`KPQ: coupons ${have}/${answer}`);
        // (room for them first: a full etc tab takes none)
        if (have === 0 && bot.freeSlots(4) < 1 && !brain.roomTried) { brain.roomTried = true; yield* brain.makeRoom?.(4, 1, 'the coupons', [COUPON, PASS]); continue; }
        if (Date.now() - (brain.kpqSaid || 0) > 60000) {
          brain.kpqSaid = Date.now();
          const near = [...bot.mobs.values()].filter((m) => Math.abs(m.x - brain.body.x) < 600 && Math.abs(m.y - brain.body.y) < 300).length;
          bot.log(`stage 1: ${have} of ${answer} coupons; ${bot.freeSlots(4)} etc slots free; ${bot.mobs.size} monsters on the map, ${near} near; HP ${bot.stats.hp}/${bot.stats.maxHp}, ${bot.combat.potionCount()} potions`);
        }
        if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
        // the coupons the others brought it: left where it was, and it may have moved on since
        const gift = this.giftTest(brain);
        if (gift && bot.combat.drops(2000, 2000).some(gift)) { yield* brain.loot(2000, 60, 2000, gift); continue; }
        // a spawn cluster of its own (the party spreads over the best ones, by name), fought at for a while
        const spots = brain.campSpots();
        if (spots.length) {
          const bots = membersHere(brain).filter((m) => m.id !== lead.id).map((m) => m.name);
          // (a spot it can't get to is given up for the next one along)
          brain.campShift ??= 0;
          const mine = spots[(Math.max(0, bots.indexOf(bot.name)) + brain.campShift) % Math.min(spots.length, Math.max(1, bots.length) + brain.campShift)];
          if (!(yield* brain.camp(mine, 20))) {
            brain.campShift++;
            bot.log('could not reach its spot; trying another');
            // (every spot tried: hunting whatever is nearest instead, for a while)
            if (brain.campShift > spots.length) { for (let i = 0; i < 6; i++) { const m = brain.pickMob(); if (m) { yield* brain.fight(m, 15); yield* brain.loot(300); } } brain.campShift = 0; }
          }
        } else { const m = brain.pickMob(); if (m) { yield* brain.fight(m, 20); yield* brain.loot(300); } else yield* brain.wait(1.5); }
        continue;
      }
      // more than the answer: the rest are dropped (the count must be exact)
      if (have > answer) {
        const it = bot.combat.find(4, (id) => id === COUPON);
        if (it) bot.ch?.moveItem(4, it.slot, 0, Math.min(it.qty || 1, have - answer));
        yield* brain.wait(1);
        continue;
      }
      const page = yield* brain.talkTo(CLOTO);
      if (page) yield* brain.answer(page, 1);
      yield* brain.wait(1.5);
      if (bot.count(PASS) > 0) { passed = true; brain.kpqNeed = 0; bot.log('got a pass from Cloto'); }
      else if (page && /not the right answer/i.test(page.text)) { answer = null; }
    }
    brain.partyNeed = null; brain.wantsFromParty = null;
    if (bot.count(PASS) > 0) yield* this.givePasses(brain, lead);
    brain.kpqNeed = 0;
    // then, as players do, help whoever is still short of coupons: hunt, and bring them what drops; with nobody
    // short, stay with the leader until the stage clears and they move on
    while (brain.map.id === 103000800) {
      const short = this.shortOfCoupons(brain);
      if (!short) { yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== 103000800 || !!this.shortOfCoupons(brain) }); continue; }
      bot.setActivity(`KPQ: getting coupons for ${short.name}`);
      if (bot.count(COUPON) >= 3 || (bot.count(COUPON) > 0 && !bot.combat.drops(400).length && !brain.pickMob())) {
        const o = [...bot.others.values()].find((p) => p.id === short.charId);
        if (o) {
          const spot = brain.spotNear(o.x, o.y, 25) || { x: o.x, y: o.y };
          yield* brain.walk(spot.x, spot.y, 20, 25);
          const it = bot.combat.find(4, (id) => id === COUPON);
          if (it && Math.abs(brain.body.x - o.x) < 90 && Math.abs(brain.body.y - o.y) < 60) {
            bot.ch?.moveItem(4, it.slot, 0, it.qty || 1);
            brain.leftFor = { x: brain.body.x, y: brain.body.y, until: Date.now() + 60000, to: short.charId };
            if (short.person) brain.broughtTo.set(short.name.toLowerCase(), (brain.broughtTo.get(short.name.toLowerCase()) || 0) + (it.qty || 1));
            bot.log(`dropped ${it.qty || 1} coupons for ${short.name}`);
            if (chance(0.5)) brain.speak(`${short.name} coupons here`, { party: true });
            yield* brain.wait(rand(1, 2));
          }
          continue;
        }
      }
      if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
      const m = brain.pickMob();
      if (m) { yield* brain.fight(m, 15); yield* brain.loot(300); } else yield* brain.wait(1.5);
    }
  },

  /**
   * A test for the coupons the others brought this one: left for it a moment ago by a bot of its thread, or dropped by
   * anyone in its party (a bot of another thread, a person).
   */
  giftTest(brain) {
    const bot = brain.bot, now = Date.now(), spots = [];
    for (const b of bot.service?.bots?.values?.() || []) { const l = b.brain?.leftFor; if (b !== bot && l && l.to === bot.charId && now < l.until) spots.push(l); }
    const party = new Set((bot.party?.members || []).map((m) => m.id));
    return (d) => d.id === COUPON && (spots.some((l) => Math.abs(d.x - l.x) < 150 && Math.abs(d.y - l.y) < 80) || (d.playerDrop && d.dropper !== bot.charId && party.has(d.dropper)));
  },

  /**
   * A party member on this stage still short of coupons, { name, charId, person }, or null: a bot, any thread's, by
   * what it still needs (service.needOf); a person by what they said in party chat ("i need 25"), until this bot has
   * brought them that many or they say they are done (Orders.partyLine).
   */
  shortOfCoupons(brain) {
    const bot = brain.bot, p = bot.party, svc = bot.service;
    if (!p) return null;
    brain.broughtTo ??= new Map();
    for (const m of p.members || []) {
      if (m.id === bot.charId || (m.map && m.map !== 103000800)) continue;
      if (svc?.isBotName?.(m.name)) {
        const n = svc.needOf?.(m.id);
        if (n && n.item === COUPON && n.map === 103000800 && n.have < n.need) return { name: m.name, charId: m.id };
        continue;
      }
      const h = brain.heardNeed?.get(m.name.toLowerCase());
      if (h && Date.now() - h.at < 15 * 60000 && (brain.broughtTo.get(m.name.toLowerCase()) || 0) < h.n) return { name: m.name, charId: m.id, person: true };
    }
    return null;
  },

  /** Stages 2-4: three members on the right three of the ropes, platforms or barrels; the leader checks. */
  *spots(brain, lead, stage) {
    yield* standOnSpots(brain, lead, {
      mapId: 103000800 + stage - 1, spots: SPOTS[stage], count: 3, word: SPOT_WORDS[stage], ask: ['ok check', `${lead.name} talk to cloto`], rects: RECTS[stage],
      stand: (spot) => (spot.rope !== undefined ? this.holdRope(brain, spot) : brain.walk(spot.x, spot.y, 4, 30)),
    });
  },

  /** Onto a rope and up it to the middle of its spot, then hold still there. */
  *holdRope(brain, spot) {
    const b = brain.body, bot = brain.bot, target = Math.round((spot.top + spot.bottom) / 2);
    for (let tries = 0; tries < 4; tries++) {
      if (b.ladder && Math.abs(b.ladder.x - spot.rope) < 3) break;
      if (b.ladder) { yield { jump: true, dir: 1 }; yield* brain.wait(1); }
      const rope = brain.map.ladders.find((l) => Math.abs(l.x - spot.rope) < 3);
      if (!rope) return;
      const floor = brain.map.fh.below(rope.x, rope.y2 - 19, 300);
      if (!floor) return;
      yield* brain.walk(rope.x, floor.y1 + ((floor.y2 - floor.y1) * (rope.x - floor.x1)) / (floor.x2 - floor.x1), 1, 30);
      let t = 0;
      yield { up: true, jump: b.y - rope.y2 > 20 };
      while (!b.ladder && t < 1.5) t += yield { up: true };
    }
    if (!b.ladder) return;
    bot.log('on the rope');
    let t = 0;
    while (t < 15 && b.ladder && Math.abs(b.y - target) > 6) t += yield b.y > target ? { up: true } : { down: true };
  },

  *stage5(brain, lead) {
    const bot = brain.bot, since = Date.now();
    brain.roomTried5 = false;
    // (only this stage's clear counts: the last stage's is still in the list)
    const clearedNow = () => (brain.effects || []).some((e) => e.at >= since && /clear/i.test(e.name));
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === 103000804) {
      const cleared = clearedNow();
      if (cleared) {
        // Cloto's prize, then the bonus stage
        bot.setActivity('KPQ: collecting the prize');
        const page = yield* brain.talkTo(CLOTO, 120);
        if (page) { const next = yield* brain.answer(page, 1); if (next) yield* brain.answer(next, 1); }
        yield* brain.wait(3);
        continue;
      }
      if (bot.count(PASS) === 0 && bot.freeSlots(4) < 1 && !brain.roomTried5) { brain.roomTried5 = true; yield* brain.makeRoom?.(4, 1, 'the passes', [PASS]); }
      if (bot.count(PASS) > 0 && chance(0.3)) { yield* this.givePasses(brain, lead); continue; }
      const m = brain.pickMob();
      if (m) { bot.setActivity('KPQ: fighting for passes'); yield* brain.fight(m, 25); yield* brain.loot(350); }
      else { yield* this.givePasses(brain, lead); yield* brain.follow(lead.name, { leader: true, close: 150, until: () => !!brain.pickMob() || brain.map.id !== 103000804 || clearedNow() }); }
    }
  },

  /**
   * The bonus stage: it has no clock here (the clear stopped it), so the party hunts a few minutes, or until the leader
   * has gone, and leaves through Nella as players do.
   */
  *bonus(brain, lead) {
    const bot = brain.bot, until = Date.now() + rand(150, 330) * 1000, patience = rand(4, 9) * 1000;
    let goneSince = 0;
    if (chance(0.6)) brain.speak(line('pqDone', {}, bot.name), { party: true });
    while (brain.map.id === 103000805) {
      const here = [...bot.others.values()].some((o) => o.id === lead.id);
      goneSince = here ? 0 : goneSince || Date.now();
      if (Date.now() > until || (goneSince && Date.now() - goneSince > patience)) {
        bot.setActivity('KPQ: leaving the bonus stage');
        const page = yield* brain.talkTo(NELLA, 60);
        if (page) yield* brain.answer(page, 1);
        yield* brain.wait(3);
        continue;
      }
      const m = brain.pickMob();
      if (m) { bot.setActivity('KPQ: bonus stage'); yield* brain.fight(m, 20); yield* brain.loot(300); } else yield* brain.wait(2);
    }
  },
};

registerPq(kpq);
export default kpq;
