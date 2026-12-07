/**
 * Gear as a player sees it: what a bot can wear (its level, job, stats and gender), how good a piece is for it (its
 * weapon's attack, or magic for a magician, then the stats its job uses, defence and the rest), putting on what beats
 * what it wears as it gets it, and a piece to work toward: one it could wear within a few levels that would be a real
 * step up, bought at a town's store when it has the mesos, or looked for in drops and from other players meanwhile.
 */
import { equipIndex, CLASSES, classOf } from './looks.mjs';
import { itemName } from '../world/items.mjs';
import { soldAt, storeKeepers } from '../world/stores.mjs';
import { dropIndex, mobMaps } from '../world/quests.mjs';
import { mobKind } from '../world/mobs.mjs';
import { townsFrom } from '../world/training.mjs';

const rand = (a, b) => a + Math.random() * (b - a);

/** Where each kind of equip is worn (the game's negative positions). */
const POS = { 100: -1, 101: -2, 102: -3, 103: -4, 104: -5, 105: -5, 106: -6, 107: -7, 108: -8, 110: -9, 109: -10 };
const SLOT_NAME = { '-1': 'hat', '-2': 'face accessory', '-3': 'eye accessory', '-4': 'earrings', '-5': 'top', '-6': 'bottom', '-7': 'shoes', '-8': 'gloves', '-9': 'cape', '-10': 'shield', '-11': 'weapon' };
export const kindOf = (id) => Math.floor(id / 10000);
export const isWeapon = (id) => kindOf(id) >= 130 && kindOf(id) < 170;
/** The worn position an equip goes to, or null for one it doesn't wear like that (rings, cash items...). */
export const posOf = (id) => (isWeapon(id) ? -11 : POS[kindOf(id)] ?? null);
export const slotName = (pos) => SLOT_NAME[String(pos)] || 'gear';

let byId = null;
/** What the game data says of an equip (the index's entry), or null. */
export const equipInfo = (id) => (byId ??= new Map(equipIndex().map((e) => [e.id, e]))).get(id) || null;

/** The class's own: its mask (as reqJob has it), main and second stat, and the weapon kinds its job uses. */
function jobFacts(job, want = null) {
  const cls = classOf(job || 0), c = CLASSES[cls] || CLASSES.beginner;
  // (a first job's weapons: the branch it is going for, as a thief that will be an Assassin keeps to claws)
  const branch = job % 100 ? c.branches.find((b) => b.job === job - (job % 10)) : job ? c.branches.find((b) => b.job === want) || null : null;
  const weapons = branch ? branch.weapons : [...new Set(c.branches.flatMap((b) => b.weapons))];
  return { cls, mask: c.mask, main: branch?.main || c.main, second: branch?.second || c.second, weapons, magic: cls === 'magician' };
}

/** Whether the bot can wear this equip now (or by `level`, its stats then given as `stats`). */
/**
 * Whether an equip is made for its gender, as the game's client checks before putting one on: the id's thousands digit
 * (0 male, 1 female, anything else either); a GM wears anything.
 */
export function genderFits(bot, id) {
  const g = Math.floor(id / 1000) % 10, branch = Math.floor(((bot.stats.job || 0) % 1000) / 100);
  if (Math.floor(id / 1000000) !== 1 || g > 1 || branch === 8 || branch === 9) return true;
  return g === Number(bot.stats.gender ?? bot.def?.gender ?? 0);
}

export function canWear(bot, e, level = bot.stats.level || 1, stats = bot.stats) {
  if (!e || e.cash || e.lv > level || posOf(e.id) === null) return false;
  const f = jobFacts(bot.stats.job || 0, bot.def?.wantJob?.branch);
  // reqJob: 0 anyone, else the classes' bits (a beginner only what anyone can wear)
  if (e.job < 0 ? f.mask !== 0 : e.job !== 0 && !(e.job & f.mask)) return false;
  if (isWeapon(e.id) && !f.weapons.includes(e.kind)) return false;
  if (!genderFits(bot, e.id)) return false;
  return (e.str || 0) <= (stats.str || 0) && (e.dex || 0) <= (stats.dex || 0) && (e.int || 0) <= (stats.int || 0) && (e.luk || 0) <= (stats.luk || 0);
}

/**
 * Whether a weapon takes both hands, as the server goes by when one is put on (a shield worn comes off then, and a
 * shield put on takes such a weapon off): every kind from two-handed swords to guns, spears, claws and knuckles too.
 */
export const twoHanded = (id) => isWeapon(id) && kindOf(id) >= 140 && kindOf(id) <= 149;
/** Whether a weapon is one its job fights with (one from before its job, a beginner's club say, is not). */
export function ownWeapon(bot, id) {
  return isWeapon(id) && jobFacts(bot.stats.job || 0, bot.def?.wantJob?.branch).weapons.includes(kindOf(id));
}
/** What each ranged weapon kind shoots, as a test of an item id: arrows for bows, their own for crossbows, stars, bullets. */
const SHOOTS = { 145: (id) => Math.floor(id / 1000) === 2060, 146: (id) => Math.floor(id / 1000) === 2061, 147: (id) => Math.floor(id / 10000) === 207, 149: (id) => Math.floor(id / 10000) === 233 };
/**
 * Whether this is ammunition it has a use for: what its job's weapons shoot (a beginner's, the job it is going for),
 * or the weapon it holds.
 */
export function shootsAmmo(bot, id) {
  const want = bot.def?.wantJob?.branch, kinds = new Set(jobFacts(bot.stats.job || 0, want).weapons);
  if (!bot.stats.job && want) for (const k of jobFacts(want).weapons) kinds.add(k);
  const w = bot.inventory?.equipped?.[-11];
  if (w && isWeapon(w.id)) kinds.add(kindOf(w.id));
  return [...kinds].some((k) => SHOOTS[k]?.(id));
}
/** Whether every weapon its job uses takes both hands (a bowman's, a claw thief's, a pirate's): no shield for it. */
const noShield = (bot) => jobFacts(bot.stats.job || 0, bot.def?.wantJob?.branch).weapons.every((k) => k >= 140 && k <= 149);
/** A worn piece's worth to it: one it could never have put on, or a weapon not of its job, counts for nothing. */
const wornWorth = (bot, w, pos) => (w && genderFits(bot, w.id) && (Number(pos) !== -11 || ownWeapon(bot, w.id)) ? worth(bot, w) : 0);

/**
 * How good a piece is for this bot: its attack (magic for a magician) first, then the stats its job lives on, then
 * accuracy, defence, speed and the rest. `it`: an item it has (its own stats, scrolled or not) or a catalogue entry.
 */
export function worth(bot, it, e = equipInfo(it?.id)) {
  if (!it) return 0;
  const f = jobFacts(bot.stats.job || 0), own = it.watk !== undefined;
  const v = (mine, base) => (own ? Number(it[mine]) || 0 : Number(e?.[base]) || 0);
  const att = f.magic ? v('matk', 'mad') : v('watk', 'pad');
  const stat = (k) => v(k, `i${k}`);
  // (2 for being anything at all: a bare slot is the worst there is)
  return 2 + att * 4 + (f.magic ? v('watk', 'pad') * 0.2 : v('matk', 'mad') * 0.1) + stat(f.main) * 2 + stat(f.second)
    + v('acc', 'acc') * 0.5 + v('avoid', 'eva') * 0.3 + v('wdef', 'pdd') * 0.1 + v('mdef', 'mdd') * 0.06 + v('speed', 'ispeed') * 0.4
    + v('jump', 'ijump') * 0.3 + v('hp', 'hp') * 0.02 + v('mp', 'mp') * 0.01 + (e?.lv || 0) * 0.1;
}

/**
 * The best change of gear in its bag: { slot (in the equip tab), pos, it, worn, gain }, or null. An overall against a
 * top and bottom counts both; a two-handed weapon takes the shield off (so it needs a free slot for it).
 */
export function bestSwap(bot, skip = () => false) {
  const inv = bot.inventory;
  if (!inv) return null;
  const worn = inv.equipped || {}, free = bot.freeSlots?.(1) ?? 0;
  let best = null;
  for (const [slot, it] of Object.entries(inv[1] || {})) {
    if (!it || Number(slot) <= 0 || skip(Number(slot), it.id)) continue;
    const e = equipInfo(it.id), pos = posOf(it.id);
    if (pos === null || !canWear(bot, e)) continue;
    // (a worn piece it could never have put on, or a weapon not of its job, counts for nothing: anything that fits
    // beats it)
    const cur = worn[pos];
    let gain = worth(bot, it, e) - wornWorth(bot, cur, pos);
    if (e.kind === 105 && worn[-6]) { if (free < 1) continue; gain -= wornWorth(bot, worn[-6], -6); }
    if (e.kind === 104 && cur && kindOf(cur.id) === 105) continue;   // (a top in place of an overall leaves it bare-legged)
    // (nor bottoms under an overall: the server takes the overall off for them, and round it would go)
    if (e.kind === 106 && worn[-5] && kindOf(worn[-5].id) === 105) continue;
    if (pos === -11 && twoHanded(it.id) && worn[-10]) { if (free < 1) continue; gain -= wornWorth(bot, worn[-10], -10); }
    // (no shield over a weapon that takes both hands: the server would take the weapon off, and round it would go)
    if (pos === -10 && (noShield(bot) || (worn[-11] && twoHanded(worn[-11].id)))) continue;
    if (gain > 1 && (!best || gain > best.gain)) best = { slot: Number(slot), pos, it, worn: cur || null, gain };
  }
  return best;
}

/**
 * How a piece can be had: a store in a town it can walk to that sells it ({ store }), or monsters near its level that
 * drop it, found on some map ({ drop }); null when neither (an event's prize, say: nobody works toward that).
 */
function source(e, level, towns) {
  const store = soldAt(e.id).find((s) => !towns || towns.has(s.town));
  if (store) return { store: { npc: store.npc, map: store.map, town: store.town, price: store.price } };
  const d = (dropIndex()[e.id] || []).filter((x) => !x.quest && mobMaps(x.mob).length && !mobKind(x.mob).boss && mobKind(x.mob).level <= level + 15)
    .sort((a, b) => b.chance - a.chance)[0];
  return d ? { drop: { mob: d.mob, level: mobKind(d.mob).level } } : null;
}

/**
 * A piece to work toward: among what its job could wear from a few levels back to ten levels on (its main stat by
 * then grown with the levels, the others as they are), and that can be had (a store sells it, or monsters near its
 * level drop it), the ones that would add most over what it wears now, its weapon counted first and a store's a
 * little ahead; one of the best few. null when nothing is worth it.
 */
export function pickGoal(bot, skip = []) {
  const level = bot.stats.level || 1, f = jobFacts(bot.stats.job || 0), worn = bot.inventory?.equipped || {};
  // (no weapon of its job yet: that first, before anything else)
  const armed = !!worn[-11] && ownWeapon(bot, worn[-11].id);
  const towns = bot.map ? new Set(townsFrom(bot.map.id, bot.service?.settings?.keepOut || [], bot.def.fmFrom).map((t) => t.id)) : null;
  const out = [];
  for (const e of equipIndex()) {
    if (e.cash || e.lv < level - 3 || e.lv > level + 10 || skip.includes(e.id) || posOf(e.id) === null) continue;
    // (rings and the like aside: the pieces everyone works toward)
    if (![-1, -5, -6, -7, -8, -9, -10, -11].includes(posOf(e.id))) continue;
    if ((!armed && posOf(e.id) !== -11) || (posOf(e.id) === -10 && noShield(bot))) continue;
    const later = { ...bot.stats, [f.main]: (bot.stats[f.main] || 0) + 5 * Math.max(0, e.lv - level) };
    if (!canWear(bot, e, Math.max(level, e.lv), later)) continue;
    const cur = worn[posOf(e.id)];
    let gain = worth(bot, e, e) - wornWorth(bot, cur, posOf(e.id));
    if (posOf(e.id) === -11) gain *= 1.4;
    if (gain < 4) continue;
    const from = source(e, Math.max(level, e.lv), towns);
    if (!from) continue;
    if (from.store) gain *= 1.2;
    out.push({ e, gain, from });
  }
  if (!out.length) return null;
  out.sort((a, b) => b.gain - a.gain);
  // (one with no weapon of its job wants one now: one it can wear already, at a price it has, where there is one)
  const now = armed ? out : out.filter((o) => o.e.lv <= level && (!o.from.store || o.from.store.price <= (bot.meso || 0)));
  const pool = now.length ? now : out;
  const { e, from } = pool[Math.floor(Math.random() * Math.min(3, pool.length))];
  return {
    id: e.id, name: itemName(e.id), slot: slotName(posOf(e.id)), lv: e.lv, since: Date.now(),
    why: e.lv > level ? `a ${slotName(posOf(e.id))} for level ${e.lv}` : `a better ${slotName(posOf(e.id))}`,
    ...from,
  };
}

/**
 * Gear for a bot as it plays: puts on what beats what it wears (a moment after it gets it, levels up or changes job,
 * one piece at a time with a person's pause), keeps a piece to work toward in its memory (which the market reads as
 * something it wants), and notes when it gets it.
 */
export class Wardrobe {
  constructor(bot) { this.bot = bot; this.timer = null; this.tried = new Map(); }

  /** A look at its gear soon (after `ms` or so), unless one is due already. */
  soon(ms = rand(2000, 6000)) {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.check(); }, ms);
  }
  stop() { clearTimeout(this.timer); this.timer = null; }

  /** Busy with something that a change of gear would get in the way of (a window open, dead, not on a map). */
  busy() {
    const b = this.bot, br = b.brain;
    return b.state !== 'online' || !b.ch || !b.inventory || b.body?.dead || b.trade?.room || br?.shopOpen || br?.pshopRoom || br?.shop;
  }

  check() {
    const b = this.bot;
    if (this.busy()) { if (b.state === 'online') this.soon(rand(8000, 15000)); return; }
    // (a piece the server wouldn't put on, still in the bag where it was: not tried again this time in the game)
    const swap = bestSwap(b, (slot, id) => this.tried.get(`${slot}:${id}`) >= 2);
    if (swap) {
      const k = `${swap.slot}:${swap.it.id}`;
      this.tried.set(k, (this.tried.get(k) || 0) + 1);
      b.ch.moveItem(1, swap.slot, swap.pos, 1);
      b.log(`put on ${itemName(swap.it.id)}${swap.worn ? ` instead of ${itemName(swap.worn.id)}` : ''}`);
      this.soon(rand(1500, 3500));   // (the next piece, if there is one)
      return;
    }
    // (a piece made for the other gender, from a bot made before that was checked, with nothing in the bag to wear in
    // its place: taken off all the same, as the game would never have let it on; a goal for that slot follows)
    const odd = Object.entries(b.inventory.equipped || {}).find(([pos, it]) => it && !genderFits(b, it.id) && (this.tried.get(`off:${pos}`) || 0) < 2);
    if (odd) {
      const lim = b.inventory.limits?.[1] || 24, bag = b.inventory[1] || {};
      let to = 0;
      for (let s = 1; s <= lim && !to; s++) if (!bag[s]) to = s;
      if (to) {
        this.tried.set(`off:${odd[0]}`, (this.tried.get(`off:${odd[0]}`) || 0) + 1);
        b.ch.moveItem(1, Number(odd[0]), to, 1);
        b.log(`took off ${itemName(odd[1].id)}: made for the other gender`);
        this.soon(rand(1500, 3500));
        return;
      }
    }
    this.goals();
  }

  /** The piece it is working toward: got (in its bag or worn) is noted and another picked, now and then. */
  goals() {
    const b = this.bot, mem = b.memory;
    if (!mem) return;
    const goal = mem.goals.find((g) => !g.got);
    const has = (id) => b.count(id) > 0 || Object.values(b.inventory?.equipped || {}).some((it) => it?.id === id);
    if (goal && has(goal.id)) {
      goal.got = Date.now();
      b.log(`got ${goal.name}, the ${goal.slot} it had been working toward`);
      mem.touch();
      return;
    }
    // (one given up on after a long while: something else to work toward; and one that isn't a weapon, for one with no
    // weapon of its job, or a shield for a job whose weapons take both hands: a weapon comes first, a shield never)
    const w = b.inventory?.equipped?.[-11], armed = !!w && ownWeapon(b, w.id);
    if (goal && (Date.now() - goal.since > 3 * 86400000 || (b.inventory && !armed && goal.slot !== 'weapon') || (goal.slot === 'shield' && noShield(b)))) {
      goal.got = -1; goal.gaveUp = Date.now(); mem.touch();
    }
    if (!mem.goals.find((g) => !g.got)) {
      const next = pickGoal(b, mem.goals.slice(-10).map((g) => g.id));
      if (next) {
        mem.goals.push(next);
        if (mem.goals.length > 20) mem.goals.splice(0, mem.goals.length - 20);
        b.log(`now working toward ${next.name} (${next.why}${next.store ? `, ${next.store.price} mesos at a store` : ''})`);
        mem.touch();
      }
    }
  }

  /** The store trip worth making now: its goal sold at a store, wearable now, with the mesos (and some to spare). */
  storeTrip() {
    const b = this.bot, goal = b.memory?.goals.find((g) => !g.got);
    if (!goal?.store || goal.lv > (b.stats.level || 1)) return null;
    // (not again soon after a trip that didn't get there, nor to a town it can't walk to from here)
    if (Date.now() - (goal.tripFailed || 0) < 30 * 60000) return null;
    const town = goal.store.town ?? storeKeepers().find((k) => k.map === goal.store.map && k.npc === goal.store.npc)?.town;
    if (b.map && town && !townsFrom(b.map.id, b.service?.settings?.keepOut || [], b.def.fmFrom).some((t) => t.id === town)) return null;
    // (a weapon of its job, for one without: worth all it has, nothing kept back)
    const w = b.inventory?.equipped?.[-11];
    const spare = goal.slot === 'weapon' && !(w && ownWeapon(b, w.id)) ? 0 : 2000 + 200 * (b.stats.level || 1);
    return (b.meso || 0) >= goal.store.price + spare ? goal : null;
  }
}
