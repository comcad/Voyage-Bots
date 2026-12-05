/**
 * A bot off to take its next job, as a player does once their level allows it: to its job's instructor, through the
 * instructor's talk (and, from the second job on, the tests they send it on), and back to its own role with the new
 * job, its points spent and its gear changed for it. A step that fails is tried again after a while.
 */
import { Townsperson, brainFor } from './roles.mjs';
import { rand, chance, pick } from './brain.mjs';
import { jobStep, wantName, FIRST, SECOND, MARBLE, PROOF } from '../world/jobs.mjs';
import { classOf, jobName } from './looks.mjs';
import { mapName } from '../world/maps.mjs';
import { an } from './runs.mjs';

/** A menu page's choices: [{ n, text }] from its #L<n># ... #l parts. */
export function menuOf(text = '') {
  return [...String(text).matchAll(/#L(\d+)#(.*?)(?=#l|#L|\r|\n|$)/g)].map((m) => ({ n: Number(m[1]), text: m[2].replace(/#[a-zA-Z]/g, '').trim() }));
}

export class JobSeeker extends Townsperson {
  // (its mind on the job: no shopping trips or other roles on the way)
  needsShopping() { return false; }
  outOfSupplies() { return false; }
  lifeCheck() { return false; }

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
   * choices; null ends the talk). False when it couldn't get to the NPC.
   */
  *converse(npcId, { choose, most = 90 } = {}) {
    let page = yield* this.talkTo(npcId, most);
    if (!page) return false;
    for (let i = 0; page && i < 24; i++) {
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

  /** To a map (true once there). */
  *goTo(m) { return this.map.id === m || (yield* this.travel(m)); }

  /**
   * The second job: the instructor's letter, the tester, the test (30 Dark Marbles, then the colleague inside for the
   * Proof of a Hero), and the instructor again for the branch it wants. Picks up where it left off (a letter in its
   * bag, in the test, the proof in hand).
   */
  *secondJob(step) {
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
      const got = yield* this.marbles(1800);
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
  /** The test map's monsters fought for their Dark Marbles until it has 30 (or `most` seconds): true when it has. */
  *marbles(most) {
    const bot = this.bot, b = this.body;
    let t = 0;
    while (bot.count(MARBLE) < 30 && t < most && bot.state === 'online') {
      if (this.body?.dead) { t += yield* this.waitFor(2); continue; }
      const d = [...bot.drops.values()].find((x) => x.id === MARBLE && (x.tried || 0) < 8);
      if (d) { const t0 = b.now; yield* this.walk(d.x, d.y, 6, 15); yield* this.wait(0.3); bot.combat.pickup(d); yield* this.wait(0.5); t += (b.now - t0) / 1000 + 0.8; continue; }
      const m = this.pickMob(() => true);
      if (m) { const t0 = b.now; yield* this.fight(m, 10); t += (b.now - t0) / 1000 + 0.1; }
      else t += yield* this.waitFor(1);
    }
    return bot.count(MARBLE) >= 30;
  }

  /** The new job taken: noted, a word now and then, its points spent and its gear looked over for it. */
  became(step) {
    const bot = this.bot, d = bot.def, name = jobName(step.job);
    d.job = step.job; d.cls = classOf(step.job);
    delete d.jobTriedAt; delete d.jobWait;
    bot.log(`became ${an(name)} at level ${bot.stats.level}`);
    bot.service?.store?.save?.();
    bot.service?.onBotChange?.(bot);
    if (chance(0.6)) setTimeout(() => bot.state === 'online' && bot.say(pick([`im ${an(name.toLowerCase())} now!!`, `${name.toLowerCase()} finally :D`, 'job advanced!', `yay ${name.toLowerCase()}`, 'finally got my job'])), 3000 + Math.random() * 4000);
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
