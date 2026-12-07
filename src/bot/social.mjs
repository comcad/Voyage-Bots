/**
 * Bots among themselves, as players hang out. Two standing about with time on their hands stop and have a chat, face
 * to face, typed out turn by turn; some chats end in a plan they then carry out: partying up to train together
 * somewhere that suits them both, one going along with the other, or a trade of something one has spare and the other
 * needs, through the trade window.
 *
 * With the language model on, each bot's lines come from the model playing it, as its answers to players do, and so
 * does what it agrees to (the same answer: { line, do, place, give, get }); that is what then happens. Off (or out of
 * its share of requests), the built-in lines below talk and the plan is picked here.
 */
import { typingDelay } from './chat.mjs';
import { styled } from './voice.mjs';
import { jobName } from './looks.mjs';
import { trainingSpots } from '../world/training.mjs';
import { mapName, getMap } from '../world/maps.mjs';
import { findPlace } from '../world/places.mjs';
import { sellable, wanted, priceWords, good, isFm } from './market.mjs';
import { pqFor } from '../pq/index.mjs';
import { HANGOUTS, MATCH_CARDS } from './minigame.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const chance = (p) => Math.random() < p;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fill = (text, v) => text.replace(/\{(\w+)\}/g, (_, k) => (v[k] !== undefined ? String(v[k]) : ''));

const NEAR_X = 400, NEAR_Y = 120;           // close enough to strike up a chat
const FRIEND_X = 2500;                      // how far across a map a bot walks over to a friend it sees there
const FRIEND_REST = [8, 15];                // minutes before two friends chat again
const BOT_REST = [10, 25];                  // minutes before a bot starts or joins another bot chat
const MAP_REST = [2, 5];                    // minutes between two bot chats starting on one map
const PAIR_REST = 40;                       // minutes before the same two chat again
const PARTY_LEVEL = 10;                     // the game's lowest level for a party

/** Small talk: turns of a (who started it) and b, each a few ways of saying it. */
const SMALL_TALK = [
  [['a', ['hi {b}', 'hey', 'yo {b}', 'heya', 'sup']], ['b', ['hey {a}', 'hi', 'yo', 'hii', 'sup :)']], ['a', ['what lvl r u', 'lvl?', 'how is leveling going']], ['b', ['{blv}, u?', '{blv} lol', 'just hit {blv}']], ['a', ['{alv}', 'nice, im {alv}', '{alv} here']], ['b', ['gl!', 'nice', 'cool']]],
  [['a', ['u gonna job advance soon?', 'nice gear', 'how do u like being a {bjob}?']], ['b', ['ya soon', 'ty lol', 'its fun', 'its ok lol']], ['a', ['nice', 'sick', 'cool']], ['b', [':)', 'gl', 'lol']]],
  [['a', ['where do u train', 'any good training spots?', 'where u been leveling']], ['b', ['{place} is nice', 'i like {place}', 'try {place}']], ['a', ['ty ill check it out', 'k thx', 'oh nice']], ['b', ['np', 'gl', ':)']]],
  [['a', ['so laggy today lol', 'this bgm never gets old', '{map} is busy today', 'anyone else bored lol']], ['b', ['ikr', 'lol ya', 'true', 'same']], ['a', ['lol', ':P', 'xD']]],
  [['a', ['hey {b}', 'hi', 'yo']], ['b', ['hey', 'hi :)', 'sup']], ['a', ['wyd', 'what u up to', 'u busy?']], ['b', ['just chilling', 'bout to train', 'nothing much', 'waiting for a party']], ['a', ['same lol', 'nice', 'k cya around']], ['b', ['cya', 'later', ':)']]],
  // (what has been going on with them, in the game and out of it)
  [['a', ['finally hit {alv} lol', 'just leveled', 'almost died to a mushroom earlier lol']], ['b', ['gz!', 'grats', 'lol rip', 'nice gz']], ['a', ['ty', 'ty :)', 'took forever']], ['b', ['worth it', 'whats next for u?', 'gl on the next one']]],
  [['a', ['got exams tomorrow and im on maple lol', 'should be studying rn', 'my mom keeps telling me to get off']], ['b', ['lol same', 'study after', 'gl lol', 'relatable']], ['a', ['5 more mins', 'ya ya', 'lol']], ['b', ['famous last words', ':P', 'lol']]],
  [['a', ['anyone else hungry', 'eating ramen rn', 'pizza night']], ['b', ['now im hungry', 'ramen is the best', 'nice what kind']], ['a', ['lol', 'pepperoni', 'the spicy one']], ['b', ['good choice', 'yum', 'ok im getting food brb']]],
  [['a', ['what music u listen to while grinding', 'got any songs for training']], ['b', ['mostly the maple bgm lol', 'rock', 'kpop', 'random youtube stuff']], ['a', ['nice', 'same honestly', 'the bgm hits different']], ['b', ['ikr', 'lol', ':)']]],
  [['a', ['failed 3 scrolls in a row ugh', 'just failed a 60% lol']], ['b', ['rip', 'ouch', 'happens to the best of us']], ['a', ['im never scrolling again', 'so many mesos gone']], ['b', ['u say that now lol', 'u will tho', 'next one will pass']]],
  [['a', ['work was so long today', 'so tired lol']], ['b', ['same', 'go sleep lol', 'what do u do?']], ['a', ['retail lol', 'just one more level', 'night shift']], ['b', ['oof', 'respect', 'lol fair']]],
  [['a', ['u going to the pq later?', 'anyone doing kpq tonight']], ['b', ['maybe', 'if i finish this quest', 'ya probably']], ['a', ['k lmk', 'cool', 'ill be around']], ['b', ['will do', 'kk', ':)']]],
  [['a', ['my cat keeps walking on my keyboard', 'my dog wants a walk lol']], ['b', ['lol', 'cute', 'pics or it didnt happen']], ['a', ['lol', 'every single time', 'she just sat on my desk']], ['b', ['give it pets', 'lol cats', ':)']]],
];
/** A knot of three or four with the model off: what whoever's turn it is says, turn by turn (the last for the rest). */
const GROUP_TALK = [
  ['hi guys', 'hey all', 'sup everyone', 'yo', 'heya', 'hi hi'],
  ['hey', 'hi', 'yo', 'sup', 'heya :)', 'hii'],
  ['hey', 'hi :)', 'whats up', 'sup', 'o/'],
  ['what lvl is everyone', 'anyone training later?', 'so bored lol', '{map} is busy today', 'anyone doing pq today?', 'what r u guys up to', 'anyone else should be sleeping rn lol', 'just failed a scroll ugh', 'what did u guys eat today', 'finally got my job adv', 'anyone watching anything good lately'],
  ['{lv} here', 'im {lv}', 'maybe later', 'lol same', 'nothing much', 'rip lol', 'ramen again lol', 'gz!', 'not really, u?', 'way too tired for this'],
  ['nice', 'lol', 'same', 'cool', 'ya', ':)', 'ikr'],
  ['k cya', 'gl all', 'later', 'lol', ':P', 'cya around'],
];
const ASK_PARTY = ['wanna party up and train?', 'u wanna train together?', 'wanna duo for a bit?', 'lf someone to train with, u down?'];
const YES_PARTY = ['sure', 'ok lets go', 'ya sure', 'sure why not', 'k'];
const NO_PARTY = ['nah im good', 'maybe later', 'sorry going afk soon', 'im ok solo ty'];
const WHERE = ['{place}?', 'k {place} ok?', 'how about {place}?'];
const OK_WHERE = ['k', 'sounds good', 'omw', 'k lets go'];
const ASK_ITEM = ['u got any {item} to sell?', 'u have spare {item}?', 'u have {item}? need some'];
const OFFER = ['ya i got {n}, {total} for all?', 'i can do {n} for {total}', 'got {n}, {each} ea'];
const YES_DEAL = ['deal', 'k sure', 'ok sounds good', 'k ty'];
const NO_DEAL = ['too much lol', 'nvm then', 'hmm nah ty'];
const BYE_PARTY = ['gtg ty for the party', 'ty for the exp', 'i gotta go, gg', 'thx for training :)'];
const ASK_GAME = ['wanna play {game}?', '{game}?', 'u wanna play {game}?', 'play {game} w me?', 'bored, {game}?'];
const YES_GAME = ['sure', 'ok :)', 'ya sure', 'k', 'sure why not', 'yes lets go'];
const NO_GAME = ['nah im good', 'maybe later', 'not rn', 'im ok ty'];
const OK_GAME = ['k opening a room', 'ok sec', 'k making a room', 'kk'];
/** A bot's game set, as the chat sees it: 'omok', 'match cards' or null. */
const setOf = (bot) => (bot.count?.(MATCH_CARDS) > 0 ? 'match cards' : [...Array(12).keys()].some((i) => bot.count?.(4080000 + i) > 0) ? 'omok' : null);
/** Hangers-out chat more: a few minutes between chats, not ten or more; and so does anyone where they hang out. */
const restFor = (bot) => (bot.def.role === 'hangout' ? rand(2, 5) : HANGOUTS.includes(bot.map?.id) ? rand(4, 9) : rand(...BOT_REST)) * 60000;
/** How long before the same two chat again: friends sooner. */
const pairWait = (a, name) => (a.friends?.is(name) ? rand(...FRIEND_REST) : PAIR_REST) * 60000;
/**
 * A bot of another thread, as the chat's own side sees it: where it stands is what this thread's bot sees of it, and
 * it is there while that one sees it.
 */
const stubOf = (a, p) => ({
  id: p.id, name: p.name, charId: p.charId, remote: true, stats: { level: p.level, job: p.job }, def: { role: p.role, level: p.level, job: p.job },
  get state() { return a.others.has(p.charId) ? 'online' : 'gone'; },
  get map() { return a.map; }, get channel() { return a.channel; },
  get body() { return a.others.get(p.charId) || null; },
});
const OOPS = ['oh wait i dont have that lol', 'hmm actually nvm', 'nvm i dont have it'];

export class SocialBoard {
  constructor(service) {
    this.service = service;
    this.busy = new Set();
    this.botRest = new Map(); this.mapRest = new Map(); this.pairRest = new Map();
    this.remote = new Map();       // bot id -> the chat one of this thread's bots is in with a bot of another thread
    this.remoteLook = new Map();   // bot id -> when it may next look for a partner in another thread
  }

  get on() { return this.service.settings.social !== false; }
  /** Whether a bot is in a chat with another bot (its partner's lines are not for answering then). */
  inChat(id) { return this.busy.has(id); }

  /**
   * Whether a bot is free to chat: in the game, standing about (its role's idle, not on its way, not in a dialog or a
   * shop, not off for its next job), in a town or the Free Market, not talking with anyone already, not between rests.
   */
  free(bot, held = false) {
    const b = bot?.brain;
    if (!bot || bot.state !== 'online' || !bot.body || !b || (!held && this.busy.has(bot.id)) || bot.body.dead) return false;
    if (!(Date.now() < (b.idleUntil || 0)) || b.keepPlan || b.conversing || b.meeting || b.shopOpen || b.pshopRoom || b.following || b.onJob || bot.trade?.room) return false;
    if (bot.table) return false;
    if (!bot.map || !(bot.map.town || isFm(bot.map.id) || HANGOUTS.includes(bot.map.id)) || pqFor(bot.map.id) || bot.def.role === 'leader' || bot.def.joinRun) return false;
    return Date.now() > (this.botRest.get(bot.id) || 0);
  }

  /** At a quiet moment of its own: another free bot close by, and a chat started with it. True when one started. */
  maybeChat(bot) {
    if (!this.on || !this.free(bot)) return false;
    const now = Date.now(), mapKey = `${bot.channel}:${bot.map.id}`;
    if (now < (this.mapRest.get(mapKey) || 0) || !chance(bot.def.role === 'hangout' ? 0.5 : 0.3)) return false;
    // (whoever stands near; and a friend anywhere it sees one on the map, whom it walks over to - not from a seat)
    const pal = (o) => !!bot.friends?.is(o.name), dx = (o) => Math.abs(o.body.x - bot.body.x);
    const near = [...this.service.bots.values()].filter((o) => o !== bot && o.map?.id === bot.map.id && o.channel === bot.channel && this.free(o)
      && now > (this.pairRest.get(pairKey(bot, o)) || 0)
      && ((dx(o) < NEAR_X && Math.abs(o.body.y - bot.body.y) < NEAR_Y) || (pal(o) && !bot.body.seat && dx(o) < FRIEND_X)));
    // (where people gather it is a knot of three or four now and then, not only two)
    const size = this.groupSize(bot);
    if (near.length) {
      const pals = near.filter(pal), b = pals.length && chance(0.75) ? pick(pals) : pick(near);
      if (size > 2) {
        const more = [...this.service.bots.values()].filter((o) => o !== bot && o !== b && o.map?.id === bot.map.id && o.channel === bot.channel && this.free(o)
          && Math.abs(o.body.x - b.body.x) < NEAR_X * 0.75 && Math.abs(o.body.y - b.body.y) < NEAR_Y).slice(0, size - 2);
        this.startGroup(bot, [b, ...more], size).catch((e) => this.service.log?.(`bot chat: ${e.message}`, 'warn'));
      } else this.start(bot, b);
      return true;
    }
    // (nobody of its own thread near and free: one of another thread's, found by the main thread, which sees them all;
    // looked for now and then, and the chat starts when the answer comes)
    if (this.service.hub?.chatPartners && now > (this.remoteLook.get(bot.id) || 0)) {
      this.remoteLook.set(bot.id, now + rand(15, 30) * 1000);
      (size > 2 ? this.startGroup(bot, [], size) : this.startRemote(bot)).catch((e) => this.service.log?.(`bot chat: ${e.message}`, 'warn'));
    }
    return false;
  }

  /** How long before the next chat may start on a map: half a minute or so where many stand about, minutes elsewhere. */
  restMap(a, now) {
    let here = 0;
    for (const o of this.service.bots.values()) if (o.state === 'online' && o.map?.id === a.map.id && o.channel === a.channel) here++;
    here = Math.max(here, this.service.crowdOn?.(a.map.id, a.channel) || 0);
    this.mapRest.set(`${a.channel}:${a.map.id}`, now + (here >= 8 ? rand(8, 25) * 1000 : rand(...MAP_REST) * 60000));
  }

  /** How many a chat it starts is for: two mostly; three or four where people gather (Henesys, its market, the Free Market). */
  groupSize(bot) {
    const busyPlace = HANGOUTS.includes(bot.map?.id) || isFm(bot.map?.id);
    if (!chance(busyPlace ? 0.45 : 0.2)) return 2;
    return chance(0.35) ? 4 : 3;
  }

  /**
   * A chat of three or four standing together, as a knot of players in town talks: one walks up and starts, then the
   * others come in turn about, the quieter ones sooner, a few lines in all. Talk only (nothing is agreed in a crowd).
   * Those of this thread speak here; another thread's are asked of it line by line, as in a chat of two. With too few
   * about for a knot it is a chat of two all the same.
   */
  async startGroup(a, locals, size) {
    const hub = this.service.hub, llm = this.service.llm;
    const members = [{ bot: a }, ...locals.map((bot) => ({ bot }))];
    for (const m of members) this.busy.add(m.bot.id);
    const convo = { done: false, cut: false };
    let began = false;
    try {
      // (others standing near that belong to other threads, asked in)
      if (members.length < size && hub?.chatPartners) {
        const now = Date.now();
        const near = (await hub.chatPartners(a)).filter((o) => !o.far && a.others?.has(o.charId) && now > (this.pairRest.get(pairKey(a, o)) || 0));
        for (const o of near) {
          if (members.length >= size) break;
          if ((await hub.remote(o.id, 'open', { id: a.id, name: a.name, charId: a.charId }))?.ok) members.push({ remote: o, bot: stubOf(a, o) });
        }
      }
      if (members.length < 2 || !this.free(a, true)) return;
      began = true;
      const now = Date.now(), names = members.map((m) => m.bot.name), first = members[1].bot;
      this.restMap(a, now);
      for (const m of members.slice(1)) this.pairRest.set(pairKey(a, m.bot), now + pairWait(a, m.bot.name));
      a.brain.holdFor?.(first, convo, true);
      for (const m of members.slice(1)) if (!m.remote) m.bot.brain.holdFor?.(a, convo, false);
      a.log(`chatting with ${names.slice(1).join(' and ')}`);
      if (!(await this.arrive(a, first, convo))) return;
      const peer = (x) => ({ level: x.stats.level || x.def.level || 1, job: jobName(x.stats.job ?? x.def.job ?? 0) });
      const on = (m) => !convo.cut && m.bot.state === 'online' && (m.bot === a || this.together(a, m.bot));
      const model = this.modelOn(), said = new Map(members.map((m) => [m, 0]));
      const v = { alv: a.stats.level || 1, map: (a.map?.name || 'here').toLowerCase() };
      let last = null, heard = '';
      for (let turn = 0, most = Math.round(rand(members.length + 2, members.length * 2 + 2)); turn < most && !convo.cut; turn++) {
        // (who speaks: the one who walked up first; then one of the others still there, whoever has said least)
        const there = members.filter(on);
        if (there.length < 2 || !there.includes(members[0])) break;
        const m = turn === 0 ? members[0] : there.filter((x) => x !== last).sort((x, y) => said.get(x) - said.get(y) + rand(-0.6, 0.6))[0];
        const to = last || members[1], group = names.filter((n) => n !== m.bot.name);
        const scripted = model ? null : fill(pick(GROUP_TALK[Math.min(turn, GROUP_TALK.length - 1)]), { ...v, lv: m.bot.stats.level || 1 });
        let out = null;
        if (m.remote) out = await hub.remote(m.remote.id, 'turn', scripted ? { say: scripted } : { from: to.bot.name, heard, peer: peer(to.bot), group, talkOnly: true }, 30000);
        else if (scripted) { await sleep(typingDelay(scripted) * rand(0.6, 0.9)); if (on(m)) { m.bot.say(styled(m.bot, scripted)); out = { line: scripted }; } }
        else {
          const asked = Date.now();
          out = await llm.reply(m.bot, { name: to.bot.name, text: heard, near: true, opener: turn === 0, share: 0.5, talkOnly: true, group, peer: peer(to.bot) });
          if (out?.line) { await sleep(Math.max(400, typingDelay(out.line) * rand(0.5, 0.8) - (Date.now() - asked))); if (on(m)) m.bot.say(styled(m.bot, out.line)); else out = null; }
        }
        if (!out?.line) { if (turn === 0) break; said.set(m, said.get(m) + 1); continue; }
        said.set(m, said.get(m) + 1); last = m; heard = out.line;
        // (not ended by the first to say so: a knot of people goes on a little)
        if (out.end && turn >= members.length) break;
      }
      await sleep(rand(1200, 2500));
    } finally {
      convo.done = true;
      for (const m of members) {
        if (m.remote) { hub.remote(m.remote.id, 'close', {}); continue; }
        this.busy.delete(m.bot.id);
        if (!began) continue;
        this.botRest.set(m.bot.id, Date.now() + restFor(m.bot));
        for (const o of members) if (o !== m) m.bot.memory?.met(o.bot.name, 'chatted');
      }
    }
  }

  /** The one who walks over, there (or as near as it gets in half a minute): the chat waits for that. */
  async arrive(a, b, convo) {
    for (let t = 0; t < 30000 && !convo.cut && a.state === 'online' && b.state === 'online' && a.body && b.body; t += 300) {
      if (Math.abs(a.body.x - b.body.x) < NEAR_X * 0.6 && Math.abs(a.body.y - b.body.y) < NEAR_Y) return true;
      await sleep(300);
    }
    return !convo.cut && this.together(a, b);
  }

  /**
   * Training together with a bot of another thread: this one leads (a party when both can be in one, the invite
   * expected over there), the other is told to keep with it; once the time is up each leaves the party.
   */
  trainAcross(lead, p, place) {
    const hub = this.service.hub, keepOut = this.service.settings.keepOut || [];
    const named = place ? findPlace(place, lead.map.id, keepOut, { training: true }) : null;
    const spot = named || trainingSpots(Math.min(lead.stats.level || 1, p.level || 1), lead.map.id, keepOut, lead.def.fmFrom)[0]?.id;
    if (!spot || lead.party) return;
    const sec = rand(600, 1500), party = (lead.stats.level || 1) >= PARTY_LEVEL && (p.level || 1) >= PARTY_LEVEL;
    lead.log(`training with ${p.name} at ${mapName(spot)}`);
    lead.memory?.met(p.name, 'trained together');
    hub.remote(p.id, 'train', { lead: lead.name, sec, party });
    if (!party) { lead.brain.orderTrain?.(spot, sec); return; }
    lead.ch?.partyCreate();
    setTimeout(() => {
      if (lead.state !== 'online') return;
      if (lead.party) lead.ch?.partyInvite(p.name);
      setTimeout(() => {
        if (lead.state !== 'online') return;
        lead.brain.orderTrain?.(spot, sec);
        const id = lead.party?.id;
        if (id) setTimeout(() => { if (lead.state === 'online' && lead.party?.id === id) { lead.say(pick(BYE_PARTY)); lead.ch?.partyLeave(); } }, (sec + 30) * 1000);
      }, rand(4000, 7000));
    }, rand(1500, 3000));
  }

  /**
   * A chat with a bot of another thread: talk, and training together when they agree to it (anything else two agree
   * to takes both in one thread to carry out). This
   * side leads it: its own bot's lines here, the other's asked of its thread turn by turn, each said by its own bot
   * after the time it takes to type; the model's lines when it is on and has room, else the built-in small talk.
   */
  async startRemote(a) {
    const hub = this.service.hub, llm = this.service.llm;
    this.busy.add(a.id);
    let p = null, convo = null;
    try {
      const now = Date.now();
      const near = (await hub.chatPartners(a)).filter((o) => now > (this.pairRest.get(pairKey(a, o)) || 0) && a.others?.has(o.charId) && !(o.far && a.body.seat));
      if (!near.length || !this.free(a, true)) return;
      // (a friend it sees there first, most times; else one of the nearest)
      const pals = near.filter((o) => o.friend), close = near.filter((o) => !o.far);
      const pickd = pals.length && (chance(0.75) || !close.length) ? pick(pals) : pick(close.slice(0, 3));
      if (!pickd) return;
      if (!(await hub.remote(pickd.id, 'open', { id: a.id, name: a.name, charId: a.charId }))?.ok) return;
      p = pickd;
      if (!this.free(a, true)) return;
      const b = stubOf(a, p);
      convo = { done: false, cut: false };
      this.restMap(a, Date.now());
      this.pairRest.set(pairKey(a, p), Date.now() + pairWait(a, p.name));
      a.brain.holdFor?.(b, convo, true);
      a.log(`chatting with ${p.name}`);
      if (!(await this.arrive(a, b, convo))) return;
      const peer = (x) => ({ level: x.stats.level || x.def.level || 1, job: jobName(x.stats.job ?? x.def.job ?? 0) });
      const on = () => !convo.cut && this.together(a, b);
      let talked = false, agreed = null, place = '';
      if (this.modelOn()) {
        let heard = '';
        for (let turn = 0, most = Math.round(rand(4, 7)); turn < most && on(); turn++) {
          let out;
          if (turn % 2 === 0) {
            const asked = Date.now();
            out = await llm.reply(a, { name: p.name, text: heard, near: true, opener: turn === 0, share: 0.5, limited: true, peer: peer(b) });
            if (!out?.line) break;
            await sleep(Math.max(400, typingDelay(out.line) * rand(0.5, 0.8) - (Date.now() - asked)));
            if (!on()) break;
            a.say(styled(a, out.line));
          } else {
            out = await hub.remote(p.id, 'turn', { from: a.name, heard, peer: peer(a) }, 30000);
            if (!out?.line) break;
          }
          talked = true;
          if (out.place) place = out.place;
          // (a yes to training together: the other has a last word - where to meet, say - and off they go)
          if (agreed) break;
          if (turn > 0 && ['train', 'party'].includes(out.do)) agreed = true;
          else if (out.end) break;
          heard = out.line;
        }
      }
      if (agreed && on() && !settling(a)) { await sleep(rand(1200, 2500)); this.trainAcross(a, p, place); }
      if (!talked && on()) {
        const la = a.stats.level || 1, spot = trainingSpots(Math.min(la, p.level || la), a.map.id, this.service.settings.keepOut || [], a.def.fmFrom)[0];
        const v = { a: a.name, b: p.name, alv: la, blv: p.level || 1, bjob: jobName(p.job || 0).toLowerCase(), map: (a.map?.name || 'here').toLowerCase(), place: spot ? mapName(spot.id).toLowerCase() : 'the hunting grounds' };
        await sleep(rand(800, 2000));
        for (const [who, lines] of pick(SMALL_TALK)) {
          const text = fill(pick(lines), v);
          if (!on()) break;
          if (who === 'a') { await sleep(typingDelay(text) * rand(0.6, 0.9)); if (!on()) break; a.say(styled(a, text)); }
          else if (!(await hub.remote(p.id, 'turn', { say: text }, 20000))?.line) break;
        }
      }
      await sleep(rand(1200, 2500));
    } finally {
      if (convo) convo.done = true;
      if (p) hub.remote(p.id, 'close', {});
      this.busy.delete(a.id);
      if (convo) { this.botRest.set(a.id, Date.now() + restFor(a)); a.memory?.met(p.name, 'chatted'); }
    }
  }

  /**
   * The other side of such a chat, for one of this thread's bots: `open` (it stops and turns to them, when it is free),
   * `turn` (its next line - the one given, or the model's answer to what it heard - said after the time it takes to
   * type, and handed back) and `close`. One the other side has gone quiet on for a minute closes itself.
   */
  async remoteCall(botId, fn, x = {}) {
    const b = this.service.bots.get(botId);
    if (fn === 'open') {
      if (!b || !this.on || !this.free(b)) return { ok: false };
      const convo = { done: false, cut: false, at: Date.now(), with: x.name };
      this.busy.add(b.id); this.remote.set(b.id, convo);
      b.brain.holdFor?.({ id: x.id, name: x.name, charId: x.charId }, convo, false);
      b.log(`chatting with ${x.name}`);
      convo.timer = setInterval(() => { if (Date.now() - convo.at > 60000 || b.state !== 'online') this.remoteClose(botId); }, 15000);
      return { ok: true };
    }
    if (fn === 'close') { this.remoteClose(botId); return { ok: true }; }
    if (fn === 'train') {
      // agreed in the chat: it keeps with the other, who leads (the invite to their party taken when it comes), and
      // leaves the party when the time is up
      if (!b || b.state !== 'online' || settling(b)) return null;
      b.log(`training with ${x.lead}, as agreed`);
      b.memory?.met(x.lead, 'trained together');
      if (x.party) b.brain.expectInviteFrom = { name: x.lead, until: Date.now() + 60000 };
      setTimeout(() => { if (b.state === 'online') b.brain.orderTrainWith?.(x.lead, x.sec); }, rand(6000, 10000));
      setTimeout(() => { if (b.state === 'online' && b.party?.members?.some((m) => m.name === x.lead)) b.ch?.partyLeave(); }, (x.sec + 40) * 1000);
      return { ok: true };
    }
    const convo = this.remote.get(botId);
    if (fn !== 'turn' || !b || !convo || convo.done || convo.cut || b.state !== 'online') return null;
    convo.at = Date.now(); convo.said = null;
    let line = x.say || '', end = false;
    if (line) await sleep(typingDelay(line) * rand(0.6, 0.9));
    else {
      const asked = Date.now();
      const out = await this.service.llm.reply(b, { name: x.from, text: x.heard || '', near: true, share: 0.5, limited: !x.talkOnly, talkOnly: !!x.talkOnly, group: x.group, peer: x.peer });
      if (!out?.line) return null;
      line = out.line; end = !!out.end;
      convo.said = { do: out.do, place: out.place };
      await sleep(Math.max(400, typingDelay(line) * rand(0.5, 0.8) - (Date.now() - asked)));
    }
    if (convo.done || convo.cut || b.state !== 'online') return null;
    convo.at = Date.now();
    b.say(styled(b, line));
    return { line, end, do: convo.said?.do || 'nothing', place: convo.said?.place || '' };
  }
  remoteClose(botId) {
    const convo = this.remote.get(botId), b = this.service.bots.get(botId);
    if (!convo) return;
    clearInterval(convo.timer);
    convo.done = true;
    this.remote.delete(botId); this.busy.delete(botId);
    if (b) { this.botRest.set(botId, Date.now() + restFor(b)); b.memory?.met(convo.with, 'chatted'); }
  }

  /** Both still there to talk: online, on one map and channel, near enough. */
  together(a, b) {
    return a.state === 'online' && b.state === 'online' && a.body && b.body && a.map?.id === b.map?.id && a.channel === b.channel
      && Math.abs(a.body.x - b.body.x) < NEAR_X * 1.6 && Math.abs(a.body.y - b.body.y) < NEAR_Y * 2;
  }

  /** A chat between two bots: both stop and face each other, the lines typed out turn by turn, then what they agreed. */
  start(a, b) {
    const now = Date.now();
    this.busy.add(a.id); this.busy.add(b.id);
    // (a crowded map gets more chats going at once: a new one every half a minute or so where many stand about)
    this.restMap(a, now);
    this.pairRest.set(pairKey(a, b), now + pairWait(a, b.name));
    const convo = { done: false, cut: false };
    a.brain.holdFor?.(b, convo, true);
    b.brain.holdFor?.(a, convo, false);
    const finish = (agreed) => {
      convo.done = true;
      this.busy.delete(a.id); this.busy.delete(b.id);
      for (const x of [a, b]) this.botRest.set(x.id, Date.now() + restFor(x));
      a.memory?.met(b.name, 'chatted'); b.memory?.met(a.name, 'chatted');
      if (agreed && agreed.who.state === 'online' && agreed.to.state === 'online') {
        agreed.who.log(`agreed with ${agreed.to.name} in chat: ${agreed.do}${agreed.place ? ` (${agreed.place})` : ''}`);
        this.carryOut(agreed);
      }
    };
    (async () => {
      // (the one who started it walks over first)
      if (!(await this.arrive(a, b, convo))) { finish(null); return; }
      // the model's chat when it is on and has room for it; else the built-in lines
      const byModel = this.modelOn() ? await this.byModel(a, b, convo) : null;
      finish(byModel ? byModel.agreed : await this.byLines(a, b, convo));
    })().catch((e) => { this.service.log?.(`bot chat: ${e.message}`, 'warn'); finish(null); });
  }

  modelOn() { const llm = this.service.llm; return !!(llm?.cfg?.enabled && llm.hasRoom?.(0.5)); }

  /**
   * The model's chat: each bot in turn says what the model playing it says to the other, a few lines in all, until one
   * of them calls it a day or agrees to something; after a yes the other has a last word (where to meet, say), and
   * what was agreed is carried out. null when the model gave nothing for the first line (the built-in lines then talk).
   */
  async byModel(a, b, convo) {
    const llm = this.service.llm;
    const most = Math.round(rand(4, 7));
    let speaker = a, other = b, heard = '', agreed = null, place = '';
    a.log(`chatting with ${b.name}`);
    for (let turn = 0; turn < most; turn++) {
      if (convo.cut || !this.together(a, b)) break;
      const asked = Date.now();
      const out = await llm.reply(speaker, {
        name: other.name, text: heard, near: true, opener: turn === 0, share: 0.5,
        peer: { level: other.stats.level || other.def.level || 1, job: jobName(other.stats.job ?? other.def.job ?? 0) },
      });
      if (!out?.line) { if (turn === 0) return null; break; }
      // reading what they said, then typing (the time the model took counts toward it)
      await sleep(Math.max(400, typingDelay(out.line) * rand(0.5, 0.8) - (Date.now() - asked)));
      if (convo.cut || !this.together(a, b)) break;
      speaker.say(styled(speaker, out.line));
      if (out.place) place = out.place;
      if (agreed) break;
      if (turn > 0 && out.do && !['nothing', 'stay'].includes(out.do)) agreed = { who: speaker, to: other, do: out.do, place: out.place, give: out.give, get: out.get };
      else if (out.end) break;
      heard = out.line;
      [speaker, other] = [other, speaker];
    }
    if (agreed) agreed.place ||= place;
    await sleep(rand(1200, 2500));
    return { agreed };
  }

  /** The built-in chat: a plan picked here (training together, a trade, or small talk), typed out line by line. */
  async byLines(a, b, convo) {
    const p = this.plan(a, b);
    a.log(`chatting with ${b.name}${p.agreed ? ` (${p.agreed.do})` : ''}`);
    await sleep(rand(800, 2000));
    for (const [who, lines] of p.turns) {
      const bot = who === 'a' ? a : b, text = fill(pick(lines), p.v);
      await sleep(typingDelay(text) * rand(0.6, 0.9));
      if (convo.cut || !this.together(a, b)) return null;
      bot.say(styled(bot, text));
    }
    await sleep(rand(1500, 3000));
    return p.agreed || null;
  }

  /** What the two have to say to each other without the model: a plan when one fits, else small talk. */
  plan(a, b) {
    const la = a.stats.level || 1, lb = b.stats.level || 1;
    const v = { a: a.name, b: b.name, alv: la, blv: lb, bjob: jobName(b.stats.job || 0).toLowerCase(), map: (a.map?.name || 'here').toLowerCase() };
    const keepOut = this.service.settings.keepOut || [];
    const spots = trainingSpots(Math.min(la, lb), a.map.id, keepOut, a.def.fmFrom).slice(0, 3);
    const spot = spots.length ? pick(spots) : null;
    v.place = spot ? mapName(spot.id).toLowerCase() : 'the hunting grounds';
    // training together: near in level, neither in a party, both of a role that trains
    const trainers = ['townsperson', 'grinder'];
    // (friends ask each other along more readily, and say yes more often)
    const pals = !!a.friends?.is(b.name);
    if (spot && Math.abs(la - lb) <= 8 && !a.party && !b.party && trainers.includes(a.def.role) && trainers.includes(b.def.role) && chance(pals ? 0.7 : 0.4)) {
      const yes = chance(pals ? 0.85 : 0.65);
      const turns = [['a', ASK_PARTY], ['b', yes ? YES_PARTY : NO_PARTY]];
      if (yes) turns.push(['a', WHERE], ['b', OK_WHERE]);
      return { v, turns, agreed: yes ? { who: b, to: a, do: 'train', spot: spot.id, place: v.place } : null };
    }
    // a trade: something a is after (its potions running low, what it wants) that b has to spare
    const wants = new Set(wanted(a).map((g) => g.id)), offer = sellable(b).find((x) => wants.has(x.id));
    if (offer && chance(0.6)) {
      const n = Math.max(1, Math.min(offer.qty, Math.round(rand(10, 60)))), each = Math.max(1, Math.round(offer.value * rand(0.9, 1.15)));
      Object.assign(v, { item: (good(offer.id)?.ad || 'that').toLowerCase(), n, each: priceWords(each), total: priceWords(n * each) });
      const ok = (a.meso || 0) >= n * each && chance(0.75);
      const deal = { items: [{ id: offer.id, qty: n }], meso: n * each };
      return { v, turns: [['a', ASK_ITEM], ['b', OFFER], ['a', ok ? YES_DEAL : NO_DEAL]], agreed: ok ? { who: b, to: a, do: 'trade', deal } : null };
    }
    // a game: one of them hanging out, one with a set (the one with it opens the room, the other sits down)
    const host = setOf(a) ? a : setOf(b) ? b : null;
    if (host && (a.def.role === 'hangout' || b.def.role === 'hangout') && a.brain?.joinWhenOpen && b.brain?.joinWhenOpen && chance(0.4)) {
      v.game = setOf(host);
      const yes = chance(0.7);
      const turns = [['a', ASK_GAME], ['b', yes ? YES_GAME : NO_GAME]];
      if (yes) turns.push([host === a ? 'a' : 'b', OK_GAME]);
      return { v, turns, agreed: yes ? { who: b, to: a, do: 'game', host } : null };
    }
    // what b is working toward (its memory's gear goal), when it has one
    const goal = b.memory?.goals?.find((g) => !g.got);
    if (goal && chance(0.25)) {
      v.goal = goal.name.toLowerCase();
      return { v, turns: [['a', ['what u saving up for?', 'u saving for anything?', 'nice, whats next for u?']], ['b', ['{goal} lol', 'tryna get {goal}', '{goal}, so expensive tho', 'want {goal} so bad']], ['a', ['gl', 'nice', 'u got this', 'ooh nice']]], agreed: null };
    }
    return { v, turns: pick(SMALL_TALK), agreed: null };
  }

  /**
   * What `who` agreed to with `to`, done: training together (a party when both can be in one; `to`, who asked, leads to
   * the spot), going somewhere together (`to` leads, `who` keeps with them), or a trade.
   */
  carryOut(x) {
    const { who, to } = x, keepOut = this.service.settings.keepOut || [];
    // (not off to train or anywhere else with one who has only just sat down to hang out)
    if (x.do !== 'game' && x.do !== 'trade' && (settling(who) || settling(to))) return;
    if (x.do === 'party' || x.do === 'train') {
      const level = Math.min(who.stats.level || 1, to.stats.level || 1);
      const named = x.place && !x.spot ? findPlace(x.place, to.map.id, keepOut, { training: true }) : null;
      const spot = x.spot || named || trainingSpots(level, to.map.id, keepOut, to.def.fmFrom)[0]?.id;
      if (!spot) { who.say(pick(['wait where do we even go lol', 'hmm idk where to go'])); return; }
      this.trainTogether(to, who, spot);
    } else if (x.do === 'follow' || x.do === 'go') {
      // off somewhere together: the one who asked leads (where the chat said; with nowhere said, to hunt where suits
      // them both), the one who said yes keeps with them (a while, then its own way again, kept over a relog too);
      // never the two of them following each other
      // ("let's go to kerning": the town; "follow me to ant tunnel": its hunting grounds)
      const named = x.place ? findPlace(x.place, to.map.id, keepOut, { training: x.do !== 'go' }) : null, map = named ? getMap(named) : null;
      const hunting = map && !map.town && map.mobSpawns.filter((sp) => !sp.hide).length >= 5;
      if (!named || hunting) {
        const level = Math.min(who.stats.level || 1, to.stats.level || 1);
        const spot = named || trainingSpots(level, to.map.id, keepOut, to.def.fmFrom)[0]?.id;
        if (spot) { this.trainTogether(to, who, spot); return; }
      }
      if (named && to.brain.following !== who.name) {
        to.log(`leading ${who.name} to ${mapName(named)}`);
        to.brain.orderGo?.(named);
        who.brain.orderFollow?.(to.name, rand(300, 600));
      } else if (to.brain.following !== who.name) who.brain.orderFollow?.(to.name, rand(180, 480));
    } else if (x.do === 'game') {
      // a game: the one with a set opens a room, the other sits down in it once it is up
      const host = x.host || (setOf(to) ? to : setOf(who) ? who : null);
      if (!host) { who.say(pick(['wait neither of us has a set lol', 'oh no set lol'])); return; }
      const guest = host === who ? to : who;
      host.log(`playing a game with ${guest.name}, as agreed`);
      host.brain.hostFor?.(guest.name);
      guest.brain.joinWhenOpen?.(host.name);
    } else if (x.do === 'trade') {
      if (x.deal) {
        // (the built-in deal: who sells the items to `to` for the mesos)
        const r = who.trade.agreeParsed(to.name, { meso: 0, items: x.deal.items }, { meso: x.deal.meso, items: [] }, { open: true, minutes: 3 });
        if (r.ok) to.trade.agreeParsed(who.name, { meso: x.deal.meso, items: [] }, { meso: 0, items: x.deal.items }, { open: false, minutes: 3 });
        return;
      }
      // the model's: who gives what it said for what it asked; `to` the other way round
      const mine = who.trade.agree(to.name, x.give, x.get, { open: true });
      if (!mine.ok) { who.say(mine.why === 'broke' ? 'oh wait i dont have that many mesos' : pick(OOPS)); return; }
      const theirs = to.trade.agree(who.name, x.get, x.give, { open: false });
      if (!theirs.ok) { who.trade.deal = null; setTimeout(() => to.state === 'online' && to.say(theirs.why === 'broke' ? 'wait i dont have that many mesos' : pick(OOPS)), rand(1500, 3000)); }
    }
  }

  /**
   * Training together: `lead` makes a party and invites `mate` (both old enough for one), then off to the spot, the
   * mate keeping with the leader; once the time is up, a word and both out of the party.
   */
  trainTogether(lead, mate, spot) {
    const sec = rand(600, 1500);
    const off = () => {
      lead.brain.orderTrain?.(spot, sec);
      mate.brain.orderTrainWith?.(lead.name, sec);
    };
    lead.log(`training with ${mate.name} at ${mapName(spot)}`);
    lead.memory?.met(mate.name, 'trained together'); mate.memory?.met(lead.name, 'trained together');
    const party = !lead.party && !mate.party && (lead.stats.level || 1) >= PARTY_LEVEL && (mate.stats.level || 1) >= PARTY_LEVEL;
    if (!party) { off(); return; }
    lead.ch?.partyCreate();
    setTimeout(() => {
      if (lead.state !== 'online' || mate.state !== 'online') return;
      if (!lead.party) { off(); return; }
      mate.brain.expectInviteFrom = { name: lead.name, until: Date.now() + 60000 };
      lead.ch?.partyInvite(mate.name);
      setTimeout(() => {
        off();
        const id = lead.party?.id;
        if (!id || mate.party?.id !== id) return;
        // the party ends with the training
        setTimeout(() => {
          [lead, mate].forEach((x, i) => setTimeout(() => {
            if (x.state !== 'online' || x.party?.id !== id) return;
            if (i === 0) x.say(pick(BYE_PARTY));
            x.ch?.partyLeave();
          }, 1500 + i * rand(2000, 5000)));
        }, (sec + 30) * 1000);
      }, rand(4000, 7000));
    }, rand(1500, 3000));
  }
}

const pairKey = (a, b) => [a.id, b.id].sort().join(':');
/** One that has only just come to town to hang out: it stays put a while, whatever a chat comes to. */
const settling = (bot) => bot?.def?.role === 'hangout' && Date.now() - (bot.def.roleSince || 0) < 25 * 60000;
