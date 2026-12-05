/**
 * A bot off to take its next job, as a player does once their level allows it: to its job's instructor, through the
 * instructor's talk (and, from the second job on, the tests they send it on), and back to its own role with the new
 * job, its points spent and its gear changed for it. A step that fails is tried again after a while.
 */
import { Townsperson, brainFor } from './roles.mjs';
import { rand, chance, pick } from './brain.mjs';
import { jobStep, wantName } from '../world/jobs.mjs';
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
