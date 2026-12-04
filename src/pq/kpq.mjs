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

const CLOTO = 9020001, NELLA = 9020002, COUPON = 4001007, PASS = 4001008;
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

/** Every way to put three members on n spots, in one order (so all bots agree which comes next). */
function combos(n) {
  const out = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) out.push([a, b, c]);
  return out;
}

/** The party members on this map, the leader first, then by name (every bot works this out the same way). */
function membersHere(brain) {
  const bot = brain.bot, p = bot.party;
  if (!p) return [];
  const here = p.members.filter((m) => m.id === bot.charId || [...bot.others.values()].some((o) => o.id === m.id));
  return here.sort((a, b) => (a.id === p.leader ? -1 : b.id === p.leader ? 1 : a.name.localeCompare(b.name)));
}

const kpq = {
  name: 'Kerning PQ',
  stageOf(mapId) { const s = STAGES[mapId]; return s ? { quest: 'kpq', stage: s } : null; },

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

  /** Hands passes to the leader: next to them, dropped at their feet, with a word in party chat. */
  *givePasses(brain, lead) {
    const bot = brain.bot;
    for (let tries = 0; tries < 6 && bot.count(PASS) > 0; tries++) {
      const o = [...bot.others.values()].find((p) => p.id === lead.id);
      if (!o) { yield* brain.wait(2); continue; }
      const spot = brain.spotNear(o.x, o.y, 30) || { x: o.x, y: o.y };
      yield* brain.walk(spot.x, spot.y, 15, 30);
      if (Math.abs(brain.body.x - o.x) > 80) continue;
      const it = bot.combat.find(4, (id) => id === PASS);
      if (!it) break;
      const n = it.qty || 1;
      bot.ch?.moveItem(4, it.slot, 0, n);
      bot.log(`dropped ${n} pass${n === 1 ? '' : 'es'} for ${lead.name}`);
      brain.speak(chance(0.5) ? `here ${lead.name}` : line('pqHave', { n: `${n} pass${n === 1 ? '' : 'es'}` }, bot.name), { party: true });
      yield* brain.wait(rand(1, 2));
    }
  },

  *stage1(brain, lead) {
    const bot = brain.bot;
    let answer = null, passed = bot.count(PASS) > 0;
    yield* brain.wait(rand(1, 3));
    while (!passed && brain.map.id === 103000800) {
      // Cloto's question (asked again if the first talk got nothing)
      if (answer === null) {
        const page = yield* brain.talkTo(CLOTO);
        if (page) {
          if (/hand the pass to your party leader/i.test(page.text)) { passed = true; break; }
          const q = QUESTIONS.find(([re]) => re.test(page.text));
          if (q) { answer = q[1]; brain.kpqNeed = answer; bot.log(`Cloto wants ${answer} coupons`); brain.speak(`i need ${answer}`, { party: true }); }
          yield* brain.answer(page, 1);
        }
        if (answer === null) { yield* brain.wait(3); continue; }
      }
      const have = bot.count(COUPON);
      if (have < answer) {
        bot.setActivity(`KPQ: coupons ${have}/${answer}`);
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

  /** A test for the coupons another bot of the party left for this one a moment ago (null when there are none). */
  giftTest(brain) {
    const bot = brain.bot, now = Date.now(), spots = [];
    for (const b of bot.service?.bots?.values?.() || []) { const l = b.brain?.leftFor; if (b !== bot && l && l.to === bot.charId && now < l.until) spots.push(l); }
    if (!spots.length) return null;
    return (d) => d.id === COUPON && spots.some((l) => Math.abs(d.x - l.x) < 150 && Math.abs(d.y - l.y) < 80);
  },

  /** A party member on this stage still short of coupons (one of these bots, whose needs it knows), or null. */
  shortOfCoupons(brain) {
    const bot = brain.bot, p = bot.party;
    if (!p) return null;
    for (const b of bot.service?.bots?.values?.() || []) {
      if (b === bot || b.party?.id !== p.id || b.map?.id !== 103000800 || !b.brain?.kpqNeed) continue;
      if (b.count(PASS) === 0 && b.count(COUPON) < b.brain.kpqNeed) return b;
    }
    return null;
  },

  /** Stages 2-4: the next combination on the shared list, each bot on its spot, and the leader told to check. */
  *spots(brain, lead, stage) {
    const bot = brain.bot, spots = SPOTS[stage], list = combos(spots.length);
    const startedAt = Date.now(), wrongsBefore = brain.wrongCount || 0;
    let tried = -1;
    yield* brain.wait(rand(1.5, 3));
    while (brain.map.id === 103000800 + stage - 1) {
      const wrongs = (brain.wrongCount || 0) - wrongsBefore;
      const cleared = (brain.effects || []).some((e) => e.at >= startedAt && /clear/i.test(e.name));
      if (cleared) { if (chance(0.5)) brain.speak(line('pqStage', {}, bot.name), { party: true, now: true }); break; }
      const k = wrongs % list.length;
      const members = membersHere(brain), n = members.length;
      // with four, the leader stays off the spots to check; with three, the leader takes one too
      const standers = n >= 4 ? members.slice(1, 4) : members.slice(0, 3);
      const me = standers.findIndex((m) => m.id === bot.charId);
      const combo = list[k];
      if (k !== tried) {
        tried = k;
        const firstBot = standers.find((m) => m.id !== lead.id);
        if (firstBot?.id === bot.charId) {
          const names = combo.map((spot, i) => `${standers[i]?.name || '?'}:${spot + 1}`).join(' ');
          brain.speak(`try ${SPOT_WORDS[stage]}s ${combo.map((x) => x + 1).join(' ')} (${names})`, { party: true, now: true });
        }
      }
      if (me < 0) { yield* brain.wait(1); continue; }
      const spot = spots[combo[me]];
      if (spot.rope !== undefined) yield* this.holdRope(brain, spot);
      else yield* brain.walk(spot.x, spot.y, 4, 30);
      // in place: the first bot tells the leader to check once everyone has had time to get there
      const firstBot = standers.find((m) => m.id !== lead.id);
      if (firstBot?.id === bot.charId) { yield* brain.wait(rand(4, 6)); brain.speak(chance(0.5) ? 'ok check' : `${lead.name} talk to cloto`, { party: true, now: true }); }
      // wait for the stage's answer
      let t = 0;
      const before = brain.effectCount || 0;
      while (t < 60 && (brain.effectCount || 0) === before && brain.map.id === 103000800 + stage - 1) {
        // (on a rope: hold on; standing: stay put)
        t += yield {};
      }
    }
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== 103000800 + stage - 1 });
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
