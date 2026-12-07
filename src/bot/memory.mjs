/**
 * Each bot's own memory, kept between logins in data/memory/<bot id>.json: what it said (and where, to whom), what it
 * did (the events of its log), where it stands (level, job, fame, mesos, what it wears and carries, as the server last
 * said), the people it has dealt with, and the gear it is after. The language model playing it is told what it
 * remembers; the page shows it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { itemName } from '../world/items.mjs';
import { jobName } from './looks.mjs';

const SAID = 40, DID = 80, PEOPLE = 80;
const dir = () => path.join(config.data, 'memory');

/** Log lines that are not worth remembering: moment-to-moment chatter of the service, not things it did. */
const NOISE = /^(debug:|said: |whispered to |said in party: |said in trade: |opened a trade|confirmed the trade|chatting with)/;

/** Worn slots by position, as the game numbers them (cash items, at -101 and on, are for show only). */
const SLOT = { '-1': 'hat', '-2': 'face', '-3': 'eyes', '-4': 'earrings', '-5': 'top', '-6': 'bottom', '-7': 'shoes', '-8': 'gloves', '-9': 'cape', '-10': 'shield', '-11': 'weapon', '-12': 'ring', '-13': 'ring', '-15': 'ring', '-16': 'ring', '-17': 'pendant' };

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 2 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

export class Memory {
  constructor(bot) {
    this.bot = bot;
    this.file = path.join(dir(), `${bot.id}.json`);
    let m = {};
    try { m = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* a new bot: nothing yet */ }
    this.said = m.said || [];
    this.did = m.did || [];
    this.self = m.self || {};
    this.people = m.people || {};
    this.goals = m.goals || [];
    this.dirty = false; this.timer = null;
  }

  /** Changed: written within a few seconds (once, however much changes meanwhile). */
  touch() {
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.save(); }, 10000);
  }
  save() {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(dir(), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ said: this.said, did: this.did, self: this.self, people: this.people, goals: this.goals }));
      fs.renameSync(tmp, this.file);
    } catch (e) { this.bot.service?.log?.(`${this.bot.name}'s memory was not saved: ${e.message}`, 'warn'); }
  }
  forget() { clearTimeout(this.timer); this.timer = null; try { fs.unlinkSync(this.file); } catch { /* none */ } }

  /** A line of its log: what it said goes with what it said, an event with what it did. */
  noteLog(text, level) {
    if (level !== 'info' || !text) return;
    let m;
    if ((m = /^said: (.*)$/.exec(text))) return this.noteSaid(m[1], 'map');
    if ((m = /^whispered to (\S+): (.*)$/.exec(text))) return this.noteSaid(m[2], 'whisper', m[1]);
    if ((m = /^said in party: (.*)$/.exec(text))) return this.noteSaid(m[1], 'party');
    if ((m = /^said in trade: (.*)$/.exec(text))) return this.noteSaid(m[1], 'trade');
    if (NOISE.test(text)) return;
    this.noteDid(text);
  }
  noteSaid(text, how = 'map', to = null) {
    this.said.push({ at: Date.now(), text: String(text).slice(0, 70), how, ...(to ? { to } : {}), where: this.bot.map?.name || '' });
    if (this.said.length > SAID) this.said.splice(0, this.said.length - SAID);
    this.touch();
  }
  noteDid(text) {
    const last = this.did[this.did.length - 1];
    // (the same thing again a moment later: once)
    if (last && last.text === text && Date.now() - last.at < 60000) return;
    this.did.push({ at: Date.now(), text: String(text).slice(0, 160), where: this.bot.map?.name || '' });
    if (this.did.length > DID) this.did.splice(0, this.did.length - DID);
    this.touch();
  }

  /** Someone it dealt with, and how (talked, traded, trained together, partied...). */
  met(name, how) {
    if (!name) return;
    const k = String(name), p = this.people[k] || { first: Date.now(), times: 0, what: {} };
    p.times++; p.last = Date.now(); p.what[how] = (p.what[how] || 0) + 1;
    this.people[k] = p;
    const names = Object.keys(this.people);
    if (names.length > PEOPLE) {
      names.sort((a, b) => this.people[a].last - this.people[b].last);
      for (const n of names.slice(0, names.length - PEOPLE)) delete this.people[n];
    }
    this.touch();
    // (enough of that makes a friend)
    this.bot.friends?.met(k, how);
  }
  /** What it remembers of someone, in words, or ''. */
  about(name) {
    const p = this.people[String(name)];
    if (!p) return '';
    const what = Object.entries(p.what).map(([k, n]) => (n > 1 ? `${k} ${n} times` : k)).join(', ');
    return `You know ${name}: ${what}; last ${ago(p.last)}.`;
  }

  /** Where it stands now, from what the server last said: level, job, fame, mesos, map, what it wears and carries. */
  snapshot() {
    const b = this.bot, s = b.stats || {}, inv = b.inventory;
    const self = { ...this.self, at: Date.now() };
    if (s.level !== undefined) self.level = s.level;
    if (s.job !== undefined) { self.job = s.job; self.jobName = jobName(s.job); }
    if (s.fame !== undefined) self.fame = s.fame;
    if (b.meso !== undefined) self.meso = b.meso;
    if (b.map) self.map = b.map.name;
    if (inv) {
      self.worn = Object.entries(inv.equipped || {}).filter(([pos]) => Number(pos) > -100 && SLOT[pos]).sort((a, b2) => Number(b2[0]) - Number(a[0]))
        .map(([pos, it]) => ({ slot: SLOT[pos], id: it.id, name: itemName(it.id), ...(it.watk ? { att: it.watk } : {}), ...(it.matk ? { matt: it.matk } : {}) }));
      const counts = new Map();
      for (const tab of [1, 2, 3, 4]) for (const [slot, it] of Object.entries(inv[tab] || {})) if (it && Number(slot) > 0) counts.set(it.id, (counts.get(it.id) || 0) + (it.qty || 1));
      self.bag = [...counts].sort((x, y) => y[1] - x[1]).slice(0, 20).map(([id, n]) => ({ id, name: itemName(id), n }));
    }
    // (a level, job or fame of its own: remembered as something that happened)
    if (this.self.fame !== undefined && self.fame !== undefined && self.fame !== this.self.fame) this.noteDid(`fame ${self.fame > this.self.fame ? 'up' : 'down'} to ${self.fame}`);
    if (this.self.job !== undefined && self.job !== undefined && self.job !== this.self.job) this.noteDid(`became a ${self.jobName}`);
    this.self = self;
    this.touch();
  }

  /**
   * What it remembers, in a few lines, for the language model playing it: itself, what it is after, what it did and
   * said lately.
   */
  brief() {
    const s = this.self, out = [];
    if (s.level) out.push(`You are level ${s.level}${s.jobName ? ` (${s.jobName})` : ''}, fame ${s.fame ?? 0}, with ${s.meso ?? 0} mesos.`);
    if (s.worn?.length) out.push(`You wear: ${s.worn.map((w) => `${w.name} (${w.slot})`).join(', ')}.`);
    const goal = this.goals.find((g) => !g.got);
    if (goal) out.push(`You are working toward ${goal.name} (${goal.why}).`);
    const did = this.did.slice(-8).map((d) => `${d.text} (${ago(d.at)})`);
    if (did.length) out.push(`What you did lately: ${did.join('; ')}.`);
    const said = this.said.slice(-5).map((d) => `"${d.text}"`);
    if (said.length) out.push(`Things you said lately: ${said.join(', ')}.`);
    return out.join('\n');
  }

  /** For the page. */
  view() {
    return { self: this.self, goals: this.goals, did: this.did.slice(-30), said: this.said.slice(-20), people: Object.entries(this.people).sort((a, b) => b[1].last - a[1].last).slice(0, 15).map(([name, p]) => ({ name, ...p })) };
  }
}
