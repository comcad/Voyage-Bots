/**
 * The buffs a bot keeps up where it fights, as a player does: its weapon's booster, its job's guards and stat buffs,
 * and the party ones, which reach whoever of its party stands near. Each is cast by the game's own request (the
 * skill and its level), one at a time, and again when it is about to run out. Only those worth their mana: lasting
 * half a minute or more at the level it has, and leaving MP enough for its attacks.
 */
import { readAsset } from '../world/maps.mjs';

/**
 * The skills kept up: `weapons` the weapon types one goes with (none: any weapon), `booster` one that quickens the
 * attack (the swing's speed while it is on). Not here: what is cast at monsters (Threaten, Slow, Seal), what takes an
 * item or has a wait after it, summons, Dark Sight and the like. `move`: one that quickens its steps and jumps (its
 * speed and jump while it is on).
 */
const KEPT = [
  { id: 1101004, weapons: [130, 140], booster: true },   // Sword Booster (Fighter)
  { id: 1101005, weapons: [131, 141], booster: true },   // Axe Booster
  { id: 1101006 },                                       // Rage
  { id: 1101007 },                                       // Power Guard
  { id: 1201004, weapons: [130, 140], booster: true },   // Sword Booster (Page)
  { id: 1201005, weapons: [132, 142], booster: true },   // BW Booster
  { id: 1201007 },                                       // Power Guard
  { id: 1301004, weapons: [143], booster: true },        // Spear Booster
  { id: 1301005, weapons: [144], booster: true },        // Pole Arm Booster
  { id: 1301006 },                                       // Iron Will
  { id: 1301007 },                                       // Hyper Body
  { id: 1001003 },                                       // Iron Body
  { id: 2001002 },                                       // Magic Guard
  { id: 2001003 },                                       // Magic Armor
  { id: 2101001 },                                       // Meditation (Fire/Poison)
  { id: 2201001 },                                       // Meditation (Ice/Lightning)
  { id: 2111005, booster: true },                        // Spell Booster (Fire/Poison)
  { id: 2211005, booster: true },                        // Spell Booster (Ice/Lightning)
  { id: 2301003 },                                       // Invincible
  { id: 2301004 },                                       // Bless
  { id: 2311003 },                                       // Holy Symbol
  { id: 3001003 },                                       // Focus
  { id: 3101002, weapons: [145], booster: true },        // Bow Booster
  { id: 3101004, weapons: [145] },                       // Soul Arrow : Bow
  { id: 3201002, weapons: [146], booster: true },        // Crossbow Booster
  { id: 3201004, weapons: [146] },                       // Soul Arrow : Crossbow
  { id: 4101003, weapons: [147], booster: true },        // Claw Booster
  { id: 4101004, move: true },                           // Haste (Assassin)
  { id: 4111001 },                                       // Meso Up
  { id: 4201002, weapons: [133], booster: true },        // Dagger Booster
  { id: 4201003, move: true },                           // Haste (Bandit)
  { id: 4111002 },                                       // Shadow Partner (Hermit)
  { id: 4211008 },                                       // Shadow Partner (Chief Bandit)
  { id: 5101006, weapons: [148], booster: true },        // Knuckler Booster
  { id: 5201003, weapons: [149], booster: true },        // Gun Booster
  // the fourth job's: Maple Warrior for every branch, Sharp Eyes, Holy Shield
  ...[1121000, 1221000, 1321000, 2121000, 2221000, 2321000, 3121000, 3221000, 4121000, 4221000, 5121000, 5221000].map((id) => ({ id })),
  { id: 3121002 },                                       // Sharp Eyes (Bowmaster)
  { id: 3221002 },                                       // Sharp Eyes (Marksman)
  { id: 2321005 },                                       // Holy Shield
];
/** Teleport, the magicians' blink: a skill's range at a time along the floor, a while apart. */
export const TELEPORTS = [2101002, 2201002, 2301001];
const KEPT_BY_ID = new Map(KEPT.map((k) => [k.id, k]));
/** Shortest a buff has to last, at the level it has, to be worth keeping up (s). */
const WORTH = 30;
/** A cleric's Heal: cast on itself when hurt, reaching its party near it too. Worth it from half its HP a cast. */
const HEAL = 2301002, HEAL_WORTH = 50;

const levels = new Map(), poses = new Map();
/** A buff's numbers at a level, from the skill data: how long it lasts (s), its MP and HP, a booster's speed, its pose. */
function buffLevel(id, lv) {
  const key = `${id}:${lv}`;
  if (!levels.has(key)) {
    const book = String(Math.floor(id / 10000)).padStart(3, '0'), node = readAsset(`Skill/${book}.img.json`)?.skill?.[String(id)], l = node?.level?.[String(lv)];
    const a = node?.action, pose = a ? String(typeof a === 'object' ? a['0'] ?? Object.values(a)[0] : a) : null;
    levels.set(key, l ? { time: Number(l.time) || 0, mp: Number(l.mpCon) || 0, hp: Number(l.hpCon) || 0, x: Number(l.x) || 0, pose,
      speed: Number(l.speed) || 0, jump: Number(l.jump) || 0, range: Number(l.range) || 0,
      heals: Number(l.hp) || 0, lt: Array.isArray(l.lt) ? l.lt.map(Number) : null, rb: Array.isArray(l.rb) ? l.rb.map(Number) : null } : null);
  }
  return levels.get(key);
}
/** How long a pose plays (ms), from the body's frames. */
function poseMs(pose) {
  if (!poses.has(pose)) {
    const p = pose ? readAsset('Character/00002000.img.json')?.[pose] : null;
    let ms = 0;
    if (p && typeof p === 'object') for (const [k, f] of Object.entries(p)) if (/^\d+$/.test(k)) ms += Math.abs(Number(f?.delay) || 0);
    poses.set(pose, ms || 600);
  }
  return poses.get(pose);
}

/** Its Teleport, when it has one: { id, level, range (px), mp }, or null. */
export function teleportOf(bot) {
  const sk = bot.skills || {}, id = TELEPORTS.find((i) => sk[i] > 0);
  if (!id) return null;
  const d = buffLevel(id, sk[id]);
  return d ? { id, level: sk[id], range: d.range || 130, mp: d.mp } : null;
}

/** The buffs a bot with this weapon (its type) would keep up, of the skills it could learn: their ids. */
export function keptBuffs(weaponType) { return KEPT.filter((k) => !k.weapons || k.weapons.includes(weaponType)).map((k) => k.id); }

export class Buffs {
  constructor(bot) {
    this.bot = bot;
    this.until = new Map();   // skill -> when its buff runs out, by its own count
    this.pending = null;      // the cast the server has yet to answer: { id, at }
    this.retryAt = new Map(); // skill -> not tried again before (a cast the server gave nothing for)
  }
  get weaponType() { const w = this.bot.inventory?.equipped?.[-11]; return w ? Math.floor(w.id / 10000) : 0; }
  /** A death takes them all. */
  cleared() { this.until.clear(); this.pending = null; this.moved(); }
  /** The server gave a buff: the cast it was waiting on took. */
  given() { this.pending = null; this.moved(); }
  /**
   * Its steps and jumps as its buffs make them (Haste's speed and jump while it is on): handed to the body, which
   * plans its ways with the ones that fit (found in the background when it has none yet for them).
   */
  moved() {
    const bot = this.bot, skills = bot.skills || {}, now = Date.now();
    let speed = 0, jump = 0;
    for (const [id, until] of this.until) {
      if (until <= now || !KEPT_BY_ID.get(id)?.move) continue;
      const d = buffLevel(id, skills[id] || 1);
      speed += d?.speed || 0; jump += d?.jump || 0;
    }
    if (speed === (bot.buffSpeed || 0) && jump === (bot.buffJump || 0)) return;
    bot.buffSpeed = speed; bot.buffJump = jump;
    bot.applyMoveStats?.();
  }
  /**
   * The server took a buff off. One of its own running out about now is that; anything else, out on its own, is
   * something that stripped it (a monster's dispel takes them all), so all are seen to again. In a party the others'
   * buffs on it come and go too, and it goes by its own count. Once a minute at most: whatever keeps taking them is
   * not answered cast for cast.
   */
  gone() {
    const now = Date.now();
    for (const until of this.until.values()) if (Math.abs(until - now) < 5000) return;
    if (this.bot.party || now - (this.strippedAt || 0) < 60000) return;
    this.strippedAt = now;
    this.until.clear();
    this.moved();
  }
  on(id) { return (this.until.get(id) || 0) > Date.now(); }
  /** What a booster that is on adds to the attack's speed (its skill's x, -2: two steps quicker), else 0. */
  boost() {
    const skills = this.bot.skills || {}, now = Date.now();
    for (const [id, until] of this.until) {
      const k = KEPT_BY_ID.get(id);
      if (until > now && k?.booster) return buffLevel(id, skills[id] || 1)?.x || -2;
    }
    return 0;
  }
  /**
   * The next buff to cast, or null: one it has, that goes with its weapon and lasts long enough at its level, off or
   * in its last ten seconds, with the HP and MP for it (a third of its mana, and two of its attacks' worth, left
   * after). { id, level, d }.
   */
  due() {
    const bot = this.bot, skills = bot.skills || {}, s = bot.stats || {}, now = Date.now(), wt = this.weaponType;
    // (a cast the server never answered: it didn't take, and that skill waits a while)
    if (this.pending && now - this.pending.at > 2500) { this.until.delete(this.pending.id); this.retryAt.set(this.pending.id, now + 30000); this.pending = null; this.moved(); }
    if (this.pending || !wt) return null;
    const need = bot.combat?.skillMp?.() || 0;
    for (const k of KEPT) {
      const lv = skills[k.id];
      if (!lv || (k.weapons && !k.weapons.includes(wt)) || (this.until.get(k.id) || 0) - now > 10000 || now < (this.retryAt.get(k.id) || 0)) continue;
      const d = buffLevel(k.id, lv);
      if (!d || d.time < WORTH) continue;
      if ((s.mp || 0) - d.mp < Math.max(need * 2, (s.maxMp || 0) * 0.3) || (d.hp && (s.hp || 0) < Math.max(d.hp * 5, (s.maxHp || 0) * 0.4))) continue;
      return { id: k.id, level: lv, d };
    }
    return null;
  }
  /**
   * Heal, for one that has it: when it is hurt (under two thirds of its HP), with the MP for it, a cast at a time.
   * { id, level, d, mask }, or null.
   */
  healDue() {
    const bot = this.bot, lv = (bot.skills || {})[HEAL], s = bot.stats || {}, now = Date.now();
    if (!lv || !s.maxHp || !(s.hp > 0) || s.hp >= s.maxHp * 0.65 || now < (this.healAt || 0)) return null;
    const d = buffLevel(HEAL, lv);
    if (!d || d.heals < HEAL_WORTH || (s.mp || 0) < d.mp) return null;
    return { id: HEAL, level: lv, d, mask: this.partyMask(d) };
  }
  /**
   * Whom of its party a party skill reaches, as the game's request says it: a bit a member in the party's order,
   * its own always, another's when they stand in the skill's box around it; with no party, the top bit alone.
   */
  partyMask(d) {
    const bot = this.bot, members = bot.party?.members, b = bot.body;
    if (!members?.length || !b || !d.lt || !d.rb) return 0x80;
    const [x1, x2] = b.facingRight ? [b.x - d.rb[0], b.x - d.lt[0]] : [b.x + d.lt[0], b.x + d.rb[0]];
    let mask = 0;
    for (let i = 0; i < 6; i++) {
      mask <<= 1;
      const m = members[i], o = m && bot.others?.get(m.id);
      if (m && (m.id === bot.charId || (o && o.x >= x1 && o.x < x2 && o.y >= b.y + d.lt[1] && o.y < b.y + d.rb[1]))) mask |= 1;
    }
    return mask;
  }
  /** Casts the heal: the party request, its MP gone, the next not before its pose is over. How long that is (ms). */
  heal({ id, level, d, mask }) {
    const bot = this.bot, ms = poseMs(d.pose);
    bot.ch?.partyMove(id, level, mask);
    bot.stats.mp = Math.max(0, (bot.stats.mp || 0) - d.mp);
    this.healAt = Date.now() + ms + 600;
    if (bot.combat && bot.body) bot.combat.busyUntil = Math.max(bot.combat.busyUntil || 0, bot.body.now + ms);
    return ms;
  }
  /** Casts one: the request sent, its MP and HP gone, its time counted from now. How long its pose keeps it (ms). */
  cast({ id, level, d }) {
    const bot = this.bot, now = Date.now();
    this.until.set(id, now + d.time * 1000);
    this.pending = { id, at: now };
    // (one that quickens it: its steps back to plain when it runs out)
    if (KEPT_BY_ID.get(id)?.move) setTimeout(() => this.moved(), d.time * 1000 + 250);
    bot.ch?.specialMove(id, level);
    bot.stats.mp = Math.max(0, (bot.stats.mp || 0) - d.mp);
    const ms = poseMs(d.pose);
    if (bot.combat && bot.body) bot.combat.busyUntil = Math.max(bot.combat.busyUntil || 0, bot.body.now + ms);
    return ms;
  }
}
