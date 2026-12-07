/**
 * Mini games, as players play them about town: Omok and Match Cards rooms. One with a set opens a room over its head
 * and waits for someone to sit down; anyone (a set or not) can sit down in another's room. The visitor presses Ready,
 * the owner Start; the game is played turn by turn through the room's own packets, as the game's client plays it:
 * Omok's stones (black goes first; no double three, unless it wins or stops a five) and Match Cards' turns of two
 * cards (a pair keeps the turn). A bot plays as well as its own head for it: some read the board well, some miss
 * things; some remember every card they have seen, some forget them. It thinks before it moves, chats a little (a hi,
 * a gg), plays again or not, and leaves.
 *
 * Sets are made as players make them: A Set of Match Cards from 15 Monster Cards, an Omok Set from 99 of each of its
 * two kinds of pieces and an Omok Table, at Casey in Henesys Game Park. Nothing is handed out.
 */
import { mapName } from '../world/maps.mjs';
import { answer } from './chat.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const chance = (p) => Math.random() < p;

export const MATCH_CARDS = 4080100;
export const MONSTER_CARD = 4030012;
export const OMOK_TABLE = 4030009;
/** The Omok Sets Casey makes, each from 99 of two kinds of pieces and an Omok Table (his script's lists). */
export const OMOK_SETS = [
  { id: 4080000, a: 4030000, b: 4030001 }, { id: 4080001, a: 4030000, b: 4030010 }, { id: 4080002, a: 4030000, b: 4030011 },
  { id: 4080003, a: 4030010, b: 4030001 }, { id: 4080004, a: 4030011, b: 4030010 }, { id: 4080005, a: 4030011, b: 4030001 },
];
const ALL_OMOK = Array.from({ length: 12 }, (_, i) => 4080000 + i);
const PIECES = [4030000, 4030001, 4030010, 4030011];
/** The game set a bot carries, as players call it: 'match cards', 'omok' or null. */
export const gameSet = (bot) => (bot.count?.(MATCH_CARDS) > 0 ? 'match cards' : ALL_OMOK.some((id) => bot.count?.(id) > 0) ? 'omok' : null);
export const CASEY = 1012008, GAME_PARK = 100000203;
/** Where hangers-out spend their time: Henesys and Henesys Market. */
export const HANGOUTS = [100000000, 100000100];

/**
 * What a bot keeps for games, whatever its role (market.mjs keeps): its sets; the Monster Cards for a set of Match
 * Cards while it has none; the pieces and the table for an Omok Set while it has none.
 */
export function gameKeeps(bot, add) {
  for (const id of [MATCH_CARDS, ...ALL_OMOK]) if (bot.count(id) > 0) add(id, 1e9);
  if (bot.count(MATCH_CARDS) === 0) add(MONSTER_CARD, 15);
  if (!ALL_OMOK.some((id) => bot.count(id) > 0)) { for (const id of PIECES) add(id, 99); add(OMOK_TABLE, 1); }
}

/** A steady number in [0, 1) from a bot's name: how good its head is for games stays the same from day to day. */
function knack(name, salt) {
  let h = 2166136261;
  for (const c of `${name}:${salt}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

// ---------------------------------------------------------------- Omok
const N = 15, DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];
const W = [0, 1, 8, 60, 500, 100000];   // a window of five holding n of one colour and none of the other

const inside = (x, y) => x >= 0 && y >= 0 && x < N && y < N;
/** The run of `k` through cell i along (dx, dy): its length and whether each end is an empty cell. */
function run(B, i, k, dx, dy) {
  const x = i % N, y = (i / N) | 0;
  let a = 1, b = 1;
  while (inside(x - a * dx, y - a * dy) && B[(y - a * dy) * N + x - a * dx] === k) a++;
  while (inside(x + b * dx, y + b * dy) && B[(y + b * dy) * N + x + b * dx] === k) b++;
  const ex = (s) => { const cx = x + s * dx, cy = y + s * dy; return inside(cx, cy) && B[cy * N + cx] === 0; };
  return { len: a + b - 1, open: (ex(-a) ? 1 : 0) + (ex(b) ? 1 : 0) };
}
/** With k at i: five (or more) in a line. */
function five(B, i, k) { return DIRS.some(([dx, dy]) => run(B, i, k, dx, dy).len >= 5); }
/** With k at i: the empty cells along its lines where k would then make five. */
function winsAfter(B, i, k) {
  const x = i % N, y = (i / N) | 0, out = new Set();
  for (const [dx, dy] of DIRS) for (let s = -4; s <= 4; s++) {
    const cx = x + s * dx, cy = y + s * dy;
    if (!s || !inside(cx, cy)) continue;
    const j = cy * N + cx;
    if (B[j]) continue;
    B[j] = k; if (five(B, j, k)) out.add(j); B[j] = 0;
  }
  return out;
}
/** With k at i: how many of its lines hold an open three (one more stone there makes a straight four open at both ends). */
function openThrees(B, i, k) {
  const x = i % N, y = (i / N) | 0;
  let n = 0;
  for (const [dx, dy] of DIRS) {
    if (run(B, i, k, dx, dy).len >= 4) continue;
    for (let s = -4; s <= 4; s++) {
      const cx = x + s * dx, cy = y + s * dy;
      if (!s || !inside(cx, cy) || B[cy * N + cx]) continue;
      const j = cy * N + cx;
      B[j] = k;
      const r = run(B, i, k, dx, dy);
      B[j] = 0;
      if (r.len === 4 && r.open === 2) { n++; break; }
    }
  }
  return n;
}
/** How much a stone of k at i would be worth to k: the windows of five through it that k could still fill. */
function worth(B, i, k) {
  const x = i % N, y = (i / N) | 0;
  let s = 0;
  for (const [dx, dy] of DIRS) for (let off = -4; off <= 0; off++) {
    let mine = 1, ok = true;
    for (let t = 0; t < 5; t++) {
      const cx = x + (off + t) * dx, cy = y + (off + t) * dy;
      if (!inside(cx, cy)) { ok = false; break; }
      if (cx === x && cy === y) continue;
      const v = B[cy * N + cx];
      if (v && v !== k) { ok = false; break; }
      if (v === k) mine++;
    }
    if (ok) s += W[Math.min(5, mine)];
  }
  return s;
}

/**
 * Its next stone on the board (`stones`: Map of y*15+x -> colour), as `me` (1 black, 2 white), with a head for the game
 * of `skill` (0..1): a win it sees, else the other's five stopped, else a four that can't be stopped, else the other's
 * open three blocked, else the best place by what it builds and what it takes from the other, a weaker player's eye
 * wandering more. Never a double three, unless it wins or stops a five. { x, y }
 */
export function omokMove(stones, me, skill, refused = new Set()) {
  const B = new Int8Array(N * N);
  for (const [i, k] of stones) B[i] = k;
  const them = 3 - me;
  if (!stones.size) { const c = 7 + Math.round(rand(-1, 1)) * (chance(0.4) ? 1 : 0); return { x: c, y: 7 + (chance(0.3) ? Math.round(rand(-1, 1)) : 0) }; }
  // the empty cells near stones
  const cand = [];
  for (let i = 0; i < N * N; i++) {
    if (B[i] || refused.has(i)) continue;
    const x = i % N, y = (i / N) | 0;
    let near = false;
    for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2 && !near; dx++) if ((dx || dy) && inside(x + dx, y + dy) && B[(y + dy) * N + x + dx]) near = true;
    if (near) cand.push(i);
  }
  if (!cand.length) for (let i = 0; i < N * N; i++) if (!B[i] && !refused.has(i)) cand.push(i);
  const at = (i) => ({ x: i % N, y: (i / N) | 0 });
  const sees = (p) => chance(p);
  // a five of its own
  for (const i of cand) { B[i] = me; const w = five(B, i, me); B[i] = 0; if (w && sees(0.85 + 0.15 * skill)) return at(i); }
  // the other's five, stopped
  const theirs = cand.filter((i) => { B[i] = them; const w = five(B, i, them); B[i] = 0; return w; });
  if (theirs.length && sees(0.55 + 0.4 * skill)) return at(theirs[0]);
  // no double three (the game won't take one) where it doesn't win or stop a five
  const allowed = cand.filter((i) => { B[i] = me; const d = openThrees(B, i, me); B[i] = 0; return d < 2; });
  const pool = allowed.length ? allowed : cand;
  // a four that can't be stopped (two ways to five), or a four with an open three beside it
  let best = null, bestV = 0;
  for (const i of pool) {
    B[i] = me;
    const w = winsAfter(B, i, me).size, t = w ? openThrees(B, i, me) : 0;
    B[i] = 0;
    const v = w >= 2 ? 3 : w === 1 && t ? 2 : 0;
    if (v > bestV) { bestV = v; best = i; }
  }
  if (best !== null && sees(0.45 + 0.55 * skill)) return at(best);
  // the other's open three (a place where they would make an unstoppable four), taken from them
  const threats = pool.filter((i) => { B[i] = them; const w = winsAfter(B, i, them).size; B[i] = 0; return w >= 2; });
  if (threats.length && sees(0.15 + 0.6 * skill)) return at(threats.reduce((a, b) => (worth(B, b, me) > worth(B, a, me) ? b : a)));
  // the best place: what it builds and what it takes away, plus a little for the middle, the weaker the noisier
  const scored = pool.map((i) => {
    const x = i % N, y = (i / N) | 0;
    let v = worth(B, i, me) + 0.7 * worth(B, i, them) + (14 - Math.abs(x - 7) - Math.abs(y - 7)) * 0.3;
    v *= 1 + (1 - skill) * rand(-0.45, 0.45);
    return { i, v };
  }).sort((a, b) => b.v - a.v);
  if (chance((1 - skill) * 0.3)) return at(pick(scored.slice(0, 5)).i);
  return at(scored[0].i);
}

// ---------------------------------------------------------------- a game room
/**
 * A game room the bot sits in, as the server tells it: who sits where, ready, the game on (whose turn, the stones, the
 * cards: those it has seen and still remembers), and what happened lately (`news`) for the bot's plan to act on.
 */
export class GameTable {
  constructor(bot, room) {
    this.bot = bot; this.type = room.type; this.omok = room.type === 1;
    this.me = room.me; this.users = room.users.slice(); this.title = room.title; this.piece = room.piece;
    this.open = true; this.playing = false; this.ready = false; this.myTurn = false; this.games = 0;
    this.since = Date.now(); this.news = [];
    // Omok: the stones in the order placed, its colour, cells the game refused
    this.stones = new Map(); this.moves = []; this.myColor = 0; this.refused = new Set();
    // Match Cards: the pictures (from the server, but only those seen count), the pairs taken, what it remembers
    this.cards = []; this.taken = new Set(); this.memory = new Map(); this.first = -1; this.pairs = [0, 0];
    const name = bot.name;
    this.skill = 0.25 + 0.6 * knack(name, 'omok');
    this.recall = 0.55 + 0.43 * knack(name, 'cards');
    this.forget = 0.02 + 0.1 * (1 - knack(name, 'forget'));
  }
  get other() { return this.users[1 - this.me] || null; }
  get host() { return this.me === 0; }
  /** A card turned up where it could see it: remembered, as well as its head keeps them. */
  saw(i) {
    if (i < 0 || this.taken.has(i)) return;
    for (const k of [...this.memory.keys()]) if (chance(this.forget)) this.memory.delete(k);
    if (chance(this.recall)) this.memory.set(i, this.cards[i]);
  }
  on(e) {
    const now = Date.now();
    switch (e.op) {
      case 4: this.users[e.seat] = e.name; this.ready = false; this.news.push({ kind: 'came', name: e.name }); break;
      case 6: if (e.text && e.seat !== this.me) { const m = String(e.text).match(/^(.*?) : (.*)$/); this.news.push({ kind: 'chat', name: m ? m[1] : this.other, text: m ? m[2] : e.text }); } break;
      case 0x0A:
        if (e.reason !== undefined) { this.open = false; this.news.push({ kind: 'closed', reason: e.reason }); }
        else { const who = this.users[e.seat]; this.users[e.seat] = null; this.ready = false; this.playing = false; this.news.push({ kind: 'left', name: who }); }
        break;
      case 0x32: this.news.push({ kind: 'tieAsked' }); break;
      case 0x36: this.news.push({ kind: 'backAsked' }); break;
      case 0x37:
        if (e.accepted) {
          for (let n = 0; n < e.count && this.moves.length; n++) this.stones.delete(this.moves.pop());
          this.myTurn = e.seat === this.me; this.turnAt = now;
        }
        break;
      case 0x3A: this.ready = true; break;
      case 0x3B: this.ready = false; break;
      case 0x3D:
        this.playing = true; this.ready = false; this.myTurn = e.seat !== this.me; this.turnAt = now; this.startedAt = now; this.thinkUntil = 0; this.tieAsked = false;
        if (this.omok) { this.stones.clear(); this.moves = []; this.refused.clear(); this.myColor = e.seat === this.me ? 2 : 1; }
        else {
          this.cards = e.cards || []; this.taken.clear(); this.memory.clear(); this.first = -1; this.pairs = [0, 0];
          // (the deal shows each card a moment, one after another: a few stick)
          for (let i = 0; i < this.cards.length; i++) if (chance(this.recall * 0.35)) this.memory.set(i, this.cards[i]);
          this.dealtAt = now + this.cards.length * 200 + 1200;
        }
        this.news.push({ kind: 'start' });
        break;
      case 0x3E: {
        this.playing = false; this.ready = false; this.games++; this.myTurn = false;
        const tie = e.type === 1, won = !tie && e.winner === this.me;
        this.news.push({ kind: 'end', tie, won, forfeit: e.type === 2 });
        break;
      }
      case 0x3F: this.myTurn = e.seat === this.me; this.turnAt = now; this.first = -1; this.thinkUntil = 0; this.pending = 0; break;
      case 0x40: {
        const i = e.y * N + e.x;
        this.stones.set(i, e.color); this.moves.push(i);
        this.myTurn = e.color !== this.myColor; this.turnAt = now; this.pending = 0; this.thinkUntil = 0;
        if (e.color !== this.myColor) this.news.push({ kind: 'stone' });
        break;
      }
      case 0x41: this.pending = 0; this.thinkUntil = 0; if (this.lastTry !== undefined) this.refused.add(this.lastTry); break;
      case 0x44:
        if (e.turn === 1) { this.first = e.index; this.saw(e.index); }
        else {
          this.saw(e.first); this.saw(e.index);
          if (e.result < 2) { this.myTurn = e.result !== this.me; this.first = -1; }
          else {
            for (const i of [e.first, e.index]) { this.taken.add(i); this.memory.delete(i); }
            this.pairs[e.result - 2]++;
            this.first = -1;
            if (e.result - 2 !== this.me) this.news.push({ kind: 'theyMatched' });
          }
          this.turnAt = now; this.pending = 0; this.thinkUntil = 0;
        }
        break;
      default: break;
    }
  }
  /** Match Cards: the first card of its turn: one of a pair it remembers, else one it hasn't seen, else any. */
  firstCard() {
    const open = this.cards.map((_, i) => i).filter((i) => !this.taken.has(i));
    const byPic = new Map();
    for (const [i, id] of this.memory) if (!this.taken.has(i)) byPic.set(id, [...(byPic.get(id) || []), i]);
    const pair = [...byPic.values()].find((l) => l.length >= 2);
    if (pair) return pair[0];
    const unseen = open.filter((i) => !this.memory.has(i));
    return unseen.length ? pick(unseen) : pick(open);
  }
  /** Match Cards: the second: the first one's match where it remembers one, else one it hasn't seen, else any. */
  secondCard(first) {
    const id = this.cards[first], open = this.cards.map((_, i) => i).filter((i) => !this.taken.has(i) && i !== first);
    for (const [i, v] of this.memory) if (i !== first && v === id && !this.taken.has(i)) return i;
    const unseen = open.filter((i) => !this.memory.has(i));
    return unseen.length ? pick(unseen) : pick(open);
  }
}

// ---------------------------------------------------------------- lines
const L = {
  hostHi: ['hi', 'hey', 'hii', 'yo', 'hey :)', 'hi gl', 'heya'],
  guestHi: ['hi', 'hey', 'gl hf', 'hii', 'yo', 'hi :)'],
  start: ['gl', 'gl hf', 'glhf', 'good luck', 'gl :)'],
  won: ['gg', 'gg :)', 'gg wp', 'ggs', 'yay', 'gg!', 'ez lol'],
  lost: ['gg', 'gg wp', 'nice', 'ugh', 'gg nice one', 'rip', 'gg u good'],
  tie: ['gg', 'lol tie', 'draw xD', 'gg'],
  again: ['again?', 'rematch?', '1 more?', 'another?', 'go again?'],
  bye: ['gtg', 'ty for the game', 'thx gg', 'bye', 'cya', 'gtg ty'],
  nudge: ['ready?', 'press ready :)', 'u ready?', 'r u gonna ready?'],
  theyMatched: ['nice', 'omg', 'lucky', 'noo', 'hmm'],
  stone: ['hmm', 'oh', 'dang', 'hmmm', 'oh no'],
};
const TITLES = {
  1: ['omok anyone?', 'omok~', 'chill omok', 'omok, all welcome', 'play omok w me', 'omok gogo', 'bored, omok?'],
  2: ['match cards anyone?', 'cards~', 'chill match cards', 'match cards gogo', 'come play :)', 'anyone wanna play?', 'bored, play me', 'mc anyone?'],
};

// ---------------------------------------------------------------- the role's side
/**
 * Mini games for a brain: opening a room with its set, sitting down in someone's, playing it through; making a set at
 * Casey's. While it sits in a room it stays put, and anything that would take it off somewhere leaves the room first.
 */
export const Gaming = (Base) => class extends Base {
  /** The set it can open a room with: { type, piece, name } (Match Cards' size picked as it opens), or null. */
  gameSet() {
    const bot = this.bot, omok = ALL_OMOK.filter((id) => bot.count(id) > 0), cards = bot.count(MATCH_CARDS) > 0;
    if (omok.length && (!cards || chance(0.5))) return { type: 1, piece: pick(omok) - 4080000, name: 'Omok' };
    if (cards) { const r = Math.random(); return { type: 2, piece: r < 0.5 ? 0 : r < 0.85 ? 1 : 2, name: 'Match Cards' }; }
    return null;
  }
  /** Rooms on this map it could sit down in: someone else's, a seat free, no password, no game on; open a while. */
  openRooms(minAge = 15000) {
    const now = Date.now();
    return [...this.bot.others.values()].filter((o) => o.game && o.game.count < o.game.cap && !o.game.locked && !o.game.playing && now - (o.game.since || 0) >= minAge);
  }
  /** Not while it sits at a game: someone's line is answered from its seat, not walked off to. */
  stopsToTalk() { return !this.bot.table && super.stopsToTalk(); }
  /** Anything that would take it off somewhere: out of the room first (the server keeps a seat until it leaves). */
  switchTo(gen) {
    if (this.bot.table?.open && gen !== this.tableGen) this.leaveTable('off to something else');
    super.switchTo(gen);
  }
  /** Out of the room it sits in (a room it owns closes). */
  leaveTable(why) {
    const bot = this.bot, t = bot.table;
    if (!t) return;
    if (t.open) { bot.ch?.roomOp(0x0A); bot.log(`left the ${t.omok ? 'Omok' : 'Match Cards'} room${why ? `: ${why}` : ''}`); }
    bot.table = null;
  }
  /** A line in the room's chat. */
  roomSay(text, ms = rand(900, 2500)) {
    if (!text) return;
    setTimeout(() => { const bot = this.bot, t = bot.table; if (bot.state === 'online' && t?.open) { bot.ch?.roomOp(6, (w) => w.string(text)); bot.log(`said in the room: ${text}`); } }, ms);
  }
  /** What it agreed to in chat, put off while it sits in a room: done once it is out. */
  act(a, from) {
    if (this.bot.table?.open && a?.do && a.do !== 'nothing' && a.do !== 'game') { this.afterTable = { a, from }; return; }
    if (a?.do === 'game') { this.orderGame(from); return; }
    super.act(a, from);
  }
  /**
   * A game with someone who asked: its own room for them (with a set), else theirs when they have one open, else a word
   * that it has no set.
   */
  orderGame(name) {
    const bot = this.bot, them = [...bot.others.values()].find((o) => o.name.toLowerCase() === String(name).toLowerCase());
    if (bot.table?.open) return;
    if (them?.game && them.game.count < them.game.cap && !them.game.locked) { this.switchTo(this.playGame(() => this.joinGame(them, { asked: true }))); return; }
    if (this.gameSet()) { this.switchTo(this.playGame(() => this.hostGame({ for: name }))); return; }
    this.speak(pick(['i dont have a set :( open a room?', 'no set lol, u open one', 'open a room and ill join', 'i got no cards set, u got one?']));
    this.waitRoomOf = { name: String(name).toLowerCase(), until: Date.now() + 120000 };
  }
  /** Agreed in a chat with another bot: its own room, for them to sit down in. */
  hostFor(name) { if (!this.bot.table) this.switchTo(this.playGame(() => this.hostGame({ for: name }))); }
  /** Agreed in a chat with another bot: their room, once they have it open (a while to wait for it). */
  joinWhenOpen(name) { if (!this.bot.table) this.switchTo(this.playGame(() => this.awaitRoom(name, 45))); }
  *awaitRoom(name, sec) {
    const bot = this.bot, n = String(name).toLowerCase();
    bot.setActivity(`waiting for ${name} to open a room`);
    for (const end = Date.now() + sec * 1000; Date.now() < end && bot.state === 'online';) {
      const o = [...bot.others.values()].find((p) => p.name.toLowerCase() === n);
      if (!o) break;
      if (o.game && o.game.count < o.game.cap && !o.game.locked) { yield* this.joinGame(o, { asked: true }); return; }
      if (!this.body.seat && this.body.seat !== 0) yield* this.face(o.x);
      yield* this.wait(1);
    }
  }
  /** A game as a plan of its own (from chat or an order), then back to what it was doing. */
  *playGame(how) {
    yield* how();
    const later = this.afterTable;
    this.afterTable = null;
    if (later) setTimeout(() => { if (this.bot.state === 'online' && this.bot.brain === this) this.act(later.a, later.from); }, 500);
  }

  /**
   * Its own room: a spot near people, standing still on the ground, the room opened with its set and a title; then
   * waiting there for someone to sit down, playing whoever does, and closing it when nobody comes or it has had
   * enough. True when a room was opened.
   */
  *hostGame(opts = {}) {
    const bot = this.bot, set = this.gameSet();
    if (!set || !bot.ch) return false;
    if (!opts.for) {
      const spot = this.crowdSpot?.() || this.townSpot?.();
      if (spot) yield* this.walk(spot.x, spot.y, 12, 40);
    }
    if (this.body.seat !== null && this.body.seat !== undefined) { bot.ch.cancelChair(-1); yield* this.wait(rand(0.6, 1.2)); }
    for (let t = 0; t < 3 && !(this.body.fh && !this.body.ladder);) t += yield {};
    yield* this.wait(rand(0.5, 1.5));
    if (!this.body.fh || this.body.ladder || bot.table) return false;
    this.gameError = null; this.expectRoom = Date.now();
    const title = pick(TITLES[set.type]);
    bot.ch.gameCreate(set.type, title, set.piece);
    for (let t = 0; t < 4 && !bot.table && this.gameError === null;) t += yield {};
    if (!bot.table) { bot.log(`could not open ${set.type === 1 ? 'an' : 'a'} ${set.name} room${this.gameError !== null ? ` (the game said ${this.gameError})` : ''}`, 'warn'); return false; }
    bot.log(`opened ${set.type === 1 ? 'an' : 'a'} ${set.name} room on ${mapName(this.map.id)}: "${title}"`);
    yield* this.atTable({ wait: opts.for ? rand(90, 150) : rand(150, 420), for: opts.for });
    return true;
  }

  /**
   * Sitting down in someone's room: claimed first (one bot walks over for a room, not three), walked up to, and the
   * seat taken; then the game played. True when it sat down.
   */
  *joinGame(o, opts = {}) {
    const bot = this.bot, svc = bot.service, oid = o.game?.oid;
    if (!oid || !bot.ch || bot.table) return false;
    const key = `game:${bot.channel}:${this.map.id}:${oid}`;
    let mine;
    Promise.resolve(svc?.claimLine ? svc.claimLine(key, bot.id, 45000) : true).then((v) => { mine = v; }, () => { mine = false; });
    for (let t = 0; mine === undefined && t < 3;) t += yield {};
    if (!mine) return false;
    bot.setActivity(`going over to ${o.name}'s ${o.game.type === 1 ? 'Omok' : 'Match Cards'} room`);
    const spot = this.spotNear(o.x + (o.x > this.body.x ? -60 : 60), o.y, 25);
    if (spot) yield* this.walk(spot.x, spot.y, 15, 30);
    const now = bot.others.get(o.id);
    if (!now?.game || now.game.oid !== oid || now.game.count >= now.game.cap) return false;
    if (this.body.seat === null || this.body.seat === undefined) yield* this.face(now.x);
    yield* this.wait(rand(0.6, 2));
    this.gameError = null; this.expectRoom = Date.now();
    bot.ch.gameVisit(oid);
    for (let t = 0; t < 4 && !bot.table && this.gameError === null;) t += yield {};
    if (!bot.table) { bot.log(`could not sit down in ${o.name}'s room${this.gameError !== null ? ` (the game said ${this.gameError})` : ''}`); return false; }
    bot.log(`sat down in ${o.name}'s ${bot.table.omok ? 'Omok' : 'Match Cards'} room${opts.asked ? ', as they asked' : ''}`);
    bot.memory?.met?.(o.name, `played ${bot.table.omok ? 'omok' : 'match cards'}`);
    yield* this.atTable({});
    return true;
  }

  /**
   * In the room: greeting whoever sits down, Ready / Start, the game played turn by turn (thinking before each move),
   * a tie or a take-back answered, a word at the end, again or not; the owner closes the room when nobody comes (or
   * after a few games), a visitor leaves when it has had enough.
   */
  *atTable(opts) {
    const bot = this.bot, t = bot.table;
    if (!t) return;
    this.tableGen = this.gen;
    const name = t.omok ? 'Omok' : 'Match Cards', isBot = (n) => !!n && !!bot.service?.isBotName?.(n);
    let waitUntil = Date.now() + (opts.wait || 300) * 1000, readyAt = t.host ? 0 : Date.now() + rand(2, 6) * 1000, startAt = 0;
    let most = Math.round(rand(1, 4)), nudged = false, sinceCame = t.other ? Date.now() : 0, readySince = 0, wantMore = true, closeAt = 0;
    if (!t.host) { if (chance(0.55)) this.roomSay(pick(L.guestHi)); bot.setActivity(`playing ${name} with ${t.other}`); }
    else bot.setActivity(`waiting for someone to play ${name} with`);
    try {
      while (bot.state === 'online' && bot.table === t && t.open) {
        const now = Date.now();
        for (let e = t.news.shift(); e; e = t.news.shift()) {
          if (e.kind === 'came') {
            sinceCame = now; nudged = false; most = Math.round(rand(1, isBot(e.name) ? 3 : 5));
            bot.log(`${e.name} sat down to play ${name}`);
            bot.setActivity(`playing ${name} with ${e.name}`);
            if (chance(0.7)) this.roomSay(pick(L.hostHi), rand(1500, 4000));
          } else if (e.kind === 'left') {
            bot.log(`${e.name || 'the other player'} left the room`);
            sinceCame = 0; startAt = 0;
            if (t.host) { waitUntil = Math.max(waitUntil, now + rand(40, 120) * 1000); bot.setActivity(`waiting for someone to play ${name} with`); }
          } else if (e.kind === 'closed') {
            bot.log(`the ${name} room closed`);
          } else if (e.kind === 'start') {
            if (chance(0.3)) this.roomSay(pick(L.start), rand(600, 1800));
          } else if (e.kind === 'end') {
            bot.log(`${name} with ${t.other}: ${e.tie ? 'a tie' : e.won ? 'won' : 'lost'}${e.forfeit ? ' (forfeit)' : ''}`);
            if (chance(0.8)) this.roomSay(pick(e.tie ? L.tie : e.won ? L.won : L.lost), rand(800, 2500));
            // again? (a person gets more games than a bot; one that lost wants its revenge a little more)
            const again = t.games < most && chance((isBot(t.other) ? 0.55 : 0.75) + (e.won ? -0.1 : 0.1));
            if (t.host) {
              if (!again) { if (t.other) this.roomSay(pick(L.bye), rand(2500, 4500)); closeAt = now + rand(5, 8) * 1000; }
              else if (chance(0.4)) this.roomSay(pick(L.again), rand(3000, 5000));
            }
            else if (again) readyAt = now + rand(3, 9) * 1000;
            else { wantMore = false; readyAt = now + rand(3, 6) * 1000; if (chance(0.6)) this.roomSay(pick(L.bye), rand(1200, 2500)); }
          } else if (e.kind === 'tieAsked') {
            // (yes more readily when behind, or when an Omok board has gone on and on)
            const behind = !t.omok && t.pairs[t.me] < t.pairs[1 - t.me], long = t.omok && t.moves.length > 60;
            setTimeout(() => { if (bot.table === t && t.open) bot.ch?.roomOp(0x33, (w) => w.byte(chance(long ? 0.6 : behind ? 0.6 : 0.15) ? 1 : 0)); }, rand(2000, 5000));
          } else if (e.kind === 'backAsked') {
            setTimeout(() => { if (bot.table === t && t.open) bot.ch?.roomOp(0x37, (w) => w.byte(chance(0.6) ? 1 : 0)); }, rand(2000, 4500));
          } else if (e.kind === 'chat') {
            // (the other saying bye between games: no Ready from this one, it gets up too)
            if (!t.playing && /\b(bye|gtg|cya|g2g|gotta go)\b/i.test(e.text)) {
              if (!t.host) { wantMore = false; readyAt = now + rand(2, 4) * 1000; if (t.ready) { bot.ch?.roomOp(0x3B); t.ready = false; } }
              continue;
            }
            // a person's line in the room: answered now and then, there (another bot's: let be)
            if (!isBot(e.name) && chance(0.8)) this.roomAnswer(e.name, e.text);
          } else if (e.kind === 'theyMatched' && chance(0.12)) this.roomSay(pick(L.theyMatched));
          else if (e.kind === 'stone' && t.moves.length > 12 && chance(0.03)) this.roomSay(pick(L.stone));
        }
        if (!t.open || bot.table !== t) break;
        if (!t.playing) {
          if (t.host) {
            if (closeAt && now >= closeAt) break;
            if (t.other) {
              if (t.ready && !startAt) startAt = now + rand(1.5, 4) * 1000;
              if (!t.ready) startAt = 0;
              if (startAt && now >= startAt && !closeAt) { bot.ch?.roomOp(0x3D); startAt = 0; t.ready = false; }
              // (one that sits there and never presses Ready: a nudge, then the room closed on them)
              if (!t.ready && sinceCame && now - sinceCame > 90000 && !nudged) { nudged = true; this.roomSay(pick(L.nudge), 300); }
              if (!t.ready && sinceCame && now - sinceCame > 200000) { this.roomSay(pick(L.bye), 300); yield* this.wait(1.5); break; }
              if (now > waitUntil && t.games >= most) break;
            } else if (now > waitUntil) break;
          } else {
            if (!wantMore && now >= readyAt) break;
            if (!t.ready && readyAt && now >= readyAt) { bot.ch?.roomOp(0x3A); t.ready = true; readySince = now; readyAt = 0; }
            // (the owner never starts: up and off after a while)
            if (t.ready && readySince && now - readySince > 120000) { if (chance(0.5)) this.roomSay(pick(['?', 'start?', 'hello?']), 300); yield* this.wait(rand(4, 8)); if (!t.playing) break; }
            if (!t.other && !t.open) break;
          }
        } else if (t.myTurn && !t.pending) {
          // (an Omok board that goes on and on: a tie offered, once a game)
          if (t.omok && t.moves.length > 60 && !t.tieAsked && !t.thinkUntil && chance(0.05)) { t.tieAsked = true; bot.ch?.roomOp(0x32); this.roomSay(pick(['tie?', 'draw? lol', 'this is taking forever lol tie?']), 600); }
          this.move(t, now);
        }
        // (a move sent but not seen back in a while: tried again)
        if (t.pending && now - t.pending > 6000) t.pending = 0;
        yield* this.wait(0.2);
      }
    } finally {
      if (bot.table === t) this.leaveTable(t.games ? `${t.games} game${t.games > 1 ? 's' : ''} played` : 'nobody to play with');
      this.tableGen = null;
    }
  }

  /** Its move, once it has thought about it a while: a stone, or a card (two a turn). */
  move(t, now) {
    const bot = this.bot;
    if (!t.thinkUntil) {
      let s;
      if (t.omok) s = t.moves.length < 2 ? rand(1.5, 4) : t.moves.length < 8 ? rand(2, 6) : t.moves.length < 40 ? rand(2.5, 10) : rand(2, 7);
      else if (t.first < 0) s = Math.max(rand(1, 3.5), ((t.dealtAt || 0) - now) / 1000 + rand(0.8, 2));
      else s = rand(0.8, 2.6);
      t.thinkUntil = now + Math.min(s, t.omok ? 24 : 8) * 1000;
      return;
    }
    if (now < t.thinkUntil) return;
    t.thinkUntil = 0;
    if (t.omok) {
      const m = omokMove(t.stones, t.myColor, t.skill, t.refused);
      t.lastTry = m.y * N + m.x;
      bot.ch?.roomOp(0x40, (w) => w.int(m.x).int(m.y).byte(t.myColor));
      t.pending = now;
    } else if (t.first < 0) {
      const i = t.firstCard();
      bot.ch?.roomOp(0x44, (w) => w.byte(1).byte(i));
      t.first = i; t.saw(i);
    } else {
      const j = t.secondCard(t.first);
      bot.ch?.roomOp(0x44, (w) => w.byte(0).byte(j));
      t.pending = now;
    }
  }

  /** A person's line in the room, answered there (its answer as to anyone close by; nothing it agrees to is done). */
  roomAnswer(name, text) {
    const bot = this.bot;
    Promise.resolve(answer(bot, text, { name, bot: bot.name, near: true })).then((out) => {
      const l = out?.line || (chance(0.5) ? pick(['lol', 'haha', 'ya', ':)', 'true']) : null);
      if (l) this.roomSay(l, rand(1200, 3000) + l.length * 60);
    }, () => {});
  }

  /**
   * A set made at Casey's, once it has what one takes and has none: A Set of Match Cards from 15 Monster Cards, or an
   * Omok Set from its pieces and a table; to Henesys Game Park and through his talk. True when it went (made or not).
   */
  *makeSet() {
    const bot = this.bot, d = bot.def;
    if (Date.now() < (d.caseyTry || 0)) return false;
    const cards = bot.count(MATCH_CARDS) === 0 && bot.count(MONSTER_CARD) >= 15;
    const omokHas = ALL_OMOK.some((id) => bot.count(id) > 0);
    const recipe = !omokHas && bot.count(OMOK_TABLE) >= 1 ? OMOK_SETS.findIndex((r) => bot.count(r.a) >= 99 && bot.count(r.b) >= 99) : -1;
    if (!cards && recipe < 0) return false;
    d.caseyTry = Date.now() + 6 * 3600000;
    const what = recipe >= 0 ? 'an Omok Set' : 'A Set of Match Cards', id = recipe >= 0 ? OMOK_SETS[recipe].id : MATCH_CARDS;
    bot.setActivity(`off to Casey to make ${what}`);
    bot.log(`has the makings of ${what}: off to Casey in Henesys Game Park`);
    // (no way there for now: tried again in a while, not hours)
    if (this.map.id !== GAME_PARK && !(yield* this.travel(GAME_PARK))) { bot.log('could not get to Henesys Game Park', 'warn'); d.caseyTry = Date.now() + 20 * 60000; return true; }
    const had = bot.count(id);
    yield* this.talkMenus(CASEY, (opts, text) => {
      const has = (n) => opts.some((o) => o.n === n);
      if (/create a minigame item/i.test(text) && has(0)) return 0;                     // make an item, not hear the rules
      if (/omok set/i.test(text) && /match cards/i.test(text) && has(4) && has(5)) return recipe >= 0 ? 4 : 5;   // which game's
      if (recipe >= 0 && opts.length >= 6 && has(recipe)) return recipe;               // which Omok Set
      return null;
    });
    yield* this.wait(rand(1, 2));
    if (bot.count(id) > had) bot.log(`made ${what} at Casey's`);
    else bot.log(`Casey did not make ${what}`, 'warn');
    return true;
  }
  /**
   * Through an NPC's talk: next, yes, and a menu's choice by `choose` (null ends it). False when it couldn't reach them.
   * (Not Brain.talkThrough, which ships' ushers and the hotel use: its pick is a number or a pattern.)
   */
  *talkMenus(npcId, choose) {
    let page = yield* this.talkTo(npcId, 120);
    if (!page) return false;
    for (let i = 0; page && i < 12; i++) {
      if (page.type === 4) {
        const opts = [...String(page.text || '').matchAll(/#L(\d+)#(.*?)(?=#l|#L|\r|\n|$)/g)].map((m) => ({ n: Number(m[1]), text: m[2].replace(/#[a-zA-Z]/g, '').trim() }));
        const sel = choose(opts, String(page.text || ''));
        if (sel === null || sel === undefined) { yield* this.answer(page, 0); return true; }
        page = yield* this.answer(page, 1, sel);
      } else page = yield* this.answer(page, 1);
    }
    return true;
  }
};
