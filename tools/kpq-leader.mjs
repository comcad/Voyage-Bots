// A Kerning PQ test with a scripted leader: three helper bots (made once, level 25, in Kerning City) and a leader
// logged in apart from the service, so the helpers treat it as a real player. The leader forms the party, starts the
// quest with Lakelis and does a leader's part at each stage (passes to Cloto, checking the stage 2-4 answers).
// node tools/kpq-leader.mjs [minutes]
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.mjs';
import { BotService } from '../src/service.mjs';
import { Bot } from '../src/bot/bot.mjs';
import { Brain, rand } from '../src/bot/brain.mjs';
import { Fighting } from '../src/bot/grind.mjs';
import { serverApi } from '../src/serverapi.mjs';
import { makeSetup, starterLook, isAmmo, weaponOf, ammoItems } from '../src/bot/looks.mjs';

const minutes = Number(process.argv[2] || 25);
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const KERNING = 103000000, LAKELIS = 9020000, CLOTO = 9020001, PASS = 4001008;

const service = new BotService();
service.start();
service.onBotLog = (b, l) => { if (l.level !== 'info' || /pass|Cloto|coupon|rope|joined|party|debug/i.test(l.text)) say(`[${b.name}] ${l.text}`); };
// three helpers of the right level
const helpers = [...service.bots.values()].filter((b) => b.def.role === 'helper' && b.def.level >= 21 && b.def.level <= 30).slice(0, 3);
for (const cls of ['warrior', 'thief', 'bowman'].slice(helpers.length)) helpers.push(await service.create({ role: 'helper', cls, level: 25, homeMap: KERNING, gender: 'random', personality: 'friendly' }));

// the leader: an account of its own, outside the service's store
const file = path.join(config.data, 'test-leader.json');
let def;
try { def = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
  const accountName = 'vblead' + Math.random().toString(16).slice(2, 8);
  const acc = await serverApi.newAccount(accountName, 0);
  def = { id: 9999, name: 'Leadtest' + Math.floor(Math.random() * 90 + 10), gender: 0, accountName, accountId: acc.id, starter: starterLook(0), setup: makeSetup({ cls: 'warrior', level: 25, map: KERNING }), role: 'leader' };
  fs.writeFileSync(file, JSON.stringify(def));
}
const leaderService = { settings: service.settings, isBot: () => false, isBotName: () => false, onBotChange() {}, onBotLog: (b, l) => say(`[leader] ${l.text}`), store: { save: () => fs.writeFileSync(file, JSON.stringify(def)) } };

class LeaderBrain extends Fighting(Brain) {
  event(name, a) {
    if (name === 'groupChat') { say(`[party] ${a[0].name}: ${a[0].text}`); if (/check|cloto/i.test(a[0].text)) this.checkAsked = Date.now(); return; }
    if (name === 'chat') { const o = this.bot.others.get(a[0].id); if (o) say(`[map] ${o.name}: ${a[0].text}`); }
    if (name === 'fieldEffect') say(`[effect] ${a[1]}`);
    if (name === 'setField') say(`[leader] now on ${a[0].mapId}`);
    super.event(name, a);
  }
  acceptsInvite() { return false; }
  *lootPasses(want, most = 300) {
    let t = 0;
    const need = () => (typeof want === 'function' ? want() : want);
    let shown = 0;
    while (this.bot.count(PASS) < need() && t < most) {
      const d = [...this.bot.drops.values()].find((x) => x.id === PASS);
      if (process.env.VB_DEBUG && t - shown > 15) { shown = t; say(`[leader] debug: passes ${this.bot.count(PASS)}/${need()}, pass on the floor ${d ? `${d.oid} at ${d.x},${d.y} tried ${d.tried || 0}` : 'none'}, me ${Math.round(this.body.x)},${Math.round(this.body.y)}`); }
      if (d) { const t0 = this.body.now; yield* this.walk(d.x, d.y, 6, 10); yield* this.wait(0.3); this.bot.combat.pickup(d); yield* this.wait(0.5); t += (this.body.now - t0) / 1000 + 0.8; continue; }
      // meanwhile it fights near where it stands, as a leader does (its kills drop coupons for the others too)
      const m = this.pickMob((q) => Math.abs(q.x - this.body.x) < 500 && Math.abs(q.y - this.body.y) < 200);
      if (m) { const t0 = this.body.now; yield* this.fight(m, 10); t += (this.body.now - t0) / 1000 + 0.1; }
      else t += yield* this.waitFor(1);
    }
    return this.bot.count(PASS) >= need();
  }
  /** The party members on this map besides the leader (one who died or left no longer counts). */
  othersHere() { const ids = new Set(this.bot.party?.members?.map((m) => m.id) || []); return [...this.bot.others.values()].filter((o) => ids.has(o.id)).length; }
  *waitFor(s) { let t = 0; while (t < s) t += yield {}; return t; }
  *main() {
    if (this.started) return;   // (one run: a new map doesn't start it over)
    this.started = true;
    this.keepPlan = true;
    const bot = this.bot, names = helpers.map((h) => h.name);
    say('[leader] waiting for the helpers in Kerning City:', names.join(', '));
    let t = 0;
    while (t < 240 && !names.every((n) => [...bot.others.values()].some((o) => o.name === n))) t += yield* this.waitFor(2);
    say('[leader] sees', [...bot.others.values()].map((o) => o.name).join(', '));
    // (a party left from an earlier run is kept)
    if (!bot.party) { bot.ch.partyCreate(); yield* this.waitFor(2); }
    for (const n of names) {
      if (bot.party?.members?.some((m) => m.name === n)) continue;
      bot.ch.partyInvite(n); say('[leader] invited', n); yield* this.waitFor(rand(2, 3));
    }
    t = 0;
    while (t < 30 && (bot.party?.members?.length || 0) < names.length + 1) t += yield* this.waitFor(1);
    say('[leader] party:', bot.party?.members?.map((m) => m.name).join(', '));
    yield* this.waitFor(3);
    const page = yield* this.talkTo(LAKELIS, 120);
    say('[leader] Lakelis:', page?.type, page?.text?.slice(0, 80));
    if (page) { const next = yield* this.answer(page, 1, 0); if (next) say('[leader] Lakelis said:', next.text.slice(0, 160)); }
    t = 0;
    while (t < 15 && this.map.id === KERNING) t += yield* this.waitFor(1);
    if (this.map.id === KERNING) { say('[leader] the quest did not start'); return; }
    this.keepPlan = true;
    for (const stage of [1, 2, 3, 4, 5]) {
      while (this.map.id !== 103000800 + stage - 1) { if (this.map.id < 103000800 || this.map.id > 103000805) return; t = yield* this.waitFor(1); }
      say(`[leader] stage ${stage}`);
      if (stage === 1) {
        const ok = yield* this.lootPasses(() => this.othersHere(), 900);
        say('[leader] passes', bot.count(PASS), ok ? '' : '(not all)');
        let p = yield* this.talkTo(CLOTO, 120); say('[leader] Cloto:', p?.text?.slice(0, 90)); if (p) yield* this.answer(p, 1);
      } else if (stage <= 4) {
        let p = yield* this.talkTo(CLOTO, 120); say('[leader] Cloto:', p?.text?.slice(0, 60)); if (p) yield* this.answer(p, 1);
        for (let tries = 0; tries < 25; tries++) {
          this.checkAsked = 0; let w = 0;
          while (!this.checkAsked && w < 90) w += yield* this.waitFor(1);
          yield* this.waitFor(2);
          p = yield* this.talkTo(CLOTO, 60); const text = p?.text || ''; if (p) yield* this.answer(p, 1);
          say(`[leader] check ${tries + 1}:`, text.slice(0, 50));
          if (/hurry on to the next stage/i.test(text)) break;
        }
      } else {
        const ok = yield* this.lootPasses(10, 900);
        say('[leader] stage 5 passes', bot.count(PASS), ok ? '' : '(not all)');
        let p = yield* this.talkTo(CLOTO, 120); say('[leader] Cloto:', p?.text?.slice(0, 90)); if (p) yield* this.answer(p, 1);
        yield* this.waitFor(3);
        p = yield* this.talkTo(CLOTO, 60); if (p) { say('[leader] Cloto:', p.text.slice(0, 60)); yield* this.answer(p, 1); }
        say('[leader] done: the PQ is cleared');
        return;
      }
      yield* this.waitFor(2);
      yield* this.takePortal('next00');
    }
  }
}

// back in Kerning City for the start (set while it is logged out, as for the helpers)
if (def.charId) await serverApi.setup(def.charId, { map: KERNING }).catch((e) => say('[leader] could not set its map:', e.message));
const leader = new Bot(def, leaderService);
leader.brain = new LeaderBrain(leader);
for (const h of helpers) {
  h.def.helpWith = def.name; h.def.homeMap = KERNING;
  // skills and ammunition as a fresh setup gives them, and full potions (they have been through earlier runs)
  if (h.def.charId) {
    const fresh = makeSetup({ cls: h.def.cls, level: h.def.level, job: h.def.job, map: KERNING, potions: 150 });
    // (the ammunition its own weapon shoots: a fresh setup's is for whatever weapon that setup picked)
    const items = fresh.items.filter((i) => !isAmmo(i.id)).concat(ammoItems(weaponOf(h.def.setup?.equipped)));
    await serverApi.setup(h.def.charId, { skills: fresh.skills, items }).then(() => say(`[${h.name}] skills ${JSON.stringify(fresh.skills)}`)).catch((e) => say(h.name, 'setup failed:', e.message));
    h.def.potions = 99;
  }
}
// the end (the time is up, or a stop from outside: SIGTERM, Ctrl-C): out one at a time, the leader last, as the server
// copes badly with players leaving one map at the same instant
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
// (it is not one of the service's bots, so it gets a beat of its own, as smooth as a player's game)
const beat = setInterval(() => { try { leader.tick(performance.now()); } catch (e) { say('[leader] step failed', e.stack); } }, 30);
for (const [i, h] of helpers.entries()) { await new Promise((r) => setTimeout(r, 1500 + i * 1500)); await service.login(h.id, { map: KERNING }).catch((e) => say(h.name, 'could not log in:', e.message)); }
const status = setInterval(() => say('status:', [leader, ...helpers].map((b) => `${b.name}@${b.map?.id || '-'}:${b.activity} (${b.body ? Math.round(b.body.x) + ',' + Math.round(b.body.y) : '-'}${b.body?.ladder ? ' rope' : ''} mobs ${b.mobs.list.size} exp ${b.stats.exp} hp ${b.stats.hp} walk ${b.walker?.state})`).join(' | ')), 20000);
await new Promise((r) => setTimeout(r, minutes * 60000));
clearInterval(status);
end();
