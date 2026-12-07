/**
 * Guilds, as players make and keep them. A guild is founded only the game's way: someone with the fee (1,500,000
 * mesos) and friends to found it with whispers them to meet at the Guild Headquarters in Orbis; those who say yes
 * travel there too, out of any party they were in. Once they are there the founder talks to Heracle, asks to create a
 * guild, says yes to the fee and types a name; everyone in the hall who is in no party or guild is asked to agree, the
 * friends sign (and with that join the founder's party, the game's way), and the guild is made. Nothing is handed out.
 *
 * After that, guild life: whoever may invite (the master and the jr. masters) asks friends without a guild to join
 * when they meet; a bot asked to join says yes to a friend readily, to a stranger now and then; members greet one
 * another in guild chat, say gz on a level, welcome a new member and answer a person's line there now and then.
 */
import { mapName } from '../world/maps.mjs';
import { answer, typingDelay } from './chat.mjs';
import { pqFor } from '../pq/index.mjs';
import { canWalk } from '../world/ships.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const chance = (p) => Math.random() < p;

export const GUILD_HQ = 200000301, HERACLE = 2010007, FEE = 1500000;
/** Who sets out to found one: its level, and the fee with something left over. */
const FOUNDER = { level: 30, meso: FEE + 300000 };
/**
 * How long a founding may take from the first whisper (a call for members, a ship to Orbis and the wait for it, the
 * crew's own voyages), and how long between tries.
 */
const FOUNDING_MS = 90 * 60000, RETRY_MS = 3 * 3600000;
/** Where a founder with nobody about calls for members: Henesys on its own side of the sea, else Orbis by the hall. */
const CALL_TOWNS = [100000000, 200000000];

const A = ['Maple', 'Sun', 'Moon', 'Star', 'Night', 'Leaf', 'Snow', 'Storm', 'Dream', 'Cozy', 'Lucky', 'Wild', 'Silver', 'Golden', 'Blue', 'Red',
  'Shadow', 'Mystic', 'Happy', 'Chill', 'Sky', 'Ocean', 'Forest', 'Crystal', 'Ember', 'Frost', 'Spirit', 'Sweet', 'Lazy', 'Brave'];
const B = ['heart', 'fall', 'light', 'wind', 'owls', 'foxes', 'riders', 'legends', 'wanderers', 'knights', 'squad', 'crew', 'family', 'haven',
  'blade', 'wings', 'hunters', 'club', 'force', 'stars', 'dreamers', 'kin', 'snails', 'shrooms', 'paws', 'souls'];
/** A guild's name as both the client and the server take one: 4 to 12 letters, nothing else. */
const nameOk = (n) => /^[A-Za-z]{4,12}$/.test(n);
function guildName(not = []) {
  for (let i = 0; i < 40; i++) {
    const n = pick(A) + pick(B);
    if (nameOk(n) && !not.includes(n.toLowerCase())) return n;
  }
  return 'Maplefriends';
}

const ASK_FOUND = ['{name} wanna start a guild w me? meet at the guild hq in orbis', '{name}! making a guild, come to the guild hq in orbis?',
  '{name} im founding a guild, u in? guild hq in orbis', 'yo {name} wanna make a guild together? meet me at orbis guild hq'];
const YES_FOUND = ['sure omw', 'ok omw', 'sure, see u there', 'ya ill come', 'yes!! omw'];
const NO_FOUND = { broke: ['no mesos for the boat lol', 'cant afford the boat rn sorry'], busy: ['busy rn sorry', 'cant rn, maybe later'], has: ['im already in a guild sorry'], meh: ['nah im ok', 'maybe later', 'not rn sorry'] };
/** A founder short of friends calls out in town, as players do; those who want in whisper it. */
const RECRUIT = ['making a guild, need ppl! whisper me', 'starting a guild, anyone wanna cofound? pm me', 'new guild recruiting, pm me if u wanna join', 'founding a guild in orbis, need members, whisper me!'];
const isRecruit = (t) => /\bguild\b/i.test(t) && /\b(making|starting|founding|recruiting|new guild)\b/i.test(t) && /\b(whisper|pm|need)\b/i.test(t);
const WANT_IN = ['me!', 'id join', 'me pls', 'count me in', 'can i join?'];
/** A founding's whisper: making a guild, and where to meet. */
const isFoundAsk = (t) => /\bguild\b/i.test(t) && /\b(start|make|making|found|founding|form)\b/i.test(t) && /\b(orbis|hq|heracle)\b/i.test(t);
const isYes = (t) => /\b(sure|omw|ok|okay|ya|yes|yea|yeah|coming|ill come)\b/i.test(t) && !/\b(cant|can't|no|nah|later|busy|afford|already)\b/i.test(t);

/** Whether its mind is free for a guild errand: in the game, on a map, not with others on something, not in a window. */
function freeFor(bot) {
  const b = bot.brain, m = bot.map;
  return bot.state === 'online' && !!b && !!m && !!bot.body && !bot.body.dead && !pqFor(m.id) && !bot.trade?.room && !bot.table && !b.following
    && !b.onJob && !b.voyaging && !b.conversing && !b.shopOpen && !b.pshopRoom && !b.meeting && !bot.def.joinRun && bot.def.role !== 'leader' && !b.leader?.();
}

/**
 * A bot's guild: which it is in (from the server), and what it does about guilds: founding one, going along to found
 * a friend's, inviting and being invited, and guild chat.
 */
export class GuildMind {
  constructor(bot) {
    this.bot = bot;
    this.guild = null;          // the server's record: { id, name, ranks, members: [{ id, name, job, level, rank, online }], capacity }
    this.asked = new Map();     // founding: lowercase name -> 'asked' | 'yes' | 'no'
    this.timer = null;
    this.events = [];           // what a founding plan waits on: askName, a result code, the guild
  }
  get task() { return this.bot.def.guildTask || null; }
  set task(t) { this.bot.def.guildTask = t; this.bot.service?.store?.save?.(); }
  /** Its rank in its guild (1 master, 2 jr. master, 3-5 members), or 0 without one. */
  get rank() { return this.guild?.members.find((m) => m.id === this.bot.charId)?.rank || 0; }
  /** Its guild's members online but itself. */
  others() { return (this.guild?.members || []).filter((m) => m.online && m.id !== this.bot.charId); }

  start() { if (!this.timer) this.timer = setTimeout(() => this.beat(), rand(20000, 60000)); }
  stop() { clearTimeout(this.timer); this.timer = null; }
  log(t) { this.bot.log(t); }

  // ---------------------------------------------------------------- the server's guild news
  on(e) {
    const bot = this.bot;
    if (e.kind === 'info') {
      const had = this.guild;
      this.guild = e.guild;
      if (e.guild && !had) { bot.memory?.noteDid?.(`in the guild ${e.guild.name}`); this.events.push({ kind: 'guild' }); }
      return;
    }
    if (e.kind === 'askName' || e.kind === 'message') {
      if (this.task) { this.events.push(e); if (this.events.length > 20) this.events.shift(); }
      if (e.kind === 'message') this.log(`guild: the game answered ${e.code}`);
      return;
    }
    if (e.kind === 'agreement') return this.agreement(e);
    if (e.kind === 'invite') return this.invited(e);
    const g = this.guild;
    if (!g) return;
    if (e.kind === 'join') {
      g.members = [...g.members.filter((m) => m.id !== e.member.id), e.member];
      if (e.member.id !== bot.charId) this.chatOnce(`join:${g.id}:${e.member.id}`, () => pick(['welcome!', `welcome ${e.member.name}!`, 'hii welcome', `wb ${e.member.name}`, 'welcome :)']), 0.6);
    } else if (e.kind === 'leave' || e.kind === 'expel') {
      if (e.id === bot.charId) { this.guild = null; return; }
      g.members = g.members.filter((m) => m.id !== e.id);
    } else if (e.kind === 'disband') this.guild = null;
    else if (e.kind === 'online') {
      const m = g.members.find((x) => x.id === e.id);
      if (m) m.online = e.online;
      if (m && e.online && e.id !== bot.charId) this.chatOnce(`on:${g.id}:${e.id}:${Math.floor(Date.now() / 600000)}`, () => pick(['hi', 'yo', `hey ${m.name}`, 'hii', `wb ${m.name}`]), 0.25);
    } else if (e.kind === 'levelJob') {
      const m = g.members.find((x) => x.id === e.id);
      const up = m && e.level > m.level;
      if (m) { m.level = e.level; m.job = e.job; }
      if (up && e.id !== bot.charId) this.chatOnce(`lv:${g.id}:${e.id}:${e.level}`, () => pick(['gz', `gz ${m.name}`, 'gz!!', 'grats', 'gratz']), 0.5);
    }
  }

  /** A line in guild chat (one bot of the guild says it: whichever claims it first). */
  say(text) {
    const bot = this.bot;
    if (!text || !this.guild || bot.state !== 'online') return;
    setTimeout(() => { if (bot.state === 'online' && this.guild) { bot.ch?.groupChat(2, text); bot.log(`said in guild chat: ${text}`); } }, typingDelay(text) * rand(0.5, 0.8));
  }
  chatOnce(key, make, p = 1) {
    const bot = this.bot;
    if (!this.guild || !chance(p)) return;
    Promise.resolve(bot.service?.claimLine ? bot.service.claimLine(`guild:${key}`, bot.id, 60000) : true).then((mine) => { if (mine) this.say(make()); }, () => {});
  }
  /** Someone's line in guild chat: a person's answered now and then (by one bot); another bot's let be. */
  chat(m) {
    const bot = this.bot;
    if (!this.guild || !m?.name || m.name === bot.name || bot.service?.isBotName?.(m.name)) return;
    Promise.resolve(bot.service?.claimLine ? bot.service.claimLine(`guildline:${this.guild.id}:${m.name}:${m.text}`, bot.id, 30000) : true).then((mine) => {
      if (!mine || !chance(0.6)) return;
      Promise.resolve(answer(bot, m.text, { name: m.name, bot: bot.name })).then((out) => { if (out?.line) this.say(out.line); }, () => {});
    }, () => {});
  }

  // ---------------------------------------------------------------- invitations
  /** An invitation to join a guild: yes to a friend readily, to a person often, to another bot now and then. */
  invited({ id, from }) {
    const bot = this.bot;
    if (this.guild || !id) { setTimeout(() => bot.ch?.guildDeny(from, bot.name, 0x37), rand(2000, 5000)); return; }
    const friend = bot.friends?.is(from), person = !bot.service?.isBotName?.(from);
    const yes = chance(friend ? 0.85 : person ? 0.6 : 0.3) || (this.expectInvite && this.expectInvite.name === String(from).toLowerCase() && Date.now() < this.expectInvite.until);
    setTimeout(() => {
      if (bot.state !== 'online' || this.guild) return;
      if (yes) { bot.ch?.guildOp(6, id, bot.charId); this.log(`joined ${from}'s guild, as they asked`); setTimeout(() => { if (this.guild) this.say(pick(['ty for the invite!', 'hi all', 'hii', 'hello :)', 'yo'])); }, rand(4000, 9000)); }
      else { bot.ch?.guildDeny(from, bot.name, 0x37); this.log(`turned down ${from}'s guild invitation`); }
    }, rand(2500, 8000));
  }
  /** Asking someone near to join: a friend without a guild, on this map and channel; as one who may invite. */
  recruit() {
    const bot = this.bot;
    if (!this.guild || this.rank > 2 || this.guild.members.length >= (this.guild.capacity || 10)) return false;
    const cand = [...bot.others.values()].filter((o) => !o.guild && bot.friends?.is(o.name) && Date.now() - (this.invitedAt?.get(o.name) || 0) > 6 * 3600000);
    if (!cand.length) return false;
    const o = pick(cand);
    (this.invitedAt ??= new Map()).set(o.name, Date.now());
    bot.ch?.guildOp(5, o.name);
    this.log(`asked ${o.name} to join ${this.guild.name}`);
    return true;
  }
  /**
   * A person's line about guilds (from the brain's requests): asking to join (invited when it may invite, else told who
   * can), asking it to join theirs (their invitation is expected), asking whether it has one. True when answered.
   * (Not called `asked`: that is the founding's list of who was asked, and the list hid the method.)
   */
  personAsked(from, text, kind) {
    const bot = this.bot, t = String(text || '');
    if (!/\bguild\b/i.test(t)) return false;
    const speak = (l) => bot.brain?.speak?.(l, { whisper: kind === 'whisper' ? from : null });
    const g = this.guild;
    if (/\b(join|in|into)\b.*\b(ur|your|yours)\b|\b(recruit|recruiting|accepting|any room|can i join|let me join|inv me|invite me)\b/i.test(t)) {
      if (!g) { speak(pick(['im not in a guild :(', 'i dont have a guild lol', 'no guild sorry'])); return true; }
      if (this.rank > 2) { const m = g.members.find((x) => x.rank === 1); speak(m ? `ask ${m.name}, they can invite` : 'i cant invite sorry, ask the leader'); return true; }
      if (g.members.length >= (g.capacity || 10)) { speak(pick(['guild is full sorry', 'sorry were full rn'])); return true; }
      speak(pick(['sure!', 'ya sec', 'ok inv sent', 'sure, sending invite']));
      setTimeout(() => { if (bot.state === 'online' && this.guild) { bot.ch?.guildOp(5, from); this.log(`invited ${from} to ${this.guild.name}, as they asked`); } }, rand(2500, 5000));
      return true;
    }
    if (/\b(join|wanna join|want to join)\b.*\b(my|our)\b/i.test(t)) {
      if (g) { speak(pick([`im in ${g.name} already, sorry`, 'already in a guild sorry'])); return true; }
      this.expectInvite = { name: String(from).toLowerCase(), until: Date.now() + 120000 };
      speak(pick(['sure, inv me', 'ok send it', 'sure!']));
      return true;
    }
    if (/\b(u|you)\b.*\b(have|in)\b.*\bguild\b|\bwhat guild\b/i.test(t)) { speak(g ? pick([`ya, ${g.name}`, `${g.name} :)`, `im in ${g.name}`]) : pick(['no guild yet', 'nope, no guild'])); return true; }
    return false;
  }

  // ---------------------------------------------------------------- founding
  /**
   * A whisper from a bot about founding a guild, or an answer to its own founding whisper: handled here (true), not
   * answered as chat. A person's whispers go on to the brain as ever.
   */
  whisper(w) {
    const bot = this.bot, from = w?.from, text = String(w?.text || '');
    if (!from || !bot.service?.isBotName?.(from)) return false;
    const k = String(from).toLowerCase(), t = this.task;
    // (one that heard its call in town and wants in: one more of the crew, while it still takes answers)
    if (t?.kind === 'found' && t.asking && t.recruiting && !this.asked.has(k) && t.crew.length < 5 && /\b(me|join|in)\b/i.test(text)) {
      this.asked.set(k, 'yes'); t.crew.push(from); this.task = t;
      this.log(`${from} heard the call and is coming to found the guild`);
      setTimeout(() => this.whisperTo(from, pick(['k! meet at the guild hq in orbis', 'nice, guild hq in orbis, see u there', 'yay, orbis guild hq'])), rand(2500, 5000));
      return true;
    }
    // (the founder calling it off: no more waiting in the hall)
    if (t?.kind === 'cofound' && k === String(t.leader).toLowerCase() && /\b(nvm|off|cancel|cancelled|next time)\b/i.test(text)) { this.giveUp(`${from} called it off`); return true; }
    if (t?.kind === 'found' && this.asked.get(k) === 'asked') {
      this.asked.set(k, isYes(text) ? 'yes' : 'no');
      this.log(`${from} ${this.asked.get(k) === 'yes' ? 'is coming to found the guild' : 'is not coming to found the guild'}`);
      return true;
    }
    if (!isFoundAsk(text)) return false;
    // its answer: a friend's founding, if it can go
    const why = this.guild ? 'has' : !freeFor(bot) ? 'busy' : (bot.meso || 0) < 20000 ? 'broke' : t ? 'busy' : null;
    const yes = !why && chance(bot.friends?.is(from) ? 0.8 : 0.4);
    const reply = yes ? pick(YES_FOUND) : pick(NO_FOUND[why || 'meh']);
    setTimeout(() => this.whisperTo(from, reply), typingDelay(reply));
    if (yes) {
      this.task = { kind: 'cofound', leader: from, until: Date.now() + FOUNDING_MS };
      this.log(`going to the Guild Headquarters to found ${from}'s guild`);
      setTimeout(() => this.go(), typingDelay(reply) + rand(1500, 4000));
    } else this.log(`said no to founding ${from}'s guild (${why || 'not keen'})`);
    return true;
  }

  whisperTo(name, text) { const bot = this.bot; if (bot.state !== 'online') return; if (bot.whisper) bot.whisper(name, text); else bot.ch?.whisper(name, text); }
  /**
   * A line said on its map: a bot's call for a new guild's members, answered now and then by one with no guild, free,
   * the boat fare and nothing else in hand: a whisper that it wants in, and off to the hall as one of the crew.
   */
  heardSay(m) {
    const bot = this.bot, o = bot.others.get(m?.id);
    if (!o || !o.bot || this.guild || this.task || !isRecruit(String(m.text || '')) || (bot.meso || 0) < 20000 || (bot.stats.level || 0) < 10 || !freeFor(bot)) return;
    if (!chance(bot.friends?.is(o.name) ? 0.7 : 0.3)) return;
    const line = pick(WANT_IN);
    this.task = { kind: 'cofound', leader: o.name, until: Date.now() + FOUNDING_MS };
    this.log(`heard ${o.name} call for a guild: wants in`);
    setTimeout(() => this.whisperTo(o.name, line), typingDelay(line) + rand(500, 3000));
    setTimeout(() => this.go(), typingDelay(line) + rand(6000, 12000));
  }
  /** A founding's agreement: signed for the friend it came to found with (or another friend, now and then); else not. */
  agreement({ master, name }) {
    const bot = this.bot, t = this.task;
    if (String(master).toLowerCase() === String(bot.name).toLowerCase()) return;   // (its own: the founder isn't asked)
    const ours = t?.kind === 'cofound' && String(t.leader).toLowerCase() === String(master).toLowerCase();
    const ok = ours || (bot.friends?.is(master) && chance(0.6));
    setTimeout(() => {
      if (bot.state !== 'online') return;
      // (signed, the game puts it in the founder's party: it stays in it until the guild is made)
      if (ok) this.signedFor = String(master).toLowerCase();
      bot.ch?.guildAgree(ok, bot.charId);
      this.log(`${ok ? 'signed' : 'did not sign'} ${master}'s founding of ${name}`);
    }, rand(1500, 4500));
  }

  /** The look round its guild life does now and then: founding when it can, a friend asked to join, a task taken up again. */
  beat() {
    this.timer = setTimeout(() => this.beat(), rand(60000, 150000));
    const bot = this.bot, t = this.task;
    if (bot.state !== 'online') return;
    if (t && Date.now() > t.until) { this.giveUp('took too long'); return; }
    if (t && !t.asking) { this.go(); return; }
    if (!t && this.guild && chance(0.3)) { this.recruit(); return; }
    if (!t && !this.guild) this.maybeFound();
  }

  /** Setting out to found one: with the level, the fee and some to spare, friends that are bots online, now and then. */
  maybeFound() {
    const bot = this.bot, d = bot.def, now = Date.now();
    if ((bot.stats.level || 0) < FOUNDER.level || (bot.meso || 0) < FOUNDER.meso || now < (d.guildRetryAt || 0) || !freeFor(bot) || !chance(0.5)) return;
    // (online: on its buddy list and logged in, or a bot of its own thread that is in the game)
    const here = new Set([...(bot.service?.bots?.values?.() || [])].filter((o) => o.state === 'online').map((o) => String(o.name).toLowerCase()));
    const online = (n) => { const b = bot.friends?.buddies?.get(String(n).toLowerCase()); return (!!b && !b.pending && b.channel >= 0) || here.has(String(n).toLowerCase()); };
    const crew = (bot.friends?.list() || []).filter((n) => bot.service?.isBotName?.(n) && online(n)).slice(0, 5);
    // (short of friends to ask: a call in town, where a few are standing about, for whoever wants in)
    const crowd = bot.map?.town ? [...bot.others.values()].filter((o) => o.bot && !o.guild).length : 0;
    const recruiting = crew.length < 2 && crowd >= 3;
    // (nobody about to call to: off to Henesys first, where people are, to call there)
    const goRecruit = crew.length < 2 && !recruiting;
    d.guildTry = now; d.guildRetryAt = now + RETRY_MS;
    const name = guildName();
    this.asked = new Map(crew.map((n) => [n.toLowerCase(), 'asked']));
    this.task = { kind: 'found', name, crew: [...crew], asking: !goRecruit, recruiting, goRecruit, until: now + FOUNDING_MS };
    this.log(`wants to found a guild, "${name}": ${crew.length ? `asking ${crew.join(', ')}` : ''}${recruiting ? `${crew.length ? ', and ' : ''}calling for members on ${bot.map.name}` : ''}`);
    if (recruiting) setTimeout(() => { if (bot.state === 'online') bot.say(pick(RECRUIT)); }, rand(1500, 4000));
    if (goRecruit) this.log('off to call for people to found it with');
    bot.memory?.noteDid?.(`set out to found a guild, ${name}`);
    crew.forEach((n, i) => setTimeout(() => this.whisperTo(n, pick(ASK_FOUND).replace('{name}', n)), 2000 + i * rand(3000, 7000)));
    // (their answers, a minute and a half to come; then off, with whoever said yes; one off to call in Henesys sees to
    // that there)
    if (goRecruit) { setTimeout(() => this.go(), rand(3000, 8000)); return; }
    setTimeout(() => {
      const task = this.task;
      if (!task || task.kind !== 'found') return;
      const yes = task.crew.filter((n) => this.asked.get(n.toLowerCase()) === 'yes');
      if (!yes.length) { this.giveUp('nobody could come'); return; }
      this.task = { ...task, crew: yes, asking: false };
      this.log(`off to found ${task.name} with ${yes.join(', ')}`);
      this.go();
    }, 2000 + crew.length * 7000 + 90000);
  }

  /** The founding errand put in hand, when its mind is free for it (else at the next look). */
  go() {
    const bot = this.bot, t = this.task, b = bot.brain;
    if (!t || t.asking || !b || !freeFor(bot) || (this.gen && b.gen === this.gen)) return;
    this.gen = t.kind === 'found' ? this.found(b) : this.cofound(b);
    b.switchTo(this.gen);
  }
  giveUp(why, soon = /could not get|short of|did not go through|would not take/.test(why)) {
    const t = this.task;
    if (!t) return;
    // (a founding stopped on the way, not by its people: tried again in a while, not hours; the crew told it is off)
    if (t.kind === 'found') {
      if (soon) this.bot.def.guildRetryAt = Date.now() + 20 * 60000;
      for (const n of (t.crew || []).filter((c) => this.asked.get(c.toLowerCase()) === 'yes')) setTimeout(() => this.whisperTo(n, pick(['nvm, the guild is off for now :(', 'sorry guild is off, next time', 'nvm cant make the guild rn'])), rand(1500, 6000));
    }
    this.log(`gave up on ${t.kind === 'found' ? `founding ${t.name}` : `founding ${t.leader}'s guild`}: ${why}`);
    this.task = null; this.gen = null;
  }
  /** Out of any party (the hall asks only those in none to agree), a moment after. */
  *leaveParty(brain) {
    if (!this.bot.party) return;
    this.bot.ch?.partyLeave();
    yield* brain.wait(rand(1.5, 3));
  }
  *standNear(brain) {
    const npc = [...this.bot.npcs.values()].find((n) => n.id === HERACLE);
    if (!npc) return;
    const s = brain.spotNear?.(npc.x + rand(-160, 160), npc.y, 60);
    if (s) yield* brain.walk(s.x, s.y, 12, 40);
  }
  *loiter(brain, sec) { if (brain.idle) yield* brain.idle(sec); else yield* brain.wait(sec); }
  *waitFor(brain, test, sec) { for (let t = 0; t < sec && !test();) { yield* brain.wait(0.5); t += 0.5; } return test(); }

  /** Going along to found a friend's guild: to the hall, out of any party, there until it is made (or it gives up). */
  *cofound(brain) {
    const bot = this.bot, t = this.task;
    try {
      bot.setActivity(`off to the Guild Headquarters to found a guild with ${t.leader}`);
      yield* this.leaveParty(brain);
      if (brain.map.id !== GUILD_HQ && !(yield* brain.travel(GUILD_HQ))) { this.giveUp('could not get to the Guild Headquarters'); return; }
      yield* this.standNear(brain);
      bot.setActivity(`waiting for ${t.leader} at the Guild Headquarters`);
      while (this.task === t && !this.guild && Date.now() < t.until && brain.map.id === GUILD_HQ) {
        if (!this.signedFor) yield* this.leaveParty(brain);
        yield* this.loiter(brain, rand(4, 9));
      }
      if (this.guild) {
        this.log(`co-founded ${this.guild.name} with ${t.leader}`);
        bot.memory?.noteDid?.(`co-founded the guild ${this.guild.name} with ${t.leader}`);
        yield* this.loiter(brain, rand(40, 120));
        if (bot.party) bot.ch?.partyLeave();
      }
    } finally { if (this.task === t && (this.guild || Date.now() > t.until)) this.task = null; this.gen = null; this.signedFor = null; }
  }

  /**
   * Founding its own: to the hall, out of any party, its friends waited for (all of them, or whoever came in twenty-five
   * minutes), then Heracle: create, yes to the fee, the name typed; the friends sign; a name already taken gets
   * another. Then a word in guild chat, a while together, and the party left.
   */
  *found(brain) {
    const bot = this.bot, t = this.task;
    const here = () => t.crew.filter((n) => [...bot.others.values()].some((o) => o.name.toLowerCase() === n.toLowerCase()));
    try {
      if (t.goRecruit) {
        const town = CALL_TOWNS.find((m) => canWalk(brain.map.id, m, brain.keepAway?.() || [], bot.def.fmFrom)) ?? CALL_TOWNS[0];
        bot.setActivity(`off to ${mapName(town)} to find people for a guild`);
        if (brain.map.id !== town && !(yield* brain.travel(town))) { this.giveUp(`could not get to ${mapName(town)}`); return; }
        const s = brain.crowdSpot?.() || brain.townSpot?.();
        if (s) yield* brain.walk(s.x, s.y, 12, 40);
        yield* brain.wait(rand(2, 5));
        t.recruiting = true; t.asking = true; this.task = t;
        bot.setActivity('calling for guild members');
        bot.say(pick(RECRUIT));
        this.log(`called for guild members on ${brain.map.name}`);
        yield* this.loiter(brain, rand(60, 90));
        if (t.crew.filter((n) => this.asked.get(n.toLowerCase()) === 'yes').length < 2) { bot.say(pick(RECRUIT)); yield* this.loiter(brain, rand(30, 60)); }
        t.crew = t.crew.filter((n) => this.asked.get(n.toLowerCase()) === 'yes');
        t.asking = false; t.goRecruit = false; this.task = t;
        if (!t.crew.length) { this.giveUp('nobody wanted in'); return; }
        this.log(`off to found ${t.name} with ${t.crew.join(', ')}`);
      }
      bot.setActivity('off to the Guild Headquarters in Orbis to found a guild');
      yield* this.leaveParty(brain);
      if (brain.map.id !== GUILD_HQ && !(yield* brain.travel(GUILD_HQ))) { this.giveUp('could not get to the Guild Headquarters'); return; }
      yield* this.standNear(brain);
      bot.setActivity(`waiting for ${t.crew.join(', ')} at the Guild Headquarters`);
      // (the crew's ships take a while: a long wait for them, all of them or whoever came)
      for (const end = Date.now() + 25 * 60000; Date.now() < end && here().length < t.crew.length && this.task === t;) yield* this.loiter(brain, rand(4, 8));
      if (this.task !== t) return;
      if (!here().length) { this.giveUp('nobody came'); return; }
      if ((bot.meso || 0) < FEE) { this.giveUp('short of the fee'); return; }
      yield* this.leaveParty(brain);
      const tried = [];
      for (let tries = 0; tries < 3 && !this.guild; tries++) {
        this.events = [];
        bot.setActivity(`founding ${t.name} at Heracle's`);
        yield* brain.talkThrough(HERACLE, 0);
        if (!(yield* this.waitFor(brain, () => this.events.some((e) => e.kind === 'askName'), 6))) { this.giveUp('Heracle would not take it on'); return; }
        yield* brain.wait(rand(2.5, 6));   // (typing the name)
        tried.push(t.name.toLowerCase());
        bot.ch?.guildOp(2, t.name);
        this.log(`asked Heracle to found ${t.name} with ${here().join(', ')}`);
        yield* this.waitFor(brain, () => !!this.guild || this.events.some((e) => e.kind === 'message'), 60);
        if (this.guild) break;
        const code = this.events.find((e) => e.kind === 'message')?.code;
        if (code === 0x1C) { t.name = guildName(tried); this.log(`the name was taken: ${t.name} instead`); yield* brain.wait(rand(2, 4)); continue; }
        this.giveUp(code === 0x24 ? 'someone in the hall did not agree' : `the game said ${code ?? 'nothing'}`);
        return;
      }
      if (!this.guild) { this.giveUp('it did not go through'); return; }
      this.log(`founded the guild ${this.guild.name} with ${here().join(', ')}`);
      bot.memory?.noteDid?.(`founded the guild ${this.guild.name}`);
      yield* brain.wait(rand(2, 4));
      this.say(pick(['we did it!!', 'yay guild made :D', `welcome to ${this.guild.name}!`, 'gg guild made', 'yayy']));
      yield* this.loiter(brain, rand(40, 120));
      if (bot.party) bot.ch?.partyLeave();
    } finally { if (this.task === t && (this.guild || Date.now() > t.until)) this.task = null; this.gen = null; }
  }
}
