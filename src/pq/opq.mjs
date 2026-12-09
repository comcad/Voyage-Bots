/**
 * Orbis' party quest, the Tower of Goddess (the server's OrbisPQ event, Eak's and Minerva's scripts and the tower's
 * reactors), from a helper's side. The leader goes room to room from the center tower; the helpers go with them and
 * do the room's part; what a room yields (Magic Clouds, statue pieces) goes to the leader, who tells the party in chat
 * what Eak says of a try ("one right", "none right").
 *
 * Entrance   the clouds' boxes broken for Magic Clouds, for the leader to bring Eak back with; his lift taken up.
 * Walkway    30 Statue Pieces from its monsters.
 * Storage    each Cellion drops what opens a box; the box brings the next Cellion, or the statue's piece. Every monster
 *            gone and nothing left on the floor, Eak hands the piece over.
 * Lobby      the record for the day put on the music player (the next day's tried when it doesn't play); the box
 *            that appears broken for the piece.
 * Sealed     three on the three platforms in the right numbers, worked out from the leader's word on each try; the
 *            box at the top broken for the piece.
 * Lounge     four rooms of monsters and boxes for 40 pieces; the upper two past a climb of portals.
 * Climb      sixteen rows of portals to the levers at the top; two levers pushed, worked out from the leader's word;
 *            the box at the bottom broken for the piece.
 * Garden     seeds from the Nependeaths into the pots, the Dark Nependeath's drop into a pot to bring Papa Pixie, his
 *            drop into the last pot, broken for the Root of Life; Minerva, then the way out and the prize.
 */
import { registerPq } from './index.mjs';
import { rand, chance } from '../bot/brain.mjs';
import { reactorDone } from '../world/reactors.mjs';
import { navFor } from '../world/nav.mjs';
import { giveItems, clearedSince, helpersHere, membersHere, botOf, collect, watchFor, occupancyCounts } from './common.mjs';

const CLOUD = 4001063, WALKWAY_PIECE = 4001050, CELLION_KEY = 4001074, LOUNGE_PIECE = 4001052, EAK = 2013001;
const SEED = 4001053, PIXIE_DROP = 4001054, ROOT = 4001055, DARK_DROP = 4001074, MINERVA = 2013002, LP_FIRST = 4001056;
const STATUE_PIECES = [4001044, 4001045, 4001046, 4001047, 4001048, 4001049];
const CLOUD_BOX = 2002001, STORAGE_BOXES = (id) => id >= 2001002 && id <= 2001015, LP_BOX_FIRST = 2002004, MUSIC = 2008006;
const STONE3 = 2002011, STONE4 = 2002012, STONE6 = 2002013, LEVER = 2008007, POTS = [2001000, 2001001], PIXIE_POT = 2001016, ROOT_POT = 2002003;
const ROOM_BOX = 2002002;
const ENTRY_NPC = 2013000, EAK_LIGHT = 2006000, MINERVA_STATUE = 2006001, SCARS = (id) => id >= 2008000 && id <= 2008005;
const CENTER = 920010100, GARDEN = 920010800, CLEAR = 920011300;
const LOUNGE_ROWS = [['r4rp11', 'r4rp12', 'r4rp13'], ['r4rp21', 'r4rp22', 'r4rp23']];
const CLIMB_ROWS = Array.from({ length: 16 }, (_, r) => [1, 2, 3, 4].map((c) => `rp${String(r + 1).padStart(2, '0')}${c}`));

/** The center tower's doors, by the room they lead to (each room's way back is its st00). */
const DOORS = { 920010200: 'in00', 920010300: 'in01', 920010400: 'in02', 920010500: 'in03', 920010600: 'in04', 920010700: 'in05', 920011000: 'in06' };
const STAGES = {
  920010000: 'entrance', 920010100: 'center', 920010200: 'walkway', 920010300: 'storage', 920010400: 'lobby',
  920010500: 'sealed', 920010600: 'lounge', 920010700: 'climb', 920010800: 'garden', 920011200: 'exit', 920011300: 'clear',
};
function stageOf(id) {
  if (STAGES[id]) return STAGES[id];
  if (id >= 920010601 && id <= 920010604) return 'loungeRoom';
  if (id >= 920010900 && id <= 920011100) return 'jail';
  return null;
}
const nearest = (list, b) => list.sort((p, q) => Math.hypot(p.x - b.x, (p.y - b.y) * 1.5) - Math.hypot(q.x - b.x, (q.y - b.y) * 1.5))[0] || null;
const reactorsOf = (bot, test) => [...bot.reactors.values()].filter((r) => (typeof test === 'function' ? test(r.id) : r.id === test));
/** What the party's bots know between them for this run (the puzzles' right portals, what was tried). */
function know(brain) {
  const s = brain.bot.service, k = brain.bot.party?.id ?? 0;
  if (!s) return (brain.opqKnow ??= {});
  s.opqKnow ??= new Map();
  if (!s.opqKnow.has(k)) s.opqKnow.set(k, {});
  return s.opqKnow.get(k);
}
/**
 * The leader's word on the last try, since `since`: 1 (one right), 0 (none right), -1 (the try didn't count: not
 * enough on the platforms or levers), or null (nothing said yet).
 */
function leaderHint(brain, lead, since) {
  for (const m of [...(brain.partySaid || [])].reverse()) {
    if (m.at < since || m.name !== lead.name) continue;
    if (/\bnot (enough|3|2)\b|\bexactly\b|\bneeds?\b/i.test(m.text)) return -1;
    if (/\bnone\b|\bboth wrong\b|\ball wrong\b|\b0 right\b/i.test(m.text)) return 0;
    if (/\bone\b.*\bright\b|\b1 right\b/i.test(m.text)) return 1;
  }
  return null;
}
/** Does a try (`a`) fit what Eak said of an earlier one (`h`: its `pick` and `hint`)? `same` counts what they share. */
const fitsHint = (h, a, same) => h.hint === null || h.hint < 0 || (h.hint === 0 ? same(a, h.pick) === 0 : same(a, h.pick) === 1);

const opq = {
  name: 'Orbis PQ',
  stageOf(mapId) { const s = stageOf(mapId); return s ? { quest: 'opq', stage: s } : null; },
  /** The door toward another of the tower's maps: through the center tower, the rooms' doors being scripts. */
  wayTo(from, to) {
    if (from === to || !stageOf(to) || to === 920010000) return null;
    if (from === 920010000) return 'in00';
    if (stageOf(from) === 'loungeRoom') return 'out00';
    if (from === 920010100) return DOORS[to] || null;
    if (DOORS[from]) return 'st00';
    return null;
  },

  info: { key: 'opq', name: 'Orbis PQ', short: 'OPQ', levels: [51, 70], party: [5, 6], recruit: 200080101, npc: ENTRY_NPC, auto: true, gather: { most: 900, settle: 300 } },

  /**
   * The leader's part, room by room from the center tower: the clouds at the entrance put down on Eak's light; each
   * room's yield taken to Eak for its statue piece (with his word on each try at the platforms and the levers passed on
   * in party chat: "one right", "none right"); the pieces on the statue; in the garden, out of Papa Pixie's way until
   * the others bring the Root of Life; the root on Minerva's statue, her word, and the prize. Returns { ok, reached, why }.
   */
  *lead(brain) {
    const bot = brain.bot, at = (id) => brain.map.id === id;
    const eak = function* () { const p = yield* brain.talkTo(EAK, 120); if (p) yield* brain.answer(p, 1); return p; };
    const pieces = () => STATUE_PIECES.filter((id) => bot.count(id) > 0);
    // (never the boss while one of the others still stands: the leader dying, or getting up after, ends the quest for
    // everyone; with all of them down there is nothing left to lose, and the leader takes it on)
    const othersUp = () => membersHere(brain).some((m) => m.id !== bot.charId && (botOf(brain, m.id)?.body ? !botOf(brain, m.id).body.dead : true));
    const safe = (q) => !q.kind?.boss;
    const finishBoss = function* () {
      const boss = [...bot.mobs.values()].find((q) => q.kind?.boss);
      if (!boss || othersUp()) return 0;
      bot.setActivity('leading the Orbis PQ: the others are down, at Papa Pixie');
      const t0 = brain.body.now; yield* brain.fight(boss, 10); return (brain.body.now - t0) / 1000 + 0.1;
    };
    const room = function* (door, mapId) {
      if (!at(CENTER)) return false;
      for (let tries = 0; tries < 3 && at(CENTER); tries++) yield* brain.takePortal(door);
      if (!at(mapId)) { bot.log(`could not get into the tower's room ${mapId}`, 'warn'); return false; }
      yield* eak();
      return true;
    };
    const back = function* () { yield* brain.waitFor(rand(1.5, 3)); for (let tries = 0; tries < 3 && !at(CENTER); tries++) yield* brain.takePortal('st00'); };
    const word = (text) => {
      let w = null;
      if (/^one of/i.test(text)) w = chance(0.5) ? 'eak says one is right' : 'one right';
      else if (/all of the platforms|both of the pushed/i.test(text)) w = chance(0.5) ? 'eak says none right' : 'none right, both wrong';
      else if (/exactly/i.test(text)) w = /levers/i.test(text) ? 'not 2 levers pushed' : 'not 3 on the platforms';
      if (w) brain.speak(w, { party: true, now: true });
    };
    let reached = 'entrance';
    if (!at(920010000)) return { ok: false, reached, why: 'not at the entrance' };
    bot.setActivity('leading the Orbis PQ: the entrance');
    // the entrance: the clouds the others bring, put down on Eak's light; his word; up into the tower
    yield* collect(brain, CLOUD, 20, 420, { reach: 300, roam: true });
    const light = [...bot.reactors.values()].find((r) => r.id === EAK_LIGHT);
    if (light) yield* brain.workReactor(light, { until: () => [...bot.npcs.values()].some((x) => x.id === EAK), most: 30 });
    if ([...bot.npcs.values()].some((x) => x.id === EAK)) { yield* eak(); yield* brain.waitFor(3); }
    for (let tries = 0; tries < 3 && at(920010000); tries++) yield* brain.takePortal('in00');
    if (!at(CENTER)) return { ok: false, reached, why: 'could not get up into the tower' };
    // the walkway: 30 pieces for Eak
    reached = 'walkway'; bot.setActivity('leading the Orbis PQ: the walkway');
    if (yield* room('in00', 920010200)) {
      const ok = yield* collect(brain, WALKWAY_PIECE, 30, 900, { reach: 300, roam: true });
      bot.log(`walkway: ${bot.count(WALKWAY_PIECE)}/30 pieces${ok ? '' : ' (not all)'}`);
      yield* eak();
      yield* back();
    }
    // the storage: the others open the boxes; Eak's piece once the room is empty
    reached = 'storage'; bot.setActivity('leading the Orbis PQ: the storage');
    if (yield* room('in01', 920010300)) {
      for (let tries = 0; tries < 60 && at(920010300) && !pieces().includes(4001045); tries++) {
        yield* collect(brain, 4001045, 1, 20, { reach: 300 });
        if (!bot.mobs.list.size && !bot.drops.size) { yield* brain.waitFor(2); yield* eak(); }
      }
      yield* back();
    }
    // the lobby: the others put the day's record on the music player; Eak's box; its piece
    reached = 'lobby'; bot.setActivity('leading the Orbis PQ: the lobby');
    if (yield* room('in02', 920010400)) {
      const music = () => [...bot.reactors.values()].find((r) => r.id === MUSIC);
      for (let t = 0; t < 600 && at(920010400) && (music()?.state ?? 0) === 0;) t += yield* brain.waitFor(2);
      yield* eak();
      yield* collect(brain, 4001046, 1, 300, { reach: 300 });
      yield* back();
    }
    // the sealed room: three of the others on the platforms; Eak's word on each try; the box at the top
    reached = 'sealed room'; bot.setActivity('leading the Orbis PQ: the sealed room');
    if (yield* room('in03', 920010500)) {
      // (how many stand on each platform, as Eak counts them: three in all)
      const rects = brain.map.areas.map((a) => ({ x: a.x1, y: a.y1, w: a.x2 - a.x1, h: a.y2 - a.y1 }));
      const ok = yield* watchFor(brain, EAK, 920010500, () => occupancyCounts(brain, rects, 3), { most: 900, what: 'the platforms', done: (t) => /right combination/i.test(t), onAnswer: word });
      if (ok) yield* collect(brain, 4001047, 1, 300, { reach: 300 });
      yield* back();
    }
    // the lounge: 40 pieces from its four rooms
    reached = 'lounge'; bot.setActivity('leading the Orbis PQ: the lounge');
    if (yield* room('in04', 920010600)) {
      const ok = yield* collect(brain, LOUNGE_PIECE, 40, 1200, { reach: 300, roam: true });
      bot.log(`lounge: ${bot.count(LOUNGE_PIECE)}/40 pieces${ok ? '' : ' (not all)'}`);
      yield* eak();
      yield* back();
    }
    // the climb: two of the others up to the levers; Eak's word on each try; the box at the bottom
    reached = 'climb'; bot.setActivity('leading the Orbis PQ: the climb');
    if (yield* room('in05', 920010700)) {
      // (which levers are pushed: two)
      const levers = () => {
        const pushed = reactorsOf(bot, LEVER).sort((a, c) => Number(a.name || 0) - Number(c.name || 0)).map((r, i) => (r.state > 0 ? i + 1 : 0)).filter(Boolean);
        return { key: pushed.join(' '), valid: pushed.length === 2 };
      };
      const ok = yield* watchFor(brain, EAK, 920010700, levers, { most: 1200, what: 'levers', done: (t) => /right combination/i.test(t), onAnswer: word });
      if (ok) yield* collect(brain, 4001049, 1, 300, { reach: 300 });
      yield* back();
    }
    // the statue: every piece on its scar, then Eak takes the party to the garden
    reached = 'statue'; bot.setActivity('leading the Orbis PQ: the statue');
    if (!at(CENTER)) return { ok: false, reached, why: 'lost on the way back to the center tower' };
    bot.log(`statue pieces held: ${pieces().join(' ') || 'none'}`);
    const scars = () => [...bot.reactors.values()].filter((x) => SCARS(x.id)).sort((a, b) => a.y - b.y);
    for (let round = 0; round < 3 && !scars().every((x) => x.state >= 1); round++) {
      for (const r of scars()) {
        const st = r.kind.states[r.state];
        if (st?.type !== 100) continue;
        if (!bot.count(st.item)) {
          const d = [...bot.drops.values()].find((x) => x.id === st.item);
          if (!d) continue;
          yield* brain.walk(d.x, d.y, 6, 30); yield* brain.wait(0.3); bot.combat.pickup(d); yield* brain.wait(0.8);
          if (!bot.count(st.item)) continue;
        }
        yield* brain.workReactor(r, { until: () => r.state !== 0, most: 40 });
      }
    }
    if (!scars().every((x) => x.state >= 1)) return { ok: false, reached, why: 'the statue is not whole' };
    yield* eak();
    for (let t = 0; t < 10 && at(CENTER);) t += yield* brain.waitFor(1);
    // the garden: out of Papa Pixie's way, up by a pot, until the others bring the Root of Life; out with it
    reached = 'garden'; bot.setActivity('leading the Orbis PQ: the garden');
    if (at(GARDEN)) {
      yield* brain.walk(200, -338, 20, 60);
      const ok = yield* collect(brain, ROOT, 1, 1500, { reach: 300, fight: safe, before: finishBoss });
      if (!ok) return { ok: false, reached, why: 'no Root of Life from the garden' };
      for (let tries = 0; tries < 3 && at(GARDEN); tries++) yield* brain.takePortal('in00');
    }
    // Minerva: the root on her statue, her word, out to the prize
    reached = 'Minerva'; bot.setActivity('leading the Orbis PQ: Minerva');
    if (at(CENTER) && bot.count(ROOT)) {
      const r = [...bot.reactors.values()].find((x) => x.id === MINERVA_STATUE);
      if (r) yield* brain.workReactor(r, { until: () => this.minervaHere(brain), most: 60 });
      for (let t = 0; t < 10 && !this.minervaHere(brain);) t += yield* brain.waitFor(1);
      yield* brain.waitFor(rand(3, 5));
      yield* this.talkThrough(brain, MINERVA, CENTER);
    }
    // (the quest is cleared once Minerva is free: what is left is the prize, and a run cut short there counts as done)
    if (reached === 'Minerva' && brain.run) brain.run.cleared = true;
    if (at(CLEAR)) { reached = 'prize'; yield* this.talkThrough(brain, MINERVA, CLEAR); }
    const ok = !stageOf(brain.map.id) && (reached === 'prize' || reached === 'Minerva');
    return { ok, reached, why: ok ? 'cleared' : `ended at ${reached}` };
  },

  *run(brain, lead, s) {
    const bot = brain.bot;
    brain.noLoot = null;
    bot.setActivity(`Orbis PQ: ${s.stage}`);
    switch (s.stage) {
      case 'entrance': yield* this.entrance(brain, lead); break;
      case 'center': yield* this.center(brain, lead); break;
      case 'walkway': yield* this.gather(brain, lead, 920010200, WALKWAY_PIECE, 'piece'); break;
      case 'storage': yield* this.storage(brain, lead); break;
      case 'lobby': yield* this.lobby(brain, lead); break;
      case 'sealed': yield* this.sealed(brain, lead); break;
      case 'lounge': yield* this.lounge(brain, lead); break;
      case 'loungeRoom': yield* this.loungeRoom(brain, lead); break;
      case 'climb': yield* this.climb(brain, lead); break;
      case 'garden': yield* this.garden(brain, lead); break;
      case 'clear': yield* this.talkThrough(brain, MINERVA, 920011300); break;
      case 'exit': yield* this.talkThrough(brain, EAK, 920011200); break;
      default: yield* this.withLeader(brain, lead);
    }
  },

  /**
   * Has the leader gone on to another of the tower's maps (by the party list) than the one this stage goes with? Then
   * the stage is left for them: a lounge room goes with the lounge, and the lounge with its rooms.
   */
  apart(brain, lead) {
    const here = brain.map.id, m = brain.bot.party?.members?.find((x) => x.id === lead.id)?.map;
    if (!m || m === here || !stageOf(m)) return false;
    const pair = (a, b) => stageOf(a) === 'loungeRoom' && b === 920010600;
    return !pair(here, m) && !pair(m, here);
  },

  /** With the leader on this map until they (or we) leave it; what we carry for them handed over on the way. */
  *withLeader(brain, lead) {
    const bot = brain.bot, here = brain.map.id;
    for (const id of STATUE_PIECES) if (bot.count(id) > 0) yield* giveItems(brain, lead, id, 'statue piece');
    yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== here || (here === 920010100 && this.minervaHere(brain)) });
  },
  minervaHere(brain) { return [...brain.bot.npcs.values()].some((n) => n.id === MINERVA); },

  /** The center tower: with the leader; once Minerva is free, her word, and out to the prize. */
  *center(brain, lead) {
    if (this.minervaHere(brain)) { yield* this.talkThrough(brain, MINERVA, 920010100); return; }
    yield* this.withLeader(brain, lead);
  },

  /** An NPC's pages answered (yes, next) until it moves us on; tried a few times. */
  *talkThrough(brain, npc, mapId) {
    yield* brain.wait(rand(1.5, 4));
    for (let tries = 0; tries < 3 && brain.map.id === mapId; tries++) {
      let page = yield* brain.talkTo(npc, 60);
      for (let i = 0; page && i < 3 && brain.map.id === mapId; i++) page = yield* brain.answer(page, 1);
      yield* brain.wait(3);
    }
  },

  /** The entrance: the clouds' boxes broken, the Magic Clouds picked up and taken to the leader; up once Eak is back. */
  *entrance(brain, lead) {
    const bot = brain.bot, here = brain.map.id, mem = know(brain);
    // (a new run: what the last one found out is no good now)
    if (!mem.started || Date.now() - mem.started > 60 * 60000) { for (const k of Object.keys(mem)) delete mem[k]; mem.started = Date.now(); }
    brain.done = new Set();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === here) {
      // Eak back (he has taken the party up to the tower's door): through it, before wandering back down
      if ([...bot.npcs.values()].some((n) => n.id === EAK)) {
        bot.setActivity('OPQ: up into the tower');
        for (let tries = 0; tries < 3 && brain.map.id === here; tries++) if (yield* brain.takePortal('in00')) return;
        yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== here });
        continue;
      }
      // the leader gone on up: after them
      if (![...bot.others.values()].some((o) => o.id === lead.id)) { yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== here }); continue; }
      if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
      const box = nearest(reactorsOf(bot, CLOUD_BOX).filter((r) => !reactorDone(r) && !(r.skip > 1)), brain.body);
      if (bot.count(CLOUD) >= 5 || (bot.count(CLOUD) > 0 && !box)) { bot.setActivity('OPQ: clouds to the leader'); yield* giveItems(brain, lead, CLOUD, 'cloud'); continue; }
      if (box) { bot.setActivity('OPQ: cloud boxes'); if (!(yield* brain.breakReactor(box))) box.skip = (box.skip || 0) + 1; continue; }
      if (bot.combat.drops(3000, 3000).some((d) => d.id === CLOUD)) { yield* brain.loot(3000, 40, 3000, (d) => d.id === CLOUD); continue; }
      // (the broken boxes come back after a while)
      yield* brain.follow(lead.name, { leader: true, close: 130, until: () => brain.map.id !== here || bot.combat.drops(400).length > 0 || reactorsOf(bot, CLOUD_BOX).some((r) => !reactorDone(r) && !(r.skip > 1)) });
      yield {};
    }
  },

  /** A room of monsters whose drops the leader hands Eak: fought, picked up, taken to the leader. */
  *gather(brain, lead, mapId, itemId, word) {
    const bot = brain.bot, since = Date.now();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === mapId && !clearedSince(brain, since)) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
      const m = brain.pickMob();
      if (bot.count(itemId) >= 6 || (bot.count(itemId) > 0 && !m)) { bot.setActivity(`OPQ: ${word}s to the leader`); yield* giveItems(brain, lead, itemId, word); continue; }
      if (m) { bot.setActivity(`OPQ: fighting for ${word}s`); yield* brain.fight(m, 20); yield* brain.loot(350); continue; }
      if (bot.combat.drops(3000, 4000).some((d) => d.id === itemId)) { yield* brain.loot(3000, 40, 4000, (d) => d.id === itemId); continue; }
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== mapId || clearedSince(brain, since) || !!brain.pickMob() || bot.combat.drops(400).length > 0 });
      yield {};
    }
    yield* this.withLeader(brain, lead);
  },

  /**
   * The storage: the Cellion fought; what it drops put down on a box not yet opened (the box brings the next one, or
   * the statue's piece); everything on the floor picked up, as Eak wants the room empty.
   */
  *storage(brain, lead) {
    const bot = brain.bot, here = brain.map.id;
    yield* brain.wait(rand(1, 2));
    // (the box with the piece shows the stage's clear, but Eak still wants the floor empty: on until the party leaves)
    while (brain.map.id === here) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (bot.count(CELLION_KEY) > 0) {
        const box = nearest(reactorsOf(bot, STORAGE_BOXES).filter((r) => r.state === 0 && !(r.claimed > Date.now() - 20000)), brain.body);
        if (box) { box.claimed = Date.now(); bot.setActivity('OPQ: opening a storage box'); yield* brain.dropOnReactor(box, CELLION_KEY, 60); yield* brain.wait(rand(1, 2)); continue; }
      }
      if (bot.combat.drops(3000, 4000).length) { yield* brain.loot(3000, 40, 4000); continue; }
      if (yield* this.handPieces(brain, lead)) continue;
      const m = brain.pickMob();
      if (m) { bot.setActivity('OPQ: the Cellion'); yield* brain.fight(m, 25); yield* brain.loot(400); continue; }
      const openable = () => bot.count(CELLION_KEY) > 0 && reactorsOf(bot, STORAGE_BOXES).some((r) => r.state === 0 && !(r.claimed > Date.now() - 20000));
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== here || !!brain.pickMob() || bot.combat.drops(3000, 4000).length > 0 || openable() });
      yield {};
    }
  },

  /** A statue piece in the bag goes to the leader (true when there was one). */
  *handPieces(brain, lead) {
    const piece = STATUE_PIECES.find((id) => brain.bot.count(id) > 0);
    if (!piece) return false;
    brain.bot.setActivity('OPQ: the statue piece to the leader');
    yield* giveItems(brain, lead, piece, 'statue piece');
    return true;
  },

  /** The box a stage's answer brings (Eak moves it on from its first, empty state): broken for the piece inside. */
  *openedBox(brain, id) {
    const box = reactorsOf(brain.bot, id).find((r) => r.state >= 1 && !reactorDone(r) && !(r.skip > 2));
    if (!box) return false;
    brain.bot.setActivity('OPQ: the box with the statue piece');
    if (!(yield* brain.breakReactor(box, 40))) box.skip = (box.skip || 0) + 1;
    return true;
  },

  /**
   * The lobby: the record for the day (as the tower counts days) put on the music player; if it doesn't play, the
   * next day's tried, each record once by anyone in the party; then the box Eak brings, broken for the piece.
   */
  *lobby(brain, lead) {
    const bot = brain.bot, here = brain.map.id, mem = know(brain);
    mem.lpTried ??= new Set();
    const days = [new Date().getUTCDay(), new Date().getDay()];
    for (let d = 0; d < 7; d++) if (!days.includes(d)) days.push(d);
    const wanted = (d) => !mem.lpTried.has(d.id);
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === here) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (yield* this.openedBox(brain, STONE3)) continue;
      if (bot.combat.drops(3000, 1500).some(wanted)) { yield* brain.loot(3000, 40, 1500, wanted); continue; }
      if (yield* this.handPieces(brain, lead)) continue;
      const music = reactorsOf(bot, MUSIC)[0];
      if (music && music.state === 0) {
        // the day's record first (the tower's day as the server counts it, UTC on its machine, then this machine's),
        // fetched from its box when it isn't in hand; the next day's only once that one has been tried, or isn't to be
        // had (a party played five other days' records, holding them as they came out of the boxes, before today's)
        const day = days.find((d) => !mem.lpTried.has(LP_FIRST + d));
        const lp = day !== undefined && bot.count(LP_FIRST + day) > 0 ? LP_FIRST + day : null;
        if (day !== undefined && !lp) {
          const box = reactorsOf(bot, LP_BOX_FIRST + day).find((r) => !reactorDone(r) && !(r.skip > 1));
          if (box) { bot.setActivity('OPQ: the box with the day\'s record'); if (!(yield* brain.breakReactor(box, 40))) box.skip = (box.skip || 0) + 1; continue; }
          // (its box broken and the record not lying about: another of the party has it; a while, then the next day)
          if (!bot.combat.drops(3000, 1500).some((d) => d.id === LP_FIRST + day)) {
            (mem.lpWait ??= {})[day] ??= Date.now();
            if (Date.now() - mem.lpWait[day] > 20000) mem.lpTried.add(LP_FIRST + day);
          }
        }
        if (lp) {
          bot.setActivity('OPQ: a record on the music player');
          mem.lpTried.add(lp);
          yield* brain.dropOnReactor(music, lp, 60);
          // (the player takes it a few seconds after it lands)
          let w = 0; while (music.state === 0 && w < 8) w += yield {};
          if (music.state !== 0) brain.speak(chance(0.5) ? 'music is on, talk to eak' : 'music playing', { party: true });
          else bot.log(`the record ${lp} did not play`);
          continue;
        }
      }
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== here || reactorsOf(bot, STONE3).some((r) => r.state >= 1 && !reactorDone(r)) || bot.combat.drops(3000, 1500).some(wanted) });
      yield {};
    }
  },

  /**
   * The sealed room: three of the party's bots on the three platforms, as many on each as the next way of sharing
   * three out that fits everything the leader has said of the tries so far ("one right": exactly one platform has its
   * number; "none right"). The first of the three picks the try and says it; the other two take their places by it;
   * the leader is asked only once all three are inside their platforms' areas and every other bot is off them, and a
   * try only counts with the leader's word on it. Then the box at the top, broken for the piece.
   */
  *sealed(brain, lead) {
    const bot = brain.bot, here = brain.map.id, map = brain.map;
    const inside = (p, a) => p.x >= a.x1 && p.x <= a.x2 && p.y >= a.y1 && p.y < a.y2;
    // where to stand on each: a floor inside its area (one on the area's lower edge would leave you outside it)
    const spots = map.areas.map((a) => {
      const mid = (a.x1 + a.x2) / 2, xs = [];
      for (let x = a.x1 + 6; x <= a.x2 - 6; x += 4) xs.push(x);
      xs.sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid));
      for (const x of xs) {
        const f = map.fh.below(x, a.y1, a.y2 - a.y1);
        const y = f && Math.round(f.y1 + ((f.y2 - f.y1) * (x - f.x1)) / ((f.x2 - f.x1) || 1));
        if (f && inside({ x, y }, a)) return { x: Math.round(x), y };
      }
      return null;
    });
    const comps = [];
    for (let a = 0; a <= 3; a++) for (let b = 0; b + a <= 3; b++) comps.push([a, b, 3 - a - b]);
    const same = (c, d) => c.filter((n, i) => n === d[i]).length;
    const areaOf = (comp, j) => (j < comp[0] ? 0 : j < comp[0] + comp[1] ? 1 : 2);
    const botOf = (id) => [...(bot.service?.bots?.values?.() || [])].find((x) => x.charId === id);
    const mem = know(brain);
    mem.sealed ??= [];
    const since = Date.now();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === here) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (yield* this.openedBox(brain, STONE4)) continue;
      if (bot.combat.drops(3000, 2000).length) { yield* brain.loot(3000, 40, 2000); continue; }
      if (yield* this.handPieces(brain, lead)) continue;
      if (clearedSince(brain, since) || spots.length < 3 || spots.some((p) => !p)) {
        yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== here || reactorsOf(bot, STONE4).some((r) => r.state >= 1 && !reactorDone(r)) || bot.combat.drops(3000, 2000).length > 0 });
        yield {};
        continue;
      }
      const helpers = helpersHere(brain, lead), standers = helpers.slice(0, 3), me = standers.findIndex((m) => m.id === bot.charId);
      if (me < 0 || standers.length < 3) {
        // off the platforms: down by the way in
        const sp = map.portals.find((p) => p.pt === 0) || map.portalByName('st00');
        if (sp && Math.abs(brain.body.x - sp.x) + Math.abs(brain.body.y - sp.y) > 60) yield* brain.walk(sp.x, sp.y, 30, 40);
        yield* brain.wait(rand(2, 4));
        continue;
      }
      const first = me === 0;
      const tried = (c) => mem.sealed.some((h) => h.hint !== null && h.hint >= 0 && h.pick.join() === c.join());
      if (first) {
        // (answers that fit no way of sharing at all mean one was misheard: those go, and the tries start over)
        if (!comps.some((c) => mem.sealed.every((h) => fitsHint(h, c, same)))) { bot.log('the platforms\' answers fit nothing: starting over', 'warn'); mem.sealed = []; }
        const comp = comps.find((c) => !tried(c) && mem.sealed.every((h) => fitsHint(h, c, same))) || comps.find((c) => !tried(c)) || comps[0];
        const key = comp.join('-');
        if (mem.sealedTry?.key !== key) { mem.sealedTry = { key, comp }; brain.speak(`platforms ${key}`, { party: true, now: true }); }
      }
      // (the first one's try, as it said it in party chat: the others of another thread know it only from that)
      if (!first) {
        const said = [...(brain.partySaid || [])].reverse().find((x) => x.name === standers[0].name && x.at >= since && /^platforms \d-\d-\d$/.test(x.text));
        if (said) { const key = said.text.slice(10); if (mem.sealedTry?.key !== key) mem.sealedTry = { key, comp: key.split('-').map(Number) }; }
      }
      const cur = mem.sealedTry;
      if (!cur) { yield* brain.wait(1); continue; }
      const spot = spots[areaOf(cur.comp, me)];
      bot.setActivity(`OPQ: platforms ${cur.key}`);
      const there = yield* brain.walk(spot.x, spot.y, 6, 60);
      if (mem.sealedTry?.key !== cur.key) continue;   // (the try changed on the way)
      if (!there || !inside(brain.body, map.areas[areaOf(cur.comp, me)])) { bot.log(`could not get onto platform ${areaOf(cur.comp, me) + 1}`, 'warn'); yield* brain.wait(1); continue; }
      if (!first) {
        // in place: until the first of us moves on to another try, or the stage is cleared
        let w = 0; while (w < 90 && mem.sealedTry?.key === cur.key && !clearedSince(brain, since) && brain.map.id === here) w += yield {};
        continue;
      }
      // everyone where they should be (a real player among the three is taken at their word), every other bot off them
      const ready = () => standers.every((m, j) => { const o = botOf(m.id); return !o || (o.map?.id === here && o.body && inside(o.body, map.areas[areaOf(cur.comp, j)])); })
        && helpers.slice(3).every((m) => { const o = botOf(m.id); return !o || !o.body || !map.areas.some((a) => inside(o.body, a)); });
      let w = 0; while (!ready() && w < 45 && brain.map.id === here) w += yield {};
      if (!ready()) { bot.log(`not everyone is on the platforms for ${cur.key} yet`, 'warn'); continue; }
      yield* brain.wait(rand(1, 2));
      if (!ready()) continue;
      brain.speak(chance(0.5) ? 'ok check' : `${lead.name} check`, { party: true, now: true });
      // Eak's answer: the leader's word on it (a wrong shows on the map too), or the clear; only what is said after the
      // ask has gone out (it leaves within a second), as a late word on the last try must not count for this one
      const t0 = Date.now() + 1000;
      w = 0; while (w < 60 && leaderHint(brain, lead, t0) === null && !clearedSince(brain, t0) && brain.map.id === here) w += yield {};
      if (clearedSince(brain, t0) || brain.map.id !== here) continue;
      const hint = leaderHint(brain, lead, t0);
      // (no word, or one that says the try didn't count: the same try again)
      if (hint !== null && hint >= 0 && !tried(cur.comp)) mem.sealed.push({ pick: cur.comp, hint });
      else yield* brain.wait(3);
    }
  },

  /**
   * A climb of rows of portals where one in each row takes you up and the others back down: the row it stands at,
   * from where it is; the portal the party knows works there, or one nobody has found wrong yet; what happened kept
   * for the others (and now and then said in party chat). Until `atTop()`, or while `keepOn()`.
   */
  *portalPuzzle(brain, key, rows, atTop, keepOn = () => true) {
    const bot = brain.bot, mem = know(brain), K = (mem[key] ??= { good: {}, bad: {} }), unreach = new Set();
    for (let tries = 0; tries < 120 && !atTop() && keepOn(); tries++) {
      const b = brain.body;
      let row = -1, bd = Infinity;
      rows.forEach((names, i) => { for (const pn of names) { const p = brain.map.portalByName(pn); if (p && Math.abs(p.y - b.y) < 50) { const d = Math.abs(p.x - b.x); if (d < bd) { bd = d; row = i; } } } });
      if (row < 0) {
        // not at a row: the highest one it can walk to
        const nav = navFor(brain.map, b), reach = nav.reachable(nav.platformAt(b.fh));
        for (let i = rows.length - 1; i >= 0 && row < 0; i--) {
          if (rows[i].some((pn) => { const p = brain.map.portalByName(pn); const f = p && brain.map.fh.below(p.x, p.y - 8, 120); return f && reach.has(nav.platformAt(f)) && !unreach.has(pn); })) row = i;
        }
        if (row < 0) { bot.log(`no row of portals to walk to from ${Math.round(b.x)},${Math.round(b.y)}`, 'warn'); return false; }
      }
      const names = rows[row], bad = K.bad[row] || [];
      const pick = K.good[row] || names.find((pn) => !bad.includes(pn) && !unreach.has(pn)) || names.find((pn) => !unreach.has(pn));
      const p = pick && brain.map.portalByName(pick);
      if (!p) return false;
      bot.setActivity(`OPQ: the portals, row ${row + 1}`);
      if (!(yield* brain.walk(p.x, p.y, 6, 40)) && Math.abs(b.x - p.x) > 12) { unreach.add(pick); yield {}; continue; }
      yield* brain.wait(rand(0.2, 0.6));
      // in, holding the plan through the warp (the same map, a new place on it)
      const y0 = b.y, keep = brain.keepPlan;
      brain.keepPlan = true;
      try {
        bot.usePortal(p);
        let w = 0; while (Math.abs(b.y - y0) < 50 && w < 4) w += yield {};
        yield* brain.wait(rand(0.5, 1));
      } finally { brain.keepPlan = keep; }
      // (the right one always takes you up and a wrong one drops you down; one that does nothing at all is taken as a
      // wrong one too)
      if (Math.abs(b.y - y0) < 50) {
        bot.log(`the portal ${pick} did nothing`);
        if (!K.good[row] && Math.abs(b.x - p.x) <= 12) K.bad[row] = [...new Set([...bad, pick])];
        continue;
      }
      unreach.clear();
      if (b.y < y0 - 50) {
        if (!K.good[row]) { K.good[row] = pick; if (chance(0.5)) brain.speak(`row ${row + 1} is ${pick.slice(-1)}`, { party: true }); }
      } else if (!K.good[row]) K.bad[row] = [...new Set([...bad, pick])];
    }
    return atTop();
  },

  /**
   * The lounge: its four rooms shared out by name; a room whose door it can't walk to (the upper two) is reached by
   * the climb of portals first. Each room emptied, its pieces to the leader.
   */
  *lounge(brain, lead) {
    const bot = brain.bot, here = brain.map.id, list = ['in03', 'in00', 'in01', 'in02'], since = Date.now();
    brain.done ??= new Set();
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === here && !clearedSince(brain, since)) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (bot.combat.drops(400).length) { yield* brain.loot(400); continue; }
      if (bot.count(LOUNGE_PIECE) > 0) {
        bot.setActivity('OPQ: pieces to the leader');
        yield* giveItems(brain, lead, LOUNGE_PIECE, 'piece');
        if (bot.count(LOUNGE_PIECE) === 0) continue;
      }
      const helpers = helpersHere(brain, lead), n = Math.max(1, helpers.length), me = Math.max(0, helpers.findIndex((h) => h.id === bot.charId));
      const done = new Set(), busy = new Set();
      for (const o of bot.service?.bots?.values?.() || []) {
        if (o.party?.id !== bot.party?.id) continue;
        for (const id of o.brain?.done || []) done.add(id);
        if (o !== bot && stageOf(o.map?.id) === 'loungeRoom') busy.add(o.map.id);
      }
      const roomOf = (pn) => brain.map.portalByName(pn)?.tm;
      const left = list.filter((pn) => !done.has(roomOf(pn)));
      const next = left.find((pn) => list.indexOf(pn) % n === me % n) || left.find((pn) => !busy.has(roomOf(pn)));
      if (!next) { yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== here || clearedSince(brain, since) || bot.count(LOUNGE_PIECE) > 0 }); continue; }
      const door = brain.map.portalByName(next);
      const walkable = () => { const nav = navFor(brain.map, brain.body), from = nav.platformAt(brain.body.fh), f = brain.map.fh.below(door.x, door.y - 8, 120); return from !== undefined && !!f && nav.reachable(from).has(nav.platformAt(f)); };
      if (!walkable()) {
        // up the portals until its door can be walked to: a wrong one drops you by the lowest upper room's door, the
        // right two bring you up by the next (it gave up standing by the door, as the drop wasn't the top)
        yield* this.portalPuzzle(brain, 'lounge', LOUNGE_ROWS, walkable);
        if (!walkable()) { brain.done.add(roomOf(next)); bot.log(`gave up on the room at ${next}`, 'warn'); }
        continue;
      }
      bot.setActivity(`OPQ: to the room at ${next}`);
      if (!(yield* brain.takePortal(next))) { brain.done.add(roomOf(next)); continue; }
      return;   // (the room runs as its own stage; back here, this starts again)
    }
    yield* this.withLeader(brain, lead);
  },

  /** A lounge room: its monsters fought and its boxes broken, the pieces picked up, out again by its way back. */
  *loungeRoom(brain, lead) {
    const bot = brain.bot, here = brain.map.id;
    brain.done ??= new Set();
    yield* brain.wait(rand(0.8, 1.5));
    for (let w = 0; w < 3 && !bot.mobs.list.size && !bot.reactors.size; w++) yield* brain.wait(1);
    const boxes = () => reactorsOf(bot, ROOM_BOX).filter((r) => !reactorDone(r) && !(r.skip > 1));
    for (let t = 0; brain.map.id === here && t < 80; t++) {
      if (this.apart(brain, lead)) break;
      if (bot.combat.drops(3000, 1500).length) { yield* brain.loot(3000, 30, 1500); continue; }
      const m = brain.pickMob();
      if (m) { bot.setActivity('OPQ: a lounge room'); yield* brain.fight(m, 25); yield* brain.loot(400); continue; }
      const box = nearest(boxes(), brain.body);
      if (box) { bot.setActivity('OPQ: a lounge room\'s boxes'); if (!(yield* brain.breakReactor(box, 30))) box.skip = (box.skip || 0) + 1; continue; }
      break;
    }
    if (brain.map.id !== here) return;
    if (!bot.mobs.list.size && !boxes().length) brain.done.add(here);
    else bot.log(`left a room with ${bot.mobs.list.size} monsters and ${boxes().length} boxes`, 'warn');
    if (yield* brain.takePortal('out00')) return;
    yield* brain.wait(3);
  },

  /**
   * The climb: two of the party's bots up the portals to the levers; there, the pair of levers pushed that fits what
   * the leader has said of the tries so far ("one right", "none right"), the others let back; the rest stay with the
   * leader. Then the box at the bottom, broken for the piece.
   */
  *climb(brain, lead) {
    const bot = brain.bot, here = brain.map.id, since = Date.now(), mem = know(brain);
    const pairs = [];
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) pairs.push([i, j]);
    const same = (p, q) => p.filter((x) => q.includes(x)).length;
    mem.levers ??= [];
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === here) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (yield* this.openedBox(brain, STONE6)) continue;
      if (bot.combat.drops(600, 400).length) { yield* brain.loot(600, 12, 400); continue; }
      if (yield* this.handPieces(brain, lead)) continue;
      const climbers = helpersHere(brain, lead).slice(0, 2), mine = climbers.some((m) => m.id === bot.charId);
      if (!mine || clearedSince(brain, since)) {
        yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== here || reactorsOf(bot, STONE6).some((r) => r.state >= 1 && !reactorDone(r)) || bot.combat.drops(600, 400).length > 0 });
        continue;
      }
      const levers = reactorsOf(bot, LEVER).sort((a, c) => Number(a.name || 0) - Number(c.name || 0));
      if (levers.length < 5) { yield* brain.wait(2); continue; }
      const topY = Math.min(...levers.map((r) => r.y));
      if (brain.body.y > topY + 120) {
        const climbing = () => helpersHere(brain, lead).slice(0, 2).some((m) => m.id === bot.charId);
        if (!(yield* this.portalPuzzle(brain, 'climb', CLIMB_ROWS, () => brain.body.y < topY + 120, climbing))) yield* brain.wait(2);
        continue;
      }
      // at the levers: the first climber pushes, the other keeps by
      if (climbers[0].id !== bot.charId) { yield* brain.wait(2); continue; }
      const tried = (pr) => mem.levers.some((h) => h.hint !== null && h.hint >= 0 && h.pick.join() === pr.join());
      if (!pairs.some((pr) => mem.levers.every((h) => fitsHint(h, pr, same)))) { bot.log('the levers\' answers fit nothing: starting over', 'warn'); mem.levers = []; }
      const pair = pairs.find((pr) => !tried(pr) && mem.levers.every((h) => fitsHint(h, pr, same))) || pairs.find((pr) => !tried(pr)) || pairs[0];
      bot.setActivity(`OPQ: levers ${pair.map((x) => x + 1).join(' and ')}`);
      for (let i = 0; i < 5; i++) {
        const r = levers[i], want = pair.includes(i) ? 1 : 0;
        for (let tries = 0; tries < 3 && (r.state > 0 ? 1 : 0) !== want; tries++) { const was = r.state; yield* brain.workReactor(r, { until: () => r.state !== was, most: 15 }); }
      }
      const pushed = levers.map((r, i) => (r.state > 0 ? i : -1)).filter((i) => i >= 0);
      if (pushed.join() !== pair.join()) { bot.log(`levers: wanted ${pair.map((x) => x + 1)}, pushed ${pushed.map((x) => x + 1)}`, 'warn'); continue; }
      brain.speak(`levers ${pair.map((x) => x + 1).join(' ')}, ${chance(0.5) ? 'ok check' : `${lead.name} check`}`, { party: true, now: true });
      const t0 = Date.now() + 1000;   // (only the word after this ask)
      let w = 0; while (w < 75 && leaderHint(brain, lead, t0) === null && !clearedSince(brain, t0) && brain.map.id === here) w += yield {};
      if (clearedSince(brain, t0) || brain.map.id !== here) continue;
      const hint = leaderHint(brain, lead, t0);
      if (process.env.VB_DEBUG) bot.log(`debug: levers ${pair.map((x) => x + 1)} -> ${hint}`);
      if (hint !== null && hint >= 0 && !tried(pair)) mem.levers.push({ pick: pair, hint });
      else yield* brain.wait(4);
    }
  },

  /**
   * Is it time to call Papa Pixie with the Dark Nependeath's drop? Once only, by one bot (each call clears the garden and
   * brings a new Papa Pixie, and the pots bring no more monsters after the first); again only when the last one is
   * gone and nobody has his drop: what the others hold is kept for that. (With nothing kept, the garden grows again:
   * `gardenAgain`.)
   */
  callPixie(brain, rootPot) {
    const bot = brain.bot, mem = know(brain);
    if (!rootPot || rootPot.state !== 0) return false;
    if (!mem.pixieCalled) return true;
    if (Date.now() - mem.pixieCalled < 25000) return false;
    const boss = [...bot.mobs.values()].some((m) => m.kind?.boss);
    const held = [...(bot.service?.bots?.values?.() || [])].some((o) => o.party?.id === bot.party?.id && o.count?.(PIXIE_DROP) > 0);
    const lying = [...bot.drops.values()].some((d) => d.id === PIXIE_DROP);
    return !boss && !held && !lying;
  },

  /**
   * Papa Pixie gone without leaving his seed anywhere: the server grows the garden again, its used pots made new. Seen
   * by a pot that had taken a seed standing empty again; seeds, and a new call, are wanted once more.
   */
  gardenAgain(brain) {
    const bot = brain.bot, mem = know(brain), used = (mem.potsUsed ??= {});
    if ([...bot.mobs.values()].some((m) => m.kind?.boss)) return false;
    let again = false;
    for (const r of reactorsOf(bot, (id) => POTS.includes(id))) {
      if (r.state > 0) used[r.oid] = true;
      else if (used[r.oid] && mem.pixieCalled) again = true;
    }
    if (!again) return false;
    mem.pixieCalled = 0; mem.potsUsed = {};
    bot.log('the garden grows again: seeds, and Papa Pixie once more');
    return true;
  },

  /**
   * The garden: the Nependeaths fought for their seeds, a seed into each pot not yet sown (a Nependeath comes up, or a
   * Dark one); the Dark Nependeath's drop into one of the pots' other reactors brings Papa Pixie; his drop into the
   * last pot, which is then broken for the Root of Life; the root to the leader.
   */
  *garden(brain, lead) {
    const bot = brain.bot, here = brain.map.id, mem = know(brain);
    yield* brain.wait(rand(1, 2));
    while (brain.map.id === here) {
      if (this.apart(brain, lead)) { yield* this.withLeader(brain, lead); return; }
      if (bot.count(ROOT) > 0) { bot.setActivity('OPQ: the Root of Life to the leader'); yield* giveItems(brain, lead, ROOT, 'root'); continue; }
      this.gardenAgain(brain);
      const rootPot = reactorsOf(bot, ROOT_POT)[0];
      if (rootPot && rootPot.state >= 1 && !reactorDone(rootPot) && !(rootPot.skip > 2)) { bot.setActivity('OPQ: the root pot'); if (!(yield* brain.breakReactor(rootPot, 40))) rootPot.skip = (rootPot.skip || 0) + 1; continue; }
      if (bot.count(PIXIE_DROP) > 0 && rootPot && rootPot.state === 0) { bot.setActivity('OPQ: Papa Pixie\'s drop in the pot'); yield* brain.dropOnReactor(rootPot, PIXIE_DROP, 60); yield* brain.wait(6); continue; }
      if (bot.count(DARK_DROP) > 0 && this.callPixie(brain, rootPot)) {
        const pot = nearest(reactorsOf(bot, PIXIE_POT).filter((r) => r.state === 0 && !(r.claimed > Date.now() - 15000)), brain.body);
        if (pot) {
          pot.claimed = Date.now(); mem.pixieCalled = Date.now();
          bot.setActivity('OPQ: calling Papa Pixie');
          brain.speak(chance(0.5) ? 'calling papa pixie' : 'pixie coming', { party: true });
          yield* brain.dropOnReactor(pot, DARK_DROP, 60); yield* brain.wait(6); continue;
        }
      }
      const boss = [...bot.mobs.values()].find((m) => m.kind?.boss && !bot.combat.deadly(m));
      if (boss) {
        // (Papa Pixie: in at good health, as his blows and his summons take a lot; under half, a step back from him to
        // drink before going in again)
        const hpPart = bot.stats.maxHp ? bot.stats.hp / bot.stats.maxHp : 1;
        if (hpPart < 0.5 && Math.abs(boss.x - brain.body.x) < 300) {
          bot.setActivity('OPQ: stepping back from Papa Pixie');
          const away = brain.spotNear(brain.body.x + (boss.x > brain.body.x ? -320 : 320), brain.body.y, 60);
          if (away) yield* brain.walk(away.x, away.y, 20, 4);
          yield* brain.wait(1.5);
          continue;
        }
        if (hpPart < 0.7) { bot.setActivity('OPQ: healing up for Papa Pixie'); yield* brain.wait(1); continue; }
        const m = brain.pickMob((x) => x === boss) || brain.pickMob();
        if (m) { bot.setActivity(m.kind?.boss ? 'OPQ: Papa Pixie' : 'OPQ: Papa Pixie\'s summons'); yield* brain.fight(m, 30); yield* brain.loot(450); continue; }
      }
      // (once Papa Pixie has been called the pots bring nothing more until the garden grows again: seeds are no use till
      // then)
      if (bot.count(SEED) > 0 && !mem.pixieCalled) {
        const pot = nearest(reactorsOf(bot, (id) => POTS.includes(id)).filter((r) => r.state === 0 && !(r.claimed > Date.now() - 15000)), brain.body);
        if (pot) { pot.claimed = Date.now(); bot.setActivity('OPQ: a seed in a pot'); yield* brain.dropOnReactor(pot, SEED, 60); yield* brain.wait(rand(1, 2)); continue; }
      }
      if (bot.combat.drops(1500, 1500).length) { yield* brain.loot(1500, 30, 1500); continue; }
      const m = brain.pickMob();
      if (m) { bot.setActivity(m.kind?.boss ? 'OPQ: Papa Pixie' : 'OPQ: the garden'); yield* brain.fight(m, 30); yield* brain.loot(450); continue; }
      const sowable = () => bot.count(SEED) > 0 && !mem.pixieCalled && reactorsOf(bot, (id) => POTS.includes(id)).some((r) => r.state === 0 && !(r.claimed > Date.now() - 15000));
      yield* brain.follow(lead.name, { leader: true, close: 140, until: () => brain.map.id !== here || !!brain.pickMob() || bot.combat.drops(1500, 1500).length > 0 || sowable() });
      yield {};
    }
  },
};

registerPq(opq);
export default opq;
