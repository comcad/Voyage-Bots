/**
 * A bot that comes into the world on Maple Island, as a new player does: it does the island's quests (Roger's Apple,
 * Heena and Sera, Nina and Sen, Todd's hunting, Robin, Sam, Maria and Lucas, Yoona, Rain's quizzes, Mai's training,
 * Bari's test, Biggs's story), trains a little when it must (Shanks wants level 7 and 150 mesos, unless it has Lucas's
 * letter), and takes Shanks's ship from Southperry to Victoria Island once the island has nothing more for it, or after
 * a long while there anyway. On Victoria it hands in what it carried over (Biggs's word for Olaf) and lives its own
 * role from then on.
 */
import { Townsperson, brainFor } from './roles.mjs';
import { rand, chance, pick } from './brain.mjs';
import { botQuests, onMapleIsland } from '../world/quests.mjs';
import { trainingSpots } from '../world/training.mjs';
import { routeBetween } from '../world/route.mjs';
import { jobStep } from '../world/jobs.mjs';
import { JobSeeker } from './advance.mjs';

const SOUTHPERRY = 2000000, SHANKS = 22000, LETTER = 4031801;
const HOUR = 3600000;
/** Hunting maps on the island's way to Southperry, gentlest first (when none fits its level better). */
const ISLAND_FIELDS = [50000, 1000004, 1010100, 1010004, 1020001, 1010200, 1000005, 1000006];

/** Is the bot still on Maple Island (the map it is on, or will come into the game on)? */
export function onIsland(bot) {
  if (bot.def.leftIsland) return false;
  const m = bot.map?.id ?? bot.def.map ?? bot.def.setup?.map ?? bot.def.startMap;
  return m !== undefined && m !== null && onMapleIsland(m);
}
/** The brain for a bot: the islander's while it is on Maple Island, the job seeker's when a job is due, else its role's. */
export function brainOf(bot) {
  if (onIsland(bot)) return new Islander(bot);
  if (bot.state === 'online' && jobStep(bot)) return new JobSeeker(bot);
  return brainFor(bot);
}

export class Islander extends Townsperson {
  // (no store for it on the island, and no other role while it is here)
  needsShopping() { return false; }
  outOfSupplies() { return false; }
  lifeCheck() { return false; }

  /** The island's quests: those its NPCs give. */
  islandQuest(q) { return q.start.maps.some(onMapleIsland); }

  *main() {
    const bot = this.bot, d = bot.def;
    yield* this.wait(rand(1, 3));
    d.islandSince ??= Date.now();
    for (;;) {
      if (!onMapleIsland(this.map.id)) { yield* this.landed(); return; }
      const level = bot.stats.level || 1;
      // (a long while here: off it goes, whatever is left)
      const enough = Date.now() - d.islandSince > 4 * HOUR;
      if (!enough) {
        // (the island's road only goes one way: each place's quests done before moving on)
        const q = this.pickQuest((x) => this.islandQuest(x), { inOrder: true });
        if (q) { yield* this.doQuest(q); continue; }
      }
      // Shanks takes it at level 7 for 150 mesos, or for Lucas's letter
      const fare = bot.count(LETTER) > 0 || (level >= 7 && (bot.meso || 0) >= 150);
      if (!fare) {
        bot.setActivity(level < 7 ? 'training for the ship (level 7)' : 'hunting mesos for the ship');
        yield* this.trainHere(rand(150, 300));
        continue;
      }
      yield* this.sail();
    }
  }

  /** A stretch of training on one of the island's hunting maps that fits its level. */
  *trainHere(sec) {
    const bot = this.bot, level = bot.stats.level || 1, keepOut = this.settings.keepOut || [];
    const fits = trainingSpots(level, this.map.id, keepOut).filter((s) => onMapleIsland(s.id)).map((s) => s.id);
    const near = (list) => list.filter((m) => m === this.map.id || routeBetween(this.map.id, m, keepOut));
    const to = near(fits)[0] ?? near(ISLAND_FIELDS)[0];
    if (to === undefined) { yield* this.idle(rand(20, 40)); return; }
    if (to !== this.map.id && !(yield* this.travel(to))) { yield* this.wait(10); return; }
    yield* this.session(sec);
  }

  /** To Southperry, and Shanks's ship: every page of his answered yes / next, until it sails. */
  *sail() {
    const bot = this.bot;
    bot.setActivity('off to Southperry for the ship');
    if (this.map.id !== SOUTHPERRY && !(yield* this.travel(SOUTHPERRY))) { bot.log('no way to Southperry', 'warn'); yield* this.wait(15); return; }
    yield* this.wait(rand(2, 6));
    bot.setActivity('asking Shanks for the ship');
    let page = yield* this.talkTo(SHANKS, 90);
    for (let i = 0; page && i < 6 && onMapleIsland(this.map.id); i++) page = yield* this.answer(page, 1, 0);
    for (let t = 0; t < 15 && onMapleIsland(this.map.id); t += 1) yield* this.wait(1);
    if (onMapleIsland(this.map.id)) { bot.log("Shanks didn't take it on the ship", 'warn'); yield* this.wait(rand(20, 40)); }
  }

  /** Off the island: a word, what it carried over handed in, and its own role from here on. */
  *landed() {
    const bot = this.bot, d = bot.def;
    d.leftIsland = true;
    const took = d.islandSince ? Math.round((Date.now() - d.islandSince) / 60000) : null;
    delete d.islandSince;
    bot.log(`made it to Victoria Island${took !== null ? ` after ${took} min on Maple Island` : ''} (level ${bot.stats.level || '?'})`);
    bot.service?.store?.save?.();
    yield* this.wait(rand(2, 5));
    if (chance(0.5)) bot.say(pick(['finally victoria :D', 'woo victoria island', 'omg its so big here', 'made it!!', 'bye maple island']));
    // (a quest given on the island and handed in here: Biggs's word for Olaf)
    this.badQuests = new Set();
    const carried = botQuests().filter((q) => bot.quests?.[q.id]?.status === 1 && this.islandQuest(q) && !q.end.maps.some(onMapleIsland));
    for (const q of carried) if (!this.questLeft(q).length) yield* this.doQuest(q);
    bot.brain = brainOf(bot);
  }
}
