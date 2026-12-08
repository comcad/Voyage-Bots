/**
 * Party quests and boss hunts the bots get up among themselves, to earn: one bot leads (it decides to, or the page
 * tells it to), gathers a party of bots of the right level where they meet, and takes them through; each member's
 * gains (mesos, experience, items) are noted when it ends.
 *
 * The board keeps the runs being got up or under way and the last ones done (data/runs.json). A bot asked along
 * that says yes becomes a party-quest helper for the run (its own role after), goes to where the party meets and
 * takes the leader's invite.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { routeBetween } from '../world/route.mjs';
import { allPqs, pqByKey, pqFor } from '../pq/index.mjs';
import { AFLOAT } from '../world/ships.mjs';
import { BOSSES, bossByKey } from '../world/bosses.mjs';
import { itemName } from '../world/items.mjs';
import { writeWhole } from '../files.mjs';

const MIN = 60000;
/** How many bots (of this thread) stand at one party quest's NPC calling J> of their own accord, at most. */
const SEEKERS = 6;
/** Broke and out of potions: no party quest for it (no store inside one, and nothing to buy with) until it has hunted. */
export const brokeForPq = (bot) => (bot.meso || 0) < 5000 && (bot.combat?.potionCount?.() ?? 99) < 20;
/**
 * On an order from the page, on something it agreed to in chat (going somewhere, tagging along, training), or off for
 * its next job: left alone.
 */
export const busyWith = (bot) => ['go', 'follow', 'train', 'trainWith'].includes(bot.def.doing?.kind) || !!bot.brain?.following || !!bot.brain?.onJob;
const rand = (a, b) => a + Math.random() * (b - a);
/** "a" or "an" before a name ("an Orbis PQ", "a Mano hunt"). */
export const an = (name) => (/^[aeiou]/i.test(String(name)) ? `an ${name}` : `a ${name}`);
const KEEP = 60;

/** What a bot has, to tell what a run earned it: mesos, experience (and level), and its items by id. */
export function snapshot(bot) {
  const items = {};
  for (const tab of [1, 2, 3, 4]) for (const it of Object.values(bot.inventory?.[tab] || {})) if (it?.id) items[it.id] = (items[it.id] || 0) + (it.qty ?? 1);
  return { meso: bot.meso || 0, exp: bot.stats.exp || 0, level: bot.stats.level || bot.def.level || 1, items };
}
/** What was gained between two snapshots (only what went up: potions drunk aren't losses worth listing). */
export function gains(a, b) {
  if (!a || !b) return null;
  const items = [];
  for (const [id, n] of Object.entries(b.items)) { const d = n - (a.items[id] || 0); if (d > 0) items.push({ id: Number(id), name: itemName(Number(id)), qty: d }); }
  return { meso: b.meso - a.meso, exp: b.level > a.level ? `+${b.level - a.level} level` : b.exp - a.exp, items };
}

export class RunBoard {
  constructor(service, file = path.join(config.data, 'runs.json')) {
    this.service = service;
    this.file = file;
    this.runs = new Map();        // id -> run under way
    this.claims = new Map();      // `${kind}:${key}:${channel}` -> { botId, until }: a bot on its way to get that one up
    this.nextId = 1;
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); this.history = d.history || []; this.nextId = d.nextId || 1; } catch { this.history = []; }
  }
  save() {
    try { writeWhole(this.file, JSON.stringify({ nextId: this.nextId, history: this.history.slice(-KEEP) }, null, 1)); } catch { /* kept in memory */ }
  }
  get settings() { return this.service.settings || {}; }
  /** Whether the bots get runs up by themselves (the page's setting; on unless turned off). */
  get on() { return this.settings.runs !== false; }

  // ---------------------------------------------------------------- what there is to do
  /** Every party quest and boss there is, for the page's "lead" order. */
  choices() {
    return [
      ...allPqs().map((q) => ({ kind: 'pq', key: q.info.key, name: q.info.name, levels: q.info.levels, auto: !!q.info.auto })),
      ...BOSSES.map((b) => ({ kind: 'boss', key: b.key, name: b.name, levels: b.levels, auto: true })),
    ];
  }
  spec(kind, key) {
    if (kind === 'pq') { const q = pqByKey(key); return q ? { kind, key, name: q.info.name, short: q.info.short, levels: q.info.levels, party: q.info.party, meet: q.info.recruit } : null; }
    const b = bossByKey(key);
    // (a hunt gathers in the town nearest the boss, then goes together)
    return b ? { kind, key, name: b.name, short: b.name, levels: b.levels, party: b.party, meet: town(b.maps[0]), boss: b } : null;
  }
  /**
   * The run of that quest or boss under way on a channel, or a bot on its way to get it up (a party quest has room for
   * one party at a time; one party goes after a boss). `except`: a bot whose own claim doesn't count.
   */
  active(kind, key, channel, except = null) {
    for (const r of this.runs.values()) if (r.kind === kind && r.key === key && r.channel === channel) return r;
    const c = this.claims.get(`${kind}:${key}:${channel}`);
    if (c && Date.now() < c.until && c.botId !== except?.id && this.service.bots.get(c.botId)?.state === 'online') return c;
    // (with the bots over several threads: a bot of another thread has it, the lobby or the boss being one for all)
    const held = this.service.hub?.runClaims?.get(`${kind}:${key}:${channel}`);
    if (held !== undefined && held !== null && held !== except?.id && !this.service.bots.has(held)) return { botId: held, elsewhere: true };
    return null;
  }
  /**
   * The run claimed for this bot across the threads (first come; with one thread, always true), waited for: true when
   * it may go ahead. (a generator: `yield*` it in a plan)
   */
  *claimAcross(bot, kind, key, channel = bot.channel) {
    const hub = this.service.hub;
    if (!hub?.claimRun) return true;
    let got = null;
    hub.claimRun(kind, key, channel, bot.id).then((v) => { got = !!v; }, () => { got = false; });
    for (let t = 0; got === null && t < 5;) t += yield {};
    return got === true;
  }
  /** A bot means to get that run up: nobody else picks it meanwhile (for 20 minutes, or until it opens or ends). */
  claim(bot, kind, key, channel = bot.channel) {
    for (const [k, c] of this.claims) if (c.botId === bot.id || Date.now() > c.until) this.claims.delete(k);
    this.claims.set(`${kind}:${key}:${channel}`, { botId: bot.id, until: Date.now() + 20 * MIN });
  }
  /** Its claims let go (`across`: the threads' claim too, as when its run is over; not when it opens the run). */
  unclaim(bot, { across = true } = {}) {
    for (const [k, c] of this.claims) {
      if (c.botId !== bot.id) continue;
      this.claims.delete(k);
      if (across) { const [kind, key, channel] = k.split(':'); this.service.hub?.releaseRun?.(kind, key, Number(channel), bot.id); }
    }
  }
  get(id) { return this.runs.get(id) || null; }
  /** The run a bot is going on (leading or along), if it is still under way. */
  runOf(bot) {
    const j = bot.def.joinRun;
    if (j && this.runs.has(j.id) && Date.now() < j.until) return this.runs.get(j.id);
    for (const r of this.runs.values()) if (r.leaderId === bot.id) return r;
    return null;
  }

  /**
   * What a bot would lead, if anything: a party quest of its level whose meeting place it can get to, or a boss of its
   * level that may be up, with enough bots about to go along. Each bot looks only now and then, and not again for a
   * while after a run; a bot short of mesos is keener. `any`: a leader by trade, which looks every time it asks.
   */
  pickLead(bot, { any = false } = {}) {
    const d = bot.def, now = Date.now();
    if (!bot.map || bot.state !== 'online' || (!this.on && !any)) return null;
    if (!any) {
      if (now < (d.nextLeadLook || 0)) return null;
      d.nextLeadLook = now + rand(8, 20) * MIN;
      if (now - (d.lastRun || 0) < rand(40, 90) * MIN) return null;
      // (keen: short of mesos, or after an item; else now and then)
      const keen = (bot.meso || 0) < 200000 ? 0.35 : 0.12;
      if (Math.random() > keen) return null;
    }
    if (this.runs.size >= (Number(this.settings.maxRuns) || 3)) return null;
    const level = bot.stats.level || d.level || 1, ch = bot.channel;
    const options = [];
    for (const c of this.choices()) {
      if (!c.auto || level < c.levels[0] || level > c.levels[1] || this.active(c.kind, c.key, ch)) continue;
      const s = this.spec(c.kind, c.key);
      if (!s || (bot.map.id !== s.meet && !routeBetween(bot.map.id, s.meet, this.settings.keepOut || []))) continue;
      const others = this.candidates(s, ch, bot).length;
      if (c.kind === 'boss') {
        if (this.service.bosses.nextUp(s.boss, ch, now) > now + 2 * MIN) continue;
        if (others < s.party[0] - 1 && level < s.boss.alone) continue;
        options.push({ ...c, w: 1 });
      } else {
        if (others < s.party[0] - 1) continue;
        options.push({ ...c, w: 1.5 });
      }
    }
    if (!options.length) return null;
    let x = Math.random() * options.reduce((s, o) => s + o.w, 0), got = options[0];
    for (const o of options) if ((x -= o.w) <= 0) { got = o; break; }
    this.claim(bot, got.kind, got.key);
    return { kind: got.kind, key: got.key };
  }

  /**
   * The bots that could go along on a run: in the game on its channel, of its level, not in a party or another run,
   * free (not talking, trading or keeping a shop), with potions or the mesos for them, and a way to the meeting place.
   */
  candidates(spec, channel, leader = null) {
    const now = Date.now(), out = [];
    for (const b of this.service.bots.values()) {
      const d = b.def, lv = b.stats.level || d.level || 1;
      if (b === leader || b.state !== 'online' || !b.map || !b.body || b.channel !== channel || b.party || b.body.dead) continue;
      if (lv < spec.levels[0] || lv > spec.levels[1]) continue;
      if (d.joinRun && now < d.joinRun.until && this.runs.has(d.joinRun.id)) continue;
      if (d.manualRole || !['helper', 'grinder', 'townsperson'].includes(d.role) || d.role === 'leader') continue;
      if (b.brain?.conversing || b.brain?.shopOpen || b.trade?.room || b.brain?.meeting || busyWith(b)) continue;
      if (d.role === 'helper' && d.helpWith && d.helpWith !== 'anyone' && leader && !String(d.helpWith).toLowerCase().split(/[\s,]+/).includes(leader.name.toLowerCase())) continue;
      if ((b.combat?.potionCount?.() ?? 0) < 20 && (b.meso || 0) < 3000) continue;
      if (b.map.id !== spec.meet && !routeBetween(b.map.id, spec.meet, this.settings.keepOut || [])) continue;
      out.push(b);
    }
    return out;
  }

  // ---------------------------------------------------------------- a run
  /** A run got up by a leader: open for bots to join until it starts. */
  open(leader, spec) {
    const run = {
      id: this.nextId++, kind: spec.kind, key: spec.key, name: spec.name, short: spec.short, levels: spec.levels, party: spec.party,
      meet: spec.meet, channel: leader.channel, leaderId: leader.id, leaderName: leader.name, joined: new Set(),
      state: 'gathering', opened: Date.now(), start: { [leader.id]: snapshot(leader) }, asked: new Set(),
    };
    this.runs.set(run.id, run);
    // (the threads' claim is kept while the run is on: the lobby or the boss is taken until it ends)
    this.unclaim(leader, { across: false });
    leader.log(`getting ${an(run.name)} together (levels ${run.levels[0]}-${run.levels[1]}, meeting at map ${run.meet})`);
    this.service.log(`${leader.name} is getting ${an(run.name)} together on channel ${run.channel + 1}`);
    return run;
  }

  /**
   * Asks bots along until the run has `want` of them: each one asked weighs it (a helper waiting for a party always
   * goes; one out hunting or about town, often enough). Those who say yes are on their way. Returns how many said yes.
   */
  /**
   * A party quest of its level for a bot to go looking for (one whose levels it is in, and not already crowded with
   * others looking: a few at its NPC at a time), or null.
   */
  pqToSeek(bot) {
    const lv = bot.stats.level || bot.def.level || 1;
    const fits = allPqs().filter((q) => lv >= q.info.levels[0] && lv <= q.info.levels[1] && this.seekers(q.info.key, bot.channel).length < SEEKERS);
    return fits.length ? fits[Math.floor(Math.random() * fits.length)].info.key : null;
  }
  /**
   * A bot that wants to go on a party quest: off to its NPC, to stand there calling "J>KPQ@@@@@@@@" now and then until
   * someone invites it (a person, or a bot getting one up), for `minutes` at most (roles.mjs, Helper).
   */
  seek(bot, key, minutes = 40, why = null, channel = null) {
    const svc = this.service, d = bot.def, q = pqByKey(key);
    if (!q || busyWith(bot) || brokeForPq(bot)) return false;
    // (`channel`: a leader's who asked it along, where it should call; else channel 1, where most look - roles.mjs)
    d.lookingFor = { key, until: Date.now() + minutes * MIN, ...(channel !== null && channel !== undefined ? { channel } : {}) };
    const said = why || `wants to do ${an(q.info.short)}: off to stand by its NPC`;
    if (d.role !== 'helper') svc.switchRole(bot, 'helper', minutes + 5, said);
    else bot.log(said);
    svc.store.save();
    return true;
  }
  /** Each party quest's people (this thread's bots): { key: [looking for a party, in the game of its levels] }. */
  pqCounts() {
    const out = {}, on = [...this.service.bots.values()].filter((b) => b.state === 'online');
    for (const q of allPqs()) {
      const [lo, hi] = q.info.levels;
      out[q.info.key] = [on.filter((b) => this.seeking(b, q.info.key)).length, on.filter((b) => { const lv = b.stats.level || b.def.level || 1; return lv >= lo && lv <= hi; }).length];
    }
    return out;
  }
  /** A party quest's people over every thread: { seekers, eligible }. */
  pqTotals(key) {
    const hub = this.service.hub?.pq?.get(key);
    if (hub) return hub;
    const [seekers, eligible] = this.pqCounts()[key] || [0, 0];
    return { seekers, eligible };
  }
  /**
   * A party quest of its level whose NPC could use more people looking for a party - fewer there than about one in
   * four of the bots in the game of its levels (four at least, four parties' worth at most: a crowd calling J>, as at a
   * party quest's NPC in a busy game, counting those still on their way) -, for a bot that hasn't
   * looked for a party or run a party quest lately: so an NPC is never empty and never the same faces. The one
   * shortest of people; or null.
   */
  pqWanted(bot) {
    const d = bot.def, now = Date.now(), lv = bot.stats.level || d.level || 1;
    if (busyWith(bot) || brokeForPq(bot) || bot.party || (d.lookingFor && now < d.lookingFor.until) || now - (d.lastLook || 0) < 60 * MIN || now - (d.lastRun || 0) < 45 * MIN) return null;
    let best = null, short = 0;
    for (const q of allPqs()) {
      const { levels, party, key } = q.info;
      if (lv < levels[0] || lv > levels[1]) continue;
      const t = this.pqTotals(key), want = Math.max(4, Math.min(party[1] * 4, Math.round(t.eligible / 4)));
      if (want - t.seekers > short) { short = want - t.seekers; best = key; }
    }
    return best;
  }
  /**
   * Party quests short of people looking for a party (pqWanted), one more sent from this thread's bots every so often
   * (the service's half-minute beat): one of a quest's levels who is free drops what it was doing to go and look for
   * a party there, as players do now and then - hunting, about town, hanging out a while, or in the market with no
   * shop open; not one in a chat, a trade, a store, a game room, a party or a run, on a boat, or just come to hang
   * out. Bots looked at their roles only between stretches of hunting, and most never got as far as the quests.
   */
  draft() {
    if (!this.on) return null;
    const now = Date.now(), free = [], urgent = [], gathering = this.gathering();
    for (const bot of this.service.bots.values()) {
      const d = bot.def, br = bot.brain;
      if (bot.state !== 'online' || !br || !bot.map || d.manualRole || !['grinder', 'townsperson', 'hangout', 'merchant'].includes(d.role)) continue;
      if (pqFor(bot.map.id) || AFLOAT.has(bot.map.id) || bot.party || d.joinRun || br.following || br.conversing) continue;
      if (br.shopOpen || br.pshopRoom || br.shop || bot.trade?.room || bot.table || bot.body?.dead) continue;
      if (d.role === 'hangout' && now - (d.roleSince || 0) < 25 * MIN) continue;
      const g = this.gatheringFor(bot, gathering);
      if (g) { urgent.push([bot, g.key, g.channel]); continue; }
      const key = this.pqWanted(bot);
      if (key) free.push([bot, key]);
    }
    // (a party being got up first: off to its leader's channel to be invited)
    if (urgent.length) {
      const [bot, key, channel] = urgent[Math.floor(Math.random() * urgent.length)];
      return this.seek(bot, key, 30 + Math.random() * 15, `${an(pqByKey(key).info.short)} party is being got up: off to join it`, channel) ? bot : null;
    }
    if (!free.length) return null;
    const [bot, key] = free[Math.floor(Math.random() * free.length)];
    return this.seek(bot, key, 25 + Math.random() * 20, `${an(pqByKey(key).info.short)} could use more people: off to look for a party`) ? bot : null;
  }
  /**
   * The party quests a leader holds the lobby of, on whichever thread (the main thread's list of claims, and this
   * thread's own): key -> its channel. (An Orbis PQ leader waited a quarter of an hour at the Unknown Tower with three
   * of the four it needed: one bot every half minute went to whichever quest was shortest of people, most to quests
   * nobody was getting up.)
   */
  gathering() {
    const out = new Map();
    const now = Date.now(), local = [...this.claims].filter(([, c]) => !c.until || now < c.until).map(([k]) => k);
    for (const k of [...(this.service.hub?.runClaims?.keys?.() || []), ...local]) {
      const [kind, key, ch] = String(k).split(':');
      if (kind === 'pq' && pqByKey(key) && !out.has(key)) out.set(key, Number(ch) || 0);
    }
    for (const r of this.runs.values()) if (r.kind === 'pq' && r.state !== 'gathering') out.delete(r.key);
    return out;
  }
  /**
   * A party quest being got up that this bot is of the levels for, while fewer than twice the places its party still
   * has are on their way (every thread's): { key, channel }, or null. Not one that ran one a moment ago.
   */
  gatheringFor(bot, gathering) {
    if (!gathering.size) return null;
    const d = bot.def, lv = bot.stats.level || d.level || 1, now = Date.now();
    if (busyWith(bot) || brokeForPq(bot) || bot.party || (d.lookingFor && now < d.lookingFor.until) || now - (d.lastRun || 0) < 20 * MIN) return null;
    for (const [key, channel] of gathering) {
      const q = pqByKey(key), [lo, hi] = q.info.levels;
      if (lv < lo || lv > hi) continue;
      if ((this.pqTotals(key)?.seekers || 0) >= (q.info.party[1] - 1) * 2) continue;
      return { key, channel };
    }
    return null;
  }
  /** Is the bot looking for a party for this party quest (at its NPC or on its way), and in none yet? */
  seeking(bot, key) { const l = bot.def.lookingFor; return !!(l && l.key === key && Date.now() < l.until && !bot.party && bot.def.role === 'helper'); }
  /** The bots on this channel looking for a party for this party quest. */
  seekers(key, channel) { return [...this.service.bots.values()].filter((b) => b.state === 'online' && b.channel === channel && this.seeking(b, key)); }
  recruit(run, want, leader) {
    const spec = { levels: run.levels, meet: run.meet };
    let yes = 0;
    const list = this.candidates(spec, run.channel, leader).filter((b) => !run.asked.has(b.id)).sort((a, b) => (a.def.role === 'helper' ? -1 : 0) - (b.def.role === 'helper' ? -1 : 0) || Math.random() - 0.5);
    for (const b of list) {
      if (yes >= want) break;
      run.asked.add(b.id);
      const keen = b.def.role === 'helper' ? 1 : b.def.role === 'grinder' ? 0.6 : 0.4;
      if (Date.now() - (b.def.lastRun || 0) < 30 * MIN || Math.random() > keen) { b.log(`passed on ${run.leaderName}'s ${run.name}`); continue; }
      // (a party quest: off to its NPC to call for a party there, where the leader, or anyone, can invite it)
      if (run.kind === 'pq') { if (!this.seeking(b, run.key)) this.seek(b, run.key, 40, null, run.channel); yes++; continue; }
      this.join(b, run);
      yes++;
    }
    return yes;
  }

  /** A bot goes along: a helper for the run, off to where the party meets, ready for the leader's invite. */
  join(bot, run) {
    const svc = this.service, d = bot.def;
    d.joinRun = { id: run.id, leader: run.leaderName, kind: run.kind, key: run.key, name: run.name, meet: run.meet, until: Date.now() + 90 * MIN };
    run.joined.add(bot.id);
    run.start[bot.id] = snapshot(bot);
    if (d.role !== 'helper') svc.switchRole(bot, 'helper', 90, `going along on ${run.leaderName}'s ${run.name}`);
    else bot.log(`going along on ${run.leaderName}'s ${run.name}`);
    bot.brain.expectInviteFrom = { name: run.leaderName, until: Date.now() + 30 * MIN };
    svc.store.save();
  }

  /** A bot drops out of a run (it logged out, or couldn't get there). */
  leave(bot, why) {
    const run = this.runOf(bot);
    bot.def.joinRun = null;
    if (!run) return;
    run.joined.delete(bot.id);
    bot.log(`out of ${run.leaderName}'s ${run.name}: ${why}`);
  }

  /**
   * The run is over (`result`: { ok, why, ... }): what each member gained, kept in the history; everyone free again
   * (helpers for the run go back to their own roles).
   */
  close(run, result = {}) {
    if (!run || !this.runs.has(run.id)) return;
    this.runs.delete(run.id);
    const svc = this.service, now = Date.now(), members = [];
    svc.hub?.releaseRun?.(run.kind, run.key, run.channel, run.leaderId);
    // (everyone who went, those who dropped out on the way too)
    for (const id of new Set([run.leaderId, ...run.joined, ...Object.keys(run.start).map(Number)])) {
      const b = svc.bots.get(id);
      if (!b) continue;
      const g = b.inventory ? gains(run.start[id], snapshot(b)) : null;
      members.push({ name: b.name, leader: id === run.leaderId, gained: g, ...(run.joined.has(id) || id === run.leaderId ? {} : { left: true }) });
      if (b.def.joinRun?.id === run.id) b.def.joinRun = null;
      // (only a run that got going counts as one done: a party that never formed leaves nobody wanting a rest)
      if (run.startedAt) b.def.lastRun = now;
    }
    const entry = { id: run.id, kind: run.kind, key: run.key, name: run.name, channel: run.channel + 1, leader: run.leaderName, opened: run.opened, started: run.startedAt || null, ended: now, ok: !!result.ok, why: result.why || '', reached: result.reached || null, members };
    this.history.push(entry);
    if (this.history.length > KEEP) this.history.splice(0, this.history.length - KEEP);
    this.save();
    svc.store.save();
    svc.log(`${run.leaderName}'s ${run.name} on channel ${run.channel + 1} ${result.ok ? 'done' : 'ended'}${result.why ? `: ${result.why}` : ''} (${members.map((m) => `${m.name}${m.gained ? ` ${m.gained.meso >= 0 ? '+' : ''}${m.gained.meso} mesos, ${m.gained.items.length} kinds of item` : ''}`).join('; ')})`);
    svc.emit('runs', this.summary());
  }

  /** A bot that left the game: out of the run it was on; a leader's run ends there. */
  gone(bot) {
    this.unclaim(bot);
    for (const r of [...this.runs.values()]) {
      if (r.leaderId === bot.id) this.close(r, r.cleared ? { ok: true, why: 'cleared, the bonus stage cut short' } : { ok: false, why: `${bot.name} logged out` });
      else if (r.joined.has(bot.id)) r.joined.delete(bot.id);
    }
    // (back in the game it is itself again: a run can't be taken up after logging out)
    const d = bot.def;
    d.lead = null; d.joinRun = null;
    if ((d.role === 'leader' || d.role === 'helper') && d.baseRole && d.baseRole !== d.role) { d.role = d.baseRole; d.roleUntil = 0; }
    this.service.store?.save?.();
  }

  /** For the page: runs under way and the last ones done. */
  summary() {
    const svc = this.service;
    return {
      on: this.on,
      running: [...this.runs.values()].map((r) => ({ id: r.id, kind: r.kind, name: r.name, channel: r.channel + 1, leader: r.leaderName, state: r.state, opened: r.opened, members: [...r.joined].map((id) => svc.bots.get(id)?.name).filter(Boolean) })),
      history: this.history.slice(-20).reverse(),
    };
  }
}

/** The town a map belongs to (where a party meets to go there). */
function town(mapId) {
  return { 104000400: 104000000, 101030404: 102000000, 100040105: 101000000, 100040106: 101000000, 100000005: 100000000, 107000300: 103000000, 105070002: 105040300, 105090900: 105040300 }[mapId] || mapId;
}

export { pqByKey };
