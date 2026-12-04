// An Orbis PQ test with a scripted leader: five helper bots (made once, level 60, one of each job) and a leader logged
// in apart from the service, so the helpers treat it as a real player. All start at the Tower of Goddess' door
// (200080101); the leader forms the party, starts the quest and does a leader's part room by room: Eak brought back
// at the entrance, each room's statue piece (Eak's word on a try passed on in party chat), the statue, the garden's
// Root of Life, Minerva, and the prize.
// node tools/opq-leader.mjs [minutes]
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.mjs';
import { BotService } from '../src/service.mjs';
import { Bot } from '../src/bot/bot.mjs';
import { Brain, rand } from '../src/bot/brain.mjs';
import { Fighting } from '../src/bot/grind.mjs';
import { serverApi } from '../src/serverapi.mjs';
import { makeSetup, makeName, starterLook, isAmmo, weaponOf, ammoItems, withMobility } from '../src/bot/looks.mjs';

const minutes = Number(process.argv[2] || 50);
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const RECRUIT = 200080101, ENTRY_NPC = 2013000, EAK = 2013001, CLOUD = 4001063, WALKWAY_PIECE = 4001050;
const ENTRANCE = 920010000, CENTER = 920010100, WALKWAY = 920010200, STORAGE = 920010300, EAK_LIGHT = 2006000;
const LOBBY = 920010400, SEALED = 920010500, LOUNGE = 920010600, CLIMB = 920010700, GARDEN = 920010800, CLEAR = 920011300;
const MUSIC = 2008006, LOUNGE_PIECE = 4001052, ROOT = 4001055, MINERVA = 2013002, MINERVA_STATUE = 2006001;
const SCARS = (id) => id >= 2008000 && id <= 2008005;
const PIECES = [4001044, 4001045, 4001046, 4001047, 4001048, 4001049];

const service = new BotService();
service.start();
service.onBotLog = (b, l) => { if (l.level !== 'info' || /cloud|piece|joined|party|reactor|debug: (speed|hit reactor|drop 400|pickup)|put/i.test(l.text)) say(`[${b.name}] ${l.text}`); };
// five helpers of the right level (51-70), one of each job
const helpers = [...service.bots.values()].filter((b) => b.def.role === 'helper' && b.def.level >= 51 && b.def.level <= 70).slice(0, 5);
for (const cls of ['warrior', 'bowman', 'thief', 'magician', 'pirate'].slice(helpers.length)) helpers.push(await service.create({ role: 'helper', cls, level: 60, homeMap: 200000000, gender: 'random', personality: 'friendly' }));

// the leader: an account of its own, outside the service's store
const file = path.join(config.data, 'test-leader-opq.json');
let def;
try { def = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
  const accountName = 'vblead' + Math.random().toString(16).slice(2, 8);
  const acc = await serverApi.newAccount(accountName, 0);
  def = { id: 9997, name: makeName(), gender: 0, accountName, accountId: acc.id, starter: starterLook(0), setup: makeSetup({ cls: 'warrior', level: 60, map: RECRUIT, potions: 150, mobility: true }), role: 'leader' };
  fs.writeFileSync(file, JSON.stringify(def));
}
const leaderService = { settings: service.settings, isBot: () => false, isBotName: () => false, onBotChange() {}, onBotLog: (b, l) => say(`[leader] ${l.text}`), store: { save: () => fs.writeFileSync(file, JSON.stringify(def)) } };

class LeaderBrain extends Fighting(Brain) {
  event(name, a) {
    if (name === 'groupChat') { say(`[party] ${a[0].name}: ${a[0].text}`); if (/check/i.test(a[0].text)) this.checkAsked = Date.now(); return; }
    if (name === 'chat') { const o = this.bot.others.get(a[0].id); if (o) say(`[map] ${o.name}: ${a[0].text}`); }
    if (name === 'fieldEffect') say(`[effect] ${a[1]}`);
    if (name === 'bossHp' && (a[1] <= 0 || !(Date.now() - this.bossShown < 10000))) { this.bossShown = Date.now(); say(`[boss] ${a[1]}/${a[2]}`); }
    if (name === 'setField') say(`[leader] now on ${a[0].mapId}`);
    super.event(name, a);
  }
  acceptsInvite() { return false; }
  /** Picks up what the helpers bring until it has `want` (or the time is up); meanwhile it fights close by. */
  *collectItem(id, want, most = 600) {
    let t = 0, shown = 0;
    while (this.bot.count(id) < want && t < most) {
      const d = [...this.bot.drops.values()].find((x) => x.id === id && Math.abs(x.x - this.body.x) < 600 && Math.abs(x.y - this.body.y) < 200);
      if (process.env.VB_DEBUG && t - shown > 20) { shown = t; say(`[leader] debug: ${id} ${this.bot.count(id)}/${want}`); }
      if (d) { const t0 = this.body.now; yield* this.walk(d.x, d.y, 6, 10); yield* this.wait(0.3); this.bot.combat.pickup(d); yield* this.wait(0.5); t += (this.body.now - t0) / 1000 + 0.8; continue; }
      // (never a boss while a helper still stands: the leader dying, or getting up after, ends the quest for everyone;
      // with every helper down and the boss nearly done, the leader finishes it)
      const helpersUp = helpers.some((h) => h.map?.id === this.map.id && h.body && !h.body.dead);
      const boss = [...this.bot.mobs.values()].find((q) => q.kind?.boss);
      if (boss && !helpersUp && (boss.hpPct ?? 100) < 20) { const t0 = this.body.now; yield* this.fight(boss, 10); t += (this.body.now - t0) / 1000 + 0.1; continue; }
      const m = this.pickMob((q) => !q.kind?.boss && Math.abs(q.x - this.body.x) < 300 && Math.abs(q.y - this.body.y) < 120);
      if (m) { const t0 = this.body.now; yield* this.fight(m, 8); t += (this.body.now - t0) / 1000 + 0.1; }
      else t += yield* this.waitFor(1);
    }
    return this.bot.count(id) >= want;
  }
  *eak() { const p = yield* this.talkTo(EAK, 120); say('[leader] Eak:', (p?.text || '-').replace(/#\w/g, '').slice(0, 110)); if (p) yield* this.answer(p, 1); return p; }
  /** Through a room's door from the center tower; true once in that room. */
  *room(door, mapId) {
    if (this.map.id !== CENTER) return false;
    for (let tries = 0; tries < 3 && this.map.id === CENTER; tries++) yield* this.takePortal(door);
    if (this.map.id !== mapId) { say(`[leader] could not get into ${mapId} by ${door}`); return false; }
    return true;
  }
  /** Back to the center tower by the room's way out. */
  *back() { yield* this.waitFor(2); for (let tries = 0; tries < 3 && this.map.id !== CENTER; tries++) yield* this.takePortal('st00'); }
  /**
   * A stage the helpers try answers at (platforms, levers): each time one asks for a check, Eak's word on it, passed on
   * in party chat as "one right" / "none right"; until the stage's clear, or the time is up.
   */
  *checks(mapId, most) {
    const t0 = Date.now(), since = Date.now();
    let asked = this.checkAsked || 0;   // (only what is asked here: an earlier room's "check" is done with)
    while (this.map.id === mapId && Date.now() - t0 < most * 1000) {
      if ((this.effects || []).some((e) => e.at >= since && /clear/i.test(e.name))) return true;
      if (!this.checkAsked || this.checkAsked <= asked) { yield* this.waitFor(1); continue; }
      asked = this.checkAsked;
      yield* this.waitFor(rand(1, 2));
      const p = yield* this.talkTo(EAK, 60), text = (p?.text || '').replace(/#\w/g, '');
      say('[leader] Eak:', text.slice(0, 110) || '-');
      if (p) yield* this.answer(p, 1);
      let word = null;
      if (/right combination/i.test(text)) return true;
      if (/^one of/i.test(text)) word = rand(0, 1) < 0.5 ? 'eak says one is right' : 'one right';
      else if (/all of the platforms|both of the pushed/i.test(text)) word = rand(0, 1) < 0.5 ? 'eak says none right' : 'none right, both wrong';
      else if (/exactly/i.test(text)) word = /levers/i.test(text) ? 'not 2 levers pushed' : 'not 3 on the platforms';
      if (word) this.speak(word, { party: true, now: true });
    }
    return false;
  }
  /** Each statue piece held put down on its scar in the center tower; one that misses picked up again and retried. */
  *statue() {
    const scars = () => [...this.bot.reactors.values()].filter((x) => SCARS(x.id)).sort((a, b) => a.y - b.y);
    for (let round = 0; round < 3 && !scars().every((x) => x.state >= 1); round++) {
      for (const r of scars()) {
        const st = r.kind.states[r.state];
        if (st?.type !== 100) continue;
        if (!this.bot.count(st.item)) {
          const d = [...this.bot.drops.values()].find((x) => x.id === st.item);
          if (!d) continue;
          yield* this.walk(d.x, d.y, 6, 30); yield* this.wait(0.3); this.bot.combat.pickup(d); yield* this.wait(0.8);
          if (!this.bot.count(st.item)) continue;
        }
        const ok = yield* this.workReactor(r, { until: () => r.state !== 0, most: 40 });
        say(`[leader] scar ${r.name || r.id}: piece ${st.item} -> state ${r.state}${ok ? '' : ' (stopped)'}`);
      }
    }
    return scars().every((x) => x.state >= 1);
  }
  *waitFor(s) { let t = 0; while (t < s) t += yield {}; return t; }
  pieces() { return PIECES.filter((id) => this.bot.count(id) > 0); }

  /** Eak's light at the entrance: the Magic Clouds put down on it, and if that doesn't move it, hit; until Eak appears. */
  *wakeEak() {
    const bot = this.bot, light = () => [...bot.reactors.values()].find((r) => r.id === EAK_LIGHT);
    let r = light();
    if (!r) { say('[leader] no Eak light here'); return; }
    say(`[leader] the light is in state ${r.state}`);
    // (in this server nothing moves the light out of its first state: Eak stays away, and the door up is open anyway)
    const ok = yield* this.workReactor(r, { until: () => [...bot.npcs.values()].some((x) => x.id === EAK), most: 30 });
    say(`[leader] the light: state ${light()?.state ?? 'gone'}${ok ? '' : ' (stopped)'}; Eak ${[...bot.npcs.values()].some((x) => x.id === EAK) ? 'is here' : 'not here'}`);
  }

  *main() {
    if (this.started) return;   // (one run: a new map doesn't start it over)
    this.started = true;
    this.keepPlan = true;
    const bot = this.bot, names = helpers.map((h) => h.name);
    say('[leader] waiting for the helpers at the tower door:', names.join(', '));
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
    if (page) { const next = yield* this.answer(page, 1, 0); if (next) say('[leader] the door NPC said:', next.text.replace(/#\w/g, '').slice(0, 160)); }
    t = 0;
    while (t < 15 && this.map.id === RECRUIT) t += yield* this.waitFor(1);
    if (this.map.id !== ENTRANCE) { say('[leader] the quest did not start'); return; }
    // the entrance: clouds from the helpers, Eak brought back, his word, up and into the tower
    let t0 = Date.now();
    yield* this.collectItem(CLOUD, 20, 420);
    say(`[leader] clouds ${bot.count(CLOUD)} after ${Math.round((Date.now() - t0) / 1000)}s`);
    yield* this.wakeEak();
    if ([...bot.npcs.values()].some((x) => x.id === EAK)) { yield* this.eak(); yield* this.waitFor(3); }
    yield* this.takePortal('in00');
    say(`[leader] entrance done after ${Math.round((Date.now() - t0) / 1000)}s, on ${this.map.id}`);
    // the walkway: 30 pieces to Eak for the first statue piece
    if (this.map.id === CENTER) {
      t0 = Date.now();
      yield* this.takePortal('in00');
      if (this.map.id === WALKWAY) {
        yield* this.eak();
        const ok = yield* this.collectItem(WALKWAY_PIECE, 30, 900);
        say(`[leader] walkway pieces ${bot.count(WALKWAY_PIECE)}/30${ok ? '' : ' (not all)'} after ${Math.round((Date.now() - t0) / 1000)}s`);
        yield* this.eak();
        say('[leader] statue pieces held:', this.pieces().join(' ') || 'none');
        yield* this.waitFor(2);
        yield* this.takePortal('st00');
      }
    }
    // the storage: the helpers open the boxes; Eak's piece once the room is empty
    if (this.map.id === CENTER) {
      t0 = Date.now();
      yield* this.takePortal('in01');
      if (this.map.id === STORAGE) {
        yield* this.eak();
        for (let tries = 0; tries < 60 && this.map.id === STORAGE && !this.pieces().includes(4001045); tries++) {
          yield* this.collectItem(4001045, 1, 20);
          if (!bot.mobs.list.size && !bot.drops.size) { yield* this.waitFor(2); yield* this.eak(); }
        }
        say(`[leader] storage after ${Math.round((Date.now() - t0) / 1000)}s; statue pieces held:`, this.pieces().join(' ') || 'none');
        yield* this.waitFor(2);
        yield* this.takePortal('st00');
      }
    }
    // the lobby: the helpers put the day's record on the music player; Eak's box; its piece
    if (yield* this.room('in02', LOBBY)) {
      t0 = Date.now();
      yield* this.eak();
      const music = () => [...bot.reactors.values()].find((r) => r.id === MUSIC);
      t = 0;
      while (t < 600 && this.map.id === LOBBY && (music()?.state ?? 0) === 0) t += yield* this.waitFor(2);
      say(`[leader] the music player: state ${music()?.state} after ${Math.round((Date.now() - t0) / 1000)}s`);
      yield* this.eak();
      const ok = yield* this.collectItem(4001046, 1, 300);
      say(`[leader] lobby ${ok ? 'done' : 'NOT done'} after ${Math.round((Date.now() - t0) / 1000)}s; pieces:`, this.pieces().join(' ') || 'none');
      yield* this.back();
    }
    // the sealed room: three helpers on the platforms; Eak's word on each try; the box at the top
    if (yield* this.room('in03', SEALED)) {
      t0 = Date.now();
      yield* this.eak();
      const ok = yield* this.checks(SEALED, 900);
      say(`[leader] sealed room ${ok ? 'solved' : 'NOT solved'} after ${Math.round((Date.now() - t0) / 1000)}s`);
      if (ok) yield* this.collectItem(4001047, 1, 300);
      say('[leader] pieces:', this.pieces().join(' ') || 'none');
      yield* this.back();
    }
    // the lounge: 40 pieces from its four rooms
    if (yield* this.room('in04', LOUNGE)) {
      t0 = Date.now();
      yield* this.eak();
      const ok = yield* this.collectItem(LOUNGE_PIECE, 40, 1200);
      say(`[leader] lounge pieces ${bot.count(LOUNGE_PIECE)}/40${ok ? '' : ' (not all)'} after ${Math.round((Date.now() - t0) / 1000)}s`);
      yield* this.eak();
      say('[leader] pieces:', this.pieces().join(' ') || 'none');
      yield* this.back();
    }
    // the climb: two helpers up to the levers; Eak's word on each try; the box at the bottom
    if (yield* this.room('in05', CLIMB)) {
      t0 = Date.now();
      yield* this.eak();
      const ok = yield* this.checks(CLIMB, 1200);
      say(`[leader] levers ${ok ? 'solved' : 'NOT solved'} after ${Math.round((Date.now() - t0) / 1000)}s`);
      if (ok) yield* this.collectItem(4001049, 1, 300);
      say('[leader] pieces:', this.pieces().join(' ') || 'none');
      yield* this.back();
    }
    // the statue: every piece on its scar, then Eak takes the party to the garden
    if (this.map.id === CENTER) {
      t0 = Date.now();
      const whole = yield* this.statue();
      say(`[leader] the statue ${whole ? 'is whole' : 'is NOT whole'}`);
      if (whole) { yield* this.eak(); t = 0; while (t < 10 && this.map.id === CENTER) t += yield* this.waitFor(1); }
    }
    // the garden: the helpers bring Papa Pixie out and the Root of Life back; through the way out with it
    if (this.map.id === GARDEN) {
      t0 = Date.now();
      // (out of Papa Pixie's way: up by a pot, where the helpers bring the root)
      yield* this.walk(200, -338, 20, 60);
      const ok = yield* this.collectItem(ROOT, 1, 1500);
      say(`[leader] the Root of Life ${ok ? 'held' : 'NOT found'} after ${Math.round((Date.now() - t0) / 1000)}s`);
      if (ok) for (let tries = 0; tries < 3 && this.map.id === GARDEN; tries++) yield* this.takePortal('in00');
    }
    // Minerva: the root on her statue, her word, out to the prize
    if (this.map.id === CENTER && bot.count(ROOT)) {
      const r = [...bot.reactors.values()].find((x) => x.id === MINERVA_STATUE);
      if (r) { const ok = yield* this.workReactor(r, { until: () => [...bot.npcs.values()].some((n) => n.id === MINERVA), most: 60 }); say(`[leader] the root on the statue: state ${r.state}${ok ? '' : ' (stopped)'}`); }
      t = 0; while (t < 10 && ![...bot.npcs.values()].some((n) => n.id === MINERVA)) t += yield* this.waitFor(1);
      yield* this.waitFor(4);
      let p = yield* this.talkTo(MINERVA, 120);
      for (let i = 0; p && i < 3 && this.map.id === CENTER; i++) p = yield* this.answer(p, 1);
      t = 0; while (t < 10 && this.map.id === CENTER) t += yield* this.waitFor(1);
    }
    if (this.map.id === CLEAR) {
      yield* this.waitFor(3);
      let p = yield* this.talkTo(MINERVA, 120);
      for (let i = 0; p && i < 3 && this.map.id === CLEAR; i++) p = yield* this.answer(p, 1);
    }
    say(`[leader] the run ends on ${this.map.id}${this.map.id === RECRUIT ? ' (back at the tower door: cleared)' : ''}`);
  }
}

if (def.charId) await serverApi.setup(def.charId, { map: RECRUIT, equipped: withMobility(def.setup.equipped, 60, 0) }).catch((e) => say('[leader] could not set its map:', e.message));
const leader = new Bot(def, leaderService);
leader.brain = new LeaderBrain(leader);
for (const h of helpers) {
  h.def.helpWith = def.name; h.def.homeMap = 200000000;
  // skills, potions, ammunition for its own weapon and the jump pieces, as a fresh setup gives them
  if (h.def.charId) {
    const fresh = makeSetup({ cls: h.def.cls, level: h.def.level, job: h.def.job, map: RECRUIT, potions: 150 });
    const items = fresh.items.filter((i) => !isAmmo(i.id)).concat(ammoItems(weaponOf(h.def.setup?.equipped)));
    h.def.setup.equipped = withMobility(h.def.setup.equipped, h.def.level, h.def.gender);
    await serverApi.setup(h.def.charId, { skills: fresh.skills, items, equipped: h.def.setup.equipped }).then(() => say(`[${h.name}] ${h.def.cls} ${h.def.level}`)).catch((e) => say(h.name, 'setup failed:', e.message));
    h.def.potions = 99; h.def.ammo = null;
  } else h.def.setup.equipped = withMobility(h.def.setup.equipped, h.def.level, h.def.gender);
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
const status = setInterval(() => say('status:', [leader, ...helpers].map((b) => `${b.name}@${b.map?.id || '-'}:${b.activity} (${b.body ? Math.round(b.body.x) + ',' + Math.round(b.body.y) : '-'}${b.body?.ladder ? ' rope' : ''} hp ${b.stats.hp} clouds ${b.count?.(CLOUD) ?? 0})`).join(' | ')), 20000);
await new Promise((r) => setTimeout(r, minutes * 60000));
clearInterval(status); clearInterval(beat);
end();
