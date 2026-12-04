/**
 * How a bot behaves. A brain runs one plan at a time as a generator: each step it yields the keys to hold, and is given
 * the step's length back, so a plan reads as a story ("walk there, wait a bit, maybe sit"). Talking runs beside it, on
 * timers, so a bot answers while it walks. Roles are brains: the townsperson here; the grinder and the party-quest
 * helper in their own files.
 */
import { navFor } from '../world/nav.mjs';
import { routeBetween } from '../world/route.mjs';
import { line, reply, asks, typingDelay } from './chat.mjs';

export const rand = (a, b) => a + Math.random() * (b - a);
export const chance = (p) => Math.random() < p;
export const pick = (list) => list[Math.floor(Math.random() * list.length)];

export class Brain {
  constructor(bot) {
    this.bot = bot;
    this.gen = null;
    this.talkedTo = new Map();     // name -> when this bot last answered them
    this.busyUntil = 0;
  }

  get body() { return this.bot.body; }
  get map() { return this.bot.map; }
  get settings() { return this.bot.service?.settings || {}; }
  /** 0.2 (quiet) to 2 (busy): how often bots do and say things (the page's "how busy"). */
  get busy() { return Math.max(0.2, Math.min(2, Number(this.settings.busy) || 1)); }

  /** The step: the plan's keys for it, a new plan when the last one ends. */
  tick(dt) {
    if (!this.gen) this.gen = this.main();
    const r = this.gen.next(dt);
    if (r.done) { this.gen = null; return {}; }
    return r.value || {};
  }

  /** Drops the plan in hand for another. */
  switchTo(gen) { this.bot.walker?.stop(); this.gen = gen; }
  /** A new map ends the plan in hand, unless it is one that goes from map to map (travel, following). */
  mapChanged() { if (!this.keepPlan) this.gen = null; }

  *main() { yield* this.wait(1); }

  // ---------------------------------------------------------------- plan pieces
  *wait(sec) { let t = 0; while (t < sec) t += yield {}; }
  /** Walks to (x, y); true once there, false when there is no way. */
  *walk(x, y, near = 8, most = 90) {
    const w = this.bot.walker;
    if (!w.goTo(x, y, near)) return false;
    let t = 0, dt = 1 / 30;
    while (w.state === 'walking' && t < most) { dt = yield w.tick(dt); t += dt; }
    if (w.state === 'walking') w.stop();
    return w.state === 'arrived';
  }
  /** Goes to another map through its portals, walking to each and taking it. True once there. */
  *travel(target, avoid = this.settings.keepOut || []) {
    target = Number(target);
    this.keepPlan = true;
    try {
      for (let hops = 0; hops < 40 && this.map.id !== target; hops++) {
        const route = routeBetween(this.map.id, target, avoid.filter((m) => m !== target));
        if (!route?.length) { this.bot.log(`no way from ${this.map.name} to map ${target}`, 'warn'); return false; }
        if (!(yield* this.takePortal(route[0].portal.pn))) return false;
      }
      return this.map.id === target;
    } finally { this.keepPlan = false; }
  }
  /** Walks into a portal of this map and goes through it; true once on the map it leads to. */
  *takePortal(name) {
    const p = this.map.portalByName(name);
    if (!p) return false;
    const was = this.map, keep = this.keepPlan;
    this.keepPlan = true;
    try {
      // (a big map takes minutes to cross; standing within the portal's reach is as good as on it)
      const there = yield* this.walk(p.x, p.y, 6, 300);
      if (!there && !(this.map.portalAt(this.body.x, this.body.y)?.pn === name)) { this.bot.log(`could not reach the portal ${name} on ${was.name}`, 'warn'); return false; }
      yield* this.wait(rand(0.15, 0.7));
      this.bot.usePortal(p);
      let t = 0;
      while (this.map === was && t < 6) t += yield {};
      if (this.map === was) { this.bot.log(`the portal ${name} on ${was.name} did not take`, 'warn'); return false; }
      yield* this.wait(rand(0.6, 1.6));
      return true;
    } finally { this.keepPlan = keep; }
  }
  /** Turns to face a point (a tap of the arrow key that way). */
  *face(x) {
    const dir = Math.sign(x - this.body.x);
    if (!dir || (dir > 0) === this.body.facingRight) return;
    yield { dir };
    yield {};
  }
  /** A random spot on the floors you can reach from here, away from the map's edges. */
  randomSpot(minDist = 60) {
    const nav = navFor(this.map, this.body), from = nav.platformAt(this.body.fh);
    if (from === undefined) return null;
    const reach = [...nav.reachable(from)].map((i) => nav.platforms[i]).filter((p) => p.len >= 30);
    if (!reach.length) return null;
    const total = reach.reduce((s, p) => s + p.len, 0);
    for (let tries = 0; tries < 10; tries++) {
      let r = Math.random() * total, p = reach[0];
      for (const q of reach) { if ((r -= q.len) <= 0) { p = q; break; } }
      const inset = Math.min(30, p.len / 4), x = rand(p.x1 + inset, p.x2 - inset);
      const f = p.floors.find((q) => x >= q.x1 && x <= q.x2);
      if (!f) continue;
      const y = f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / (f.x2 - f.x1);
      if (Math.hypot(x - this.body.x, y - this.body.y) >= minDist) return { x, y };
    }
    return null;
  }
  /** A spot near (x, y) on a floor you can reach: within `spread` px across. */
  spotNear(x, y, spread = 80) {
    for (let i = 0; i < 8; i++) {
      const tx = x + rand(-spread, spread);
      const f = this.map.fh.below(tx, y - 30, 120);
      if (f && tx > this.map.fh.wallL + 20 && tx < this.map.fh.wallR - 20) return { x: tx, y: f.y1 + ((f.y2 - f.y1) * (tx - f.x1)) / (f.x2 - f.x1) };
    }
    return null;
  }
  /** Sits on a map seat (the server answers before you sit) and stays there `sec` seconds. */
  *sit(seat, sec) {
    if (!(yield* this.walk(seat.x, seat.y, 3))) return;
    yield* this.wait(rand(0.3, 1));
    this.bot.ch?.cancelChair(seat.id);
    yield* this.wait(sec);
    if (this.body.seat !== null && this.body.seat !== undefined) { this.bot.ch?.cancelChair(-1); yield* this.wait(0.5); }
  }

  // ---------------------------------------------------------------- talking
  /** Says something after a person's pause; whisper or party chat when `how` says so. */
  speak(text, how = {}) {
    if (!text) return;
    setTimeout(() => {
      if (this.bot.state !== 'online') return;
      if (how.whisper) this.bot.whisper(how.whisper, text);
      else if (how.party && this.bot.party) this.bot.ch?.groupChat(1, text, this.bot.party.members?.filter((m) => m.id !== this.bot.charId).map((m) => m.id) || []);
      else this.bot.say(text);
    }, how.now ? rand(300, 900) : typingDelay(text));
  }

  /** Someone spoke: answer when it was to this bot (its name, a whisper, party chat), now and then otherwise. */
  async heard(from, text, kind) {
    const bot = this.bot, me = bot.name;
    if (!from || from === me) return;
    const named = text.toLowerCase().includes(me.toLowerCase());
    const fromBot = bot.service?.isBotName?.(from);
    const now = Date.now();
    if (fromBot && (!named || now - (this.talkedTo.get(from) || 0) < 60000 || !chance(0.3))) return;   // bots don't chain-chat
    const toMe = kind === 'whisper' || kind === 'party' || named;
    if (!toMe) {
      // a greeting to the room now and then, when it's a real person close by
      if (!fromBot && /^(hi|hey|hello|yo|sup|heya)( all| everyone| guys)?\W*$/i.test(text) && chance(0.25 * this.busy) && now - (this.talkedTo.get(from) || 0) > 120000) {
        this.talkedTo.set(from, now);
        this.speak(line('greetBack', { name: from }, me));
      }
      return;
    }
    if (now - (this.talkedTo.get(from) || 0) < 1500) return;
    this.talkedTo.set(from, now);
    const handled = await this.request(from, text, kind);
    if (handled) return;
    const out = await reply(bot, text, { name: from, bot: me, private: kind === 'whisper', party: kind === 'party' });
    if (out) this.speak(out, { whisper: kind === 'whisper' ? from : null, party: kind === 'party' });
  }

  /** A request (party, follow...) the role acts on; true when it answered. Roles add their own. */
  async request(from, text, kind) {
    if (asks.party(text) && !this.bot.party && this.bot.def.role !== 'helper') {
      const yes = chance(0.4);
      this.speak(line(yes ? 'partyYes' : 'partyNo', {}, this.bot.name), { whisper: kind === 'whisper' ? from : null });
      if (yes) this.expectInviteFrom = { name: from, until: Date.now() + 120000 };
      return true;
    }
    return false;
  }

  /** Walks up to an NPC on this map (by its id), talks to it, and returns its first page ({ type, text }), or null. */
  *talkTo(npcId, most = 60) {
    const bot = this.bot;
    const npc = [...bot.npcs.values()].find((n) => n.id === npcId);
    if (!npc) return null;
    const near = this.spotNear(npc.x, npc.y, 40) || { x: npc.x, y: npc.y };
    // (one it can't get next to, up on a ledge, is clicked from where it stands while it is on the screen, as the
    // game lets a player click any NPC they can see)
    const onScreen = () => Math.abs(npc.x - this.body.x) < 380 && Math.abs(npc.y - this.body.y) < 280;
    if (!(yield* this.walk(near.x, near.y, 12, most)) && !onScreen()) return null;
    yield* this.face(npc.x);
    yield* this.wait(rand(0.4, 1.2));
    this.talk = null;
    bot.ch?.npcTalk(npc.oid, this.body.pos);
    let t = 0;
    while (!this.talk && t < 5) t += yield {};
    return this.talk;
  }
  /** Answers the page in hand (1: next / yes / OK, 0: no, -1: end; a menu's choice) and waits for the next page, or null. */
  *answer(page, action = 1, selection) {
    yield* this.wait(rand(0.6, 1.6));
    this.talk = null;
    this.bot.ch?.npcReply(page.type, action, selection);
    let t = 0;
    while (!this.talk && t < 2.5) t += yield {};
    return this.talk;
  }

  /** The server's events the brain cares about. */
  event(name, a) {
    const bot = this.bot;
    if (name === 'npcTalk') { this.talk = a[0]; return; }
    // (the last few kept to look back on; running counts of all of them and of the wrong answers, which a stage can need
    // more of than the list keeps)
    if (name === 'fieldEffect') { this.lastEffect = { mode: a[0], name: a[1], at: Date.now() }; this.effects = [...(this.effects || []).slice(-20), this.lastEffect]; this.effectCount = (this.effectCount || 0) + 1; if (/wrong/i.test(a[1])) this.wrongCount = (this.wrongCount || 0) + 1; return; }
    if (name === 'chat') {
      const [m] = a;
      if (m.id === bot.charId) return;
      const who = bot.others.get(m.id);
      if (who) {
        (bot.heardLines ??= []).push({ name: who.name, text: m.text });
        if (bot.heardLines.length > 20) bot.heardLines.shift();
        this.heard(who.name, m.text, 'map');
      }
    } else if (name === 'whisper') {
      this.heard(a[0].from, a[0].text, 'whisper');
    } else if (name === 'groupChat') {
      // (the last few kept: a party quest's stage reads the leader's word on how a try went)
      if (a[0].mode === 1) { this.partySaid = [...(this.partySaid || []).slice(-9), { name: a[0].name, text: a[0].text, at: Date.now() }]; this.heard(a[0].name, a[0].text, 'party'); }
    } else if (name === 'partyInvite') {
      this.invited(a[0]);
    } else if (name === 'party') {
      this.partyChanged(a[0]);
    } else if (name === 'foreignEffect') {
      // another player's level-up (effect 0): a "gz" now and then
      const [id, kind] = a;
      if (kind === 0 && id !== bot.charId && chance(0.3 * this.busy)) {
        const who = bot.others.get(id);
        if (who) setTimeout(() => this.speak(line('levelUp', { name: who.name }, bot.name), { now: true }), rand(2000, 6000));
      }
    }
  }

  /** A party invite: helpers say yes to whoever their settings allow; others only to someone they agreed with. */
  invited({ id, name }) {
    const bot = this.bot;
    const agreed = this.expectInviteFrom && this.expectInviteFrom.name === name && Date.now() < this.expectInviteFrom.until;
    const ok = !bot.party && (agreed || this.acceptsInvite(name));
    setTimeout(() => {
      if (bot.state !== 'online') return;
      if (ok) { bot.ch?.partyJoin(id); bot.log(`joined ${name}'s party`); this.expectInviteFrom = null; }
      else { bot.ch?.partyDeny(name, bot.name, 0x17 /* declined, as the invite window's No */); bot.log(`turned down ${name}'s party invite`); }
    }, rand(1200, 4000));
  }
  acceptsInvite() { return false; }

  partyChanged(p) {
    const bot = this.bot;
    if (p.kind === 'join' || p.kind === 'update' || p.kind === 'created') {
      if (p.members) bot.party = { id: p.id, members: p.members, leader: p.leader };
      else if (p.kind === 'created') bot.party = { id: p.id, members: [{ id: bot.charId, name: bot.name }], leader: bot.charId };
      if (p.kind === 'join' && p.name === bot.name) this.speak(line('partyJoined', {}, bot.name), { party: true });
    } else if (p.kind === 'disband' || ((p.kind === 'leave' || p.kind === 'expel') && p.target === bot.charId)) {
      bot.party = null;
    } else if (p.kind === 'leave' || p.kind === 'expel') {
      if (p.members) bot.party = { id: p.id, members: p.members, leader: p.leader };
    } else if (p.kind === 'leader' && bot.party) bot.party.leader = p.leader;
    bot.service?.onBotChange?.(bot);
  }
}

/**
 * A townsperson: strolls about town, stops to stand around (turning, an emote now and then), sits on a bench, says the
 * odd thing when someone is there to hear it, and goes a bit quiet ("afk") once in a while.
 */
export class TownBrain extends Brain {
  *main() {
    const bot = this.bot;
    yield* this.wait(rand(1, 3));
    for (;;) {
      const watched = bot.watched;
      const r = Math.random();
      if (r < 0.42) {
        bot.setActivity('walking around');
        const spot = this.randomSpot();
        if (spot) yield* this.walk(spot.x, spot.y);
        yield* this.idle(rand(2, 8));
      } else if (r < 0.52 && this.map.seats.length) {
        const seat = this.nearestSeat();
        if (seat && Math.hypot(seat.x - this.body.x, seat.y - this.body.y) < 900) {
          bot.setActivity('sitting');
          yield* this.sit(seat, rand(15, 70));
        }
      } else if (r < 0.58) {
        bot.setActivity('afk');
        if (watched && chance(0.3)) bot.say(line('afk', {}, bot.name));
        yield* this.wait(rand(30, 120) / this.busy);
        if (watched && chance(0.3)) bot.say(line('back', {}, bot.name));
      } else {
        bot.setActivity('hanging around');
        yield* this.idle(rand(4, 15) / this.busy);
      }
    }
  }

  /** Standing around: turning now and then, an emote, a line when someone real is near. */
  *idle(sec) {
    const bot = this.bot;
    let t = 0;
    while (t < sec) {
      const step = rand(1.5, 5);
      yield* this.wait(step); t += step;
      const r = Math.random() / this.busy;
      if (r < 0.15) yield* this.face(this.body.x + (this.body.facingRight ? -1 : 1));
      else if (r < 0.22) bot.emote(pick([1, 2, 3, 5, 6]));
      else if (r < 0.25 && bot.watched && Date.now() - (this.lastIdleLine || 0) > 60000) {
        this.lastIdleLine = Date.now();
        // a remark of its own from the language model when that is on, else one of the lines
        const llm = bot.service?.llm;
        if (llm?.cfg.enabled && llm.cfg.ambient) llm.remark(bot).then((t) => bot.say(t || line('idle', {}, bot.name)));
        else bot.say(line('idle', {}, bot.name));
      }
    }
  }

  nearestSeat() {
    let best = null, bd = Infinity;
    for (const s of this.map.seats) { const d = Math.hypot(s.x - this.body.x, s.y - this.body.y); if (d < bd) { bd = d; best = s; } }
    return best;
  }
}
