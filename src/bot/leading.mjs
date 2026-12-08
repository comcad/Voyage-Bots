/**
 * Leading a run, as a player who gets one up does: to where the party meets (a party quest's recruiting spot, or the
 * town nearest a boss), calling out for members ("LF KPQ 21-30 need 2"), asking bots of the right level along (the
 * run board) and inviting them as they arrive, and a person who answers the call too. Then the quest's NPC and the
 * leader's part stage by stage (pq/), or off to the boss and at it; the prize; and the party broken up after.
 */
import { rand, chance, pick } from './brain.mjs';
import { pqByKey, pqFor } from '../pq/index.mjs';
import { bossByKey } from '../world/bosses.mjs';
import { botOf } from '../pq/common.mjs';
import { pqCall } from './chat.mjs';
import { an } from './runs.mjs';
import { mapName } from '../world/maps.mjs';
import { trainingSpots } from '../world/training.mjs';

const MIN = 60000;
const clean = (t) => String(t || '').replace(/#\w/g, '').replace(/\s+/g, ' ').trim();

export const Leading = (Base) => class extends Base {
  /** Getting a party up or taking it through: it answers whoever talks to it, but keeps at it. */
  stopsToTalk() { return false; }
  /** Its run goes map to map, the quest's own doors and warps included: a new map doesn't end the plan in hand. */
  mapChanged() {}
  acceptsInvite() { return false; }

  event(name, a) {
    // the others calling for a check (a party quest's spots: "ok check", "Leader talk to cloto", and a person's "try
    // again" - which it chatted back to, without going to ask)
    if (name === 'groupChat' && a[0]?.mode === 1 && a[0].name !== this.bot.name && /\bcheck\b|cloto|\beak\b|talk to|\bagain\b|\bretry\b|\btry (it|now|that)\b/i.test(a[0].text)) this.checkAsked = Date.now();
    // a person answering its call for members
    if (name === 'chat' && this.run?.state === 'gathering') this.answered(a[0]);
    super.event(name, a);
  }

  /** Someone on the map answered the call ("me", "inv pls", "can i join"): a person of the run's level is invited. */
  answered(m) {
    const o = this.bot.others.get(m.id), run = this.run;
    if (!o || !run) return;
    // ("J>KPQ@@@@", "J>PQ", "LF KPQ", "kpq?": someone looking for that party quest's party, whenever they say it -
    // chat.mjs pqCall; for a boss, "J>" and its name)
    const j = /^\s*j\s*>\s*([a-z]+)/i.exec(m.text);
    const call = run.kind === 'pq' ? pqCall(m.text, run.short) : !!j && j[1].toLowerCase() === String(run.short).toLowerCase();
    // (its own bots are asked along from what they are doing, in gather; a bot run by another thread is known only by
    // what it says, as a person is: its call counts, the invite going over the game as anyone's does)
    if (o.bot && (!call || botOf(this, o.id))) return;
    const wants = call || Date.now() - (this.lastCall || 0) <= 3 * MIN && /^\s*(me+|meee*|\+1|inv|invite|join|can i (join|come)|i('ll| will) (go|join|come)|me pls|me please)\b|\b(inv|invite) me\b|\bcan i join\b/i.test(m.text);
    if (!wants) return;
    if (o.level && (o.level < run.levels[0] || o.level > run.levels[1])) { this.speak(`sorry ${run.short} is ${run.levels[0]}-${run.levels[1]}`); return; }
    (this.joiners ??= new Set()).add(o.name.toLowerCase());
    // (a person: kept a place and asked before any bot - gather)
    if (!o.bot && this.bot.def.lead) this.bot.def.lead.invite = [...new Set([...(this.bot.def.lead.invite || []), o.name])];
    this.bot.log(`${o.name} answered the call`);
  }

  *main() {
    const bot = this.bot, d = bot.def, svc = bot.service;
    yield* this.wait(rand(1, 3));
    const byTrade = (d.baseRole || d.role) === 'leader';
    if (!d.lead && byTrade) d.lead = svc?.runs?.pickLead(bot, { any: true }) || null;
    if (!d.lead) {
      if (!byTrade) { svc?.switchRole(bot, d.baseRole || 'grinder', 0, 'nothing to lead'); return; }
      // (a leader with nothing it can get up just now: a stretch of training, then it looks again)
      yield* this.trainAwhile();
      return;
    }
    const plan = d.lead;
    let result;
    try {
      result = plan.kind === 'pq' ? yield* this.leadPq(plan.key) : yield* this.leadBoss(plan.key);
    } catch (e) {
      bot.log(`leading failed: ${e.stack || e.message}`, 'error');
      result = { ok: false, why: 'something went wrong' };
    }
    yield* this.wrapUp(result);
  }

  /** The run over: the party left (the leader leaving breaks it up), the run closed with what everyone gained. */
  *wrapUp(result) {
    const bot = this.bot, d = bot.def, svc = bot.service, run = this.run;
    // (a party quest: everyone out of its maps first - the bonus, the exit - before the party breaks up, as a leader
    // waits for the slow ones at the door)
    if (run?.kind === 'pq' && bot.party) {
      bot.setActivity('waiting for the party to come out');
      const inside = () => (bot.party?.members || []).some((m) => m.id !== bot.charId && m.map > 0 && pqFor(m.map));
      for (let t = 0; t < 150 && inside();) t += yield* this.waitFor(2);
      yield* this.wait(rand(3, 8));
      if (chance(0.6)) this.speak(pick(['ty all', 'thx guys', 'gg ty', 'ty for the run']), { party: true });
      yield* this.wait(rand(2, 4));
    }
    // (the run closed first: those who came along are free before the party breaks up, so none sets off to join it)
    if (run) svc?.runs?.close(run, result);
    if (bot.party) { bot.ch?.partyLeave(); yield* this.wait(rand(1, 2)); }
    bot.log(`${run ? `the ${run.name}` : 'the run'}: ${result?.ok ? 'done' : 'over'}${result?.why ? ` (${result.why})` : ''}`);
    this.run = null; this.joiners = null;
    d.lead = null;
    if (run?.startedAt) d.lastRun = Date.now();
    svc?.store?.save?.();
    if ((d.baseRole || d.role) === 'leader') { yield* this.idle(rand(60, 240)); return; }
    svc?.switchRole(bot, d.baseRole || 'grinder', 0, result?.ok ? 'back from the run' : 'the run fell through');
  }

  /** A stretch of training on a map of its level, for a leader with nothing to get up. */
  *trainAwhile() {
    const bot = this.bot;
    const maps = trainingSpots(bot.stats.level || 1, this.map.id, this.settings.keepOut || []);
    if (this.needsShopping?.()) yield* this.restock();
    if (!maps.length) { yield* this.idle(rand(120, 300)); return; }
    const spot = pick(maps.slice(0, 4));
    if (spot.id !== this.map.id && !(yield* this.travel(spot.id))) { yield* this.idle(rand(60, 120)); return; }
    yield* this.session(rand(480, 900));
  }

  // ---------------------------------------------------------------- getting the party up
  /**
   * Gathers the run's party where it meets: a party of its own, bots asked along a few at a time, each one invited
   * as it arrives (and a person who answers the call), a call out now and then. Done when the party is full, or has
   * enough after a while (`most` seconds at most). True when there are enough (`min` others).
   */
  *gather(run, { min = run.party[0] - 1, most = 480, settle = 150 } = {}) {
    const bot = this.bot, svc = bot.service, want = run.party[1] - 1, t0 = Date.now();
    // (a party it doesn't lead is left; one it leads is kept)
    if (bot.party && bot.party.leader !== bot.charId) { bot.ch?.partyLeave(); yield* this.wait(1.5); }
    if (!bot.party) { bot.ch?.partyCreate(); for (let t = 0; t < 5 && !bot.party;) t += yield* this.waitFor(0.5); }
    if (!bot.party) return false;
    const invited = new Map(), seen = new Map();
    this.joinedAt = new Map();   // (when each member came in: the last to join goes if the party is over size)
    let lastAsk = -Infinity, lastCall = -Infinity, here = [];
    bot.setActivity(`getting ${an(run.short)} party together`);
    // (past its time with too few yet, but enough on their way - bots of every thread looking for a party for this
    // quest, a boat, a train or a tower's climb away -: up to twice as long, as a leader does with people coming; an Orbis PQ gave up on
    // three of four with more drafted and still at sea)
    const onTheWay = () => (run.kind === 'pq' ? svc.runs.pqTotals?.(run.key)?.seekers || 0 : 0);
    const longer = () => (Date.now() - t0) / 1000 < most * 2 && here.length < min && here.length + onTheWay() >= min;
    while ((Date.now() - t0) / 1000 < most || longer()) {
      const party = bot.party?.members || [];
      for (const m of party) if (!this.joinedAt.has(m.id)) this.joinedAt.set(m.id, Date.now());
      here = party.filter((m) => m.id !== bot.charId && [...bot.others.values()].some((o) => o.id === m.id));
      if (here.length >= want) break;
      if (here.length >= min && (Date.now() - t0) / 1000 > settle) break;
      const now = Date.now();
      // bots asked along, a few at a time, as many as there is still room for
      if (now - lastAsk > 20000) {
        lastAsk = now;
        const coming = [...run.joined].filter((id) => !party.some((m) => m.id === svc.bots.get(id)?.charId)).length
          + (run.kind === 'pq' ? svc.runs.seekers(run.key, run.channel).filter((b) => !run.joined.has(b.id)).length : 0);
        const room = want - here.length - coming - (this.joiners?.size || 0);
        if (room > 0) svc.runs.recruit(run, Math.min(room, 3), bot);
      }
      // those who have come, invited a few seconds after it notices them (again after a while if it didn't take); never
      // more than there is room for, invites not yet answered counted (with a crowd calling J>, it asked them all, and
      // a party over the quest's size can't start it)
      const taken = () => party.filter((m) => m.id !== bot.charId).length
        + [...invited].filter(([id, at]) => now - at < 20000 && !party.some((m) => m.id === id)).length;
      // (those whose call got it to lead one keep their places a while and are asked first; bots fill the rest)
      const named = new Set((bot.def?.lead?.invite || []).map((n) => String(n).toLowerCase()));
      const pending = (o) => now - (invited.get(o.id) || 0) < 20000;
      const keep = now - t0 > 150000 ? 0 : [...named].filter((n) => !party.some((m) => String(m.name).toLowerCase() === n)
        && ![...bot.others.values()].some((o) => o.name.toLowerCase() === n && pending(o))).length;
      const order = [...bot.others.values()].sort((a, b) => named.has(b.name.toLowerCase()) - named.has(a.name.toLowerCase()));
      for (const o of order) {
        const theirs = named.has(o.name.toLowerCase());
        if (taken() + (theirs ? 0 : keep) >= want) { if (theirs) continue; break; }
        if (party.some((m) => m.id === o.id) || now - (invited.get(o.id) || 0) < 20000) continue;
        const b = botOf(this, o.id);
        // (bots going along, bots calling J> for this party quest here, and people who answered or called)
        const seeker = !!b && run.kind === 'pq' && svc.runs.seeking(b, run.key);
        if (!(b ? run.joined.has(b.id) || seeker : this.joiners?.has(o.name.toLowerCase()))) continue;
        if (!seen.has(o.id)) seen.set(o.id, now + rand(2, 7) * 1000);
        if (now < seen.get(o.id)) continue;
        if (seeker && !run.joined.has(b.id)) svc.runs.join(b, run);
        invited.set(o.id, now);
        bot.ch?.partyInvite(o.name);
        bot.log(`invited ${o.name}`);
      }
      // the call out: what it is getting up and how many more it wants
      if (now - lastCall > rand(55, 100) * 1000) {
        lastCall = now; this.lastCall = now;
        const need = want - here.length;
        bot.say(pick([`LF ${run.short} ${run.levels[0]}-${run.levels[1]} need ${need}`, `${run.short} lv ${run.levels[0]}-${run.levels[1]} need ${need} more`, `anyone ${run.short}? need ${need}`, `LFM ${run.short} ${need} spots`]));
      }
      yield* this.wait(rand(1.5, 3));
    }
    if (here.length < min) {
      this.speak(pick(['nvm not enough ppl', 'nobody around, nvm', 'cancel, not enough']), { party: here.length > 0 });
      bot.log(`not enough for the ${run.name} (${here.length} of ${min} others)`);
      return false;
    }
    bot.log(`the party: ${bot.party.members.map((m) => m.name).join(', ')}`);
    return true;
  }

  /**
   * A party made while its quest was taken on this channel (got up for a person who called): a channel where it is
   * free - the party told in its chat, over it goes, and the members waited for there -, or a wait here until it is
   * free, ten minutes at most, the party told so. True when the quest can be started where it is.
   */
  *roomForRun(run, info) {
    const bot = this.bot, svc = bot.service, key = run.key;
    const takenHere = () => {
      for (const r of svc.runs.runs.values()) if (r !== run && r.kind === 'pq' && r.key === key && r.channel === bot.channel) return true;
      const c = svc.runs.claims.get(`pq:${key}:${bot.channel}`);
      if (c && c.botId !== bot.id && Date.now() < c.until && svc.bots.get(c.botId)?.state === 'online') return true;
      const held = svc.hub?.runClaims?.get(`pq:${key}:${bot.channel}`);
      return held !== undefined && held !== null && held !== bot.id && !svc.bots.has(held);
    };
    let told = false;
    for (let waited = 0; waited < 600; waited += 20) {
      if (!takenHere() && (yield* svc.runs.claimAcross(bot, 'pq', key))) { svc.runs.claim(bot, 'pq', key); return true; }
      const ch = this.freeChannel('pq', key);
      if (ch !== null && (yield* svc.runs.claimAcross(bot, 'pq', key, ch))) {
        svc.runs.claim(bot, 'pq', key, ch);
        const say = pick([`${info.short} busy on this ch, cc ch${ch + 1} everyone`, `cc ch${ch + 1} guys, ${info.short} is free there`, `${info.short} taken here, going ch${ch + 1}, follow`]);
        if (yield* this.runOnChannel('pq', key, ch, `the ${info.name} is taken on channel ${bot.channel + 1}`, say, { party: true, linger: rand(8, 12) })) {
          // (the party over after it, a minute and a half at most)
          const away = () => (bot.party?.members || []).some((m) => m.id !== bot.charId && ![...bot.others.values()].some((o) => o.id === m.id));
          for (let t = 0; t < 90 && away();) t += yield* this.waitFor(1);
          return true;
        }
      }
      if (!told) {
        told = true;
        this.speak(pick([`${info.short} busy rn, wait a bit`, `${info.short} taken atm, we go when its free`, 'its taken rn, wait for it to open up']), { party: true });
        bot.setActivity(`waiting with its party for ${an(info.short)} to come free`);
      }
      yield* this.wait(20);
    }
    return false;
  }
  /**
   * A party over the quest's size (someone took an old invite late, as a person may): the last to join asked to
   * leave, with a word, as a leader would - the quest won't start for it as it is.
   */
  *trimParty(run) {
    const bot = this.bot, want = run.party[1] - 1, at = this.joinedAt || new Map(), late = Date.now() + 1;
    const others = (bot.party?.members || []).filter((m) => m.id !== bot.charId);
    if (others.length <= want) return;
    const extra = others.sort((a, b) => (at.get(b.id) ?? late) - (at.get(a.id) ?? late)).slice(0, others.length - want);
    for (const m of extra) {
      this.speak(pick([`sorry ${m.name} party full`, `${m.name} sry too many, next one`, `oops one too many, sorry ${m.name}`]), { party: true });
      yield* this.wait(rand(1, 2));
      bot.ch?.partyExpel(m.id);
      bot.log(`asked ${m.name} to leave the party: one over the ${run.short}'s size`);
    }
    for (let t = 0; t < 4 && (bot.party?.members || []).filter((m) => m.id !== bot.charId).length > want;) t += yield* this.waitFor(0.5);
  }

  // ---------------------------------------------------------------- another channel
  /**
   * A channel (0-based) where a party quest or a boss isn't taken, or null: for a party quest the one with the fewest
   * at its recruiting spot, for a boss the one where it may be up soonest.
   */
  freeChannel(kind, key) {
    const bot = this.bot, svc = bot.service;
    if (!svc?.channels || (svc.channelCount || 1) < 2) return null;
    const free = svc.channels().filter((c) => c !== bot.channel && !svc.runs.active(kind, key, c, bot));
    if (!free.length) return null;
    if (kind === 'pq') { const info = pqByKey(key)?.info; return free.sort((a, b) => svc.crowdOn(info.recruit, a) - svc.crowdOn(info.recruit, b))[0]; }
    const boss = bossByKey(key), soonest = (c) => Math.min(...boss.maps.map((m) => svc.bosses.nextUpOn(boss, m, c)));
    return free.sort((a, b) => soonest(a) - soonest(b))[0];
  }
  /**
   * Over to channel `ch` for a run, its claims moved there with it (the one on this channel let go, the new one taken
   * first come): true once there with it. `say` tells the ones about (a party's members, those waiting at the NPC).
   */
  *runOnChannel(kind, key, ch, why, say, how = {}) {
    const bot = this.bot, svc = bot.service, was = bot.channel;
    if (!(yield* this.toChannel(ch, why, say, how))) return false;
    svc.runs.unclaim(bot, { across: false });
    svc.hub?.releaseRun?.(kind, key, was, bot.id);
    if (svc.runs.active(kind, key, bot.channel, bot) || !(yield* svc.runs.claimAcross(bot, kind, key))) return false;
    svc.runs.claim(bot, kind, key);
    if (this.run) this.run.channel = bot.channel;
    return true;
  }

  // ---------------------------------------------------------------- a party quest
  /** Gets a party quest up and takes the party through it. { ok, reached, why }. */
  *leadPq(key) {
    const bot = this.bot, svc = bot.service, pq = pqByKey(key), info = pq?.info, level = bot.stats.level || 1;
    if (!info?.recruit || !pq.lead) return { ok: false, why: `no party quest "${key}"` };
    if (level < info.levels[0] || level > info.levels[1]) return { ok: false, why: `level ${level} is not ${info.levels[0]}-${info.levels[1]}` };
    // (got up for those waiting where it is - d.lead.here, Helper.takeLead -: it stays with them, no channel change or
    // trip to the store)
    const here = !!bot.def.lead?.here;
    // (channel 1 first when it is free there: most looking for a party wait there, so a party fills soonest)
    if (!here && bot.channel !== 0 && (svc.channelCount || 1) > 1 && !svc.runs.active('pq', key, 0, bot)) yield* this.toChannel(0, `most look for ${an(info.short)} party on channel 1`);
    // (got up for a person who called for a party: the party is made here and now, the person asked first, whatever
    // has the quest on this channel; where to run it is seen to once the party is made - roomForRun)
    const forPerson = here && (bot.def.lead?.invite || []).length > 0;
    let taken = svc.runs.active('pq', key, bot.channel, bot) || !(yield* svc.runs.claimAcross(bot, 'pq', key));
    // (taken on this channel: one where it isn't, if any)
    const other = taken && !forPerson ? this.freeChannel('pq', key) : null;
    if (taken && !forPerson && other === null) return { ok: false, why: 'another party is getting one up on every channel' };
    // (room in its etc tab for the passes: sold at the store it stocks up at, else dropped)
    if (!here && (this.needsShopping?.() || bot.freeSlots(4) < 3)) yield* this.restock({ etcRoom: 3 });
    if (bot.freeSlots(4) < 2) yield* this.makeRoom?.(4, 2, `the ${info.name}`);
    bot.setActivity(`off to get ${an(info.short)} up`);
    // (a way that failed once - a jump missed, a monster in the way - tried again before the run is given up, as a
    // player tries again: one miss on Orbis Tower's 7th floor ended an Orbis PQ)
    if (this.map.id !== info.recruit) {
      let there = false;
      for (let tries = 0; tries < 3 && !there; tries++) { if (tries) yield* this.wait(rand(2, 4)); there = (yield* this.travel(info.recruit)) || this.map.id === info.recruit; }
      if (!there) return { ok: false, why: `no way to ${mapName(info.recruit)}` };
    }
    // (at the quest's NPC, the ones waiting there told where it is getting one up, as a player would, and over it goes)
    if (taken && !forPerson) {
      // (the channel it goes to held for it first: those waiting here hear where it is going, and would get there and
      // take it before it does)
      if (svc.runs.active('pq', key, other, bot) || !(yield* svc.runs.claimAcross(bot, 'pq', key, other))) return { ok: false, why: 'another party is getting one up' };
      svc.runs.claim(bot, 'pq', key, other);
      const say = pick([`${info.short} taken on ch${bot.channel + 1}, getting one up on ch${other + 1}`, `${info.short} busy here, going ch${other + 1} for ${info.short}`, `cc to ch${other + 1} for ${info.short}, making a party there`]);
      if (!(yield* this.runOnChannel('pq', key, other, `the ${info.name} is taken on channel ${bot.channel + 1}`, say))) return { ok: false, why: 'another party is getting one up' };
      taken = false;
    }
    const run = this.run = svc.runs.open(bot, svc.runs.spec('pq', key));
    // (the people whose call for a party got it to lead one: invited first, once they are here)
    for (const n of bot.def.lead?.invite || []) (this.joiners ??= new Set()).add(String(n).toLowerCase());
    if (this.joiners?.size) this.speak(pick([`${[...bot.def.lead.invite].join(' ')} making ${info.short} party, inv coming`, `ok ill make a ${info.short} party, inv`, `making ${info.short}, inviting`]));
    // (a quest far from most of its levels - Ludibrium's, Orbis' - gives its helpers longer to get there: info.gather)
    if (!(yield* this.gather(run, info.gather || {}))) return { ok: false, why: 'not enough for a party' };
    // (the quest taken here while the party was made: over to a channel where it is free, or a wait for it)
    if (taken && !(yield* this.roomForRun(run, info))) return { ok: false, why: 'the quest stayed taken on every channel' };
    // the quest's NPC starts it for the party
    run.state = 'starting';
    yield* this.wait(rand(2, 4));
    let said = '';
    for (let tries = 0; tries < 3 && this.map.id === info.recruit; tries++) {
      yield* this.trimParty(run);
      const page = yield* this.talkTo(info.npc, 120);
      if (page) { const next = yield* this.answer(page, 1, 0); said = clean(next?.text || page.text); }
      for (let t = 0; t < 15 && this.map.id === info.recruit;) t += yield* this.waitFor(1);
      if (this.map.id === info.recruit) { bot.log(`${info.name} didn't start: "${said.slice(0, 140)}"`, 'warn'); yield* this.wait(rand(8, 15)); }
    }
    if (this.map.id === info.recruit) return { ok: false, why: `it didn't start${said ? `: "${said.slice(0, 90)}"` : ''}` };
    run.state = 'running'; run.startedAt = Date.now();
    bot.log(`the ${info.name} started with ${bot.party?.members?.map((m) => m.name).join(', ')}`);
    return yield* pq.lead(this);
  }

  // ---------------------------------------------------------------- a boss
  /** Gets a party up for a boss and goes after it. { ok, reached, why }. */
  *leadBoss(key) {
    const bot = this.bot, svc = bot.service, boss = bossByKey(key), level = bot.stats.level || 1;
    if (!boss) return { ok: false, why: `no boss "${key}"` };
    if (level < boss.levels[0] || level > boss.levels[1]) return { ok: false, why: `level ${level} is not ${boss.levels[0]}-${boss.levels[1]}` };
    if (svc.runs.active('boss', key, bot.channel, bot) || !(yield* svc.runs.claimAcross(bot, 'boss', key))) {
      // (another party after it on this channel: over to one where nobody is, if any)
      const other = this.freeChannel('boss', key);
      if (other === null) return { ok: false, why: 'another party is after it on every channel' };
      if (!(yield* this.runOnChannel('boss', key, other, `another party is after ${boss.name} on channel ${bot.channel + 1}`, null))) return { ok: false, why: 'another party is after it' };
    }
    if (this.needsShopping?.()) yield* this.restock();
    const spec = svc.runs.spec('boss', key);
    bot.setActivity(`off to get ${an(boss.name)} hunt up`);
    if (this.map.id !== spec.meet && !(yield* this.travel(spec.meet))) return { ok: false, why: `no way to ${mapName(spec.meet)}` };
    const run = this.run = svc.runs.open(bot, spec);
    const alone = level >= boss.alone;
    if (!(yield* this.gather(run, { min: alone ? 0 : boss.party[0] - 1, most: 300, settle: 120 }))) return { ok: false, why: 'not enough for a party' };
    run.state = 'running'; run.startedAt = Date.now();
    if (bot.party?.members?.length > 1) this.speak(pick(['ok lets go', 'lets go', 'going now, follow me', 'ok omw']), { party: true });
    // its maps, the one it may be up on soonest first; not up on any of them, another channel where it may be, the
    // party told and coming along (a party's members keep to its leader's channel)
    for (let round = 0; round < 2; round++) {
      if (round) {
        const other = this.freeChannel('boss', key);
        if (other === null) break;
        const party = bot.party?.members?.length > 1;
        const say = party ? pick([`not up on ch${bot.channel + 1}, lets try ch${other + 1}`, `lets cc to ch${other + 1}`, `cc ch${other + 1}, maybe its up there`]) : null;
        if (!(yield* this.runOnChannel('boss', key, other, `${boss.name} wasn't up on channel ${bot.channel + 1}`, say, { party }))) break;
      }
      const maps = [...boss.maps].sort((a, b) => svc.bosses.nextUpOn(boss, a, bot.channel) - svc.bosses.nextUpOn(boss, b, bot.channel));
      for (const map of maps) {
        bot.setActivity(`going after ${boss.name}`);
        if (this.map.id !== map && !(yield* this.travel(map))) continue;
        yield* this.wait(rand(2.5, 4));
        // the others catching up (a minute and a half at most), fighting what's about meanwhile; not the boss, which
        // the party takes on together
        for (let t = 0; t < 90 && this.partyHere() < (bot.party?.members?.length || 1) - 1;) {
          bot.setActivity(`waiting for the party at ${mapName(map)}`);
          const m = this.pickMob((q) => q.id !== boss.id && Math.abs(q.x - this.body.x) < 300 && Math.abs(q.y - this.body.y) < 100);
          const t0 = this.body.now;
          if (m) yield* this.fight(m, 6); else yield* this.wait(2);
          t += (this.body.now - t0) / 1000 + 0.1;
        }
        // one that comes back on its map's own: waited for a few minutes when it is nearly due
        const due = svc.bosses.nextUpOn(boss, map, bot.channel) - Date.now();
        if (!this.bossHere(boss) && boss.respawn && due < 4 * MIN) {
          bot.setActivity(`waiting for ${boss.name}`);
          for (let t = 0; t < due / 1000 + 60 && !this.bossHere(boss) && this.map.id === map;) {
            const m = this.pickMob();
            const t0 = this.body.now;
            if (m) { yield* this.fight(m, 10); yield* this.loot(); } else yield* this.wait(3);
            t += (this.body.now - t0) / 1000 + 0.1;
          }
        }
        if (!this.bossHere(boss)) {
          bot.log(`${boss.name} is not up on ${mapName(map)}`);
          if (bot.party?.members?.length > 1) this.speak(pick([`${boss.name.toLowerCase()} not here`, 'not up :(', 'someone got it already', 'not spawned yet']), { party: true });
          continue;
        }
        if (bot.party?.members?.length > 1) this.speak(pick(['there it is', `${boss.name.toLowerCase()}!`, 'found it', 'here']), { party: true });
        const fell = yield* this.fightBoss(boss);
        return { ok: fell, reached: boss.name, why: fell ? `${boss.name} down` : `${boss.name} not killed` };
      }
    }
    return { ok: false, reached: null, why: `${boss.name} wasn't up` };
  }
  /** The party members on this map besides itself. */
  partyHere() { const ids = new Set(this.bot.party?.members?.map((m) => m.id) || []); return [...this.bot.others.values()].filter((o) => ids.has(o.id)).length; }
};
