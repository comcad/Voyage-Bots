/**
 * A bot off to take its next job, as a player does once their level allows it: to its job's instructor, through the
 * instructor's talk (and, from the second job on, the tests they send it on), and back to its own role with the new
 * job, its points spent and its gear changed for it. A step that fails is tried again after a while.
 */
import { Townsperson, brainFor } from './roles.mjs';
import { rand, chance, pick } from './brain.mjs';
import { jobStep, wantName, FIRST, SECOND, MARBLE, PROOF, PIRATE2, THIRD, CHIEFS, DOOR_NPC, HOLY_STONE, CHARM, STRENGTH, WISDOM, DARK_CRYSTAL, CRYSTAL_HUNT, holyStoneQuiz, FOURTH, PRIEST_FOREST } from '../world/jobs.mjs';
import { questAnywhere } from '../world/quests.mjs';
import { classOf, jobName } from './looks.mjs';
import { mapName } from '../world/maps.mjs';
import { an } from './runs.mjs';
import { routeBetween } from '../world/route.mjs';

/**
 * The ships between Victoria Island, Orbis and Leafre: where the ticket is sold (and the seller's menu choice, for
 * Orbis's booth), who lets you aboard and where, the ticket, its price, and where the ride ends.
 */
const LEGS = [
  { name: 'the ship to Orbis', seller: [101000300, 1032007], board: [101000300, 1032008], ticket: 4031045, cost: 5000, to: 200000100 },
  { name: 'the ship to Ellinia', seller: [200000100, 2012000, /ellinia/i], board: [200000111, 2012001], ticket: 4031047, cost: 5000, to: 101000300 },
  { name: 'the cabin to Leafre', seller: [200000100, 2012000, /leafre/i], board: [200000131, 2012021], ticket: 4031331, cost: 30000, to: 240000100 },
  { name: 'the cabin to Orbis', seller: [240000100, 2082000], board: [240000110, 2082001], ticket: 4031045, cost: 30000, to: 200000100 },
];
/**
 * NPCs that take you on where no portal does (`pick`: their menu's choice): Orbis Station's platform usher, to the
 * Ellinia and Leafre platforms; Jeff in Ice Valley II, up to Sharp Cliff (the Holy Ground's way), from level 50.
 */
const GATES = [
  { name: 'the platform usher', at: 200000100, npc: 2012006, pick: /ellinia/i, to: 200000110 },
  { name: 'the platform usher', at: 200000100, npc: 2012006, pick: /leafre/i, to: 200000130 },
  { name: 'Jeff', at: 211040200, npc: 2030000, to: 211040300, level: 50 },
];
/**
 * Aboard: the ships' waiting rooms, decks and cabins (Ellinia and Orbis boats, Orbis and Leafre cabins), where one is
 * carried on until the ride ends: no way out on foot.
 */
const AFLOAT = new Set([101000301, 200090010, 200090011, 200000112, 200090000, 200090001, 200000132, 240000111, 200090200, 200090210]);
/** Each way over: a ship (a ticket bought where it is sold; aboard where it leaves, on foot or by a gate) or a gate. */
const HOPS = [...LEGS.map((l) => ({ ship: l, from: [l.seller[0]], board: l.board[0], to: l.to })), ...GATES.map((g) => ({ gate: g, from: [g.at], to: g.to, level: g.level }))];

/** A menu page's choices: [{ n, text }] from its #L<n># ... #l parts. */
export function menuOf(text = '') {
  return [...String(text).matchAll(/#L(\d+)#(.*?)(?=#l|#L|\r|\n|$)/g)].map((m) => ({ n: Number(m[1]), text: m[2].replace(/#[a-zA-Z]/g, '').trim() }));
}

export class JobSeeker extends Townsperson {
  // (its mind on the job: no shopping trips, other roles, party quests asked along to or stops to chat on the way;
  // runs.mjs busyWith reads onJob)
  onJob = true;
  needsShopping() { return false; }
  outOfSupplies() { return false; }
  lifeCheck() { return false; }
  asGrinder() { return null; }
  stopsToTalk() { return false; }

  *main() {
    const bot = this.bot, step = jobStep(bot);
    if (step) {
      yield* this.wait(rand(1, 3));
      const ok = yield* this[`${step.kind}Job`](step);
      if (ok) this.became(step); else this.failed(step);
    }
    bot.brain = brainFor(bot);
  }

  /**
   * Talks an NPC's script through: next on its pages, yes to its questions, a menu's choice by `choose` (given the
   * choices; null ends the talk). False when it couldn't get to the NPC. (Walking there may take minutes: a tester at
   * the top of a tall tree is talked to from the nearest place it can get to, as a player does.)
   */
  *converse(npcId, { choose, most = 300 } = {}) {
    this.heardTexts = [];
    let page = yield* this.talkTo(npcId, most);
    if (!page) return false;
    for (let i = 0; page && i < 24; i++) {
      this.heardTexts.push(String(page.text || ''));
      if (page.type === 4) {
        const sel = choose?.(menuOf(page.text), page.text);
        if (sel === null || sel === undefined) { yield* this.answer(page, 0); return true; }
        page = yield* this.answer(page, 1, sel);
      } else page = yield* this.answer(page, 1);
    }
    return true;
  }

  /** The first job: to the instructor's room in their town, and yes to them. */
  *firstJob(step) {
    const bot = this.bot, name = jobName(step.job);
    bot.setActivity(`off to ${step.town} to become ${an(name)}`);
    bot.log(`level ${bot.stats.level}: off to ${step.town} to become ${an(name)}`);
    if (this.map.id !== step.map && !(yield* this.travel(step.map))) { bot.log(`no way to ${mapName(step.map)}`, 'warn'); return false; }
    yield* this.wait(rand(2, 5));
    bot.setActivity(`asking to become ${an(name)}`);
    if (!(yield* this.converse(step.npc))) { bot.log(`couldn't get to the instructor on ${this.map.name}`, 'warn'); return false; }
    for (let t = 0; t < 5 && bot.stats.job !== step.job; t++) yield* this.wait(1);
    return bot.stats.job === step.job;
  }

  /** To a map (true once there): on foot, or by ship when it is over the sea. */
  *goTo(m) {
    // (aboard, as after coming back into the game in a waiting room or on a deck: carried on until it lands)
    for (let t = 0; AFLOAT.has(this.map.id) && this.map.id !== m && t < 1500 && this.bot.state === 'online';) { this.bot.setActivity('on the ship'); t += yield* this.waitFor(2); }
    if (this.map.id === m) return true;
    const avoid = this.keepAway?.() || this.settings.keepOut || [];
    const can = (a, b) => a === b || !!routeBetween(a, b, avoid);
    if (can(this.map.id, m)) return yield* this.travel(m);
    // (ships and gates, up to three of them: Victoria to the Holy Ground is the ship to Orbis, then Jeff)
    const level = this.bot.stats.level || 1;
    let plans = [{ at: this.map.id, hops: [] }], plan = null;
    // (a ship's deck reached on foot from where its ticket is sold, or by a gate: Orbis's platforms)
    const deck = (a, b) => can(a, b) || GATES.some((g) => (!g.level || level >= g.level) && can(a, g.at) && can(g.to, b));
    for (let depth = 0; depth < 3 && !plan && plans.length; depth++) {
      const next = [];
      for (const p of plans) for (const h of HOPS) {
        if (p.hops.includes(h) || (h.level && level < h.level) || !h.from.every((f) => can(p.at, f)) || (h.board && !deck(h.from[0], h.board))) continue;
        const q = { at: h.to, hops: [...p.hops, h] };
        if (can(h.to, m)) { plan = q.hops; break; }
        next.push(q);
      }
      plans = next;
    }
    if (!plan) return false;
    for (const h of plan) if (!(yield* (h.ship ? this.ride(h.ship) : this.gate(h.gate)))) return false;
    return this.map.id === m || (yield* this.travel(m));
  }
  /** An NPC who takes it on: to them, through their talk (yes), and over. */
  *gate(g) {
    const bot = this.bot;
    if (!(yield* this.travel(g.at))) return false;
    yield* this.wait(rand(1, 3));
    bot.setActivity(`asking ${g.name} to let it through`);
    yield* this.converse(g.npc, { choose: (opts) => (g.pick ? opts.find((o) => g.pick.test(o.text))?.n ?? null : null) });
    for (let t = 0; t < 5 && this.map.id !== g.to; t++) yield* this.wait(1);
    if (this.map.id !== g.to) bot.log(`${g.name} didn't let it through`, 'warn');
    return this.map.id === g.to;
  }
  /** A ship: the ticket (bought if it has none), aboard once the gate opens, and the ride to its end. */
  *ride(leg) {
    const bot = this.bot;
    if (bot.count(leg.ticket) < 1) {
      if ((bot.meso || 0) < leg.cost) { bot.log(`not enough mesos for ${leg.name} (${leg.cost})`, 'warn'); return false; }
      bot.setActivity(`buying a ticket for ${leg.name}`);
      if (!(yield* this.travel(leg.seller[0]))) return false;
      yield* this.wait(rand(1, 3));
      yield* this.converse(leg.seller[1], { choose: (opts) => (leg.seller[2] ? opts.find((o) => leg.seller[2].test(o.text))?.n ?? null : null) });
      for (let t = 0; t < 4 && bot.count(leg.ticket) < 1; t++) yield* this.wait(1);
      if (bot.count(leg.ticket) < 1) { bot.log(`couldn't buy a ticket for ${leg.name}`, 'warn'); return false; }
    }
    if (!(yield* this.goTo(leg.board[0]))) return false;
    // (the gate opens a while before each ride: asked again until it lets it on)
    const station = this.map.id;
    for (let tries = 0; tries < 40 && this.map.id === station; tries++) {
      bot.setActivity(`waiting for ${leg.name}`);
      yield* this.converse(leg.board[1]);
      for (let t = 0; t < 4 && this.map.id === station; t++) yield* this.wait(1);
      if (this.map.id === station) yield* this.wait(rand(25, 35));
    }
    if (this.map.id === station) { bot.log(`couldn't get on ${leg.name}`, 'warn'); return false; }
    bot.log(`on ${leg.name}`);
    bot.setActivity(`on ${leg.name}`);
    for (let t = 0; t < 1500 && this.map.id !== leg.to && bot.state === 'online'; ) t += yield* this.waitFor(2);
    return this.map.id === leg.to;
  }

  /**
   * The second job: the instructor's letter, the tester, the test (30 Dark Marbles, then the colleague inside for the
   * Proof of a Hero), and the instructor again for the branch it wants. Picks up where it left off (a letter in its
   * bag, in the test, the proof in hand).
   */
  *secondJob(step) {
    if (step.cls === 'pirate') return yield* this.pirateSecond(step);
    const bot = this.bot, f = FIRST[step.cls], s = SECOND[step.cls], name = jobName(step.job);
    if (!f || !s) return false;
    const has = (id, n = 1) => bot.count(id) >= n;
    bot.log(`level ${bot.stats.level}: going for the second job, to become ${an(name)}`);
    // the instructor's letter
    if (!has(PROOF) && !has(s.letter) && this.map.id !== s.test) {
      bot.setActivity(`off to ${f.town} for the second job`);
      if (!(yield* this.goTo(f.map))) { bot.log(`no way to ${mapName(f.map)}`, 'warn'); return false; }
      yield* this.wait(rand(2, 4));
      yield* this.converse(f.npc);
      for (let t = 0; t < 4 && !has(s.letter); t++) yield* this.wait(1);
      if (!has(s.letter)) { bot.log("the instructor didn't give it the letter", 'warn'); return false; }
    }
    // the tester, and in
    if (!has(PROOF) && this.map.id !== s.test) {
      bot.setActivity(`taking the letter to ${mapName(s.testerMap)}`);
      if (!(yield* this.goTo(s.testerMap))) { bot.log(`no way to ${mapName(s.testerMap)}`, 'warn'); return false; }
      yield* this.wait(rand(2, 4));
      yield* this.converse(s.tester);
      for (let t = 0; t < 6 && this.map.id !== s.test; t++) yield* this.wait(1);
      if (this.map.id !== s.test) { bot.log("the tester didn't let it in", 'warn'); return false; }
    }
    // the test: 30 Dark Marbles from its monsters, then the colleague inside (who sends it out with the proof)
    if (this.map.id === s.test) {
      bot.setActivity('on the second job test: 30 Dark Marbles');
      const got = yield* this.gather(MARBLE, 30, 1800);
      bot.setActivity(got ? 'handing in the Dark Marbles' : 'giving up on the test for now');
      // (without them: out, by the colleague's "I would like to leave", to come back another time)
      yield* this.converse(s.exitNpc, { choose: (opts) => (got ? null : opts.find((o) => /leave/i.test(o.text))?.n ?? null) });
      for (let t = 0; t < 8 && this.map.id === s.test; t++) yield* this.wait(1);
      if (!has(PROOF)) { bot.log(got ? "the colleague didn't give it the proof" : `left the test with ${bot.count(MARBLE)} Dark Marbles`, 'warn'); return false; }
      bot.log('passed the second job test');
    }
    if (!has(PROOF)) return false;
    // the instructor, and the branch: "I'll choose my occupation", then its branch from the list
    bot.setActivity(`back to ${f.town} to become ${an(name)}`);
    if (!(yield* this.goTo(f.map))) { bot.log(`no way to ${mapName(f.map)}`, 'warn'); return false; }
    yield* this.wait(rand(2, 4));
    const pickBranch = Math.round((step.job - f.job - 10) / 10);
    yield* this.converse(f.npc, {
      choose: (opts) => {
        const go = opts.find((o) => /choose my occupation|i'?ll choose/i.test(o.text));
        if (go) return go.n;
        return opts.find((o) => o.n === pickBranch)?.n ?? null;
      },
    });
    for (let t = 0; t < 5 && bot.stats.job !== step.job; t++) yield* this.wait(1);
    return bot.stats.job === step.job;
  }
  /**
   * The third job, stage by stage from what it carries and what it was told (picking up where it left off): the chief
   * in El Nath, the first instructor (the clone's test), the clone, the instructor with its Black Charm, the chief with
   * the Necklace of Strength, a Dark Crystal, the Holy Stone's questions, and the chief with the Necklace of Wisdom.
   */
  *thirdJob(step) {
    const bot = this.bot, d = bot.def, f = FIRST[step.cls], t = THIRD[step.cls], name = jobName(step.job);
    if (!f || !t) return false;
    const has = (id) => bot.count(id) > 0;
    const heard = (re) => (this.heardTexts || []).some((x) => re.test(x));
    const chief = { choose: (opts) => opts.find((o) => /job advancement/i.test(o.text))?.n ?? null };
    bot.log(`level ${bot.stats.level}: going for the third job, to become ${an(name)}`);
    for (let stage = 0; stage < 10; stage++) {
      if (has(WISDOM)) {
        bot.setActivity(`to El Nath to become ${an(name)}`);
        if (!(yield* this.goTo(CHIEFS))) return this.lost(CHIEFS);
        yield* this.wait(rand(2, 4));
        yield* this.converse(t.npc, chief);
        for (let s = 0; s < 5 && bot.stats.job !== step.job; s++) yield* this.wait(1);
        if (bot.stats.job === step.job) { delete d.job3; return true; }
        // (its SP first, the chief says: spent, and again)
        if (heard(/use all your SP/i)) { bot.growth?.soon(500); yield* this.wait(10); continue; }
        return false;
      }
      if (has(STRENGTH)) {
        bot.setActivity('to El Nath with the Necklace of Strength');
        if (!(yield* this.goTo(CHIEFS))) return this.lost(CHIEFS);
        yield* this.wait(rand(2, 4));
        yield* this.converse(t.npc, chief);
        for (let s = 0; s < 3 && has(STRENGTH); s++) yield* this.wait(1);
        if (has(STRENGTH)) return false;
        d.job3 = 'quiz';
        continue;
      }
      if (d.job3 === 'quiz') {
        if (!has(DARK_CRYSTAL) && !(yield* this.crystal())) return false;
        bot.setActivity("to the Holy Stone for its questions");
        if (!(yield* this.goTo(HOLY_STONE.map))) return this.lost(HOLY_STONE.map);
        yield* this.wait(rand(2, 4));
        yield* this.converse(HOLY_STONE.npc, { choose: (opts, text) => this.quizAnswer(opts, text) });
        for (let s = 0; s < 3 && !has(WISDOM); s++) yield* this.wait(1);
        if (!has(WISDOM)) { bot.log("didn't answer all the Holy Stone's questions right", 'warn'); return false; }
        bot.log('passed the Holy Stone');
        continue;
      }
      if (has(CHARM)) {
        bot.setActivity(`back to ${f.town} with the Black Charm`);
        if (!(yield* this.goTo(f.map))) return this.lost(f.map);
        yield* this.wait(rand(2, 4));
        yield* this.converse(f.npc);
        for (let s = 0; s < 3 && !has(STRENGTH); s++) yield* this.wait(1);
        if (!has(STRENGTH)) return false;
        continue;
      }
      if (d.job3 === 'clone') {
        if (!(yield* this.clone(t))) return false;
        continue;
      }
      if (d.job3 === 'victoria') {
        bot.setActivity(`to ${f.town} for the third job's test`);
        if (!(yield* this.goTo(f.map))) return this.lost(f.map);
        yield* this.wait(rand(2, 4));
        yield* this.converse(f.npc);
        if (heard(/clone/i)) { d.job3 = 'clone'; bot.service?.store?.save?.(); continue; }
        // (the instructor knew nothing of it: from the chief again)
        delete d.job3;
        continue;
      }
      bot.setActivity(`to El Nath for the third job`);
      if (!(yield* this.goTo(CHIEFS))) return this.lost(CHIEFS);
      yield* this.wait(rand(2, 4));
      yield* this.converse(t.npc, chief);
      if (!heard(/strength and wisdom|physical|Go, talk with/i)) return false;
      d.job3 = 'victoria';
      bot.service?.store?.save?.();
    }
    return false;
  }
  /**
   * The fourth job: its five quests in turn (by ship where they are over the sea; the last one's two things hunted
   * from Manon and Griffey), then the instructor in the Forest of the Priest.
   */
  *fourthJob(step) {
    const bot = this.bot, f4 = FOURTH[step.cls], name = jobName(step.job);
    if (!f4) return false;
    bot.log(`level ${bot.stats.level}: going for the fourth job, to become ${an(name)}`);
    const status = (id) => bot.quests?.[id]?.status || 0;
    for (let k = 0; k < 5; k++) {
      const id = f4.first + k;
      if (status(id) === 2) continue;
      const q = questAnywhere(id);
      if (!q) { bot.log(`can't do the quest ${id} for the fourth job`, 'warn'); return false; }
      const ready = () => status(id) === 1 && !this.questLeft(q).length;
      // (to its giver, or to where it is handed in once there is nothing left for it, by ship if need be)
      const at = status(id) === 0 ? q.start.maps[0] : ready() ? q.end.maps[0] : null;
      if (at && !(yield* this.goTo(at))) return this.lost(at);
      this.badQuests?.delete(id);
      yield* this.doQuest(q);
      // (handed in over the sea from where it was given: there, and again)
      if (status(id) !== 2 && ready()) {
        if (!(yield* this.goTo(q.end.maps[0]))) return this.lost(q.end.maps[0]);
        this.badQuests?.delete(id);
        yield* this.doQuest(q);
      }
      if (status(id) !== 2) { bot.log(`the quest "${q.name.trim()}" for the fourth job isn't done yet`, 'warn'); return false; }
    }
    bot.setActivity(`asking to become ${an(name)}`);
    if (!(yield* this.goTo(PRIEST_FOREST))) return this.lost(PRIEST_FOREST);
    yield* this.wait(rand(2, 4));
    yield* this.converse(f4.npc, { choose: (opts) => opts.find((o) => /teach me|skills of my class/i.test(o.text))?.n ?? null });
    for (let t = 0; t < 5 && bot.stats.job !== step.job; t++) yield* this.wait(1);
    return bot.stats.job === step.job;
  }
  /** No way there: noted, and false. */
  lost(m) { this.bot.log(`no way to ${mapName(m)}`, 'warn'); return false; }
  /**
   * The clone: the Door of Dimension where its class's opens, in, through to the clone's room, the clone fought until
   * it falls and its Black Charm picked up, then out when the time is up (the room lets no one out before).
   */
  *clone(t) {
    const bot = this.bot, d = bot.def;
    if (this.map.id !== t.entry && this.map.id !== t.inner) {
      bot.setActivity('to the Door of Dimension');
      if (!(yield* this.goTo(t.door))) return this.lost(t.door);
      yield* this.wait(rand(2, 4));
      yield* this.converse(DOOR_NPC);
      for (let s = 0; s < 6 && this.map.id !== t.entry; s++) yield* this.wait(1);
      if (this.map.id !== t.entry) {
        // (no word of the test there: the chief again; someone else in it: another time)
        if (!(this.heardTexts || []).some((x) => /already challenging/i.test(x))) delete d.job3;
        return false;
      }
    }
    bot.setActivity('after the clone');
    if (this.map.id === t.entry) {
      const door = this.map.portals.find((p) => p.tm === t.inner);
      if (!door || !(yield* this.takePortal(door.pn)) || this.map.id !== t.inner) { bot.log("couldn't get to the clone's room", 'warn'); return false; }
    }
    const b = this.body, ends = Date.now() + 19 * 60000;
    while (bot.count(CHARM) < 1 && Date.now() < ends && this.map.id === t.inner && bot.state === 'online') {
      const drop = [...bot.drops.values()].find((x) => x.id === CHARM && (x.tried || 0) < 8);
      if (drop) { yield* this.walk(drop.x, drop.y, 6, 15); yield* this.wait(0.3); bot.combat.pickup(drop); yield* this.wait(0.5); continue; }
      const m = this.pickMob(() => true);
      if (m) { const t0 = b.now; yield* this.fight(m, 15); if (b.now === t0) yield* this.wait(rand(0.5, 1)); }
      else yield* this.waitFor(1);
    }
    if (bot.count(CHARM) > 0) bot.log('beat the clone and has the Black Charm');
    // (out when the room's time is up)
    bot.setActivity('waiting to be let out of the clone\'s room');
    for (let s = 0; s < 1260 && (this.map.id === t.inner || this.map.id === t.entry) && bot.state === 'online'; ) s += yield* this.waitFor(2);
    return bot.count(CHARM) > 0;
  }
  /** A Dark Crystal for the Holy Stone: the Yetis of Ice Valley I hunted until one drops (an hour or so at most). */
  *crystal(most = 75 * 60) {
    const bot = this.bot, b = this.body;
    bot.setActivity('hunting Yetis for a Dark Crystal');
    bot.log('needs a Dark Crystal for the Holy Stone: hunting Yetis in Ice Valley I');
    if (!(yield* this.goTo(CRYSTAL_HUNT.map))) return this.lost(CRYSTAL_HUNT.map);
    let t = 0;
    while (bot.count(DARK_CRYSTAL) < 1 && t < most && this.map.id === CRYSTAL_HUNT.map && bot.state === 'online') {
      const drop = [...bot.drops.values()].find((x) => x.id === DARK_CRYSTAL && (x.tried || 0) < 8);
      if (drop) { const t0 = b.now; yield* this.walk(drop.x, drop.y, 6, 15); yield* this.wait(0.3); bot.combat.pickup(drop); yield* this.wait(0.5); t += (b.now - t0) / 1000; continue; }
      const m = this.pickMob((x) => x.id === CRYSTAL_HUNT.mob);
      if (m) { const t0 = b.now; yield* this.fight(m, 12); if (b.now === t0) yield* this.wait(rand(0.5, 1)); yield* this.loot?.(); t += (b.now - t0) / 1000; }
      else t += yield* this.waitFor(1);
    }
    if (bot.count(DARK_CRYSTAL) > 0) bot.log('got a Dark Crystal');
    return bot.count(DARK_CRYSTAL) > 0;
  }
  /** The Holy Stone's question on this page: the choice that is its right answer (as the server's own script has it). */
  quizAnswer(opts, text) {
    const plain = (s) => String(s).replace(/#[a-zA-Z]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const page = plain(text);
    const q = holyStoneQuiz().filter((x) => page.includes(plain(x.q))).sort((a, b) => b.q.length - a.q.length)[0];
    const right = q && opts.find((o) => plain(o.text) === plain(q.a));
    if (!right) this.bot.log(`didn't know the answer to "${String(text).replace(/#[a-zA-Z]/g, '').slice(-90)}"`, 'warn');
    return (right || pick(opts))?.n ?? null;
  }

  /**
   * The pirates' second job (see PIRATE2), picking up where it left off: Kyrin's quest for its side, her test room
   * (only its side's skill used there), the room's NPC with the 15 crystals, the quest handed in, and Kyrin.
   */
  *pirateSecond(step) {
    const bot = this.bot, p = PIRATE2, side = p[step.job], name = jobName(step.job);
    if (!side) return false;
    const status = () => bot.quests?.[side.quest]?.status || 0, enough = () => bot.count(side.crystal) >= 15;
    bot.log(`level ${bot.stats.level}: going for the second job, to become ${an(name)}`);
    const atKyrin = function* () {
      if (!(yield* this.goTo(p.map))) return this.lost(p.map);
      return !!(yield* this.toNpc(p.npc, [p.map]));
    }.bind(this);
    // her quest for its side
    if (status() === 0 && this.map.id !== side.room) {
      bot.setActivity('to Nautilus for the second job');
      if (!(yield* atKyrin())) return false;
      yield* this.wait(rand(1, 3));
      bot.ch?.questAction(1, side.quest, p.npc, this.body.pos);
      for (let t = 0; status() !== 1 && t < 6;) t += yield {};
      if (status() !== 1) { bot.log("Kyrin didn't give it her test's quest", 'warn'); return false; }
    }
    // her test room
    if (status() === 1 && !enough() && this.map.id !== side.room) {
      if (!(yield* atKyrin())) return false;
      yield* this.converse(p.npc);
      for (let t = 0; t < 6 && this.map.id !== side.room; t++) yield* this.wait(1);
      if (this.map.id !== side.room) { bot.log("Kyrin didn't send it into the test room (someone else in it?)", 'warn'); return false; }
    }
    if (this.map.id === side.room) {
      bot.setActivity(`in Kyrin's test room: 15 crystals`);
      bot.combat.only = side.skill;
      let got = false;
      try { got = yield* this.gather(side.crystal, 15, 1500); } finally { bot.combat.only = null; }
      yield* this.converse(p.roomNpc, { choose: (opts) => (got ? null : opts.find((o) => /leave/i.test(o.text))?.n ?? null) });
      for (let t = 0; t < 8 && this.map.id === side.room; t++) yield* this.wait(1);
      if (!enough()) { bot.log(`left the test room with ${bot.count(side.crystal)} crystals`, 'warn'); return false; }
      bot.log('passed the test room');
    }
    // the quest handed in
    if (status() === 1 && enough()) {
      if (!(yield* atKyrin())) return false;
      yield* this.wait(rand(1, 3));
      bot.ch?.questAction(2, side.quest, p.npc, this.body.pos, -1);
      for (let t = 0; status() !== 2 && t < 6;) t += yield {};
    }
    if (status() !== 2) return false;
    // Kyrin: the job
    bot.setActivity(`asking Kyrin to become ${an(name)}`);
    if (!(yield* atKyrin())) return false;
    yield* this.wait(rand(1, 3));
    yield* this.converse(p.npc, { choose: (opts) => opts.find((o) => /choose my occupation|i'?ll choose/i.test(o.text))?.n ?? null });
    for (let t = 0; t < 5 && bot.stats.job !== step.job; t++) yield* this.wait(1);
    return bot.stats.job === step.job;
  }

  /** The map's monsters fought for an item they drop until it has `n` (or `most` seconds): true when it has. */
  *gather(itemId, n, most) {
    const bot = this.bot, b = this.body;
    let t = 0;
    while (bot.count(itemId) < n && t < most && bot.state === 'online') {
      if (this.body?.dead) { t += yield* this.waitFor(2); continue; }
      const d = [...bot.drops.values()].find((x) => x.id === itemId && (x.tried || 0) < 8);
      if (d) { const t0 = b.now; yield* this.walk(d.x, d.y, 6, 15); yield* this.wait(0.3); bot.combat.pickup(d); yield* this.wait(0.5); t += (b.now - t0) / 1000; continue; }
      const m = this.pickMob(() => true);
      if (m) {
        const t0 = b.now;
        yield* this.fight(m, 10);
        // (a fight that came to nothing at once: a beat, not a spin)
        if (b.now === t0) yield* this.wait(rand(0.5, 1));
        t += (b.now - t0) / 1000;
      } else t += yield* this.waitFor(1);
    }
    return bot.count(itemId) >= n;
  }

  /** The new job taken: noted, its points spent and its gear looked over for it. */
  became(step) {
    const bot = this.bot, d = bot.def, name = jobName(step.job);
    d.job = step.job; d.cls = classOf(step.job);
    delete d.jobTriedAt; delete d.jobWait;
    bot.log(`became ${an(name)} at level ${bot.stats.level}`);
    bot.service?.store?.save?.();
    bot.service?.onBotChange?.(bot);
    bot.growth?.soon(1500);
    bot.wardrobe?.soon(3000);
  }
  /** Not this time: again after a while (longer each time it fails). */
  failed(step) {
    const bot = this.bot, d = bot.def;
    d.jobTriedAt = Date.now();
    d.jobWait = Math.min(240, (d.jobWait || 15) * 2);
    bot.log(`didn't become ${an(jobName(step.job))} this time (wants to be ${an(wantName(d.wantJob))}); trying again in ${d.jobWait} min`, 'warn');
    bot.service?.store?.save?.();
  }
}
