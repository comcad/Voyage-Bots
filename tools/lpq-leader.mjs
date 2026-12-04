// A Ludibrium PQ test with a scripted leader: five helper bots (made once, level 45, Ludibrium) and a leader logged in
// apart from the service, so the helpers treat it as a real player. All start on the recruiting floor (Eos Tower
// 101st floor); the leader forms the party, starts the quest with the Red Sign there and does a leader's part at
// each stage: the passes to the stage's sign, the climb of stage 6, the checks of stage 8, the key of stage 9, the
// prize at the exit.
// node tools/lpq-leader.mjs [minutes]
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.mjs';
import { BotService } from '../src/service.mjs';
import { Bot } from '../src/bot/bot.mjs';
import { Brain, rand } from '../src/bot/brain.mjs';
import { Fighting } from '../src/bot/grind.mjs';
import { serverApi } from '../src/serverapi.mjs';
import { makeSetup, makeName, starterLook, isAmmo, weaponOf, ammoItems } from '../src/bot/looks.mjs';

const minutes = Number(process.argv[2] || 50);
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const RECRUIT = 221024500, ENTRY_NPC = 2040034, EXIT_NPC = 2040035, PASS = 4001022, KEY = 4001023;
const FIRST = 922010100, stageMap = (n) => FIRST + (n - 1) * 100;
const SIGN = { 1: 2040036, 2: 2040037, 3: 2040038, 4: 2040039, 5: 2040040, 7: 2040042, 8: 2040043, 9: 2040044 };
const PASSES = { 1: 25, 2: 15, 3: 32, 4: 6, 5: 24, 7: 3 };

const service = new BotService();
service.start();
service.onBotLog = (b, l) => { if (l.level !== 'info' || /pass|key|joined|party|reactor|room|debug|trap/i.test(l.text)) say(`[${b.name}] ${l.text}`); };
// five helpers of the right level (35-50)
const helpers = [...service.bots.values()].filter((b) => b.def.role === 'helper' && b.def.level >= 35 && b.def.level <= 50).slice(0, 5);
for (const cls of ['warrior', 'bowman', 'thief', 'magician', 'warrior'].slice(helpers.length)) helpers.push(await service.create({ role: 'helper', cls, level: 45, homeMap: 220000000, gender: 'random', personality: 'friendly' }));

// the leader: an account of its own, outside the service's store
const file = path.join(config.data, 'test-leader-lpq.json');
let def;
try { def = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
  const accountName = 'vblead' + Math.random().toString(16).slice(2, 8);
  const acc = await serverApi.newAccount(accountName, 0);
  def = { id: 9998, name: makeName(), gender: 0, accountName, accountId: acc.id, starter: starterLook(0), setup: makeSetup({ cls: 'warrior', level: 45, map: RECRUIT, potions: 150 }), role: 'leader' };
  fs.writeFileSync(file, JSON.stringify(def));
}
const leaderService = { settings: service.settings, isBot: () => false, isBotName: () => false, onBotChange() {}, onBotLog: (b, l) => say(`[leader] ${l.text}`), store: { save: () => fs.writeFileSync(file, JSON.stringify(def)) } };

class LeaderBrain extends Fighting(Brain) {
  event(name, a) {
    if (name === 'groupChat') { say(`[party] ${a[0].name}: ${a[0].text}`); if (/check/i.test(a[0].text)) this.checkAsked = Date.now(); return; }
    if (name === 'chat') { const o = this.bot.others.get(a[0].id); if (o) say(`[map] ${o.name}: ${a[0].text}`); }
    if (name === 'fieldEffect') say(`[effect] ${a[1]}`);
    if (name === 'setField') say(`[leader] now on ${a[0].mapId}`);
    if (name === 'serverMessage' || name === 'notice') say(`[notice] ${JSON.stringify(a[0]).slice(0, 120)}`);
    super.event(name, a);
  }
  acceptsInvite() { return false; }
  /** Picks up what the helpers bring (passes, the key) until it has `want`; meanwhile it fights close by. */
  *collectItem(id, want, most = 600) {
    let t = 0, shown = 0;
    while (this.bot.count(id) < want && t < most) {
      // (stage 2's trap takes everyone into its room: up and out at its top, as players do; the passes come after)
      if (this.map.id === 922010201) { yield* this.waitFor(rand(4, 8)); yield* this.takePortal('out00'); t += 30; continue; }
      const d = [...this.bot.drops.values()].find((x) => x.id === id && Math.abs(x.x - this.body.x) < 600 && Math.abs(x.y - this.body.y) < 200);
      if (process.env.VB_DEBUG && t - shown > 20) { shown = t; say(`[leader] debug: ${id} ${this.bot.count(id)}/${want}, on the floor ${d ? `${d.x},${d.y}` : 'none'}`); }
      if (d) { const t0 = this.body.now; yield* this.walk(d.x, d.y, 6, 10); yield* this.wait(0.3); this.bot.combat.pickup(d); yield* this.wait(0.5); t += (this.body.now - t0) / 1000 + 0.8; continue; }
      const m = this.pickMob((q) => Math.abs(q.x - this.body.x) < 300 && Math.abs(q.y - this.body.y) < 120);
      if (m) { const t0 = this.body.now; yield* this.fight(m, 8); t += (this.body.now - t0) / 1000 + 0.1; }
      else t += yield* this.waitFor(1);
    }
    return this.bot.count(id) >= want;
  }
  *sign(stage) { const p = yield* this.talkTo(SIGN[stage], 120); say(`[leader] sign ${stage}:`, (p?.text || '-').replace(/#\w/g, '').slice(0, 90)); if (p) yield* this.answer(p, 1); return p; }
  *waitFor(s) { let t = 0; while (t < s) t += yield {}; return t; }
  *main() {
    if (this.started) return;   // (one run: a new map doesn't start it over)
    this.started = true;
    this.keepPlan = true;
    const bot = this.bot, names = helpers.map((h) => h.name);
    say('[leader] waiting for the helpers on the recruiting floor:', names.join(', '));
    let t = 0;
    while (t < 300 && !names.every((n) => [...bot.others.values()].some((o) => o.name === n))) t += yield* this.waitFor(2);
    say('[leader] sees', [...bot.others.values()].map((o) => o.name).join(', '));
    if (!bot.party) { bot.ch.partyCreate(); yield* this.waitFor(2); }
    for (const n of names) {
      if (bot.party?.members?.some((m) => m.name === n)) continue;
      bot.ch.partyInvite(n); say('[leader] invited', n); yield* this.waitFor(rand(2, 3));
    }
    t = 0;
    while (t < 40 && (bot.party?.members?.length || 0) < names.length + 1) t += yield* this.waitFor(1);
    say('[leader] party:', bot.party?.members?.map((m) => m.name).join(', '));
    yield* this.waitFor(3);
    const page = yield* this.talkTo(ENTRY_NPC, 120);
    say('[leader] Red Sign:', page?.type, (page?.text || '').slice(0, 60));
    if (page) { const next = yield* this.answer(page, 1, 0); if (next) say('[leader] Red Sign said:', next.text.replace(/#\w/g, '').slice(0, 160)); }
    t = 0;
    while (t < 15 && this.map.id === RECRUIT) t += yield* this.waitFor(1);
    if (this.map.id === RECRUIT) { say('[leader] the quest did not start'); return; }
    for (let stage = 1; stage <= 9; stage++) {
      while (this.map.id !== stageMap(stage)) { if (this.map.id < FIRST || this.map.id > 922011100) return; if (this.map.id >= 922011000) break; t = yield* this.waitFor(1); }
      if (this.map.id >= 922011000) break;
      say(`[leader] stage ${stage}`);
      const t0 = Date.now();
      if (PASSES[stage]) {
        yield* this.sign(stage);
        const ok = yield* this.collectItem(PASS, PASSES[stage], 1500);
        say(`[leader] passes ${bot.count(PASS)}/${PASSES[stage]}${ok ? '' : ' (not all)'} after ${Math.round((Date.now() - t0) / 1000)}s`);
        // (stage 2's trap takes everyone into its room: out at its top, back to the sign)
        if (this.map.id === 922010201) { yield* this.takePortal('out00'); yield* this.waitFor(2); }
        yield* this.sign(stage);
      } else if (stage === 6) {
        for (let tries = 0; tries < 4 && this.map.id === stageMap(6); tries++) yield* this.takePortal('next00');
        say(`[leader] stage 6 climbed after ${Math.round((Date.now() - t0) / 1000)}s`);
        continue;
      } else if (stage === 8) {
        yield* this.sign(8);
        for (let tries = 0; tries < 140 && this.map.id === stageMap(8); tries++) {
          this.checkAsked = 0; let w = 0;
          while (!this.checkAsked && w < 90) w += yield* this.waitFor(1);
          yield* this.waitFor(2);
          const p = yield* this.talkTo(SIGN[8], 60); const text = p?.text || ''; if (p) yield* this.answer(p, 1);
          if (tries % 10 === 0 || /hurry/i.test(text)) say(`[leader] check ${tries + 1}:`, text.slice(0, 50));
          if (/hurry/i.test(text) || (this.effects || []).some((e) => e.at >= t0 && /clear/i.test(e.name))) break;
        }
      } else if (stage === 9) {
        yield* this.sign(9);
        const ok = yield* this.collectItem(KEY, 1, 1500);
        say(`[leader] key ${ok ? 'in hand' : 'not found'} after ${Math.round((Date.now() - t0) / 1000)}s`);
        yield* this.sign(9);
        t = 0; while (t < 20 && this.map.id === stageMap(9)) t += yield* this.waitFor(1);
        break;
      }
      yield* this.waitFor(2);
      yield* this.takePortal('next00');
    }
    // the bonus (a minute), then the prize at the exit
    t = 0; while (t < 150 && this.map.id !== 922011100) t += yield* this.waitFor(1);
    if (this.map.id === 922011100) { yield* this.waitFor(rand(3, 6)); let p = yield* this.talkTo(EXIT_NPC, 60); for (let i = 0; p && i < 3; i++) p = yield* this.answer(p, 1); }
    say('[leader] done: on', this.map.id);
  }
}

if (def.charId) await serverApi.setup(def.charId, { map: RECRUIT }).catch((e) => say('[leader] could not set its map:', e.message));
const leader = new Bot(def, leaderService);
leader.brain = new LeaderBrain(leader);
for (const h of helpers) {
  h.def.helpWith = def.name; h.def.homeMap = 220000000;
  // skills, potions and ammunition for its own weapon, as a fresh setup gives them
  if (h.def.charId) {
    const fresh = makeSetup({ cls: h.def.cls, level: h.def.level, job: h.def.job, map: RECRUIT, potions: 150 });
    const items = fresh.items.filter((i) => !isAmmo(i.id)).concat(ammoItems(weaponOf(h.def.setup?.equipped)));
    await serverApi.setup(h.def.charId, { skills: fresh.skills, items }).then(() => say(`[${h.name}] ${h.def.cls} ${h.def.level}, skills ${JSON.stringify(fresh.skills)}`)).catch((e) => say(h.name, 'setup failed:', e.message));
    h.def.potions = 99; h.def.ammo = null;
  }
}
let ending = false;
function end() {
  if (ending) return;
  ending = true;
  const ms = service.stop();
  setTimeout(() => leader.stop('test over'), ms + 300);
  setTimeout(() => process.exit(0), ms + 2000);
}
process.on('SIGTERM', end);
process.on('SIGINT', end);
await leader.start(0);
say('[leader] in the game as', def.name, 'on', leader.map?.name);
const beat = setInterval(() => { try { leader.tick(performance.now()); } catch (e) { say('[leader] step failed', e.stack); } }, 30);
for (const [i, h] of helpers.entries()) { await new Promise((r) => setTimeout(r, 1500 + i * 1500)); await service.login(h.id, { map: RECRUIT }).catch((e) => say(h.name, 'could not log in:', e.message)); }
const status = setInterval(() => say('status:', [leader, ...helpers].map((b) => `${b.name}@${b.map?.id || '-'}:${b.activity} (${b.body ? Math.round(b.body.x) + ',' + Math.round(b.body.y) : '-'}${b.body?.ladder ? ' rope' : ''} hp ${b.stats.hp} p ${b.count?.(PASS) ?? 0})`).join(' | ')), 20000);
await new Promise((r) => setTimeout(r, minutes * 60000));
clearInterval(status); clearInterval(beat);
end();
