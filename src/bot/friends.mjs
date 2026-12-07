/**
 * Who a bot counts as a friend, as players make them: someone it has had to do with more than once - a couple of
 * chats, a hunt or a party together - becomes one, and stays one. Friends are who it walks over to in town, asks
 * along to train, takes a party invite from, and adds to its buddy list (the game's own: a request the other accepts).
 * Kept with the bot (def.friends: name -> { since, n, last }), so it knows them again after logging out.
 */
import { findPlace } from '../world/places.mjs';
import { pqFor } from '../pq/index.mjs';
import { styled } from './voice.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const fill = (text, v) => text.replace(/\{(\w+)\}/g, (_, k) => (v[k] !== undefined ? String(v[k]) : ''));
/**
 * Keeping in touch, as buddies whisper each other: one asks what the other is up to, is told, and when both have the
 * time asks them over; the other comes ("omw") or not. Whispers, so only the two see them; what shows is a friend
 * turning up in town a little later.
 */
const ASK = ['wyd', 'where r u', 'hey u busy?', 'what u up to', 'u on? wyd'];
const IS_ASK = /^(wyd|where r u|hey u busy\??|what u up to|u on\? wyd)$/i;
const AT = {
  town: ['just chilling in {place}', 'in {place}', 'hanging in {place}', 'nothing much, in {place}'],
  hunt: ['training at {place}', 'grinding at {place} lol', 'hunting at {place}'],
  fm: ['in the fm selling stuff', 'fm, selling', 'trading in fm'],
  busy: ['in a pq rn', 'busy rn sry', 'cant talk, pq'],
};
const IS_FREE = /chilling|hanging in|nothing much|^in (?!a pq|the fm)/i;
const COME = ['come {place}?', 'come hang in {place}', 'im in {place}, come', 'wanna come to {place}?'];
const IS_COME = /(?:come(?: hang in| to)?|im in) ([a-z' ]+?)(?:,|\?|$)/i;
const OMW = ['omw', 'k coming', 'ok omw', 'sure omw'];
const LATER = ['cant rn', 'maybe later', 'later, training', 'nah im good rn'];
const BYE = ['k gl', 'oh nice', 'k cya', 'kk', 'nice gl'];
/** What each kind of thing done together counts for. */
const WEIGHT = { chatted: 1, talked: 1, traded: 1, partied: 2, 'trained together': 2 };
/** How much makes a friend, and how many friends at most. */
const FRIEND_AT = 2, MOST = 30;

export class Friends {
  constructor(bot) {
    this.bot = bot;
    this.buddies = new Map();   // lowercase name -> the server's buddy record (pending: a request not yet answered)
    this.asked = new Map();     // name -> when it last asked them to be buddies
    this.answering = new Set(); // character ids whose request it is about to answer
    this.talks = new Map();     // name -> { step, at }: a whispered exchange with a buddy under way
    this.touchAt = Date.now() + rand(4, 20) * 60000;   // when it next whispers a buddy to see what they are up to
  }
  get all() { return (this.bot.def.friends ??= {}); }
  /** Whether someone is a friend. */
  is(name) { return !!name && !!this.all[String(name)]; }
  /** Its friends' names, the closest first. */
  list() { return Object.entries(this.all).sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last).map(([n]) => n); }
  /** Whether someone is on its buddy list (the request answered). */
  buddy(name) { const b = this.buddies.get(String(name).toLowerCase()); return !!b && !b.pending; }

  /**
   * Something done with someone (what its memory was just told): it adds up, and past a couple of times they are a
   * friend. A new friend that is a bot gets a buddy request a little later.
   */
  met(name, how) {
    const bot = this.bot, k = String(name || ''), w = WEIGHT[how] || 0, now = Date.now();
    if (!k || !w || k === bot.name) return;
    const f = this.all[k];
    if (f) { f.n += w; f.last = now; this.save(); this.maybeFame(k); return; }
    const p = bot.memory?.people?.[k];
    const score = p ? Object.entries(p.what || {}).reduce((s, [h, n]) => s + (WEIGHT[h] || 0) * n, 0) : w;
    if (score < FRIEND_AT || Object.keys(this.all).length >= MOST) return;
    this.all[k] = { since: now, n: score, last: now };
    bot.log(`counts ${k} as a friend now`);
    this.save();
    this.buddyUp(k);
  }
  save() { this.bot.service?.store?.save?.(); }

  /**
   * Fame for a friend, as friends give it each other: after something done together, with the friend still there,
   * now and then - once a day at most (the game's rule), from level 15, and each friend once a month.
   */
  maybeFame(name) {
    const bot = this.bot, d = bot.def, today = new Date().toISOString().slice(0, 10), month = today.slice(0, 7);
    if ((bot.stats?.level || 0) < 15 || d.famedOn === today || d.famed?.[name] === month || Math.random() > 0.35 || !bot.ch?.giveFame) return;
    const o = [...(bot.others?.values() || [])].find((p) => p.name === name);
    if (!o) return;
    d.famedOn = today;
    setTimeout(() => {
      if (bot.state !== 'online' || !bot.others?.has(o.id)) { d.famedOn = null; return; }
      this.faming = name;
      bot.ch.giveFame(o.id, true);
    }, 2500 + Math.random() * 5000);
  }
  /**
   * The server on fame: its own given (noted, with whom this month); refused (not today: no more tries today; not this
   * person this month: noted); or fame it was given - a thank you to the giver, when they are there to hear it.
   */
  famed(e) {
    const bot = this.bot, d = bot.def, today = new Date().toISOString().slice(0, 10);
    if (e.kind === 'gave') { (d.famed ??= {})[e.name] = today.slice(0, 7); bot.log(`${e.up ? 'raised' : 'lowered'} ${e.name}'s fame (${e.fame} now)`); this.save(); }
    else if (e.kind === 'refused') { if (e.code === 4 && this.faming) (d.famed ??= {})[this.faming] = today.slice(0, 7); else if (e.code !== 3) d.famedOn = null; this.save(); }
    else if (e.kind === 'got' && e.up) {
      bot.memory?.met?.(e.from, 'famed it');
      const there = [...(bot.others?.values() || [])].some((p) => p.name === e.from);
      if (there && Math.random() < 0.8) bot.brain?.speak?.(styled(bot, pick([`ty ${e.from}`, 'tyy', 'thx for the fame', 'ty :)', `ty ${e.from}!`, 'oo ty'])));
    }
    this.faming = null;
  }
  /** A whisper to a buddy, after the time it takes to type. */
  tell(name, text) {
    const bot = this.bot;
    setTimeout(() => { if (bot.state === 'online') bot.whisper(name, text); }, 1200 + Math.random() * 1800 + text.length * 90);
  }
  /**
   * With time on its hands (its role's standing about calls this): now and then a whisper to a buddy who is in the game
   * and somewhere else, to see what they are up to.
   */
  keepInTouch() {
    const bot = this.bot, now = Date.now();
    if (now < this.touchAt || bot.state !== 'online' || !bot.map) return;
    this.touchAt = now + rand(25, 50) * 60000;
    const here = new Set([...bot.others.values()].map((o) => String(o.name).toLowerCase()));
    const on = [...this.buddies.values()].filter((b) => !b.pending && b.channel >= 0 && this.is(b.name) && bot.service?.isBotName?.(b.name) && !here.has(String(b.name).toLowerCase()));
    if (!on.length) return;
    const b = pick(on);
    this.talks.set(b.name, { step: 'asked', at: now });
    bot.whisper(b.name, pick(ASK));
  }
  /**
   * A whisper from a buddy that is part of such an exchange: answered here (true: nothing more to do with it).
   * Asked what it is up to, it says where it is; told where the other is, one about town with nothing on asks them
   * over; asked over, one that can get away goes there, and says so.
   */
  whispered(from, text) {
    const bot = this.bot, now = Date.now();
    if (!from || !this.is(from) || !bot.service?.isBotName?.(from) || !bot.map) return false;
    const t = this.talks.get(from), fresh = t && now - t.at < 120000, brain = bot.brain;
    const m = bot.map, busy = !!pqFor(m.id) || !!bot.trade?.room || !!bot.def.joinRun;
    const place = String(m.name || '').toLowerCase();
    if (!fresh) {
      if (!IS_ASK.test(String(text).trim())) return false;
      const kind = busy ? 'busy' : m.town ? 'town' : !m.mobSpawns?.length ? 'fm' : 'hunt';
      this.talks.set(from, { step: 'told', at: now });
      this.tell(from, fill(pick(AT[kind]), { place }));
      return true;
    }
    if (t.step === 'asked') {
      // (told where they are: about town itself with nothing on, and they free too, it asks them over)
      const idle = m.town && ['townsperson', 'hangout'].includes(bot.def.role) && !bot.party && !busy;
      if (idle && IS_FREE.test(String(text)) && Math.random() < 0.75) { this.talks.set(from, { step: 'invited', at: now }); this.tell(from, fill(pick(COME), { place })); }
      else { this.talks.delete(from); if (Math.random() < 0.7) this.tell(from, pick(BYE)); }
      return true;
    }
    if (t.step === 'told') {
      this.talks.delete(from);
      const come = IS_COME.exec(String(text));
      if (!come) return true;   // (a "k gl": the end of it)
      const free = ['townsperson', 'hangout'].includes(bot.def.role) && !bot.party && !busy && !brain?.earning?.() && !!brain?.orderGo;
      const to = free ? findPlace(come[1].trim(), m.id, bot.service?.settings?.keepOut || []) : null;
      if (!to || to === m.id || Math.random() > 0.8) { this.tell(from, pick(LATER)); return true; }
      this.tell(from, pick(OMW));
      setTimeout(() => { if (bot.state === 'online' && bot.brain?.orderGo) { bot.log(`off to meet ${from}`); bot.brain.orderGo(to); } }, 4000 + Math.random() * 4000);
      return true;
    }
    // ('invited': their "omw" or "cant rn" ends it)
    this.talks.delete(from);
    return true;
  }

  /** A buddy request to a friend that is a bot (a person asks for themselves): once in a long while each, not twice. */
  buddyUp(name) {
    const bot = this.bot, now = Date.now();
    if (!bot.service?.isBotName?.(name) || this.buddies.has(String(name).toLowerCase()) || now - (this.asked.get(name) || 0) < 6 * 3600000) return;
    this.asked.set(name, now);
    setTimeout(() => {
      if (bot.state !== 'online' || !bot.ch?.buddyAdd || this.buddies.has(String(name).toLowerCase())) return;
      bot.ch.buddyAdd(name);
      bot.log(`asked ${name} to be buddies`);
    }, rand(5000, 20000));
  }
  /** The server's buddy list, as it stands: requests waiting in it are answered; friends not on it yet are asked. */
  listed(list) {
    this.buddies = new Map(list.map((b) => [String(b.name).toLowerCase(), b]));
    for (const b of list) if (b.pending) this.requested({ id: b.id, name: b.name });
    if (!this.caughtUp) { this.caughtUp = true; for (const name of this.list().slice(0, 10)) this.buddyUp(name); }
  }
  /**
   * Someone asks to be buddies. A friend, or someone it has had to do with, is taken after a person's moment; anyone
   * else is turned down a minute or two later, as a request from a stranger gets closed.
   */
  requested({ id, name }) {
    const bot = this.bot;
    if (!id || this.answering.has(id)) return;
    this.answering.add(id);
    const knows = this.is(name) || !!bot.memory?.people?.[String(name)];
    setTimeout(() => {
      this.answering.delete(id);
      if (bot.state !== 'online' || !bot.ch) return;
      if (knows) { bot.ch.buddyAccept(id); bot.log(`buddies with ${name} now`); bot.memory?.noteDid?.(`became buddies with ${name}`); }
      else { bot.ch.buddyDelete(id); bot.log(`turned down a buddy request from ${name}`); }
    }, knows ? rand(2500, 9000) : rand(60000, 120000));
  }
}
