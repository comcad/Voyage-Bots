/**
 * Its AP and SP spent as they come (a new level, a new job): AP into its job's stats, SP into its skills in its
 * plan's order (src/world/jobs.mjs), a point at a time as a player clicks them, each sent once the server has taken
 * the last. Whatever its role or plan, alongside it.
 */
import { apTarget, spTarget, skillName } from '../world/jobs.mjs';
import { attackSkills } from './combat.mjs';
import { keptBuffs } from './buffs.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Growth {
  constructor(bot) { this.bot = bot; this.timer = null; this.running = false; this.stopped = false; }

  /** A look at its points a moment from now (once, however many changes come meanwhile). */
  soon(ms = 1500 + Math.random() * 3500) {
    if (this.timer || this.running) return;
    this.timer = setTimeout(() => { this.timer = null; this.spend().catch((e) => this.bot.log(`spending points: ${e.message}`, 'warn')); }, ms);
  }
  stop() { clearTimeout(this.timer); this.timer = null; this.stopped = true; }

  async spend() {
    const bot = this.bot;
    if (this.running || bot.state !== 'online' || !bot.ch) return;
    this.running = true; this.stopped = false;
    const until = async (test, ms = 3000) => { for (let t = 0; t < ms; t += 100) { if (test()) return true; await sleep(100); } return false; };
    const live = () => !this.stopped && bot.state === 'online' && bot.ch;
    const stats = {}, skills = {};
    try {
      for (let n = 0; n < 500 && live(); n++) {
        const a = apTarget(bot);
        if (!a) break;
        const before = bot.stats.ap;
        bot.ch.distributeAp(a.flag);
        if (!(await until(() => bot.stats.ap < before))) { bot.log(`the server didn't take an AP point for ${a.stat.toUpperCase()}`, 'warn'); break; }
        stats[a.stat] = (stats[a.stat] || 0) + 1;
        await sleep(120 + Math.random() * 380);
      }
      for (let n = 0; n < 300 && live(); n++) {
        const id = spTarget(bot, attackSkills(), keptBuffs(bot.buffs?.weaponType || 0));
        if (!id) break;
        const before = bot.skills?.[id] || 0;
        bot.ch.distributeSp(id);
        if (!(await until(() => (bot.skills?.[id] || 0) > before))) { bot.log(`the server didn't take an SP point for ${skillName(id)}`, 'warn'); break; }
        skills[id] = bot.skills[id];
        await sleep(200 + Math.random() * 500);
      }
    } finally { this.running = false; }
    const ap = Object.entries(stats).map(([k, n]) => `${n} ${k.toUpperCase()}`);
    const sp = Object.entries(skills).map(([id, lv]) => `${skillName(Number(id))} ${lv}`);
    if (ap.length || sp.length) {
      bot.log(`spent its points: ${[ap.length ? `AP ${ap.join(', ')}` : '', sp.length ? `SP to ${sp.join(', ')}` : ''].filter(Boolean).join('; ')}`);
      bot.service?.onBotChange?.(bot);
    }
  }
}
