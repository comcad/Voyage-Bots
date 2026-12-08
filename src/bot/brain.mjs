/**
 * How a bot behaves. A brain runs one plan at a time as a generator: each step it yields the keys to hold, and is given
 * the step's length back, so a plan reads as a story ("walk there, wait a bit, maybe sit"). Talking runs beside it, on
 * timers, so a bot answers while it walks. Roles are brains: the townsperson here; the grinder and the party-quest
 * helper in their own files.
 */
import { navFor } from '../world/nav.mjs';
import { getMap, mapName } from '../world/maps.mjs';
import { mapInfo } from '../world/mapinfo.mjs';
import { voyage, canWalk, gateTo, AFLOAT } from '../world/ships.mjs';
import { mobKind } from '../world/mobs.mjs';
import { line, answer, asks, proposes, nameIn, shout, TALK_X } from './chat.mjs';
import { stockValue } from './market.mjs';
import { styled, voiceOf, habitsOf } from './voice.mjs';
import { useScroll } from './upgrade.mjs';
import { nextRole, stintFor, WHY, marketFull, hangoutsShort } from './day.mjs';
import { routeBetween, inFm, portalIndex, wayFailed, wayWorked, wayDead, wayCut } from '../world/route.mjs';
import { pqFor, pqByKey } from '../pq/index.mjs';
import { teleportOf } from './buffs.mjs';
import { an, brokeForPq } from './runs.mjs';
import { jobStep } from '../world/jobs.mjs';
import { TOWN_SCROLLS, scrollTakes } from '../world/scrolls.mjs';
import { itemName } from '../world/items.mjs';
import { noteTrouble } from '../world/trouble.mjs';

const FM_ENTRANCE = 910000000;
export const rand = (a, b) => a + Math.random() * (b - a);
export const chance = (p) => Math.random() < p;
export const pick = (list) => list[Math.floor(Math.random() * list.length)];
/** A word in party chat on leaving a party that has had its day. */
const PARTY_BYE = ['gtg cya', 'ima head off, cya', 'leaving pt, cya', 'cya guys', 'gotta go, ty for the pt', 'k im off, gl'];
/** How many can train on a map without getting in each other's way: about one to every five monster spawns, 3 to 10. */
export const roomOn = (map) => Math.max(3, Math.min(10, Math.round((map?.mobSpawns?.length || 0) / 5)));

export class Brain {
  constructor(bot) {
    this.bot = bot;
    this.gen = null;
    this.talkedTo = new Map();     // name -> when this bot last answered them
    this.busyUntil = 0;
    this.chatQueue = [];           // lines said to it by the person it stopped to talk with, not yet answered
    this.convoGen = null;
  }

  get body() { return this.bot.body; }
  get map() { return this.bot.map; }
  get settings() { return this.bot.service?.settings || {}; }
  /** 0.2 (quiet) to 2 (busy): how often bots do and say things (the page's "how busy"). */
  get busy() { return Math.max(0.2, Math.min(2, Number(this.settings.busy) || 1)); }

  /** The step: the plan's keys for it, a new plan when the last one ends. */
  tick(dt) {
    // (a person walking by looked at a few times a second at most)
    const now = Date.now();
    if (now > (this.noticeAt || 0)) { this.noticeAt = now + rand(1200, 1800); this.noticePeople(now); }
    // (the party it is in looked at now and then: one with nothing left to it is left)
    if (now > (this.partyAt || 0)) { this.partyAt = now + rand(15000, 30000); this.partyKeep(now); }
    // (a line it is typing: it stands where it is until it is sent, its plan waiting, as a player's keys go to the
    // chat box meanwhile)
    if (this.saying?.length && this.typing(now)) return {};
    // (the first plan after logging in: what it was doing when it logged out, if its role takes that up again)
    if (!this.gen && !this.resumed) { this.resumed = true; this.gen = this.resume?.() || null; }
    if (!this.gen) this.gen = this.offExit() || this.main();
    const g = this.gen, r = g.next(dt);
    // (a plan that ended by handing over to another, as a talk that ends in "omw" does, leaves that one in hand)
    if (r.done) { if (this.gen === g) this.gen = null; return {}; }
    return r.value || {};
  }

  /** Drops the plan in hand for another (no longer standing about, whatever it was doing). */
  switchTo(gen) { this.bot.walker?.stop(); this.gen = gen; this.idleUntil = 0; }
  /**
   * Its lasting task, kept with the bot so that one logging out and back in carries on with it: { kind (go, follow,
   * train, trainWith, grind), map or name, until }, or null once done. Roles take it up again in `resume`.
   */
  remember(doing) {
    this.bot.def.doing = doing ? { ...doing, at: Date.now() } : null;
    this.bot.service?.store?.save?.();
  }
  /** A new map ends the plan in hand, unless it is one that goes from map to map (travel, following). */
  mapChanged() { if (!this.keepPlan) this.gen = null; }

  *main() { yield* this.wait(1); }
  /**
   * Left on a party quest's way-out map with no run to be on (a restart that catches it in the quest brings it back in
   * there, in whatever role its day has it at, and the map has no portal): out by the quest's own way, its NPC. Null
   * anywhere else, and for those whose role is the quest.
   */
  offExit() {
    const bot = this.bot, map = this.map, pq = map ? pqFor(map.id) : null;
    if (!pq || pq.stage !== 'exit' || ['helper', 'leader'].includes(bot.def.role) || bot.def.joinRun) return null;
    const brain = this;
    return (function* () {
      bot.setActivity('leaving the party quest');
      yield* pq.run(brain, null);
      // (still there: a while before the next try)
      if (brain.map === map) yield* brain.wait(rand(20, 40));
      else bot.log(`left ${map.name} by its NPC`);
    })();
  }

  // ---------------------------------------------------------------- plan pieces
  *wait(sec) { let t = 0; while (t < sec) t += yield {}; }
  /**
   * Waiting about where it is, as a player does on a deck or at a gate: mostly still; now and then a turn, a hop, a
   * crouch, or a few steps along the floor.
   */
  *linger(sec) {
    const map = this.map;
    for (let t = 0; t < sec && this.map === map;) {
      const step = Math.min(sec - t, rand(2, 6));
      yield* this.wait(step); t += step;
      const b = this.body, r = Math.random();
      if (!b || b.dead || !b.fh || b.ladder || b.seat || this.map !== map) continue;
      if (r < 0.12) yield* this.face(b.x + (b.facingRight ? -1 : 1));
      else if (r < 0.2) { yield { jump: true }; yield* this.wait(0.8); t += 0.8; }
      else if (r < 0.25) { for (let c = 0, d = rand(0.8, 2); c < d;) c += yield { down: true }; }
      else if (r < 0.33) { const s = this.spotNear(b.x, b.y, 120); if (s) { const t0 = b.now; yield* this.walk(s.x, s.y, 10, 5); t += (b.now - t0) / 1000; } }
    }
  }
  /** Walks to (x, y); true once there, false when there is no way. */
  *walk(x, y, near = 8, most = 90) {
    const w = this.bot.walker, map = this.map;
    this.walkingTo = { x: Math.round(x), y: Math.round(y), at: Date.now() };
    if (!w.goTo(x, y, near)) return false;
    let t = 0, dt = 1 / 30, paused = this.pausedAt || 0, lookAt = 0, fights = 0;
    // (one whose habit it is hops along as it walks, about town: on a long level stretch, now and then)
    const habit = this.hopHabit ?? habitsOf(this.bot).hop, hops = habit && !this.onField() && !pqFor(map.id) && !AFLOAT.has(map.id);
    let hopAt = hops ? rand(...habit) * 0.5 : Infinity, hopDir = 0, blinkAt = rand(0.5, 1.5);
    // (on again after a stop only on the same map: one that died meanwhile is back in town, where the point means nothing)
    const goOn = () => this.bot.walker === w && this.map === map && this.body && !this.body.dead && w.goTo(x, y, near);
    for (;;) {
      let foe = null, tired = false;
      while (w.state === 'walking' && t < most && this.map === map) {
        let keys = w.tick(dt);
        // (a magician with Teleport blinks along a long stretch, a step of its range at a time, as players do)
        if (!hopDir && t >= blinkAt) { blinkAt = t + 0.3; if (this.blink(w)) { blinkAt = t + rand(0.75, 1.6); keys = {}; } }
        // (in the air off a hop, carried on the way it was going; back on a floor, the walk as it was)
        if (hopDir) { if (this.body.fh || this.body.ladder) hopDir = 0; else keys = { dir: hopDir }; }
        else if (t >= hopAt && w.canHop()) { hopDir = Math.sign(this.body.vx); hopAt = t + rand(...habit); keys = { dir: hopDir, jump: true }; }
        // (a few times a second: a monster in the way is fought off, not walked through; low with no potions, a stop
        // to get its HP back)
        if (t >= lookAt) {
          lookAt = t + 0.25;
          if ((tired = this.needsRest())) break;
          if (fights < 6 && (foe = this.inTheWay(keys.dir))) break;
        }
        dt = yield keys; t += dt;
      }
      if (tired) {
        w.stop();
        yield* this.restUp();
        if (goOn()) continue;
        break;
      }
      if (foe) {
        fights++;
        w.stop();
        yield* this.fendOff(foe);
        if (goOn()) continue;
        break;
      }
      // (stopped on the way to talk with someone: on again once the talk is over)
      if (w.state !== 'arrived' && t < most && (this.pausedAt || 0) > paused) { paused = this.pausedAt; if (goOn()) continue; }
      break;
    }
    if (w.state === 'walking') w.stop();
    return w.state === 'arrived' && this.map === map;
  }
  /**
   * Low on HP with no potions to drink, out on a field: a stop to get its HP back before going on (not again for three
   * minutes after one, nor in a town, a party quest or on a rope).
   */
  needsRest() {
    const bot = this.bot, s = bot.stats, m = this.map, b = this.body;
    if (!s.maxHp || s.hp >= s.maxHp * 0.5 || !m || !b || b.dead || !b.fh || b.ladder || m.town || pqFor(m.id)) return false;
    if (Date.now() - (this.restedAt || 0) < 3 * 60000 || (bot.combat?.potionCount?.() ?? 1) > 0) return false;
    return true;
  }
  /**
   * Getting its HP back where it stands, as a player with no potions sits it out: still (on its chair if it has one)
   * until most of it is back (standing still gives back little: fifteen minutes at most); a monster that comes at it
   * is fought off.
   */
  *restUp() {
    const bot = this.bot, s = bot.stats, c = bot.combat, was = bot.activity;
    this.restedAt = Date.now();
    bot.setActivity('out of potions: getting its HP back');
    const chair = c.find(3, (id) => Math.floor(id / 10000) === 301);
    let seated = false;
    for (let t = 0; t < 900 && s.hp < s.maxHp * 0.8 && c.potionCount() === 0 && this.body && !this.body.dead;) {
      const foe = c.hitBy && this.body.now - c.hitBy.at < 2000 ? bot.mobs.get(c.hitBy.oid) : null;
      if (foe) { if (seated) { bot.ch?.cancelChair(-1); seated = false; } yield* this.fendOff(foe, 8); yield* this.wait(0.5); t += 1; continue; }
      if (!seated && chair && this.body.fh && !this.body.vx) { bot.ch?.useChair(chair.id); seated = true; }
      yield* this.wait(1); t += 1;
    }
    if (seated) bot.ch?.cancelChair(-1);
    this.restedAt = Date.now();
    if (was) bot.setActivity(was);
  }
  /**
   * Whether it fights off monsters in its way as it walks: on a field with monsters about, with something to attack
   * with, and not in a party quest's or a boss's map (those plans fight as they need), nor with little HP and no
   * potions left (then it hurries on).
   */
  defendsOnTheWay() {
    const bot = this.bot, b = this.body, m = this.map;
    if (!m || !b || b.dead || !b.fh || b.ladder || !bot.mobs?.size || m.town || inFm(m.id) || AFLOAT.has(m.id) || pqFor(m.id)) return false;
    const s = bot.stats, c = bot.combat;
    if (!c?.style()) return false;
    if (s.maxHp && s.hp < s.maxHp * 0.5 && c.potionCount() === 0) return false;
    for (const mob of bot.mobs.values()) if (mob.kind.boss) return false;
    return true;
  }
  /**
   * A monster in its way as it walks (going `dir`): its body starting close ahead (a swing's reach and a bit, further
   * for one that shoots), level with it and nothing in between; or one that has just hurt it, close by. One with a body
   * that hurts, that it isn't keeping clear of, and that a few of its attacks bring down. The nearest, or null.
   */
  inTheWay(dir) {
    if (!this.defendsOnTheWay()) return null;
    const bot = this.bot, b = this.body, c = bot.combat, s = c.style();
    const way = dir || (b.facingRight ? 1 : -1), ranged = s.kind === 'ranged' || s.kind === 'magic', ahead = ranged ? 200 : 90;
    const hurt = c.hitBy && b.now - c.hitBy.at < 3000 ? c.hitBy.oid : null;
    let best = null, bd = Infinity;
    for (const m of bot.mobs.values()) {
      if (!m.kind.bodyAttack || c.deadly(m)) continue;
      const mb = m.box();
      if (!(Math.max(mb.top, b.y - 70) < Math.min(mb.bottom, b.y + 10))) continue;
      const gap = way > 0 ? mb.left - b.x : b.x - mb.right;
      const d = Math.abs(m.x - b.x);
      if (!(gap < ahead && gap > -40) && !(m.oid === hurt && d < 160)) continue;
      if (d >= bd || c.hitsToKill(m) > 12 || c.blockedTo(m)) continue;
      best = m; bd = d;
    }
    return best;
  }
  /**
   * Fights off a monster in its way, as a player passing through does: turned to it, attacking whenever it can, a step
   * or two closer when it is out of reach; for a few seconds at most, and not after it once it has gone off.
   */
  *fendOff(m, most = 10) {
    const bot = this.bot, c = bot.combat, w = bot.walker;
    let t = 0;
    while (t < most && bot.mobs.get(m.oid) && this.body && !this.body.dead) {
      const b = this.body, s = c.style();
      if (!s) break;
      // (thrown into the air by a blow: down again first)
      if (!b.fh || b.ladder) { t += yield {}; continue; }
      const ranged = s.kind === 'ranged' || s.kind === 'magic', dx = m.x - b.x;
      // (gone off, or behind a wall now: no longer in the way)
      if (Math.abs(dx) > (ranged ? 320 : 200) || Math.abs(m.y - b.y) > 80 || c.blockedTo(m)) break;
      if ((dx > 0) !== b.facingRight && Math.abs(dx) > 4) { yield* this.face(m.x); t += 0.07; continue; }
      if (c.targets(s.kind, 6).includes(m)) {
        if (c.ready) {
          if (chance(0.15)) { const p = rand(0.1, 0.4); yield* this.wait(p); t += p; }
          c.swing();
        }
        t += yield {};
        continue;
      }
      // out of reach (or behind a wall for a shot): a step closer on its floor
      // (one swinging stands with the monster's near side toward the end of its reach, out of the way of its body)
      const side = Math.sign(b.x - m.x) || 1, mb = m.box(), swing = Math.max(70, s.data?.range || 0), gap = rand(swing - 30, swing - 12);
      const tx = ranged ? m.x + side * rand(110, 200) : side < 0 ? mb.left - gap : mb.right + gap;
      if (!w.goTo(tx, m.y, 10)) break;
      let u = 0, dt = 1 / 30;
      while (w.state === 'walking' && u < 0.8) { dt = yield w.tick(dt); u += dt; t += dt; }
      if (w.state === 'walking') w.stop();
      if (u === 0) t += yield {};
    }
    if (w.state === 'walking') w.stop();
    const killed = !bot.mobs.get(m.oid);
    // (said once a map, not at every monster)
    if (killed && this.map && this.foughtOn !== this.map.id) { this.foughtOn = this.map.id; bot.log(`fought off a monster in its way on ${this.map.name}`); }
    if (killed) yield* this.wait(rand(0.3, 0.7));
    return killed;
  }
  /**
   * Goes to another map through its portals, walking to each and taking it; over the sea by ship (voyage) where there
   * is no way on foot. True once there.
   */
  *travel(target, avoid = this.settings.keepOut || []) {
    target = Number(target);
    this.travellingTo = target;
    const keep = this.keepPlan;
    this.keepPlan = true;
    try {
      // (aboard, as one back in the game in a waiting room or on a deck: carried on to the ride's end first)
      for (let t = 0, s; (s = AFLOAT.get(this.map.id)) && this.map.id !== target && t < 1500 && this.bot.state === 'online'; t += 2) {
        this.bot.setActivity(`on ${s.name}`);
        yield* this.wait(2);
      }
      if (this.map.id === target) return true;
      // (the Free Market is busiest on channel 1: in there on that one, as players are, when it can change)
      if (inFm(target) && this.bot.channel !== 0) yield* this.toChannel(0, 'the Free Market is busiest on channel 1');
      // (maps it keeps dying on: round them for a while, where there is another way)
      const shy = this.shyOf();
      // (a return scroll it carries that saves it a dangerous or long walk: read first, and on from where it lands)
      const scroll = this.scrollFor(target, [...avoid, ...shy]);
      if (scroll) yield* this.readScroll(scroll);
      if (this.map.id === target) return true;
      for (let hops = 0; hops < 40 && this.map.id !== target; hops++) {
        // (portals of this map the ways round it don't lead to from where it stands are left out: see canReach)
        const shut = this.shutHere();
        let route = routeBetween(this.map.id, target, [...avoid, ...shy].filter((m) => m !== target && m !== this.map.id), 40, this.bot.def.fmFrom, shut, true);
        if (shut.size) {
          const open = routeBetween(this.map.id, target, [...avoid, ...shy].filter((m) => m !== target && m !== this.map.id), 40, this.bot.def.fmFrom, null, true);
          // (no way but by portals it can't get to from where it stands. With none of the map's portals in reach it
          // is boxed in: out of there first, as a player would get out, and planned again from wherever that leaves
          // it. With others in reach it is only this trip that has no way: left, and said once in a while)
          if (open?.length && !route?.length) {
            if (this.boxedIn()) { if (yield* this.wayOut()) continue; return false; }
            const said = `${this.map.id}>${target}`;
            if (this.shutSaid !== said || Date.now() - (this.shutSaidAt || 0) > 10 * 60000) {
              this.shutSaid = said; this.shutSaidAt = Date.now();
              this.bot.log(`no way from where it stands on ${this.map.name} to ${mapName(target)}: the portal${shut.size === 1 ? '' : 's'} ${[...shut].map((k) => k.split(':')[1]).join(', ')} out of reach`, 'warn');
            }
            return false;
          }
        }
        // (in the Free Market not knowing where it came in from, as one in it since before that was noted: out the way
        // the server lets it out, and planned again from wherever that is)
        if (!route?.length && inFm(this.map.id) && !inFm(target) && !this.bot.def.fmFrom) {
          const exit = portalIndex().get(FM_ENTRANCE)?.find((p) => p.script === 'market00');
          route = this.map.id === FM_ENTRANCE ? (exit ? [{ map: FM_ENTRANCE, portal: exit }] : null) : routeBetween(this.map.id, FM_ENTRANCE);
        }
        // (a way round maps it keeps dying on that leads through tougher monsters than theirs, as round an easy field it
        // died on with no potions by way of a dungeon: the plain way after all, healed up first)
        // (with too few potions to live through them, not by way of maps whose monsters could take it down in a few
        // touches: round them where there is a way; else potions first, when it can buy them; else not for now)
        const danger = this.dangerFor();
        if (route?.length && (this.bot.combat?.potionCount?.() ?? 99) < 20 && route.some((h) => h.portal.tm !== target && danger(h.portal.tm))) {
          const round = this.safeRoute(this.map.id, target, [...avoid, ...shy], shut);
          if (round?.length) route = round;
          else if (this.restock && (this.bot.meso || 0) > 2000 && Date.now() - (this.deadlyShopAt || 0) > 10 * 60000) {
            this.deadlyShopAt = Date.now();
            this.bot.log(`the way to ${mapName(target)} goes through monsters that could kill it: potions first`);
            yield* this.restock();
            continue;
          } else {
            const said = `${this.map.id}>${target}`;
            if (this.deadlySaid !== said || Date.now() - (this.deadlySaidAt || 0) > 10 * 60000) {
              this.deadlySaid = said; this.deadlySaidAt = Date.now();
              this.bot.log(`not going to ${mapName(target)} for now: the way goes through monsters that could kill it, and it has too few potions for them`, 'warn');
            }
            return false;
          }
        }
        let braving = false;
        const hard = (r) => r.some((h) => h.portal.tm !== target && (this.risky(h.portal.tm) || this.wellAbove(h.portal.tm)));
        if (route?.length && shy.length && hard(route)) {
          const plain = routeBetween(this.map.id, target, avoid.filter((m) => m !== target && m !== this.map.id), 40, this.bot.def.fmFrom, shut, true);
          if (plain?.length && !hard(plain)) {
            const past = plain.filter((h) => shy.includes(h.portal.tm)).map((h) => getMap(h.portal.tm)?.name || h.portal.tm);
            if (!this.braved) this.bot.log(`going through ${past.join(', ')} after all: the way round has tougher monsters`, 'warn');
            this.braved = true; braving = true; route = plain;
          }
        }
        // (no way on foot: over the sea, by the ships, rides and gates it can pay for)
        if (!route?.length && !this.voyaging) {
          const went = yield* this.voyage(target, [...avoid, ...shy]);
          if (went !== null) return went;
        }
        // (the only way is through a map it keeps dying on: through it after all, healed up first, when it has the
        // potions to keep itself up on the way; with none, not for now)
        if (!route?.length) {
          const kept = shy.length && routeBetween(this.map.id, target, avoid.filter((m) => m !== target), 40, this.bot.def.fmFrom, shut, true);
          if (kept && (this.bot.combat?.potionCount?.() ?? 0) >= 20) {
            if (!this.braved) this.bot.log(`going through ${shy.map((m) => getMap(m)?.name || m).join(', ')} after all: the only way there`, 'warn');
            this.braved = true; braving = true; route = kept;
          } else if (kept && this.restock && (this.bot.meso || 0) > 2000 && Date.now() - (this.shyShopAt || 0) > 10 * 60000) {
            // (the only way is through it, with too few potions to brave it: potions bought first, then through)
            this.shyShopAt = Date.now();
            this.bot.log(`the only way is through ${shy.map((m) => getMap(m)?.name || m).join(', ')}: potions first`);
            yield* this.restock();
            continue;
          } else {
            // (said once in a while, not at every try)
            const said = `${this.map.id}>${target}`;
            if (this.shySaid !== said || Date.now() - (this.shySaidAt || 0) > 10 * 60000) { this.shySaid = said; this.shySaidAt = Date.now(); this.bot.log(kept ? `not going through ${shy.map((m) => getMap(m)?.name || m).join(', ')} again for now` : `no way from ${this.map.name} to map ${target}`, 'warn'); }
            return false;
          }
        }
        // (the ways round this map don't lead to that portal from where it stands, as on a map edited so, or off a
        // ledge with no way back up: another way out of the map, where there is one)
        const first = this.map.portalByName(route[0].portal.pn);
        if (first && !this.canReach(first)) { this.shutOff(first); continue; }
        // (little HP left, as after dying: well again first, before setting off through monsters; nearly all of it
        // before a map it keeps dying on)
        if (hops === 0 || braving) yield* this.readyFor(route, braving ? 0.9 : 0.6);
        if (!(yield* this.takePortal(route[0].portal.pn))) return false;
      }
      return this.map.id === target;
    } finally { this.keepPlan = keep; }
  }

  /**
   * A return scroll it carries that saves it the walk to `target`, as a player reads one to get back to town: where
   * there is no way on foot; where the walk goes through maps whose monsters could kill it (risky), or are all well
   * above its level, and the way on from where the scroll lands doesn't; where it has no potions left and the scroll
   * spares it most of the monsters on the way; or, out of town, where it cuts a long walk short. The one that leaves
   * the shortest way on: { id, to, why, rest }, or null.
   */
  scrollFor(target, avoid = this.keepAway()) {
    const bot = this.bot, here = this.map;
    if (!here || here.id === target || this.voyaging || inFm(here.id) || pqFor(here.id) || this.following || Date.now() < (this.noScrollUntil || 0)) return null;
    const held = TOWN_SCROLLS.filter((id) => bot.count(id) > 0);
    if (!held.length) return null;
    const keepOut = avoid.filter((m) => m !== target && m !== here.id);
    const walk = routeBetween(here.id, target, keepOut, 40, bot.def.fmFrom);
    // (on the way, and for the walk where it stands too: maps whose monsters could kill it in a few touches, and maps
    // whose monsters are all well above its level)
    const on = (r) => r.filter((h) => h.portal.tm !== target);
    const above = (id) => this.wellAbove(id);
    const risky = (r) => on(r).some((h) => this.risky(h.portal.tm)), tough = (r) => on(r).some((h) => above(h.portal.tm));
    const fields = (r) => on(r).filter((h) => !mapInfo(h.portal.tm)?.town).length;
    const walkRisky = !!walk && (this.risky(here.id) || risky(walk)), walkTough = !!walk && (above(here.id) || tough(walk));
    const dry = (bot.combat?.potionCount?.() ?? 99) < 5;
    let best = null;
    for (const id of held) {
      const to = scrollTakes(id, here);
      if (to === null) continue;
      const rest = to === target ? [] : routeBetween(to, target, keepOut.filter((m) => m !== to), 40);
      if (!rest) continue;
      const restRisky = risky(rest), restTough = tough(rest);
      const why = !walk ? 'no way there on foot'
        : walkRisky && !restRisky ? 'dangerous monsters on the way'
        : restRisky ? null
        : walkTough && !restTough ? 'monsters above its level on the way'
        : restTough ? null
        : dry && fields(walk) >= 2 && fields(rest) <= fields(walk) - 2 ? 'no potions for the walk'
        // (back from the hunting grounds, as a player reads one to get back to town; from a town it walks)
        : !here.town && walk.length >= 8 && rest.length <= walk.length - 6 ? 'a long walk'
        : null;
      if (why && (!best || rest.length < best.rest)) best = { id, to, why, rest: rest.length };
    }
    return best;
  }
  /** Reads a return scroll ({ id, to, why }); true once it has taken it away. */
  *readScroll(s) {
    const bot = this.bot, from = this.map.id, slot = bot.slotsOf(s.id)[0]?.slot;
    if (!slot) return false;
    if (bot.walker?.state === 'walking') bot.walker.stop();
    yield* this.wait(rand(0.4, 1.2));
    bot.ch?.useReturnScroll(slot, s.id);
    for (let t = 0; t < 5 && this.map.id === from;) t += yield {};
    // (one that didn't take: not tried again for a while)
    if (this.map.id === from) { this.noScrollUntil = Date.now() + 10 * 60000; bot.log(`${itemName(s.id)} did not take it anywhere from ${mapName(from)}`, 'warn'); return false; }
    bot.log(`read ${an(itemName(s.id))} on ${mapName(from)} (${s.why})`);
    yield* this.wait(rand(0.8, 2));
    return true;
  }

  /**
   * Over the sea to a map it can't walk to: the ships, rides and gates `voyage` (ships.mjs) plans, each in turn, then on
   * foot to the map. null when there is no such way it can pay for; else whether it got there.
   */
  *voyage(target, avoid = this.keepAway()) {
    const bot = this.bot;
    const plan = voyage(this.map.id, target, { avoid, level: bot.stats.level || 1, meso: Math.max(0, (bot.meso || 0) - 500), has: (id) => bot.count(id) > 0, fmExit: bot.def.fmFrom });
    if (!plan) return null;
    const keep = this.keepPlan;
    this.voyaging = true; this.keepPlan = true;
    try {
      bot.log(`off to ${mapName(target)} over the sea: ${plan.map((h) => h.leg.name).join(', then ')}`);
      for (const h of plan) {
        const ok = h.kind === 'ship' ? yield* this.sail(h.leg) : h.kind === 'ride' ? yield* this.hire(h.leg) : yield* this.askThrough(h.leg);
        if (!ok) return false;
      }
      return this.map.id === target || (yield* this.travel(target, avoid));
    } finally { this.voyaging = false; this.keepPlan = keep; }
  }
  /** To a map on this side of the sea: on foot, or through one of the gates (Orbis's platforms). */
  *reachVia(m) {
    if (this.map.id === m) return true;
    const avoid = this.keepAway(), fmExit = this.bot.def.fmFrom;
    if (canWalk(this.map.id, m, avoid, fmExit)) return yield* this.travel(m, avoid);
    const g = gateTo(this.map.id, m, { avoid, level: this.bot.stats.level || 1, fmExit });
    return !!g && (yield* this.askThrough(g)) && (yield* this.travel(m, avoid));
  }
  /**
   * Talks an NPC's script through: next on its pages, yes to its questions, `pick` on a menu (its number, or a pattern
   * its text fits; none ends the talk). False when it couldn't get to them.
   */
  *talkThrough(npcId, pick) {
    let page = yield* this.talkTo(npcId);
    if (!page) return false;
    for (let i = 0; page && i < 16; i++) {
      if (page.type === 4) {
        const opts = [...String(page.text || '').matchAll(/#L(\d+)#(.*?)(?=#l|#L|\r|\n|$)/g)].map((m) => ({ n: Number(m[1]), text: m[2] }));
        const o = pick instanceof RegExp ? opts.find((x) => pick.test(x.text)) : opts.find((x) => x.n === pick);
        if (!o) { yield* this.answer(page, 0); return true; }
        page = yield* this.answer(page, 1, o.n);
      } else if (page.type === 2 || page.type === 3) { yield* this.answer(page, 0); return true; }
      else page = yield* this.answer(page, 1);
    }
    return true;
  }
  /**
   * A ship: the ticket (bought where it is sold, if it has none), to the deck, asked aboard until the gate lets it on
   * (it opens a while before each sailing), into the cabin once under way if there is one, and the ride to its end.
   */
  *sail(s) {
    const bot = this.bot;
    if (bot.count(s.ticket) < 1) {
      if ((bot.meso || 0) < s.cost + 200) { bot.log(`not enough mesos for ${s.name} (${s.cost})`, 'warn'); return false; }
      bot.setActivity(`buying a ticket for ${s.name}`);
      if (!(yield* this.reachVia(s.seller[0]))) return false;
      // (no room in its etc tab for the ticket, as the seller checks: a cheap stack or two dropped first, as a player
      // makes room)
      for (const cheap of [3000, 20000]) {
        if (bot.freeSlots(4) >= 1 || !this.dropJunk) break;
        if (yield* this.dropJunk(2, cheap)) yield* this.wait(rand(1, 2));
      }
      yield* this.wait(rand(1, 3));
      yield* this.talkThrough(s.seller[1], s.seller[2]);
      for (let t = 0; t < 4 && bot.count(s.ticket) < 1; t++) yield* this.wait(1);
      if (bot.count(s.ticket) < 1) { bot.log(`couldn't buy a ticket for ${s.name}`, 'warn'); return false; }
    }
    if (!(yield* this.reachVia(s.board[0]))) return false;
    const station = this.map.id;
    for (let tries = 0; tries < 40 && this.map.id === station && bot.state === 'online'; tries++) {
      bot.setActivity(`waiting for ${s.name}`);
      yield* this.talkThrough(s.board[1], s.board[2]);
      for (let t = 0; t < 4 && this.map.id === station; t++) yield* this.wait(1);
      if (this.map.id === station) yield* this.linger(rand(25, 35));
    }
    if (this.map.id === station) { bot.log(`couldn't get on ${s.name}`, 'warn'); return false; }
    bot.log(`on ${s.name}`);
    let toCabin = true;
    for (let t = 0; t < 1500 && this.map.id !== s.to && bot.state === 'online';) {
      bot.setActivity(`on ${s.name}`);
      // (into the cabin off the deck, once: through its door here, not a trip that would wait for the ship to land)
      const cabin = s.cabins?.[this.map.id], door = cabin && portalIndex().get(this.map.id)?.find((p) => p.tm === cabin);
      if (door && toCabin) { toCabin = false; yield* this.takePortal(door.pn); }
      // (the ride: not stood stock still the whole way)
      const w = rand(4, 9); yield* this.linger(w); t += w;
    }
    if (this.map.id !== s.to) bot.log(`${s.name} didn't get it there`, 'warn');
    return this.map.id === s.to;
  }
  /** A ride paid on the spot (the crane, the dolphin, the camel): to its keeper, the fare, and the ride to its end. */
  *hire(r) {
    const bot = this.bot;
    if ((bot.meso || 0) < r.cost + 200) { bot.log(`not enough mesos for ${r.name} (${r.cost})`, 'warn'); return false; }
    if (!(yield* this.reachVia(r.at))) return false;
    bot.setActivity(`taking ${r.name}`);
    yield* this.wait(rand(1, 3));
    yield* this.talkThrough(r.npc, r.pick);
    for (let t = 0; t < 120 && this.map.id !== r.to && bot.state === 'online';) { yield* this.wait(2); t += 2; }
    if (this.map.id !== r.to) bot.log(`${r.name} didn't take it`, 'warn');
    return this.map.id === r.to;
  }
  /** Someone who takes it on where no portal goes (Orbis's platform usher): to them, their menu's choice, and over. */
  *askThrough(g) {
    const bot = this.bot;
    if (this.map.id !== g.at && !(yield* this.travel(g.at))) return false;
    bot.setActivity(`asking ${g.name} to take it on`);
    yield* this.wait(rand(1, 2.5));
    yield* this.talkThrough(g.npc, g.pick);
    for (let t = 0; t < 6 && this.map.id !== g.to; t++) yield* this.wait(1);
    if (this.map.id !== g.to) bot.log(`${g.name} didn't take it on`, 'warn');
    return this.map.id === g.to;
  }
  /**
   * Teleport, for a magician that has it: from the floor toward where it walks, its range at a time, when the floor
   * there runs on (Walker.canBlink); MP enough for it with its attacks' kept back; not where the map forbids movement
   * skills, nor on a party quest's maps. Recorded for those watching as the game's client records it (a teleport where
   * it stood, then a jump to where it lands), and SPECIAL_MOVE for its MP. True when it blinked.
   */
  blink(w) {
    const bot = this.bot, b = this.body, s = bot.stats;
    if (!b?.fh || b.ladder || (this.map?.fieldLimit || 0) & 0x2 || pqFor(this.map?.id) || !chance(0.7)) return false;
    const tp = teleportOf(bot);
    if (!tp || (s.mp || 0) < tp.mp + Math.max(30, (bot.combat?.skillMp?.() || 0) * 2)) return false;
    const land = w.canBlink(tp.range);
    if (!land) return false;
    b.teleportTo({ x: land.x, y: land.y });
    bot.ch?.specialMove(tp.id, tp.level);
    s.mp = Math.max(0, (s.mp || 0) - tp.mp);
    w.path = null;   // (its way planned again from where it landed)
    if (this.blinkedOn !== this.map.id) { this.blinkedOn = this.map.id; bot.log(`teleported along on ${this.map.name}`); }
    return true;
  }
  /** The maps it keeps dying on, kept away from for now (Bot.diedHere). */
  shyOf() { const now = Date.now(); return Object.entries(this.bot.def.avoidMaps || {}).filter(([, until]) => until > now).map(([m]) => Number(m)); }
  /** Where not to go: the settings' maps left out, and the ones it keeps dying on. */
  keepAway() { return [...(this.settings.keepOut || []), ...this.shyOf()]; }
  /**
   * Before setting off through monsters with little HP left (as after dying): potions up to most of it, or, with none
   * and nothing about to fight it, a rest where it stands (natural recovery), ten minutes at most, as a player sits it
   * out in town. Not when keeping up with someone or in a party quest.
   */
  *readyFor(route, want = 0.6) {
    const bot = this.bot, s = bot.stats, enough = Math.max(0.7, want);
    if (!s.maxHp || s.hp >= s.maxHp * want || this.following || this.leader?.() || pqFor(this.map.id)) return;
    if (!route.some((h) => { const m = mapInfo(h.portal.tm); return m && !m.town && m.n > 0; })) return;
    const restHere = this.map.town || !this.map.mobSpawns.length;
    const was = bot.activity;
    bot.setActivity('getting its HP back before heading out');
    for (let t = 0; t < 600 && s.hp < s.maxHp * enough && bot.state === 'online' && !this.body?.dead;) {
      if (bot.combat?.topUp(enough)) { yield* this.wait(1.2); t += 1.2; continue; }
      if (!restHere) break;
      yield* this.wait(5); t += 5;
    }
    if (was) bot.setActivity(was);
  }
  /** A map (not a town) whose monsters are all well above its level: five levels or more. */
  wellAbove(id) {
    const m = mapInfo(id);
    return !!m && !m.town && m.lv?.length > 0 && Math.min(...m.lv) >= (this.bot.stats.level || 1) + 5;
  }
  /**
   * A way to a map that keeps off maps whose monsters could take it down in a few touches (risky): the plain way when
   * it is clear of them, else one round them (each found on the way left out in turn); null when there is none.
   */
  safeRoute(from, to, avoid = [], shut = null) {
    const skip = new Set(), fm = from === this.map?.id ? this.bot.def.fmFrom : null, danger = this.dangerFor();
    for (let i = 0; i < 6; i++) {
      const r = routeBetween(from, to, [...avoid, ...skip].filter((m) => m !== to && m !== from), 40, fm, shut, true);
      if (!r?.length) return null;
      const bad = r.filter((h) => h.portal.tm !== to && danger(h.portal.tm)).map((h) => h.portal.tm);
      if (!bad.length) return r;
      for (const m of bad) skip.add(m);
    }
    return null;
  }
  /**
   * For one with too few potions to heal on the way: a map with monsters above its level (three or more) that could
   * take it down in a handful of touches (eight, or six where they are few: passing through a busy one, a bot takes ten
   * blows and more), or ten levels above it, besides the risky ones. (Its own level's are no danger: its defence
   * takes the most off theirs.)
   */
  deadly(id) {
    const m = mapInfo(id), s = this.bot.stats;
    if (!m || m.town) return false;
    const hp = s.maxHp || 1, n = m.n >= 10 ? 8 : 6, own = s.level || 1;
    return this.risky(id) || m.th.some(([level, pad]) => level >= own + 10 || (level >= own + 3 && pad * pad * 0.0085 * n >= hp));
  }
  /** The test a way is held to: the stricter one (deadly) with too few potions to heal through monsters, else risky. */
  dangerFor() { return (this.bot.combat?.potionCount?.() ?? 99) < 20 ? (id) => this.deadly(id) : (id) => this.risky(id); }
  /** A map whose monsters could take it down in a few touches (or far above its level), for one passing through. */
  risky(id) {
    const m = mapInfo(id), s = this.bot.stats;
    if (!m || m.town) return false;
    return m.th.some(([level, pad]) => level >= (s.level || 1) + 15 || pad * pad * 0.0085 * 4 >= (s.maxHp || 1));
  }
  /** Walks into a portal of this map and goes through it; true once on the map it leads to. */
  *takePortal(name) {
    const p = this.map.portalByName(name);
    if (!p) return false;
    const was = this.map, keep = this.keepPlan;
    this.keepPlan = true;
    try {
      // (a big map takes minutes to cross; standing within the portal's reach is as good as on it; one hanging over
      // nothing with a ladder or rope up to it is climbed into)
      const rope = this.ropeTo(p);
      // (onto the portal, as near its middle as this one bothers to stand)
      const there = rope ? yield* this.climbTo(rope, p) : yield* this.walk(p.x, p.y, habitsOf(this.bot).stop, 300);
      // (somewhere else meanwhile, as a ship that lands: that portal is no more)
      if (this.map !== was) return false;
      if (!there && !(this.map.portalAt(this.body.x, this.body.y)?.pn === name)) {
        this.bot.log(`could not reach the portal ${name} on ${was.name}`, 'warn');
        wayFailed(was.id, name);
        // (told apart for whoever looks after the maps: no way there at all, or a way it couldn't walk; one cut short
        // by dying is neither)
        if (!this.body.dead) noteTrouble(was, this.canReach(p) ? 'walk' : 'none', name, this.bot);
        return false;
      }
      yield* this.wait(rand(0.15, 0.7));
      // (the server lets no one through a portal before they have told it the map is loaded)
      for (let t = 0; this.bot.loadedMap !== was && this.map === was && t < 3;) t += yield {};
      // a plain portal pressed again when nothing happens, as a player would (a scripted one says no for a reason)
      const tries = p.script || p.tm === was.id || pqFor(was.id) ? 1 : 3;
      for (let i = 0; i < tries && this.map === was; i++) {
        this.bot.usePortal(p);
        let t = 0;
        while (this.map === was && t < (i ? 3 : 6)) t += yield {};
      }
      if (this.map === was) {
        this.bot.log(`the portal ${name} on ${was.name} did not take`, 'warn');
        wayFailed(was.id, name);
        if (tries > 1) noteTrouble(was, 'refused', name, this.bot);
        if (tries > 1) this.portalRefused();
        return false;
      }
      wayWorked(was.id, name);
      yield* this.wait(rand(0.6, 1.6));
      return true;
    } finally { this.keepPlan = keep; }
  }
  /**
   * Whether the ways round the map lead from where it stands to a portal: the floor under the portal (or, for one
   * hanging over nothing, the foot of the ladder or rope up to it) is one it can get to. True when it can't tell (in
   * the air, on a rope, dead).
   */
  canReach(p) {
    const nav = this.bot.walker?.nav, from = this.standsOn();
    if (!nav || from === undefined) return true;
    const reach = nav.reachable(from);
    return this.portalFloors(p).some((at) => reach.has(at));
  }
  /**
   * The stretches of floor a portal is taken from: the one under it; or, for one on a ladder or rope over nothing, the
   * ones that ladder is got onto from (its foot, its top: ropeEnds).
   */
  portalFloors(p) {
    const nav = this.bot.walker?.nav, fh = this.map.fh, out = [];
    if (!nav) return out;
    const rope = this.ropeTo(p);
    const spots = rope ? Object.values(this.ropeEnds(rope)).filter(Boolean) : [p];
    for (const q of spots) { const f = fh.below(q.x, q.y - 5, 2000) || fh.below(q.x, q.y - 200, 2000), at = f ? nav.platformAt(f) : undefined; if (at !== undefined) out.push(at); }
    return out;
  }
  /**
   * Where a ladder or rope is got onto: { foot, top }, each { x, y } on the floor there, or null. Its foot, when the
   * floor under it is near enough (up, or a jump holding up, tried with the physics: a rope that ends high over the
   * floor is not got onto from below); its top, when a floor is there (down gets onto it).
   */
  ropeEnds(l) {
    const nav = this.bot.walker?.nav, fh = this.map.fh, yAt = fh.constructor.yAt;
    if (!nav) return { foot: null, top: null };
    nav.ropeEnds ??= new Map();
    let ends = nav.ropeEnds.get(l.id);
    if (ends) return ends;
    const under = fh.below(l.x, l.y2 - 19, 200), over = fh.below(l.x, l.y1 - 10, 10);
    let foot = null;
    if (under) {
      const b = nav.body(); b.placeAt(l.x, yAt(under, l.x)); b.fh = under;
      let keys = b.y - l.y2 <= 20 ? { up: true } : { up: true, jump: true };
      for (let t = 0; t < 2 && !b.ladder; t += 1 / 30) { b.step(1 / 30, keys); keys = { up: true }; }
      if (b.ladder?.id === l.id) foot = { x: l.x, y: yAt(under, l.x) };
    }
    ends = { foot, top: over ? { x: l.x, y: yAt(over, l.x) } : null };
    nav.ropeEnds.set(l.id, ends);
    return ends;
  }
  /** The stretch of floor it stands on, or is coming down onto (the map's ways go from one to another); undefined on a rope, or dead. */
  standsOn() {
    const b = this.body, nav = this.bot.walker?.nav;
    if (!nav || !b || b.dead || b.ladder) return undefined;
    return nav.platformAt(b.fh || this.map.fh.below(b.x, b.y - 5, 600));
  }
  /** The portals of this map found out of reach from the stretch of floor it stands on: a Set of "map:portal" (route.mjs). */
  shutHere() {
    const nav = this.bot.walker?.nav, at = this.standsOn();
    // (somewhere else since, on this map or another: what is in reach from there is found out afresh)
    if (!this.shut || this.shut.map !== this.map || (at !== undefined && !nav.reachable(this.shut.from).has(at))) this.shut = { map: this.map, from: at, set: new Set() };
    if (this.shut.from === undefined) this.shut.from = at;
    return this.shut.set;
  }
  shutOff(p) {
    const set = this.shutHere(), k = `${this.map.id}:${p.pn}`;
    if (set.has(k)) return;
    set.add(k);
    // (said, and counted for the page, once in a while: the same bot at the same portal is one finding)
    this.shutNoted ??= new Map();
    if (Date.now() - (this.shutNoted.get(k) || 0) > 10 * 60000) {
      this.shutNoted.set(k, Date.now());
      this.bot.log(`no way to the portal ${p.pn} from where it stands on ${this.map.name}: looking for another way`, 'warn');
      noteTrouble(this.map, 'none', p.pn, this.bot);
    }
    // What the ways round the map say of this portal goes for every bot of the thread (route.mjs): the portals one
    // comes onto the map by that don't lead to it are noted, so a route coming in by one of those isn't planned on
    // through it (a map that goes one way); out of reach from all of them, no route is planned through it at all.
    const nav = this.bot.walker?.nav;
    if (!nav) return;
    const to = this.portalFloors(p), floor = (q) => { const f = this.map.fh.below(q.x, q.y - 5, 2000) || this.map.fh.below(q.x, q.y - 200, 2000); return f ? nav.platformAt(f) : undefined; };
    const ins = this.map.portals.filter((q) => q !== p && q.pn && q.pt !== 6);
    const lost = ins.filter((q) => { const from = floor(q); return from === undefined || !to.some((at) => nav.reachable(from).has(at)); });
    if (lost.length === ins.length) wayDead(this.map.id, p.pn);
    else wayCut(this.map.id, p.pn, lost.map((q) => q.pn));
  }
  /** Whether none of the map's portals to other maps is in reach from where it stands (and it has some). */
  boxedIn() {
    const exits = this.map.exits();
    return exits.length > 0 && !exits.some((e) => this.canReach(e.portal));
  }
  /**
   * Boxed in: the ways round the map lead from where it stands to none of the portals it would leave by (a map edited
   * so, a ledge with no way off). Out as a player gets out of such a spot: by a return scroll if it carries one; else
   * by changing channel, which puts it at the map's nearest starting point (once in a while). True when it is
   * somewhere else to plan from. With neither it stays, and says so once in a while.
   */
  *wayOut() {
    const bot = this.bot, here = this.map, x = this.body.x, y = this.body.y;
    if (!pqFor(here.id) && !this.following && Date.now() >= (this.noScrollUntil || 0)) {
      const id = TOWN_SCROLLS.find((s) => bot.count(s) > 0 && scrollTakes(s, here) !== null);
      if (id && (yield* this.readScroll({ id, to: scrollTakes(id, here), why: 'no way out on foot' }))) return true;
    }
    const n = bot.service?.channelCount || 1;
    if (n > 1 && Date.now() - (this.boxedCcAt || 0) > 10 * 60000 && this.canChangeChannel()) {
      this.boxedCcAt = Date.now();
      const to = (bot.channel + 1 + Math.floor(Math.random() * (n - 1))) % n;
      if ((yield* this.toChannel(to, `no way out on foot from where it stands on ${here.name}`)) && (this.map !== here || Math.hypot(this.body.x - x, this.body.y - y) > 40)) return true;
    }
    if (Date.now() - (this.boxedSaidAt || 0) > 10 * 60000) {
      this.boxedSaidAt = Date.now();
      bot.log(`boxed in on ${here.name} at ${Math.round(x)},${Math.round(y)}: the ways round it lead from here to none of the portals out`, 'warn');
    }
    noteTrouble(here, 'boxed', '', bot);
    return false;
  }
  /** The ladder or rope up to a portal that hangs over nothing (no floor within 60px under it), or null. */
  ropeTo(p) {
    if (this.map.fh.below(p.x, p.y - 5, 60)) return null;
    return this.map.ladders.find((l) => Math.abs(l.x - p.x) <= 25 && l.y1 <= p.y + 30 && l.y2 >= p.y + 10) || null;
  }
  /**
   * Onto a ladder or rope and along it into a portal at its side: from its foot (up, or a jump holding up when its
   * foot is a little out of reach) or, where that is too high over the floor, from its top (down), then climbed to
   * the portal's height. True once there, holding on.
   */
  *climbTo(l, p) {
    if (!this.body.ladder || this.body.ladder.id !== l.id) {
      // from its foot where the floor under it is near enough to get on from; else from its top, where down gets
      // onto it (a rope that ends high over the floor, its portal part way down it); whichever it can walk to
      const ends = this.ropeEnds(l), nav = this.bot.walker?.nav, at = this.standsOn(), reach = nav && at !== undefined ? nav.reachable(at) : null;
      const open = (e) => { if (!e) return false; const f = this.map.fh.below(e.x, e.y - 5, 60); return !reach || (!!f && reach.has(nav.platformAt(f))); };
      if (open(ends.foot)) {
        if (!(yield* this.walk(l.x, l.y2, 4, 300))) return false;
        const reachIt = this.body.y - l.y2 <= 20;
        for (let t = 0, first = true; t < 2 && !this.body.ladder; first = false) t += yield reachIt || !first ? { up: true } : { up: true, jump: true };
      } else if (open(ends.top)) {
        if (!(yield* this.walk(ends.top.x, ends.top.y, 4, 300))) return false;
        for (let t = 0; t < 2 && !this.body.ladder;) t += yield { down: true };
      } else return false;
      if (this.body.ladder?.id !== l.id) return false;
    }
    // (up or down it to the portal's height)
    for (let t = 0; t < 30 && this.body.ladder && Math.abs(this.body.y - p.y) > 15;) t += yield this.body.y > p.y ? { up: true } : { down: true };
    return !!this.body.ladder && Math.abs(this.body.y - p.y) < 45;
  }
  /**
   * A plain portal the server let it through none of three times: the server has left it stuck (it then lets that
   * character change maps no more until it logs in again), so out and back in, as a player would; once in a while.
   */
  portalRefused() {
    const bot = this.bot, d = bot.def;
    if (!bot.service?.relog || Date.now() - (d.relogAt || 0) < 30 * 60000) return;
    d.relogAt = Date.now();
    bot.log('the server lets it through no portal: logging out and back in', 'warn');
    bot.service.relog(bot.id);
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
  /**
   * Somewhere about town to stand, as people gather: near its NPCs mostly, near its portals now and then, anywhere a
   * few times in ten; a ledge high above the town's ground less often, and none where three stand close already.
   */
  townSpot(minDist = 60) {
    const nav = navFor(this.map, this.body), from = nav.platformAt(this.body.fh);
    if (from === undefined) return this.randomSpot(minDist);
    const plats = [...nav.reachable(from)].map((i) => nav.platforms[i]).filter((p) => p.floors?.length);
    const ground = Math.max(...plats.map((p) => p.floors[0].y1));
    const npcs = [...this.bot.npcs.values()].filter((n) => Number.isFinite(n.x)), portals = this.map.portals.filter((p) => p.pt !== 0 && p.tm && p.tm !== 999999999);
    for (let tries = 0; tries < 8; tries++) {
      const r = Math.random(), at = r < 0.6 && npcs.length ? pick(npcs) : r < 0.85 && portals.length ? pick(portals) : null;
      const s = at ? this.reachableNear(at.x + rand(-140, 140), at.y) : this.randomSpot(minDist);
      if (!s || Math.hypot(s.x - this.body.x, s.y - this.body.y) < minDist) continue;
      if (ground - s.y > 150 && !chance(0.33)) continue;
      let close = 0;
      for (const o of this.bot.others.values()) if (Math.abs(o.y - s.y) < 12 && Math.abs(o.x - s.x) < 90) close++;
      if (close >= 3) continue;
      return s;
    }
    return this.randomSpot(minDist);
  }
  /** A spot near (x, y) on a floor you can reach: within `spread` px across. */
  spotNear(x, y, spread = 80) {
    for (let i = 0; i < 8; i++) {
      const tx = x + rand(-spread, spread);
      const f = this.map.fh.below(tx, y - 30, 120);
      if (!f || tx <= this.map.fh.wallL + 20 || tx >= this.map.fh.wallR - 20) continue;
      const fy = f.y1 + ((f.y2 - f.y1) * (tx - f.x1)) / (f.x2 - f.x1);
      // (on their own floor, not a ledge below it: one there sent a bot keeping close jumping down and up again)
      if (Math.abs(fy - y) > 40) continue;
      return { x: tx, y: fy };
    }
    return null;
  }
  /** Whether someone is on a seat (or standing right at it), as far as it can see. */
  seatTaken(seat) {
    for (const o of this.bot.others.values()) if (Math.abs(o.x - seat.x) < 14 && Math.abs(o.y - seat.y) < 24) return true;
    return false;
  }
  /**
   * A seat to sit on, within `within` px: nobody on it as far as it can see, and no other bot on its way to it (claimed
   * for the while it means to sit); one near people mostly. Null when none.
   */
  *freeSeat(within = 1500) {
    const bot = this.bot, b = this.body, others = [...bot.others.values()];
    const seats = this.map.seats.filter((s) => Math.hypot(s.x - b.x, s.y - b.y) < within && !this.seatTaken(s));
    if (!seats.length) return null;
    // (near someone, but not where a crowd sits already: a seat with four or more about it counts as far off, so the
    // town fills in small knots, not one heap)
    const near = (s) => Math.min(400, ...others.map((o) => Math.hypot(o.x - s.x, o.y - s.y)));
    const crowd = (s) => others.filter((o) => Math.abs(o.x - s.x) < 200 && Math.abs(o.y - s.y) < 80).length;
    const seat = seats.map((s) => ({ s, v: near(s) + rand(0, 250) + (crowd(s) >= 4 ? 700 : 0) })).sort((a, c) => a.v - c.v)[0].s;
    let mine;
    Promise.resolve(bot.service?.claimLine ? bot.service.claimLine(`seat:${bot.channel}:${this.map.id}:${seat.id}`, bot.id, 180000) : true).then((v) => { mine = v; }, () => { mine = false; });
    for (let t = 0; mine === undefined && t < 3;) t += yield {};
    return mine ? seat : null;
  }
  /** Sits on a map seat (the server answers before you sit) and stays there `sec` seconds. */
  *sit(seat, sec) {
    if (!(yield* this.walk(seat.x, seat.y, 3))) return;
    // (someone sat down on it meanwhile: not on top of them)
    if (this.seatTaken(seat)) return;
    yield* this.wait(rand(0.3, 1));
    this.bot.ch?.cancelChair(seat.id);
    yield* this.wait(sec);
    if (this.body.seat !== null && this.body.seat !== undefined) { this.bot.ch?.cancelChair(-1); yield* this.wait(0.5); }
  }

  // ---------------------------------------------------------------- talking
  /**
   * Says something as a person does: a moment to read and think, then the line typed out standing still (`typing`),
   * one line after another in the order it thought of them. A whisper or party chat when `how` says so; `how.now`: a
   * quick word; `how.then`: what it goes on to do once it has said it.
   */
  speak(text, how = {}) {
    if (!text) return;
    const len = String(text).length;
    const s = { text, how, at: Date.now() + (how.now ? rand(300, 900) : rand(1200, 3700)), type: Math.min(8000, len * (how.now ? rand(40, 70) : rand(90, 160)) * voiceOf(this.bot).speed) };
    (this.saying ??= []).push(s);
    // (said anyway a little after its time when its turn never came: no step is taken in a trade window, nor between
    // maps)
    setTimeout(() => this.utter(s), s.at - Date.now() + s.type + 3000);
    return s;
  }
  /**
   * The line whose turn it is, typed: once its time has come the bot stops where it stands, on a floor (in the air or
   * on its way up a rope it gets down first, a few seconds at most), for as long as the line takes to type, and then
   * sends it. True while it types (the step holds no keys and the plan waits). On a party quest's maps, where a
   * stage's steps are timed, and at a game table, where its turns are, the line is said as it goes. Nor does it stop
   * to type with a monster at it (hurt in the last few seconds): it gets clear first, as a player would, and after a
   * while says it on the move.
   */
  typing(now) {
    const s = this.saying[0], b = this.body;
    if (now < s.at) return false;
    if (!s.until) {
      const walking = this.bot.walker?.state === 'walking';
      const still = !b || b.dead || !!b.seat || !!this.bot.table, onMove = !still && walking && (!b.fh || !!b.ladder);
      const c = this.bot.combat, hurt = !!c?.hitBy && b && b.now - c.hitBy.at < 3000;
      if (still || (this.map && pqFor(this.map.id)) || ((onMove || hurt) && now - s.at > (hurt ? 10000 : 4000))) { if (now >= s.at + s.type) this.utter(s); return false; }
      if (onMove || hurt || (!b.fh && !b.ladder && now - s.at < 2000)) return false;
      s.until = now + s.type;
      if (walking) { this.bot.walker.stop(); this.pausedAt = now; }
    }
    if (now < s.until) return true;
    this.utter(s);
    return false;
  }
  /** Sends a line (once), and goes on to what was to follow it. */
  /**
   * A line of party chat, its own too, kept for the model when it answers there (bot.partyLines): it saw only the map's
   * chat, so a leader welcomed the same member again and again, never seeing it had. A new party starts it afresh.
   */
  partyTalk(name, text) {
    const bot = this.bot, id = bot.party?.id ?? null;
    if (bot.partyLinesOf !== id) { bot.partyLines = []; bot.partyLinesOf = id; }
    bot.partyLines.push({ name, text: String(text).slice(0, 70), at: Date.now() });
    if (bot.partyLines.length > 16) bot.partyLines.shift();
  }
  utter(s) {
    if (s.said) return;
    s.said = true;
    const i = this.saying ? this.saying.indexOf(s) : -1;
    if (i >= 0) this.saying.splice(i, 1);
    const bot = this.bot, how = s.how || {};
    if (bot.state !== 'online') return;
    if (how.whisper) bot.whisper(how.whisper, s.text);
    else if (how.party) { if (bot.party) { bot.ch?.groupChat(1, s.text, bot.party.members?.filter((m) => m.id !== bot.charId).map((m) => m.id) || []); bot.log(`said in party: ${s.text}`); this.partyTalk(bot.name, s.text); } }   // (no party any more: not said)
    else bot.say(s.text);
    if (how.then) setTimeout(() => { if (bot.state === 'online') how.then(); }, 800);
  }
  /** Says a line as a step of its plan: stopped where it is, a moment's thought, the line typed out and sent. */
  *typeOut(text, how = {}) {
    this.bot.walker?.stop();
    yield* this.wait(rand(0.4, 1.2) + Math.min(6, String(text).length * rand(0.09, 0.16)));
    this.utter({ text, how });
  }

  /**
   * Someone spoke: answer when it was to this bot. A whisper or party chat is; in the map's chat (which everyone on
   * the map sees) a person's line is for one bot only, the one they named or walked up to (BotService.listenerFor),
   * and that one stops what it is doing to talk when its role lets it. Another bot's line only when it names this one.
   */
  async heard(from, text, kind, id) {
    const bot = this.bot, me = bot.name;
    if (!from || from === me) return;
    const fromBot = bot.service?.isBotName?.(from);
    const now = Date.now();
    if (fromBot) {
      // (bots don't chain-chat: now and then an answer to one that names this bot; none to the one it is chatting with,
      // whose lines the chat itself answers)
      if (bot.service?.social?.inChat(bot.id)) return;
      if (!nameIn(text, me) || now - (this.talkedTo.get(from) || 0) < 60000 || !chance(0.3)) return;
    } else if (kind === 'map') {
      // (an ad or a call to the room - "S>...", "B>...", "J>KPQ@@@" - is for nobody in particular: nothing to answer,
      // unless it names this bot)
      if (shout(text) && !nameIn(text, me)) return;
      if (!bot.service?.listenerFor || (await bot.service.listenerFor(bot, id, from, text)) !== bot.id) return;
      bot.service.talkingWith?.(from, bot.id);
      // (in the middle of talking with them: the line waits its turn there)
      if (this.conversing) { this.chatQueue.push({ from, id, text }); return; }
    } else if (kind === 'party') {
      // a person in party chat: the bot it names answers, else one of them (the first to hear it), not all
      const svc = bot.service, mates = (bot.party?.members || []).filter((m) => m.name !== from && svc?.isBotName?.(m.name));
      const named = mates.find((m) => nameIn(text, m.name));
      if (named ? named.name !== me : svc?.claimLine && !(await svc.claimLine(`party:${bot.party?.id}:${from}:${text}`, bot.id))) return;
    }
    // (a no from the one it is keeping with, or "stop following me": it stops, whatever it says back)
    if (!fromBot && asks.no(text) && this.keepingWith(from)) this.letGo(from);
    if (now - (this.talkedTo.get(from) || 0) < 1500) return;
    this.talkedTo.set(from, now);
    // (with a language model its answer says what it agrees to; without one the role's own requests come first)
    // (a person's line about guilds: joining its guild, it joining theirs, which it is in - its guild answers that)
    if (!fromBot && bot.guildMind?.personAsked?.(from, text, kind)) return;
    // (a person asking what something costs, or answering its quote or counter: the trade desk answers that)
    if (!fromBot && bot.trade?.talk?.(from, text, kind, (l) => this.speak(l, { whisper: kind === 'whisper' ? from : null }))) return;
    const model = !!bot.service?.llm?.cfg?.enabled;
    if (!model && await this.request(from, text, kind)) return;
    if (kind === 'map' && !fromBot && this.stopsToTalk()) {
      this.chatQueue.push({ from, id, text });
      if (!this.conversing) { this.convoGen = this.converse(this.gen); this.switchTo(this.convoGen); }
      return;
    }
    let out = await answer(bot, text, { name: from, bot: me, private: kind === 'whisper', party: kind === 'party', near: kind === 'map' && !fromBot, with: this.keepingWith(from) });
    // (a person who spoke to it gets an answer, if only a hi back: never ignored)
    if (!out && !fromBot && kind !== 'party') out = { line: line(kind === 'whisper' ? 'whisperReply' : 'greetBack', { name: from }, me), do: 'nothing' };
    if (!out) return;
    if (proposes(out.line) && ['follow', 'train', 'go', 'party'].includes(out.do)) out.do = 'nothing';
    this.speak(styled(bot, out.line), { whisper: kind === 'whisper' ? from : null, party: kind === 'party', then: out.do && out.do !== 'nothing' && !fromBot ? () => this.act(out, from) : null });
  }

  /** On a map with monsters, away from town and the market. */
  onField() { return !!this.map && !this.map.town && !inFm(this.map.id) && this.map.mobSpawns.length > 0 && this.map.returnMap !== this.map.id; }

  // ---------------------------------------------------------------- channels
  /**
   * Whether it may change channel now, as a player could: in the game on a map (not dead, not aboard a ship, not on a
   * party quest's maps), not in a trade, its shop or a chat, in a world with more than one channel.
   */
  canChangeChannel() {
    const bot = this.bot;
    return bot.state === 'online' && !!bot.ch && !!this.map && !!this.body && !this.body.dead && !AFLOAT.has(this.map.id) && !pqFor(this.map.id)
      && !bot.trade?.room && !this.shopOpen && !this.conversing && (bot.service?.channelCount || 1) > 1;
  }
  /**
   * To channel `ch` (0-based), as a player does through the channel window, saying `say` first when given: true once
   * there. One the server turns down is not tried again for a few minutes.
   */
  *toChannel(ch, why, say = null, how = {}) {
    const bot = this.bot;
    if (ch === bot.channel) return true;
    if (ch < 0 || ch >= (bot.service?.channelCount || 1) || Date.now() < (this.ccBlocked || 0) || !this.canChangeChannel()) return false;
    bot.walker?.stop();
    // (its line said before it goes - typing takes a few seconds - and a moment for the others to read it)
    if (say) {
      const s = this.speak(say, how);
      for (let t = 0; t < 15 && s && !s.said;) t += yield {};
      yield* this.wait(how.linger ?? rand(1.5, 3));
    }
    bot.setActivity(`changing to channel ${ch + 1}`);
    bot.log(`changing to channel ${ch + 1}: ${why}`);
    yield* this.wait(rand(0.6, 1.5));
    if (!this.canChangeChannel()) return false;
    bot.service?.movingTo?.(this.map.id, ch);
    let done = null;
    bot.changeChannel(ch).then((ok) => { done = !!ok; }, () => { done = false; });
    for (let t = 0; done === null && t < 20;) t += yield {};
    if (!done) { this.ccBlocked = Date.now() + 5 * 60000; return false; }
    this.ccAt = Date.now();
    yield* this.wait(rand(1, 2));   // (the map coming up)
    return bot.channel === ch;
  }
  /**
   * The channel where a training map has room, when it is crowded on this one (more on it than it has room for):
   * { c, n } with the fewest there, when that one has room or is well quieter; else null (staying is as good).
   */
  roomierChannel(mapId) {
    const bot = this.bot, svc = bot.service, map = getMap(mapId);
    if (!svc?.crowdOn || !map || (svc.channelCount || 1) < 2) return null;
    const room = roomOn(map), on = this.map?.id === mapId;
    const here = on ? Math.max(svc.crowdOn(mapId, bot.channel), bot.others.size + 1) : svc.crowdOn(mapId, bot.channel) + 1;
    if (here <= room) return null;
    const best = svc.channels().filter((c) => c !== bot.channel).map((c) => ({ c, n: svc.crowdOn(mapId, c) + 1 })).sort((a, b) => a.n - b.n)[0];
    return best && (best.n <= room || best.n <= here - 3) ? { ...best, here, room } : null;
  }
  /** Whether a training map is full on every channel (no room on any). */
  fullEverywhere(mapId) {
    const svc = this.bot.service, map = getMap(mapId);
    if (!svc?.crowdOn || !map) return false;
    const room = roomOn(map), me = this.map?.id === mapId ? 0 : 1;
    return svc.channels().every((c) => svc.crowdOn(mapId, c) + (c === this.bot.channel ? me : 1) > room);
  }
  /**
   * Training on a map crowded on its channel: to a channel where it has room, as players change channel to find a
   * quieter one (one of them now and then, not all at once). 'moved'; 'full' when the map is full on every channel
   * (better trained somewhere else); else false. Not while with someone (a party, following someone, a run).
   */
  *spillOver() {
    const bot = this.bot, map = this.map;
    if (!map || !this.onField() || Date.now() - (this.ccAt || 0) < 4 * 60000) return false;
    if (this.following || this.onJob || bot.def.joinRun || this.run || (bot.party?.members?.length || 0) > 1) return false;
    if (!chance(0.35)) return false;
    const to = this.roomierChannel(map.id);
    if (!to) return bot.others.size + 1 > roomOn(map) + 2 && this.fullEverywhere(map.id) && chance(0.4) ? 'full' : false;
    return (yield* this.toChannel(to.c, `${map.name} is crowded on channel ${bot.channel + 1} (${to.here} for room for ${to.room}; ${to.n - 1} on channel ${to.c + 1})`)) ? 'moved' : false;
  }
  /**
   * A person telling it to move on, out where it hunts - "cc pls", "ks", "map taken": for this bot when they name it,
   * or when it is hunting near them (not on its way through, nor one of their party, whose "cc" is a plan). It does
   * as a player mostly does: a word ("k", "sry") from one of those told, and off to another channel a few seconds on.
   * One that was there well before them may say so and stay, the first time; asked again, it goes. True when the line
   * was this (nothing more to answer).
   */
  toldOff(who, text) {
    const bot = this.bot, b = this.body, map = this.map, now = Date.now();
    if (who.bot || !b || b.dead || !map || !this.onField() || pqFor(map.id) || !asks.moveOn(text)) return false;
    if (bot.party?.members?.some((m) => m.id === who.id)) return false;
    // (in the middle of a plan that goes from map to map - on its way somewhere, following someone: not dropped for it)
    if (this.keepPlan || this.following) return false;
    if (!nameIn(text, bot.name)) {
      // (said to another by name; or this one isn't hunting here, or is far from them)
      for (const o of bot.others.values()) if (o.id !== who.id && nameIn(text, o.name)) return false;
      const hunting = b.now - (bot.combat?.busyUntil || -1e9) < 30000 || /^(fighting|waiting for monsters|resting)/.test(bot.activity || '');
      if (!hunting || Math.abs(who.x - b.x) > 900 || Math.abs(who.y - b.y) > 450) return false;
    }
    if (now < (this.movingOff || 0)) return true;
    const svc = bot.service, key = `off:${bot.channel}:${map.id}:${who.id}`;
    const stood = this.stoodUpTo?.id === who.id && now < this.stoodUpTo.until;
    // (there a good while before they came: now and then it says so and stays, once)
    if (!stood && (who.since || 0) - (bot.fieldAt || 0) > 90000 && chance(0.3)) {
      this.stoodUpTo = { id: who.id, until: now + 10 * 60000 };
      bot.log(`${who.name} said "${text}": it was on ${map.name} first, and stays`);
      Promise.resolve(svc?.claimLine ? svc.claimLine(key, bot.id, 8000) : true).then((mine) => { if (mine) this.speak(pick(['i was here first', 'was here first lol', 'i was here first tho', 'i got here first', 'u cc, i was here first'])); }, () => {});
      return true;
    }
    this.movingOff = now + 30000;
    bot.log(`${who.name} said "${text}": moving on from ${map.name}`);
    // (the first of those told to claim it says the word; the others just go, one now and then with a "k")
    let word = null, asked = false;
    Promise.resolve(svc?.claimLine ? svc.claimLine(key, bot.id, 8000) : true).then((mine) => { word = mine ? pick(stood ? ['fine', 'ok ok', 'k w/e', 'ugh fine', 'k'] : ['k', 'ok', 'sry', 'oh sry', 'k sry', 'ok np', 'kk', 'oh ok', 'my bad', 'sorry']) : chance(0.2) ? pick(['k', 'ok', 'kk']) : null; }, () => {}).finally(() => { asked = true; });
    // (a moment to see the line; whatever it was at is dropped for it)
    setTimeout(() => {
      if (bot.state !== 'online' || bot.brain !== this || this.map !== map || !asked) { this.movingOff = 0; return; }
      this.switchTo(this.moveOn(who, word));
    }, rand(1500, 4500));
    return true;
  }
  /** Off to another channel (one of the quietest for this map); with no other to go to, off the map for a while. */
  *moveOn(who, word) {
    const bot = this.bot, map = this.map, svc = bot.service;
    if (word) yield* this.typeOut(word); else yield* this.wait(rand(0.5, 2));
    const others = (svc?.channelCount || 1) > 1 && svc?.channels && svc?.crowdOn ? svc.channels().filter((c) => c !== bot.channel).map((c) => ({ c, n: svc.crowdOn(map.id, c) })).sort((x, y) => x.n - y.n) : [];
    // (the quietest for this map, or one about as quiet: those told off together don't all land on the same one)
    const to = others.length ? pick(others.filter((o) => o.n <= others[0].n + 1)) : null;
    if (to && (yield* this.toChannel(to.c, `${who.name} asked for ${map.name}`))) return;
    if (this.map !== map) return;
    (this.askedOff ??= new Map()).set(map.id, Date.now() + 20 * 60000);
    bot.log(`no other channel to go to: leaving ${map.name} for a while`);
    yield* this.travel(map.returnMap);
  }
  /** Whether it was asked off a map not long ago (and found no other channel to go to): not trained on for now. */
  askedOffOf(mapId) { return (this.askedOff?.get(mapId) || 0) > Date.now(); }
  /**
   * Whether to take up another role, as a player's day goes (day.mjs). Where it is first: in the Free Market it is a
   * merchant, out on a hunting map a grinder. Then what it needs: a merchant with next to nothing to sell and few
   * mesos goes out hunting, a hunter whose bag fills with things worth selling goes to the Free Market, a helper
   * that's broke hunts a while. And once a stint is over, another role for the next. Now and then one out to earn gets
   * a party quest or a boss hunt up (it leads it; others come along as helpers for it). Leading or going along on a
   * run, or in a person's party, it stays as it is until that is over. True when it switched (the plan in hand ends
   * there).
   */
  /**
   * Whether it is short of mesos: under what a stock of potions costs at its level (2,000, and 200 a level). From
   * then it is out to earn - it hunts, whatever else its day would have it at - until it has three times that.
   */
  earning() {
    const bot = this.bot, d = bot.def;
    if (!bot.inventory) return !!d.earning;
    const need = 2000 + 200 * (bot.stats.level || d.level || 1), meso = bot.meso || 0;
    if (meso < need) d.earning = true; else if (meso >= need * 3) d.earning = false;
    return !!d.earning;
  }
  lifeCheck() {
    const bot = this.bot, d = bot.def, svc = bot.service;
    // (its next job, once its level allows it: off to its instructor first, whatever its role, unless it is with
    // others on something; back to its role after)
    if (svc?.rebrain && this.map && !pqFor(this.map.id) && d.role !== 'leader' && !d.joinRun && !this.following && !this.leader?.() && jobStep(bot)) { svc.rebrain(bot); return true; }
    if (!svc?.switchRole || d.manualRole || !this.map) return false;
    // (not on a party quest's maps: its own role couldn't find the way out)
    if (pqFor(this.map.id)) return false;
    const role = d.role, base = d.baseRole || role, value = stockValue(bot), meso = bot.meso || 0;
    const to = (r, minutes, why) => { svc.switchRole(bot, r, minutes, why); return true; };
    const inRun = !!(d.joinRun && Date.now() < d.joinRun.until && svc.runs?.get(d.joinRun.id));
    if (d.joinRun && !inRun) d.joinRun = null;
    if (role === 'leader' || inRun || this.leader?.()) return false;
    // (a stint for one that has none yet: the role it is in now, from here)
    if (!d.roleUntil) { d.roleUntil = Date.now() + stintFor(role) * 60000; svc.store?.save?.(); }
    const next = (why) => { const r = nextRole(bot); return r ? to(r, 0, why || WHY[r]) : false; };
    // (one that has just come to hang out stays a while: its bag of things to sell and the party quests can wait, or
    // the town never fills - it would be off again within minutes)
    const settling = role === 'hangout' && Date.now() - (d.roleSince || 0) < 25 * 60000;
    // short of mesos: out to hunt until it has some, whatever its day had for it (one with things worth selling sells
    // them first; one in a party, or looking for a party quest's, goes on with that)
    const poor = this.earning();
    if (poor && role !== 'grinder' && !(role === 'merchant' && value >= 20000) && !bot.party && !(d.lookingFor && Date.now() < d.lookingFor.until)) {
      d.leftMarket = Date.now();
      return to('grinder', rand(60, 120), 'short of mesos: out to hunt until it has some');
    }

    // where it is (one that was a merchant a moment ago is on its way out of the market, not back to trading)
    if (inFm(this.map.id) && role !== 'merchant' && Date.now() - (d.leftMarket || 0) > 15 * 60000) return to('merchant', 0, 'in the Free Market: trading for a while');
    // (out on a hunting map in another role it took up a while ago; one just taken up is on its way to town)
    if (this.onField() && role !== 'grinder' && Date.now() - (d.roleSince || 0) > 3 * 60000) return to('grinder', 0, `out at ${this.map.name}: hunting for a while`);
    // what it needs (a merchant gives the market a few minutes first)
    if (role === 'merchant' && Date.now() - (d.roleSince || 0) > 5 * 60000) {
      if (value < 20000 && meso < 50000) return to('grinder', rand(45, 90), 'nothing left to sell and short of mesos: out to hunt and quest');
      if (value < 15000 && base !== 'merchant') return next('sold what it had');
    } else if (role === 'helper') {
      if (brokeForPq(bot)) return to('grinder', rand(30, 60), 'broke and out of potions: hunting for a while');
      // (a helper only for a bots' run, or while it looks for a party at a party quest's NPC: on to something else once
      // that is over)
      if (base !== 'helper' && !(d.lookingFor && Date.now() < d.lookingFor.until)) return next('back from the party');
    } else {
      // (to the market with things to sell: not straight back after leaving it, and not while it is as full as it gets)
      const back = !settling && Date.now() - (d.leftMarket || 0) > 30 * 60000 && !marketFull(bot);
      if (back && base === 'merchant' && value >= 100000) return to('merchant', 0, 'back to the market with things to sell');
      if (back && value >= 150000 && chance(0.5)) return to('merchant', rand(20, 40), 'a bag of things worth selling: off to the Free Market');
    }
    // Henesys short of people hanging out: one about town or back from hunting, with mesos enough to take a break,
    // takes it up now and then (a look every few minutes, not every bot at once). Those a walk away go far more
    // readily than those a ship's ride off, and a merchant in the Free Market next door is one of them: the town
    // fills from who is near it, not from the other end of the world.
    if (!poor && ['grinder', 'townsperson', 'merchant'].includes(role) && !bot.party && Date.now() > (this.hangLook || 0)) {
      this.hangLook = Date.now() + rand(2, 5) * 60000;
      if (hangoutsShort(bot)) {
        // (one standing in Henesys or its market already just stays, nearly always)
        const there = this.map.id === 100000000 || this.map.id === 100000100;
        const way = there ? [] : routeBetween(this.map.id, 100000000, this.keepAway(), 40, d.fmFrom);
        const near = !!way && way.length <= 8;
        if (there ? chance(0.85) : near ? chance(role === 'merchant' ? 0.4 : 0.6) : role !== 'merchant' && chance(0.08)) { d.leftMarket = Date.now(); return to('hangout', 0, WHY.hangout); }
      }
    }
    // a party quest of its level short of people looking for a party at its NPC: off to look for one there now and
    // then, whatever it is doing (runs.pqWanted: not every bot at once, not one that looked or ran one lately)
    if (role !== 'helper' && !settling && svc.runs && Date.now() > (this.pqLook || 0)) {
      this.pqLook = Date.now() + rand(3, 6) * 60000;
      const key = chance(0.4) && svc.runs.pqWanted(bot);
      if (key && svc.runs.seek(bot, key, rand(25, 45), `${an(pqByKey(key).info.short)} could use more people: off to look for a party`)) return true;
    }
    // the stint over: a party quest of its level short of people looking for a party, often, as a player done with a
    // stretch of hunting goes to see if there is a party going; else something else for a while (not for one hunting
    // because it is short of mesos: on with that)
    if (Date.now() > d.roleUntil && !poor && role !== 'helper' && !settling && svc.runs && chance(0.6)) {
      const key = svc.runs.pqWanted(bot);
      if (key && svc.runs.seek(bot, key, rand(25, 45), `done with that for now, and ${an(pqByKey(key).info.short)} could use more people: off to look for a party`)) return true;
    }
    if (Date.now() > d.roleUntil && !(poor && role === 'grinder') && next()) return true;
    // a party quest or a boss hunt of its own, now and then (the board says whether one fits and is worth it)
    if ((role === 'grinder' || role === 'helper') && !bot.party) {
      const go = svc.runs?.pickLead(bot);
      if (go) {
        d.lead = go;
        const what = svc.runs.spec(go.kind, go.key);
        return to('leader', 90, `getting ${what ? an(what.name) : 'a run'} up, to earn`);
      }
    }
    return false;
  }

  /**
   * A chat with another bot (social.mjs): it stops, the one who started it steps up a little closer, and the two face
   * each other until the chat is over (`convo.done`); then back to what it was doing, unless the chat gave it another
   * plan meanwhile.
   */
  holdFor(partner, convo, approach) {
    const was = this.gen, g = this.chatting(partner, convo, approach, was);
    this.chatGen = g;
    this.switchTo(g);
  }
  *chatting(partner, convo, approach, was) {
    const bot = this.bot, them = () => bot.others.get(partner.charId);
    bot.setActivity(`chatting with ${partner.name}`);
    const o = them();
    if (approach && o && Math.abs(o.x - this.body.x) > 120 && !this.body.seat) {
      // (a step or two up to them; a friend seen across the map is walked over to, for as long as that takes)
      const far = Math.abs(o.x - this.body.x), spot = this.spotNear(o.x + (o.x > this.body.x ? -70 : 70), o.y, 15);
      if (spot) yield* this.walk(spot.x, spot.y, 20, Math.min(30, 8 + far / 90));
    }
    for (const end = Date.now() + 240000; !convo.done && Date.now() < end && bot.state === 'online';) {
      const p = them();
      if (p && !this.body.seat) yield* this.face(p.x);
      yield* this.wait(rand(0.5, 1.5));
    }
    if (!convo.done) convo.cut = true;
    if (was && this.gen === this.chatGen && bot.state === 'online') this.gen = was;
  }

  /** Whether it is keeping with this person: following them, or training alongside them. */
  keepingWith(name) {
    const n = String(name).toLowerCase(), d = this.bot.def.doing;
    return (!!this.following && this.following.toLowerCase() === n) || ((d?.kind === 'follow' || d?.kind === 'trainWith') && String(d.name).toLowerCase() === n);
  }
  /** They said no (or to stop following them): it lets them be and goes back to its own day. */
  letGo(name) {
    const d = this.bot.def.doing;
    this.following = null;
    if ((d?.kind === 'follow' || d?.kind === 'trainWith') && String(d.name).toLowerCase() === String(name).toLowerCase()) this.remember(null);
    this.bot.log(`stopped going along with ${name}: they said no`);
    this.switchTo(null);
  }

  /**
   * A person (not a bot) passing close by noticed, as people about town notice someone walk past: now and then one bot
   * near them (the first to claim it, any thread's; one every two minutes or so for each person) turns to them and
   * says hi, or waves or says it as it goes on, or lets them be. Not while it talks, fights out on a field, follows
   * someone, trades or is on a party quest's maps.
   */
  noticePeople(now) {
    const bot = this.bot, b = this.body, svc = bot.service;
    if (!b || !this.map || bot.state !== 'online' || this.conversing || this.greeting || this.following || this.onField() || pqFor(this.map.id) || bot.trade?.room || this.shopOpen || bot.table) return;
    for (const o of bot.others.values()) {
      if (o.bot || Math.abs(o.x - b.x) > 300 || Math.abs(o.y - b.y) > 200 || now < (this.noticed?.get(o.id) || 0)) continue;
      (this.noticed ??= new Map()).set(o.id, now + 120000);
      const key = `notice:${String(o.name).toLowerCase()}:${Math.floor(now / 120000)}`;
      Promise.resolve(svc?.claimLine ? svc.claimLine(key, bot.id) : true).then((mine) => { if (mine) this.react(o); }, () => {});
      return;
    }
  }
  /**
   * Its turn to notice that person: most times nothing, else a stop to turn to them (a smile now and then), or a face
   * as it goes on. Nothing said: a bot talks when it talks with someone.
   */
  react(o) {
    const bot = this.bot, r = Math.random();
    if (r < 0.55 || bot.state !== 'online' || this.conversing || this.greeting) return;
    if (r < 0.7 && this.stopsToTalk()) { const was = this.gen, g = this.greet(o.id, was); this.greetGen = g; this.switchTo(g); return; }
    setTimeout(() => { if (bot.state === 'online') bot.emote(pick([1, 2, 3, 5])); }, rand(400, 1500));
  }
  /** Stops, turns to them for a moment (now and then a smile); then on with what it was doing. */
  *greet(id, was) {
    const bot = this.bot;
    this.greeting = true;
    try {
      bot.walker?.stop();
      this.pausedAt = Date.now();
      const o = bot.others.get(id);
      if (o && !this.body.seat) yield* this.face(o.x);
      yield* this.wait(rand(0.9, 2.5));
      if (bot.others.has(id) && bot.state === 'online' && chance(0.5)) bot.emote(pick([1, 2, 5]));
      yield* this.wait(rand(1.5, 3));
    } finally {
      this.greeting = false;
      if (bot.state === 'online' && was && this.gen === this.greetGen) this.gen = was;
      this.greetGen = null;
    }
  }

  /**
   * Someone close by pulls a face: one back now and then, as players trade them (a person's sooner than another
   * bot's; not again for a while, so two never go on at each other). Not out hunting, nor on a party quest's maps.
   */
  sawFace(id, n) {
    const bot = this.bot, b = this.body, o = bot.others.get(id), now = Date.now();
    if (!o || !b || b.dead || id === bot.charId || this.onField() || (this.map && pqFor(this.map.id)) || now < (this.faceAt || 0)) return;
    if (Math.abs(o.x - b.x) > 160 || Math.abs(o.y - b.y) > 80) return;
    // (another bot's face just after this one's own is its answer: left at that)
    if (o.bot ? now - (this.facedAt || 0) < 8000 || !chance(0.25) : !chance(0.7)) return;
    this.faceAt = now + 15000;
    const svc = bot.service;
    Promise.resolve(svc?.claimLine ? svc.claimLine(`face:${id}:${Math.floor(now / 4000)}`, bot.id, 4000) : true).then((mine) => {
      if (mine) setTimeout(() => { if (bot.state === 'online') bot.emote(n >= 1 && n <= 7 && chance(0.7) ? n : 2); }, rand(700, 2000));
    }, () => {});
  }
  /** It died: a word to its party now and then (nothing to nobody). */
  died() {
    if (this.bot.party?.members?.length > 1 && chance(0.5)) this.speak(pick(['omg', 'rip', 'oops', 'ugh died', 'noo', 'lag...', 'brb dead lol']), { party: true, now: true });
  }
  /** A level of its own: told to its party, or to whoever it is talking with; else a smile now and then. */
  leveled() {
    const bot = this.bot;
    if (bot.party?.members?.length > 1) { if (chance(0.7)) this.speak(line('selfLevel', {}, bot.name), { party: true }); return; }
    if (this.conversing || bot.service?.social?.inChat?.(bot.id)) { if (chance(0.7)) this.speak(line('selfLevel', {}, bot.name)); return; }
    if (chance(0.4)) setTimeout(() => { if (bot.state === 'online') bot.emote(2); }, rand(800, 2500));
  }
  /** Whether it can stop what it is doing to talk with someone who walked up to it (a role's choice). */
  stopsToTalk() { return false; }
  /** Does what it agreed to in chat (roles that take orders do; see roles.mjs). */
  act() {}
  get conversing() { return !!this.convoGen && this.gen === this.convoGen; }

  /**
   * Talking with someone who walked up to it: it stops (walking about, standing around), turns to them, and answers
   * what they say after a person's pause (reading it, then typing the answer); several lines said meanwhile are
   * answered together. Back to what it was doing (`was`, the plan it stopped) once they have been quiet a while,
   * walked off or left the map; or off to do what it agreed to.
   */
  *converse(was = null) {
    yield* this.talking();
    if (was && this.gen === this.convoGen && this.bot.state === 'online') this.gen = was;
  }
  *talking() {
    const bot = this.bot;
    bot.walker?.stop();
    this.pausedAt = Date.now();
    let withId = null, said = false, quiet = 0, patience = rand(12, 20);
    while (quiet < patience) {
      const lines = this.chatQueue.splice(0);
      const them = () => (withId !== null ? bot.others.get(withId) : null);
      if (!lines.length) {
        const o = them();
        if (withId !== null && (!o || Math.abs(o.x - this.body.x) > TALK_X * 2)) break;   // gone, or walked off
        if (o && !this.body.seat) yield* this.face(o.x);
        quiet += yield {};
        continue;
      }
      const last = lines[lines.length - 1];
      withId = last.id; quiet = 0; patience = rand(12, 20);
      bot.setActivity(`talking with ${last.from}`);
      const o = them();
      if (o && !this.body.seat) yield* this.face(o.x);
      let out = null, done = false;
      answer(bot, lines.map((l) => l.text).join(' / '), { name: last.from, bot: bot.name, near: true, with: this.keepingWith(last.from) })
        .then((a) => { out = a; if (a && proposes(a.line) && ['follow', 'train', 'go', 'party'].includes(a.do)) a.do = 'nothing'; }, () => {}).finally(() => { done = true; });
      // reading it, then the answer coming back, then typed out
      yield* this.wait(rand(0.8, 1.8));
      for (let t = 0; !done && t < 20;) t += yield {};
      if (this.chatQueue.length) continue;   // (more said meanwhile: answered with it)
      // (nothing better to say: a person who walked up and spoke still gets an answer, a hi back the first time)
      if (!out) out = { line: said ? line(pick(['lol', 'yes', 'fine', 'what']), { name: last.from }, bot.name) : line('greetBack', { name: last.from }, bot.name), do: 'nothing' };
      yield* this.wait(Math.min(4, 0.4 + out.line.length * rand(0.05, 0.09)));
      if (bot.state !== 'online') return;
      bot.say(styled(bot, out.line));
      said = true;
      bot.service?.talkingWith?.(last.from, bot.id);
      bot.memory?.met(last.from, 'talked');
      // agreed to something: a moment, and off to do it (the talk ends there)
      if (out.do && out.do !== 'nothing') { yield* this.wait(rand(1, 2.5)); this.act(out, last.from); return; }
    }
  }

  /** A request (party, follow...) the role acts on; true when it answered. Roles add their own. */
  async request(from, text, kind) {
    // a game of Omok or Match Cards: yes or not now (a hanger-out mostly yes), then its room or theirs (minigame.mjs)
    if (asks.game(text) && this.orderGame && !this.bot.table && !this.onField()) {
      const yes = chance(this.bot.def.role === 'hangout' ? 0.85 : 0.5);
      this.speak(yes ? pick(['sure!', 'ok :)', 'ya lets play', 'sure why not', 'k']) : pick(['maybe later', 'nah im ok ty', 'not rn sorry']), { whisper: kind === 'whisper' ? from : null });
      if (yes && kind !== 'whisper') setTimeout(() => { if (this.bot.state === 'online' && this.bot.brain === this) this.orderGame(from); }, 2500);
      return true;
    }
    if (asks.party(text) && !this.bot.party && this.bot.def.role !== 'helper') {
      const yes = chance(0.4);
      this.speak(line(yes ? 'partyYes' : 'partyNo', {}, this.bot.name), { whisper: kind === 'whisper' ? from : null });
      if (yes) this.expectInviteFrom = { name: from, until: Date.now() + 120000 };
      return true;
    }
    return false;
  }

  /** The point on a floor it can walk to that is nearest (x, y), or null. */
  reachableNear(x, y) {
    const nav = navFor(this.map, this.body), from = nav.platformAt(this.body.fh);
    if (from === undefined) return null;
    const reach = nav.reachable(from);
    let best = null, bd = Infinity;
    for (const f of this.map.fh.floors) {
      if (!reach.has(nav.platformAt(f))) continue;
      const px = Math.max(f.x1 + 5, Math.min(f.x2 - 5, x)), py = f.y1 + ((f.y2 - f.y1) * (px - f.x1)) / ((f.x2 - f.x1) || 1);
      const d = Math.hypot(px - x, (py - y) * 1.5);
      if (d < bd) { bd = d; best = { x: px, y: py }; }
    }
    return best;
  }

  /** Walks up to an NPC on this map (by its id), talks to it, and returns its first page ({ type, text }), or null. */
  /**
   * Where to stand to talk with an NPC, as a player clicks one from a step or two off (the game takes a click on any
   * NPC on the screen): a floor it can get to, a stride to a few from the NPC, on the side it comes from mostly, and
   * as far as it can be from anyone standing there already - not on top of the NPC, nor of the others using it.
   */
  npcSpot(npc) {
    const side = this.body.x < npc.x ? -1 : 1;
    let best = null, bestGap = -1;
    for (let i = 0; i < 10; i++) {
      const s = this.reachableNear(npc.x + rand(50, 170) * (chance(0.8) ? side : -side), npc.y);
      if (!s || Math.abs(s.x - npc.x) > 260 || Math.abs(s.y - npc.y) > 120) continue;
      let gap = 9999;
      for (const o of this.bot.others.values()) gap = Math.min(gap, Math.abs(o.x - s.x) + Math.abs(o.y - s.y) * 2);
      if (gap > bestGap) { bestGap = gap; best = s; }
      if (gap > 45) break;
    }
    return best || this.reachableNear(npc.x, npc.y) || this.spotNear(npc.x, npc.y, 40) || { x: npc.x, y: npc.y };
  }
  *talkTo(npcId, most = 60) {
    const bot = this.bot;
    const npc = [...bot.npcs.values()].find((n) => n.id === npcId);
    if (!npc) return null;
    // (one it can't get next to, up on a ledge, is clicked from the nearest place it can get to with the NPC on the
    // screen, as the game lets a player click any NPC they can see)
    const onScreen = () => Math.abs(npc.x - this.body.x) < 380 && Math.abs(npc.y - this.body.y) < 280;
    const near = this.npcSpot(npc);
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
    if (name === 'npcShop') { this.shop = a[0]; return; }
    if (name === 'shopResult') { this.shopCode = a[0]; return; }
    if (name === 'questResult') { this.questAnswer = a[0]; return; }
    if (name === 'pshop') { this.pshopEvent?.(a[0]); return; }
    if (name === 'hiredCheck') { this.hiredCheck = a[0]; return; }
    if (name === 'fredrick') { this.fredrick = a[0]; return; }
    if (name === 'shopBox') { if (a[0].owner === bot.charId && !a[0].oid) this.shopOpen = false; return; }
    // (the last few kept to look back on; running counts of all of them and of the wrong answers, which a stage can need
    // more of than the list keeps)
    if (name === 'fieldEffect') { this.lastEffect = { mode: a[0], name: a[1], at: Date.now() }; this.effects = [...(this.effects || []).slice(-20), this.lastEffect]; this.effectCount = (this.effectCount || 0) + 1; if (/wrong/i.test(a[1])) this.wrongCount = (this.wrongCount || 0) + 1; return; }
    if (name === 'chat') {
      const [m] = a;
      if (m.id === bot.charId) return;
      const who = bot.others.get(m.id);
      if (who) {
        (bot.heardLines ??= []).push({ name: who.name, text: m.text, at: Date.now() });
        if (bot.heardLines.length > 20) bot.heardLines.shift();
        bot.service?.heardAd?.(bot, m.id, m.text);
        // (told to move on, out hunting: it does, and there is nothing more to answer)
        if (this.toldOff(who, m.text)) return;
        this.heard(who.name, m.text, 'map', m.id);
      }
    } else if (name === 'whisper') {
      this.heard(a[0].from, a[0].text, 'whisper');
    } else if (name === 'groupChat') {
      // (the last few kept: a party quest's stage reads the leader's word on how a try went)
      if (a[0].mode === 1) {
        this.partySaid = [...(this.partySaid || []).slice(-9), { name: a[0].name, text: a[0].text, at: Date.now() }];
        this.partyTalk(a[0].name, a[0].text);
        this.heard(a[0].name, a[0].text, 'party');
      }
    } else if (name === 'partyInvite') {
      this.invited(a[0]);
    } else if (name === 'party') {
      this.partyChanged(a[0]);
    } else if (name === 'expression') {
      this.sawFace(a[0], a[1]);
    } else if (name === 'foreignEffect') {
      // a level-up (effect 0) of someone it is with - one of its party, or someone it has been talking or keeping
      // with: a "gz" (in party chat to a party mate). Nothing to a passer-by: a bot talks only with someone.
      const [id, kind] = a;
      const who = bot.others.get(id);
      if (kind !== 0 || id === bot.charId || !who || !this.body) return;
      const mate = !!bot.party?.members?.some((m) => m.id === id);
      const known = mate || this.keepingWith(who.name) || Date.now() - (this.talkedTo.get(who.name) || 0) < 5 * 60000
        || (!!bot.friends?.is(who.name) && Math.abs(who.x - this.body.x) < 500 && Math.abs(who.y - this.body.y) < 250);
      if (known && chance(mate ? 0.7 : 0.5)) setTimeout(() => { if (bot.state === 'online') this.speak(line('levelUp', { name: who.name }, bot.name), { now: true, party: mate }); }, rand(1500, 5000));
    }
  }

  /**
   * A party invite. Helpers say yes to whoever their settings allow, and anyone to someone they agreed with in chat.
   * Another bot's invite they turn down. A person's stays open a while, as the invite window does for a player: with
   * a language model the bot weighs it (and may say so), and saying yes to it in chat meanwhile takes it; left
   * unanswered, it is turned down. Whether to take it is settled when it answers, so a yes said a moment before counts.
   */
  invited({ id, name }) {
    const bot = this.bot;
    const agreed = () => this.expectInviteFrom && this.expectInviteFrom.name === name && Date.now() < this.expectInviteFrom.until;
    const deny = () => { bot.ch?.partyDeny(name, bot.name, 0x17 /* declined, as the invite window's No */); bot.log(`turned down ${name}'s party invite`); };
    // (a friend's invite is taken, as one agreed in chat is)
    const pal = () => !!bot.friends?.is(name);
    if (bot.party || bot.service?.isBotName?.(name) || agreed() || pal() || this.acceptsInvite(name)) {
      setTimeout(() => {
        if (bot.state !== 'online') return;
        if (!bot.party && (agreed() || pal() || this.acceptsInvite(name))) this.joinParty(id, name);
        else deny();
      }, rand(1200, 4000));
      return;
    }
    const again = this.pendingInvite?.name === name && Date.now() - this.pendingInvite.at < 20000;
    this.pendingInvite = { id, name, at: Date.now() };
    setTimeout(() => {
      if (this.pendingInvite?.id !== id || this.pendingInvite.name !== name || bot.state !== 'online') return;
      this.pendingInvite = null;
      if (!bot.party && agreed()) this.joinParty(id, name); else deny();
    }, 25000);
    // (weighed once, not again for each invite they send while it is open)
    if (again || !bot.service?.llm?.cfg?.enabled) return;
    const o = [...bot.others.values()].find((p) => p.name === name);
    answer(bot, '(sends you a party invite)', { name, bot: bot.name, invite: true, near: !!o }).then((out) => {
      if (!out || bot.state !== 'online') return;
      setTimeout(() => {
        if (bot.state !== 'online') return;
        if (o && bot.others.has(o.id)) bot.say(styled(bot, out.line)); else bot.whisper(name, styled(bot, out.line));
        if (out.do === 'party') this.act(out, name);
      }, rand(800, 1600) + out.line.length * rand(50, 90));
    }, () => {});
  }
  /** Joins a party it was invited to. */
  joinParty(id, name) { this.bot.ch?.partyJoin(id); this.bot.log(`joined ${name}'s party`); this.bot.memory?.met(name, 'partied'); this.expectInviteFrom = null; this.pendingInvite = null; }
  /** Takes the invite from `name` still open, if there is one; true when it did. */
  acceptPending(name) {
    const p = this.pendingInvite;
    if (!p || p.name.toLowerCase() !== String(name).toLowerCase() || this.bot.party || Date.now() - p.at > 25000) return false;
    this.joinParty(p.id, p.name);
    return true;
  }
  acceptsInvite() { return false; }

  /**
   * A party is for something: a party quest or a boss hunt, a guild being founded, training together, keeping with
   * someone. One with nothing left to it is left, as a player leaves one: on its own in it (the other never came, or
   * left long ago) after a minute or two; its friends gone their own ways after a few minutes; standing about with
   * them with nothing on, after a little longer - with a word when someone is there to read it. A person's party is
   * kept for as long as they are here. (A party stands in the way of the next one, a party quest's first of all, and
   * what ended a friends' party was a timer that a restart of the service took with it: most bots ended up in one
   * for good.) True when it is leaving.
   */
  partyKeep(now = Date.now()) {
    const bot = this.bot, d = bot.def, p = bot.party;
    if (!p || bot.state !== 'online' || !this.map) { this.partyLoose = null; return false; }
    if (this.partyLoose?.id !== p.id) this.partyLoose = { id: p.id, seen: now, since: now, alone: rand(75, 150) * 1000, apart: rand(3, 6) * 60000, idle: rand(6, 10) * 60000 };
    const L = this.partyLoose;
    const leave = () => { if (bot.state === 'online' && bot.party?.id === L.id) bot.ch?.partyLeave(); };
    // (the leave it sent a moment ago: once more if nothing came of it)
    if (L.leaving) { if (now - L.leaving > 20000) { L.leaving = now; leave(); } return true; }
    const others = (p.members || []).filter((m) => m.id !== bot.charId);
    // what it leads or founds keeps even a party of one: the others are still to come (and nothing is left on a
    // party quest's maps, where leaving the party is leaving the quest)
    const task = d.guildTask;
    const mine = d.role === 'leader' || !!this.run || !!pqFor(this.map.id) || (!!task && now < (task.until || 0)) || !!bot.guildMind?.signedFor;
    if (mine) { L.since = now; return false; }
    if (!others.length) {
      if (now - L.seen < L.alone) return false;
      bot.log('left the party: on its own in it');
      L.leaving = now; leave();
      return true;
    }
    // with others on something: a run it was asked along on, a helper keeping with its leader, training together,
    // tagging along with one of them
    const doing = d.doing, name = String(this.following || '').toLowerCase();
    const busy = !!d.joinRun || (d.role === 'helper' && p.leader !== bot.charId)
      || (['train', 'trainWith'].includes(doing?.kind) && (!doing.until || now < doing.until))
      || (!!name && others.some((m) => String(m.name).toLowerCase() === name));
    const here = others.filter((m) => bot.others.has(m.id));
    const person = here.some((m) => !bot.service?.isBotName?.(m.name));
    if (busy || person) { L.since = now; return false; }
    // (a person in it who has gone elsewhere is given longer to come back)
    const absent = others.some((m) => !bot.service?.isBotName?.(m.name));
    if (now - L.since < (here.length ? L.idle : L.apart * (absent ? 2 : 1))) return false;
    bot.log(`left the party: ${here.length ? 'nothing more to do together' : 'everyone has gone their own way'}`);
    L.leaving = now;
    if (here.length || chance(0.4)) { this.speak(styled(bot, pick(PARTY_BYE)), { party: true, now: true }); setTimeout(leave, rand(3500, 6000)); } else leave();
    return true;
  }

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
  /**
   * About town it stops for anyone who walks up and talks, on its way somewhere too (it goes on after), unless it is
   * following someone, aboard a ship or on a party quest's maps.
   */
  stopsToTalk() { const m = this.map?.id; return !!m && !this.following && !this.body?.dead && !this.voyaging && !AFLOAT.has(m) && !pqFor(m); }

  *main() {
    const bot = this.bot;
    yield* this.wait(rand(1, 3));
    for (;;) {
      // (a role whose day is this loop: whether it takes up another now)
      if (this.ownLife && this.lifeCheck()) return;
      // (about town is its day: out on a hunting map, back to town first)
      if (this.ownLife && this.onField()) {
        bot.setActivity('back to town');
        if (!(yield* this.travel(this.map.returnMap))) yield* this.idle(rand(20, 60));
        continue;
      }
      // (no merchant any more but still in the Free Market: out of it, the way it came in; the server sends one it
      // doesn't know where from to Henesys)
      if (inFm(this.map.id) && bot.def.role !== 'merchant') {
        bot.setActivity('leaving the Free Market');
        if (!(yield* this.travel(bot.def.fmFrom || 100000000))) yield* this.idle(rand(20, 60));
        continue;
      }
      const r = Math.random();
      if (this.needsShopping?.() && chance(0.5)) { yield* this.restock(); continue; }
      // (a role that moves on from town to town: now and then, once it has stayed a while)
      if (this.roam && chance(0.05) && (yield* this.roam())) continue;
      // (one that goes about on its own business: the gear it works toward, from the store that sells it, once it can)
      if (this.gearTrips && this.buyGear && chance(0.2)) { const g = bot.wardrobe?.storeTrip(); if (g) { yield* this.buyGear(g); continue; } }
      if (r < 0.06 && this.pickQuest) { const q = this.pickQuest(); if (q) { yield* this.doQuest(q); continue; } }
      if (r < 0.42) {
        bot.setActivity('walking around');
        const spot = inFm(this.map.id) ? this.randomSpot() : this.townSpot();
        if (spot) yield* this.walk(spot.x, spot.y);
        yield* this.idle(rand(2, 8));
      } else if (r < 0.52 && this.map.seats.length) {
        const seat = yield* this.freeSeat(900);
        if (seat) { bot.setActivity('sitting'); yield* this.sit(seat, rand(15, 70)); }
        else yield* this.idle(rand(3, 8));
      } else if (r < 0.58) {
        bot.setActivity('afk');
        yield* this.wait(rand(30, 120) / this.busy);
      } else {
        bot.setActivity('hanging around');
        yield* this.idle(rand(4, 15) / this.busy);
      }
    }
  }

  /**
   * Standing around: turning now and then, an emote; a chat with another bot standing about near it, now and then
   * (which ends the standing about). Nothing said to no one: a bot talks when it talks with someone.
   */
  *idle(sec) {
    const bot = this.bot;
    // (in town with a moment to itself: a scroll it carries that goes with something it wears, used; one a while)
    if (this.map?.town && !this.body?.seat && Date.now() > (this.scrollAt || 0)) { this.scrollAt = Date.now() + rand(40, 120) * 1000; yield* useScroll(this); }
    let t = 0;
    while (t < sec) {
      const step = rand(1.5, 5);
      // (standing about until then: free to be talked to by another bot)
      this.idleUntil = Date.now() + step * 1000 + 1500;
      // (time on its hands: a whisper to a buddy elsewhere now and then)
      bot.friends?.keepInTouch();
      // (it pauses here, the chat its plan meanwhile, and stands about on after it)
      if (bot.service?.social?.maybeChat(bot)) { yield {}; continue; }
      yield* this.wait(step); t += step;
      const r = Math.random() / this.busy;
      const free = this.body.fh && !this.body.seat && !this.body.ladder;
      if (r < 0.15) yield* this.face(this.body.x + (this.body.facingRight ? -1 : 1));
      else if (r < 0.22) bot.emote(pick([1, 2, 3, 5, 6]));
      // (a hop on the spot, or a crouch for a moment, as players fidget while they wait)
      else if (r < 0.26 && free) { yield { jump: true }; yield* this.wait(0.8); }
      else if (r < 0.29 && free) { for (let c = 0, d = rand(1, 2.5); c < d;) c += yield { down: true }; }
    }
  }
}
