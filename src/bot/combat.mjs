/**
 * Fighting and staying alive, as a player's game does it: the plain attack with the weapon worn (its pose, its attack
 * speed, the monster in reach in front, damage rolled under the game's own maximum for the stats and weapon, so the
 * server never takes it for a hack), monsters' touches (TAKE_DAMAGE), potions when low, natural recovery while still,
 * picking up drops, and going back to town after dying.
 */
import { readAsset } from '../world/maps.mjs';
import { trapsOf, trapBox } from '../world/traps.mjs';
import { shotBlocked } from '../world/shots.mjs';

/** How hard a blow throws you, each way (px/s). */
const KNOCKBACK = 270;
/** The body monsters and traps touch: 44 by 65 round the feet, as the game takes a standing character. */
const bodyAt = (x, y) => ({ left: Math.round(x) - 22, right: Math.round(x) + 22, top: Math.round(y) - 65, bottom: Math.round(y) });

/** The game's body actions in order: an attack packet carries one's index (for a name that comes twice, the first). */
const ACTIONS = [
  'walk1', 'walk2', 'stand1', 'stand2', 'alert', 'swingO1', 'swingO2', 'swingO3', 'swingOF', 'swingT1', 'swingT2',
  'swingT3', 'swingTF', 'swingP1', 'swingP2', 'swingPF', 'stabO1', 'stabO2', 'stabOF', 'stabT1', 'stabT2', 'stabTF',
  'shoot1', 'shoot2', 'swingO1', 'swingO2', 'swingO3', 'shootF', 'swingO1', 'swingO3', 'stabO1', 'heal', 'proneStab',
  'prone', 'fly', 'jump', 'ladder', 'rope', 'dead', 'sit', 'tired', 'alert2', 'alert3', 'alert4', 'alert5', 'alert6',
  'ladder2', 'rope2', 'shoot6', 'magic1', 'magic2', 'magic3', 'magic5', 'burster1', 'burster2', 'savage', 'avenger',
  'assaulter', 'prone2', 'assassination', 'assassinationS', 'rush', 'rush2', 'brandish1', 'brandish2', 'sanctuary',
  'meteor', 'paralyze', 'blizzard', 'genesis', 'ninjastorm', 'blast', 'holyshield', 'showdown', 'resurrection',
  'chainlightning', 'smokeshell', 'handgun', 'somersault', 'straight', 'eburster', 'backspin', 'eorb', 'screw',
  'doubleupper', 'dragonstrike', 'doublefire', 'triplefire', 'fake', 'airstrike', 'edrain', 'octopus', 'backstep',
  'shot', 'recovery', 'fireburner', 'coolingeffect', 'fist',
];
const ACTION_ID = {};
ACTIONS.forEach((a, i) => { if (!(a in ACTION_ID)) ACTION_ID[a] = i; });
/** A claw's throws go as 24-26 (drawn swingO1-3); a spell with no pose of its own as 28 or 29 (drawn swingO1, swingO3). */
const CLAW_THROW = { swingO1: 24, swingO2: 25, swingO3: 26 };
const SPELL_POSES = [[28, 'swingO1'], [29, 'swingO3']];
/** When a pose's blow lands (ms at normal speed), the start of each target's delay in the attack. */
const HIT_DELAY = { alert3: 1000, brandish1: 360, brandish2: 240, blast: 540, burster1: 600, burster2: 600, swingP1: 450, swingP2: 450, swingO1: 450,
  swingO3: 450, shoot1: 450, shoot2: 670, shoot6: 640, paralyze: 400, meteor: 2160, blizzard: 2160, genesis: 1800, magic1: 900, magic2: 350,
  savage: 360, shot: 240 };
const poseLengths = new Map();
/** How long a pose plays at normal speed (ms): its frames' delays in the body data, else the table below. */
function poseMs(pose) {
  if (!poseLengths.has(pose)) {
    const p = readAsset('Character/00002000.img.json')?.[pose];
    let ms = 0;
    if (p && typeof p === 'object') for (const [k, f] of Object.entries(p)) if (/^\d+$/.test(k)) ms += Math.abs(Number(f?.delay) || 0);
    poseLengths.set(pose, ms || POSE_MS[pose] || 800);
  }
  return poseLengths.get(pose);
}
/** A weapon's attack poses by its info/attack type, and its shooting poses. */
const ATTACK_POSES = { 1: ['swingO1', 'swingO2', 'swingO3', 'stabO1', 'stabO2'], 2: ['swingT2', 'swingP1', 'swingP2', 'stabT1', 'stabT2'], 3: ['swingT1', 'swingT3'],
  4: ['swingT1', 'stabT1'], 5: ['swingT1', 'swingT2', 'swingT3', 'stabO1', 'stabO2'], 6: ['swingO2'], 7: ['stabO1', 'stabO2'], 8: ['stabO1', 'stabO2'], 9: ['swingT1', 'swingT2'] };
const SHOOT_POSES = { 3: ['shoot1'], 4: ['shoot2'], 7: ['swingO1', 'swingO2', 'swingO3'], 9: ['shot'] };
/** How long each pose plays at normal speed (ms): the body's frames. */
const POSE_MS = { swingO1: 800, swingO2: 800, swingO3: 800, stabO1: 800, stabO2: 800, swingT1: 800, swingT2: 800, swingT3: 800, stabT1: 750, stabT2: 750, swingP1: 800, swingP2: 800, shoot1: 800, shoot2: 820 };
/** Damage multipliers by weapon kind (the game's weapon types); [swing, stab] where they differ. */
const MULT = { 30: 4.0, 31: 4.4, 32: 4.4, 33: 4.0, 37: 3.6, 38: 3.6, 40: 4.6, 41: 4.8, 42: 4.8, 43: 5.0, 44: 5.0, 45: 3.4, 46: 3.6, 47: 3.6, 48: 4.8, 49: 3.6 };
const POSE_MULT = { 31: [4.4, 3.2], 32: [4.4, 3.2], 41: [4.8, 3.4], 42: [4.8, 3.4], 43: [3.0, 5.0], 44: [5.0, 3.0] };
const RANGED = new Set([45, 46, 47, 49]);
// what each ranged weapon shoots: bows their arrows (206 0xxx), crossbows theirs (206 1xxx), claws stars, guns bullets
const AMMO = { 45: (id) => Math.floor(id / 1000) === 2060, 46: (id) => Math.floor(id / 1000) === 2061, 47: (id) => Math.floor(id / 10000) === 207, 49: (id) => Math.floor(id / 10000) === 233 };
const pad8 = (n) => String(n).padStart(8, '0');
export const HP_POTIONS = new Set([2000000, 2000001, 2000002, 2000004, 2000005, 2001000, 2001001, 2001002, 2002000, 2022000, 2022003]);
const MP_POTIONS = new Set([2000003, 2000004, 2000005, 2000006, 2001000, 2001001, 2001002]);

let standard = null;
/** The standard weapon defence for a class (0 beginner .. 5 pirate) at a level, from Base/StandardPDD.img (gaps take the last value). */
function standardPdd(cls, lv) {
  if (!standard) {
    const j = readAsset('Base/StandardPDD.img.json') || {};
    standard = [];
    for (let c = 0; c < 6; c++) { let last = 0; standard[c] = []; for (let l = 0; l <= 200; l++) { const v = Number(j?.[c]?.[l]) || 0; if (v > 0) last = v; standard[c][l] = last; } }
  }
  return standard[cls]?.[Math.min(200, lv)] || 0;
}

const skillData = new Map(), endures = new Map();
/** An attack skill's numbers at a level, from Skill/<book>.img: damage %, magic attack, lines, monsters, MP. */
function skillLevel(id, lv) {
  const key = `${id}:${lv}`;
  if (!skillData.has(key)) {
    const book = Math.floor(id / 10000);
    const node = readAsset(`Skill/${String(book).padStart(3, '0')}.img.json`)?.skill?.[String(id)]?.level?.[String(lv)];
    skillData.set(key, node ? { damage: Number(node.damage) || 100, mad: Number(node.mad) || 0, lines: Number(node.attackCount || node.bulletCount) || 1,
      mobs: Number(node.mobCount) || 1, mp: Number(node.mpCon) || 0, hp: Number(node.hpCon) || 0, range: Number(node.range) || 0,
      action: actionOf(book, id) } : null);
  }
  return skillData.get(key);
}
/** A skill's own pose in the game data (its action node), or null. */
function actionOf(book, id) {
  const a = readAsset(`Skill/${String(book).padStart(3, '0')}.img.json`)?.skill?.[String(id)]?.action;
  if (!a) return null;
  const list = typeof a === 'object' ? Object.keys(a).filter((k) => /^\d+$/.test(k)).map((k) => String(a[k])) : [String(a)];
  return list.length ? list : null;
}
const WARRIOR_WEAPONS = [130, 131, 132, 140, 141, 142, 143, 144];
/** A box a skill reaches, as the game data writes it for one facing left: [left, top, right, bottom] from the feet. */
const SWING_BOX = [-90, -70, 10, 5];
/**
 * Which attack skills go with which weapons, and how the game's client sends them (best first, the later jobs' before
 * the earlier ones'): kind, weapons (by weapon type), pose (a name, or one picked by the weapon or level), and where it
 * reaches. `area`: box (a box in front, mirrored when facing right), around (a box all round), spell (a single spell's
 * reach ahead, a ball stopped by the ground or a wall), line (the first on its line, stopped likewise; `far` its
 * range), pierce (through everything on its line, a tenth less each), or none (the plain reach). `ultimate`: every
 * target struck at once. `hpOver`: HP it needs. `again`: a wait after it lands. `instead`: the skill it replaces once
 * learned.
 */
const SKILLS = [
  // fourth job
  { id: 1121008, kind: 'melee', weapons: [130, 131, 140, 141], pose: (w) => (w === 140 || w === 141 ? 'brandish2' : 'brandish1'), area: 'box', box: [-150, -110, -10, 0] },   // Brandish
  { id: 1221009, kind: 'melee', weapons: [130, 132, 140, 142], pose: 'blast', area: 'box', box: SWING_BOX },                                      // Blast
  { id: 2121007, kind: 'magic', weapons: [137, 138], pose: 'meteor', area: 'around', box: [-400, -350, 400, 250], ultimate: true },              // Meteor Shower
  { id: 2221007, kind: 'magic', weapons: [137, 138], pose: 'blizzard', area: 'around', box: [-400, -350, 400, 250], ultimate: true },            // Blizzard
  { id: 2321008, kind: 'magic', weapons: [137, 138], pose: 'genesis', area: 'around', box: [-400, -350, 400, 250], ultimate: true },             // Genesis
  { id: 2121006, kind: 'magic', weapons: [137, 138], pose: 'paralyze', area: 'spell' },                                                          // Paralyze
  { id: 2321007, kind: 'magic', weapons: [137, 138], pose: 'shoot1', area: 'spell', ball: true },                                                // Angel Ray
  { id: 4121007, kind: 'ranged', weapons: [147], area: 'line', luck: true },                                                                     // Triple Throw
  // third job
  { id: 1311001, kind: 'melee', weapons: [143], pose: (w, lv) => (lv > 15 ? 'burster2' : 'burster1'), area: 'box', box: [-150, -70, -16, 0] },   // Spear Crusher
  { id: 1311002, kind: 'melee', weapons: [144], pose: (w, lv) => (lv > 15 ? 'burster2' : 'burster1'), area: 'box', box: [-150, -70, -16, 0] },   // Pole Arm Crusher
  { id: 1311003, kind: 'melee', weapons: [143], pose: () => pick2('swingP1', 'swingP2'), area: 'box', boxes: { swingP1: [-133, -120, -51, 24], swingP2: [-116, -122, -47, 20] }, hpOver: 30 },   // Dragon Fury: Spear
  { id: 1311004, kind: 'melee', weapons: [144], pose: () => pick2('swingP1', 'swingP2'), area: 'box', boxes: { swingP1: [-133, -120, -51, 24], swingP2: [-116, -122, -47, 20] }, hpOver: 30 },   // Dragon Fury: Pole Arm
  { id: 1111008, kind: 'melee', weapons: WARRIOR_WEAPONS, pose: 'alert3', area: 'around', box: [-200, -150, 200, 150] },                          // Shout
  { id: 2211002, kind: 'magic', weapons: [137, 138], pose: 'magic2', area: 'around', box: [-200, -150, 200, 150] },                              // Ice Strike
  { id: 2311004, kind: 'magic', weapons: [137, 138], pose: 'magic2', area: 'around', box: [-170, -50, 170, 50] },                                // Shining Ray
  { id: 2211003, kind: 'magic', weapons: [137, 138], pose: 'magic1', area: 'spell' },                                                            // Thunder Spear
  { id: 2111006, kind: 'magic', weapons: [137, 138], pose: 'shoot6', area: 'spell', ball: true },                                                // Element Composition (F/P)
  { id: 2211006, kind: 'magic', weapons: [137, 138], pose: 'shoot6', area: 'spell', ball: true },                                                // Element Composition (I/L)
  { id: 3111004, kind: 'ranged', weapons: [145], pose: 'shoot1', area: 'around', box: [-210, -100, 210, 100], later: 400 },                      // Arrow Rain
  { id: 3211004, kind: 'ranged', weapons: [146], pose: 'shoot2', area: 'around', box: [-210, -100, 210, 100], later: 400 },                      // Arrow Eruption
  { id: 3111006, kind: 'ranged', weapons: [145], pose: 'shoot1', area: 'line' },                                                                 // Strafe (bow)
  { id: 3211006, kind: 'ranged', weapons: [146], pose: 'shoot2', area: 'line' },                                                                 // Strafe (crossbow)
  { id: 5210000, kind: 'ranged', weapons: [149], pose: 'triplefire', area: 'line', far: 350, instead: 5001003 },                                // Burst Fire
  // second job
  { id: 2201005, kind: 'magic', weapons: [137, 138], area: 'around', box: [-170, -70, 170, 70] },                                                // Thunder Bolt
  { id: 2201004, kind: 'magic', weapons: [137, 138], area: 'spell' },                                                                            // Cold Beam
  { id: 2101004, kind: 'magic', weapons: [137, 138], pose: 'shoot1', area: 'spell', ball: true },                                                // Fire Arrow
  { id: 2101005, kind: 'magic', weapons: [137, 138], pose: 'swingO3', area: 'spell', ball: true },                                               // Poison Breath
  { id: 2301005, kind: 'magic', weapons: [137, 138], pose: 'shoot1', area: 'spell', ball: true },                                                // Holy Arrow
  { id: 3201005, kind: 'ranged', weapons: [146], pose: 'shoot2', area: 'pierce' },                                                               // Iron Arrow
  { id: 4201005, kind: 'melee', weapons: [133], pose: 'savage', area: 'box', box: SWING_BOX },                                                   // Savage Blow
  { id: 5101003, kind: 'melee', weapons: [148], pose: 'doubleupper', area: 'box', box: SWING_BOX, wire: 350, again: 1000 },                      // Double Uppercut
  { id: 5201001, kind: 'ranged', weapons: [149], pose: 'shot', area: 'box', box: [-250, -80, -10, 40] },                                         // Invisible Shot
  // first job
  { id: 1001005, kind: 'melee', weapons: [130, 131, 132, 140, 141, 142, 143, 144], many: true },   // Slash Blast
  { id: 1001004, kind: 'melee', weapons: [130, 131, 132, 140, 141, 142, 143, 144] },               // Power Strike
  { id: 3001005, kind: 'ranged', weapons: [145, 146] },                                            // Double Shot
  { id: 3001004, kind: 'ranged', weapons: [145, 146] },                                            // Arrow Blow
  { id: 4001344, kind: 'ranged', weapons: [147], luck: true },                                      // Lucky Seven
  { id: 4001334, kind: 'melee', weapons: [133] },                                                  // Double Stab
  { id: 2001005, kind: 'magic', weapons: [137, 138] },                                             // Magic Claw
  { id: 2001004, kind: 'magic', weapons: [137, 138] },                                             // Energy Bolt
  { id: 5001002, kind: 'melee', weapons: [148], many: true },                                      // Somersault Kick
  { id: 5001001, kind: 'melee', weapons: [148] },                                                  // Flash Fist
  { id: 5001003, kind: 'ranged', weapons: [149] },                                                 // Double Shot (gun)
];

const pick2 = (a, b) => (Math.random() < 0.5 ? a : b);
/** How far in front a skill reaches (for standing to fight it): its box's far edge, or none for the others. */
function reachOf(sk) {
  if (!sk) return 65;
  const box = sk.box || (sk.boxes && Object.values(sk.boxes)[0]);
  return box && sk.area !== 'around' ? -box[0] : box ? box[2] : 0;
}
const SKILL_BY_ID = new Map(SKILLS.map((x) => [x.id, x]));
/** The attack skills it knows how to use, best first (the SP plan puts points in these first). */
export const attackSkills = () => SKILLS.map((s) => s.id);

const weapons = new Map();
function weaponInfo(id) {
  if (!weapons.has(id)) weapons.set(id, readAsset(`Character/Weapon/${pad8(id)}.img.json`)?.info || {});
  return weapons.get(id);
}

export class Combat {
  constructor(bot) {
    this.bot = bot;
    this.busyUntil = 0;       // an attack's pose playing
    this.hitUntil = 0;        // the blink after a blow: no other touch hurts
    this.potionAt = 0; this.regenAt = 0; this.regenX = null; this.deadAt = 0;
  }

  get inv() { return this.bot.inventory; }
  get weapon() { return this.inv?.equipped?.[-11]; }
  /** The sum of a stat over what is worn. */
  worn(k) { let s = 0; for (const it of Object.values(this.inv?.equipped || {})) s += it[k] || 0; return s; }
  stat(k) { return (this.bot.stats[k] || 0) + this.worn(k); }

  /** The item and slot of the first stack in a tab whose id matches. */
  find(tab, test) { for (const [slot, it] of Object.entries(this.inv?.[tab] || {})) if (it && test(it.id) && (it.qty ?? 1) > 0) return { slot: Number(slot), ...it }; return null; }

  /**
   * How the bot attacks now: { kind, pose, speed, cat, attackType, ammo } for the plain attack (ranged needs
   * ammunition, else it swings), or with an attack skill it has, fits its weapon and has the MP (and HP) for: its best
   * one, the later jobs' first. `pick` (an attack about to go out): the one that does most to what is in reach now, of
   * the skills and the plain attack (a magician casting whenever it can; another using a skill most of the time,
   * players don't every swing).
   */
  style({ pick = false } = {}) {
    const w = this.weapon;
    if (!w) return null;
    const wt = Math.floor(w.id / 10000), cat = wt % 100, info = weaponInfo(w.id), type = Number(info.attack) || 1;
    const ammo = AMMO[cat] && this.find(2, AMMO[cat]);
    const ranged = RANGED.has(cat) && !!ammo;
    const poses = (ranged ? SHOOT_POSES[type] : ATTACK_POSES[type]) || ATTACK_POSES[1];
    const pose = poses[Math.floor(Math.random() * poses.length)];
    // (its speed: the weapon's, and a booster's two steps quicker while one is on; 2 the quickest, 10 the slowest)
    const boost = this.bot.buffs?.boost() || 0, fast = (v) => Math.max(2, Math.min(10, v + boost));
    const plain = { kind: ranged ? 'ranged' : 'melee', pose, speed: fast(Number(info.attackSpeed) || 6), cat, ammo, attackType: type, spell: fast(6) };
    const usable = this.usableSkills(wt, !!ammo).map((u) => this.withSkill(plain, u, wt));
    // (one skill and no other where only that one works: a pirate's test room)
    if (this.only) return usable.find((x) => x.skill === this.only) || plain;
    if (!pick) return usable[0] && (this.isMage() || Math.random() < 0.85) ? usable[0] : plain;
    // the one that does most to what it would hit now, for the time its pose takes (the plain attack too, but for a
    // magician with a spell to cast; an ultimate only for a crowd of three or more, as players keep it)
    const mage = this.isMage();
    if (!usable.length || (!mage && Math.random() >= 0.85)) return plain;
    let best = null, bestValue = 0;
    for (const x of [...usable, ...(mage ? [] : [plain])]) {
      const hit = this.hitsFor(x);
      if (x.sk?.ultimate && hit.length < 3) continue;
      const secs = (poseMs(x.pose) * (x.speed + 10)) / 16000;
      const value = (hit.length * (x.lines || 1) * (x.data ? x.data.mad || x.data.damage : 100)) / Math.max(0.3, secs);
      if (value > bestValue) { best = { ...x, hit }; bestValue = value; }
    }
    return best || usable.find((x) => !x.sk?.ultimate) || plain;
  }
  isMage() { return Math.floor(((this.bot.stats.job || 0) % 1000) / 100) === 2; }
  /** The attack skills it has that fit the weapon (weapon type `wt`) and that it has the MP and HP for, best first. */
  usableSkills(wt, hasAmmo) {
    const skills = this.bot.skills || {}, mp = this.bot.stats.mp || 0, hp = this.bot.stats.hp || 0, now = this.bot.body?.now || 0;
    const out = [];
    for (const sk of SKILLS) {
      const lv = skills[sk.id];
      if (!lv || !sk.weapons.includes(wt) || (sk.kind === 'ranged' && !hasAmmo)) continue;
      // (one that a later skill takes the place of once learned: Double Shot after Burst Fire)
      if (SKILLS.some((o) => o.instead === sk.id && skills[o.id])) continue;
      if (sk.again && now < (this.againAt?.[sk.id] || 0)) continue;
      const d = skillLevel(sk.id, lv);
      if (!d || d.mp > mp || (d.hp && hp <= d.hp * 3) || (sk.hpOver && hp <= sk.hpOver)) continue;
      out.push({ sk, lv, d });
    }
    return out;
  }
  /** The plain attack's style turned into a skill's: its kind, pose (its own, else a claw's throw or a spell's), lines. */
  withSkill(plain, { sk, lv, d }, wt) {
    let pose = typeof sk.pose === 'function' ? sk.pose(wt, lv) : sk.pose || (d.action ? d.action[Math.floor(Math.random() * d.action.length)] : null);
    let stance = null;
    if (!pose && sk.kind === 'magic') { const [id, drawn] = SPELL_POSES[Math.floor(Math.random() * 2)]; stance = id; pose = drawn; }
    if (!pose) pose = plain.pose;
    if (sk.kind === 'ranged' && plain.cat === 47 && CLAW_THROW[pose] === undefined) pose = pick2('swingO1', 'swingO3');
    return { ...plain, kind: sk.kind, skill: sk.id, level: lv, data: { ...d, range: Math.max(d.range || 0, reachOf(sk)) }, sk, luck: sk.luck, pose, stance,
      lines: d.lines, speed: sk.kind === 'magic' ? plain.spell ?? 6 : plain.speed };
  }
  /** The game's maximum damage for the plain attack with this weapon and pose. */
  maxDamage(cat, pose) {
    const job = this.bot.stats.job || 0, thiefDagger = cat === 33 && Math.floor(job / 100) === 4;
    const both = POSE_MULT[cat];
    const mult = thiefDagger ? 3.6 : both && /^swing/.test(pose) ? both[0] : both && /^stab/.test(pose) ? both[1] : MULT[cat] || 0;
    if (!mult) return 1;
    const str = this.stat('str'), dex = this.stat('dex'), luk = this.stat('luk');
    let main = str, sec = dex;
    if (cat === 45 || cat === 46 || cat === 49) { main = dex; sec = str; }
    else if (cat === 47 || thiefDagger) { main = luk; sec = dex + str; }
    return Math.max(1, Math.ceil(((mult * main + sec) / 100) * this.worn('watk')));
  }

  /** The box the attack reaches: a swing about 70px in front (a skill's own range when it has one), a shot or spell 400px. */
  reach(kind, range = 0) {
    const b = this.bot.body, dir = b.facingRight ? 1 : -1, far = kind === 'ranged' || kind === 'magic' ? 400 : Math.max(70, range);
    const x1 = dir > 0 ? b.x - 10 : b.x - far, x2 = dir > 0 ? b.x + far : b.x + 10;
    return { x1, x2, top: b.y - 70, bottom: b.y + 10 };
  }

  /**
   * The monsters in reach in front, nearest first (`count` at most). A shot or a spell's ball stops at the ground or
   * a wall on its line, so one behind either is out of its reach.
   */
  targets(kind, count = 1, range = 0) {
    const box = this.reach(kind, range), b = this.bot.body, out = [];
    for (const m of this.bot.mobs.values()) {
      const mb = m.box();
      if (Math.max(mb.left, box.x1) < Math.min(mb.right, box.x2) && Math.max(mb.top, box.top) < Math.min(mb.bottom, box.bottom)) out.push(m);
    }
    out.sort((p, q) => Math.abs(p.x - b.x) - Math.abs(q.x - b.x));
    if (kind !== 'ranged' && kind !== 'magic') return out.slice(0, count);
    const open = [];
    for (const m of out) { if (!this.blockedTo(m)) open.push(m); if (open.length >= count) break; }
    return open;
  }
  /**
   * What an attack would hit, as the game's client picks it: a skill by its area (see SKILLS), a skill of the first
   * job's and the plain attack by the reach in front.
   */
  hitsFor(s) {
    const sk = s.sk, d = s.data, mobs = d ? d.mobs : 1;
    if (!sk?.area) return this.targets(s.kind, mobs, d?.range || 0);
    const b = this.bot.body, dir = b.facingRight ? 1 : -1, list = [...this.bot.mobs.values()];
    const overlaps = (m, x1, x2, top, bottom) => { const mb = m.box(); return Math.max(mb.left, x1) < Math.min(mb.right, x2) && Math.max(mb.top, top) < Math.min(mb.bottom, bottom); };
    const ahead = (m) => (m.x - b.x) * dir;
    if (sk.area === 'box' || sk.area === 'around') {
      const [l, t, r, bt] = sk.boxes?.[s.pose] || sk.box;
      const x1 = dir > 0 ? b.x - r : b.x + l, x2 = dir > 0 ? b.x - l : b.x + r;
      const hit = list.filter((m) => overlaps(m, x1, x2, b.y + t, b.y + bt)).slice(0, mobs);
      if (sk.kind === 'magic') return hit.sort(() => Math.random() - 0.5);
      return sk.area === 'around' ? hit.sort((p, q) => Math.abs(p.x - b.x) - Math.abs(q.x - b.x)) : hit.sort((p, q) => ahead(p) - ahead(q));
    }
    // a single spell's reach: 50 to 300px ahead in steps, a quarter as far up and down round its line; the first there
    const y0 = b.y - 28;
    const along = (from, to, pickOne) => {
      for (let dd = from; dd <= to; dd += 20) {
        const cx = b.x + dir * dd, h = dd / 4;
        const here = list.filter((m) => overlaps(m, cx - 10, cx + 10, y0 - h, y0 + h));
        if (here.length) return pickOne(here);
      }
      return null;
    };
    if (sk.area === 'spell') {
      const m = along(50, 300, (here) => here[0]);
      return m && !(sk.ball && this.blockedTo(m)) ? [m] : [];
    }
    const far = sk.far || (s.cat === 45 || s.cat === 46 ? 300 : 200);
    if (sk.area === 'line') {
      const m = along(Math.min(65, reachOf(null)), far, (here) => here.sort((p, q) => Math.abs(p.x - b.x) - Math.abs(q.x - b.x))[0]);
      return m && !this.blockedTo(m) ? [m] : [];
    }
    if (sk.area === 'pierce') {
      const x1 = dir > 0 ? b.x : b.x - far, x2 = dir > 0 ? b.x + far : b.x;
      return list.filter((m) => overlaps(m, x1, x2, y0 - 10, y0 + 11)).sort((p, q) => ahead(p) - ahead(q)).slice(0, mobs);
    }
    return [];
  }
  /** Whether a shot from where it stands toward the monster would be stopped by the ground or a wall first. */
  blockedTo(m, x = this.bot.body.x, y = this.bot.body.y, zMass = this.bot.body.zMass) {
    const map = this.bot.map;
    return !!map && shotBlocked(map.fh, x, y, m.box(), zMass || 0);
  }
  target(kind) { return this.targets(kind, 1)[0] || null; }

  /** The game's maximum for a magic attack: the magic over itself, the INT, times the spell's magic attack. */
  magicMax(mad) {
    const int = this.stat('int'), tm = Math.min(2000, int + this.worn('matk'));
    return Math.max(1, Math.floor((((tm * tm) / 1000 + tm) / 30 + int / 200) * (mad || 1)));
  }

  get ready() { return this.bot.body.now >= this.busyUntil && !this.bot.body.dead && !this.bot.body.ladder && !!this.bot.body.fh && this.toldNear(); }
  /** Ready to attack in the air (a jump's attack: the game allows one off a jump, not off a rope). */
  get readyInAir() { return this.bot.body.now >= this.busyUntil && !this.bot.body.dead && !this.bot.body.ladder && this.toldNear(); }
  /**
   * Whether the server has us about where we are: a blow struck far from where it last heard we stood (as just down
   * from a drop, before the next move has gone out) is one it flags. A moment's wait until it hears; after 2s, on
   * anyway.
   */
  toldNear() {
    const b = this.bot.body;
    if (!b.told || Math.hypot(b.x - b.told.x, b.y - b.told.y) <= 150) { this.farSince = 0; return true; }
    this.farSince ||= b.now;
    return b.now - this.farSince > 2000;
  }

  /** One attack at what is in reach (sent even at nothing, as a swing is); the pose's length, or 0 if it can't. */
  swing({ air = false } = {}) {
    const bot = this.bot, b = bot.body, s = this.style({ pick: true });
    if (!s || !(air ? this.readyInAir : this.ready)) return 0;
    const d = s.data, lines = s.lines || (d ? d.lines : 1);
    const hit = s.hit || this.hitsFor(s), t = hit[0];
    // each line's maximum, by the game's rule for the attack (a skill's damage % over the plain maximum, Lucky Seven's
    // and Triple Throw's LUK, a spell's magic)
    let max = this.maxDamage(s.cat, s.pose);
    if (s.kind === 'magic') max = this.magicMax(d?.mad);
    else if (s.luck) max = Math.max(1, Math.floor(this.stat('luk') * 5 * Math.ceil(this.worn('watk') / 100) * (d?.damage || 100) / 100));
    else if (d) max = Math.max(1, Math.floor((max * d.damage) / 100));
    const roll = (k) => Math.max(1, Math.round(max * k * (0.5 + Math.random() * 0.5)));
    // each target's delay, as the client sends it: when the pose's blow lands (scaled by the attack's speed), then a
    // swing's 70ms more a target (280 at most), a spell's 50 (all at once for an ultimate), a shot's or a ball's 1.5ms a
    // pixel it flies; a skill that names its own (Double Uppercut) that
    const sk = s.sk, scale = (s.speed + 10) / 16, hitAt = Math.trunc((HIT_DELAY[s.pose] || 0) * scale) + (sk?.later || 0);
    const delayOf = (m, i) => {
      if (sk?.wire) return sk.wire;
      if (!HIT_DELAY[s.pose]) return 0;
      if (s.kind === 'melee') return hitAt + Math.min(70 * i, 280);
      const fly = Math.trunc(Math.abs(m.x - b.x) * 1.5);
      if (s.kind === 'magic') return sk?.ultimate ? hitAt : sk?.area === 'around' ? hitAt + 50 * i : hitAt + fly;
      return hitAt + fly;
    };
    const targets = hit.map((m, i) => ({ oid: m.oid, x: Math.round(m.x), y: Math.round(m.y), delay: delayOf(m, i),
      dmg: Array.from({ length: lines }, () => roll(sk?.area === 'pierce' ? 0.9 ** i : 1)) }));
    // the body action: the pose's, a claw's throw, or a spell's own number
    this.lastStance = s.stance ?? (s.kind === 'ranged' && s.cat === 47 && CLAW_THROW[s.pose] !== undefined ? CLAW_THROW[s.pose] : ACTION_ID[s.pose] ?? 5);
    bot.ch?.attack(s.kind, { targets, lines, skill: s.skill || 0, stance: this.lastStance, facingLeft: !b.facingRight, speed: s.speed, pos: b.pos,
      attackType: s.kind === 'melee' ? s.attackType || 0 : 0 });
    if (sk?.again && t) (this.againAt ??= {})[sk.id] = b.now + poseMs(s.pose) * scale + sk.again;
    // the server answers every hit on a living monster with its HP bar; one hit six times without a word is no longer
    // there (its end was missed), and is forgotten
    // (a boss has no HP bar per hit: its bar moves only with each whole hundredth of its HP, so it is never forgotten so)
    for (const m of hit) {
      if (m.kind?.boss) continue;
      m.unanswered = (m.unanswered || 0) + 1;
      if (m.unanswered >= 6) { bot.mobs.killed(m.oid); if (process.env.VB_DEBUG) bot.log(`debug: forgot monster ${m.oid} (${m.id}) at ${Math.round(m.x)},${Math.round(m.y)}: six hits, no HP bar`); }
    }
    if (d) bot.stats.mp = Math.max(0, (bot.stats.mp || 0) - d.mp);
    if (process.env.VB_DEBUG) { this.swings = (this.swings || 0) + 1; if (t) this.hits = (this.hits || 0) + 1; if (this.swings % 10 === 0) bot.log(`debug: ${this.swings} swings, ${this.hits || 0} on a monster, last ${targets[0]?.dmg?.[0] ?? '-'} of max ${max} (${s.kind} ${s.pose})`); }
    b.alert();
    const ms = Math.round(poseMs(s.pose) * (10 + s.speed) / 16);
    this.busyUntil = b.now + ms;
    if (s.kind === 'ranged' && s.ammo) { const it = this.inv[2][s.ammo.slot]; if (it) it.qty = Math.max(0, (it.qty || 1) - lines); }
    return ms;
  }

  /**
   * A trap, then a monster's body, against ours, as the game checks each step: TAKE_DAMAGE and a throw, then 1.5s
   * when nothing hurts us.
   */
  touches() {
    const bot = this.bot, b = bot.body;
    // (how far it moved since the last look: a trap with no way of its own throws you on the way you were going)
    const last = this.lastPos || { x: b.x, y: b.y }, dx = b.x - last.x, dy = b.y - last.y;
    this.lastPos = { x: b.x, y: b.y };
    if (this.trapMap !== bot.map) { this.trapMap = bot.map; this.trapT0 = b.now; }
    if (b.dead || b.now < this.hitUntil) return;
    const me = bodyAt(b.x, b.y);
    if (this.trapped(me, dx, dy)) return;
    for (const m of bot.mobs.values()) {
      if (!m.kind.bodyAttack) continue;
      const mb = m.box();
      if (Math.max(mb.left, me.left) >= Math.min(mb.right, me.right) || Math.max(mb.top, me.top) >= Math.min(mb.bottom, me.bottom)) continue;
      const damage = this.damageTaken(m);
      if (process.env.VB_DEBUG && bot.stats.hp - damage < bot.stats.maxHp * 0.5) bot.log(`debug: touched by ${m.id} for ${damage}, hp ${bot.stats.hp}/${bot.stats.maxHp}, potions ${this.potionCount()}`);
      bot.ch?.takeDamage({ damage, mobId: m.id, oid: m.oid, direction: m.x > b.x ? 1 : 0 });
      this.hitUntil = b.now + 1500;
      this.hitBy = { oid: m.oid, at: b.now };
      this.hurt(`monster ${m.id} (level ${m.kind.level})`, damage);
      b.alert();
      // a blow that hurts throws you away from the monster (a miss doesn't); climbing up, it doesn't knock you off
      if (damage > 0 && !(b.ladder && dy < 0)) this.thrown(m.x > b.x ? -1 : 1);
      return;
    }
  }

  /**
   * A trap touching our body hurts us: its damage (over 10: give or take a tenth), or with forceHP everything above
   * that; thrown along its dir (90 - dir x 30 degrees, mirrored when the trap is), or on the way we were moving when it
   * has none. Sent as TAKE_DAMAGE -3 with its disease. Whether one touched us (a harmless one too).
   */
  trapped(me, dx, dy) {
    const bot = this.bot, b = bot.body, traps = trapsOf(bot.map);
    if (!traps.length) return false;
    const t = b.now - (this.trapT0 || 0);
    for (let i = traps.length - 1; i >= 0; i--) {
      const r = trapBox(traps[i], t);
      if (!r || !(me.left < r.right && r.left < me.right && me.top < r.bottom && r.top < me.bottom)) continue;
      const info = traps[i].info;
      let d = Number(info.damage) || 0;
      if (d > 10) { const k = Math.trunc(d / 10); d = d - k + Math.floor(Math.random() * (k * 2 + 1)); }
      const force = info.forceHP === undefined ? -1 : Number(info.forceHP), hp = bot.stats.hp || 0;
      if (force >= 0) d = force < hp ? hp - force : hp;
      if (d > 0) {
        const disease = Number(info.disease) && Number(info.level) ? ((Number(info.disease) & 0xff) << 8) | (Number(info.level) & 0xff) : 0;
        bot.ch?.takeObstacleDamage(d, disease);
        this.hurt('a trap', d);
        const dir = Number(info.dir) || 0;
        let vx, vy;
        if (dir) { const a = ((90 - dir * 30) * Math.PI) / 180; vx = Math.round(Math.cos(a) * KNOCKBACK); vy = -Math.round(Math.sin(a) * KNOCKBACK); if (traps[i].flip) vx = -vx; }
        else { vx = dx < 0 ? -KNOCKBACK : dx > 0 ? KNOCKBACK : 0; vy = dy < 1 ? -KNOCKBACK : 0; }
        if (vx || vy) {
          if (vy < 0 && b.fh) b.y = Math.floor(b.y - 1);
          if (vy < 0) { b.fh = null; b.ladder = null; }
          b.vx = vx; if (vy) b.vy = vy;
        }
        this.hitUntil = b.now + 1500;
        b.alert();
      }
      return true;
    }
    return false;
  }

  /** A blow taken, kept for a while: what a death is put down to (Bot.on_stats). */
  hurt(by, dmg) {
    const now = this.bot.body?.now || 0;
    this.hurts = (this.hurts || []).filter((h) => now - h.at < 15000);
    this.hurts.push({ by, dmg, at: now });
  }
  /** What its last blows were, for the death notice in its log. */
  deathNote() {
    const now = this.bot.body?.now || 0, recent = (this.hurts || []).filter((h) => now - h.at < 15000);
    const total = recent.reduce((s, h) => s + h.dmg, 0), last = recent[recent.length - 1];
    return `${recent.length} blows in its last 15s (${total} HP)${last ? `, the last from ${last.by} for ${last.dmg}` : ''}; ${this.potionCount()} HP potions left`;
  }

  /**
   * Thrown by a monster's blow (`way` -1 left, 1 right): 270 each way added to how it was already moving, up to 270
   * (walking into the monster throws you back less), off the floor or rope.
   */
  thrown(way) {
    const b = this.bot.body, impact = (v, k) => (k > 0 ? (v < k ? Math.min(v + k, k) : v) : (v > k ? Math.max(v + k, k) : v));
    if (b.seat) return;
    if (b.fh) b.y = Math.floor(b.y - 1);
    b.fh = null; b.ladder = null;
    b.vx = impact(b.vx || 0, way * KNOCKBACK); b.vy = impact(b.vy || 0, -KNOCKBACK);
  }

  /** About how many of its attacks a monster takes to fall (from its HP left and the attack's average blow). */
  hitsToKill(m) {
    const s = this.style();
    if (!s) return Infinity;
    const d = s.data, lines = d ? d.lines : 1;
    let max = this.maxDamage(s.cat, s.pose);
    if (s.kind === 'magic') max = this.magicMax(d?.mad);
    else if (s.luck) max = Math.max(1, Math.floor(this.stat('luk') * 5 * Math.ceil(this.worn('watk') / 100) * (d?.damage || 100) / 100));
    else if (d) max = Math.max(1, Math.floor((max * d.damage) / 100));
    const hp = (m.kind.maxHp || 1) * Math.max(1, m.hpPct ?? 100) / 100;
    return Math.ceil(hp / Math.max(1, max * 0.75 * lines));
  }

  /**
   * A monster's touch, by the game's rule: missed at avoid / (its accuracy x 4.5) (2-80%, a thief's 5-95%; avoid is
   * DEX / 4 + LUK / 2 and the gear's, less half a point a level the monster has over you), else its attack x 0.80-0.85
   * x attack / 100, less a share of your defence and of how far it is from the standard for your class and level.
   * 0 is a miss.
   */
  damageTaken(m) {
    const s = this.bot.stats, lv = s.level || 1, cls = Math.floor(((s.job || 0) % 1000) / 100);
    const rand = (lo, hi) => lo + Math.random() * (hi - lo), clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const acc = clamp(m.kind.acc || 0, 0, 999), mobLv = m.kind.level || 0;
    let avoid = clamp(Math.trunc(this.stat('dex') / 4 + this.stat('luk') / 2) + this.worn('avoid'), 0, 999);
    if (mobLv > lv) avoid = Math.max(0, avoid - Math.trunc((mobLv - lv) / 2));
    const chance = acc ? (avoid / (acc * 4.5)) * 100 : 0;
    if (Math.random() * 100 < (cls === 4 ? clamp(chance, 5, 95) : clamp(chance, 2, 80))) return 0;
    const pad = clamp(m.kind.pad, 0, 1999), pdd = clamp(this.worn('wdef'), 0, 1999), std = standardPdd(cls, lv);
    const T = (k) => this.stat(k);
    const k = Math.trunc(cls === 1 ? (T('luk') + T('dex')) * 0.25 + T('int') / 9 + (T('str') * 2) / 7 : T('luk') * 0.25 + T('int') / 9 + (T('dex') * 2) / 7 + T('str') * 0.4);
    let d = rand(pad * 0.8, pad * 0.85) * pad * 0.01 - (k * 0.00125 + 0.28) * pdd;
    if (pdd >= std) d -= (pdd - std) * (k / 900 + lv / 1300 + 0.28) * 0.7;
    else if (mobLv <= lv) d -= ((pdd - std) * (lv / 550 + k * 0.00125 + 0.28) * 13) / (lv - mobLv + 13);
    else d -= (pdd - std) * (lv / 550 + k * 0.00125 + 0.28) * 1.3;
    return Math.trunc(clamp(d, 1, 199999));
  }

  /**
   * A monster whose touch it can't live through or hope to beat: one touch more than half again its HP (by the attack's
   * own size), or forty levels and more above it (a stage's guardian that only moves about). Kept clear of, never fought.
   */
  deadly(m) {
    const s = this.bot.stats, k = m.kind;
    if (!k.bodyAttack) return false;
    return k.level >= (s.level || 1) + 40 || (k.pad * k.pad * 0.0085 >= (s.maxHp || 1) * 1.5);
  }

  /** Potions when HP or MP run low (a moment between them), natural recovery while standing still. */
  care() {
    const bot = this.bot, s = bot.stats, b = bot.body, now = b.now;
    if (b.dead) return;
    const boss = [...bot.mobs.values()].some((m) => m.kind?.boss);
    if (now - this.potionAt > (boss ? 600 : 900)) {
      // (a party-quest helper drinks sooner: its dying can end the quest for everyone; so does one on its way from map
      // to map, walking through monsters it isn't there to fight; with a boss about, sooner still, as one of its blows
      // can take more than half; under half, the strongest it has first)
      const travelling = !!this.bot.brain?.keepPlan && this.bot.brain?.travellingTo != null;
      if (s.maxHp && s.hp < s.maxHp * (boss ? 0.8 : this.bot.def.role === 'helper' || travelling ? 0.6 : 0.45)) {
        const low = s.hp < s.maxHp * 0.5;
        const pot = (low && (this.find(2, (id) => id === 2000005) || this.find(2, (id) => id === 2000004))) || this.find(2, (id) => HP_POTIONS.has(id) && id !== 2000004 && id !== 2000005) || this.find(2, (id) => HP_POTIONS.has(id));
        if (pot) { bot.ch?.useItem(pot.slot, pot.id); this.potionAt = now; this.usedOne(pot); return; }
      }
      // (somewhere safe - a town, the Free Market - and hurt, with potions and mesos to spare: drunk back up, as a
      // player does between hunts, not left standing hurt for an hour getting it back ten at a time; it keeps a stock
      // for the field)
      const m = bot.map, safe = !!m && !bot.mobs.size && (m.town || !m.mobSpawns?.length);
      if (safe && s.maxHp && s.hp < s.maxHp * 0.9 && now - this.potionAt > 1500 && this.potionCount() > 15 && ((bot.meso || 0) >= 20000 || this.potionCount() >= 40)) {
        const pot = this.find(2, (id) => HP_POTIONS.has(id) && id !== 2000004 && id !== 2000005);
        if (pot) { bot.ch?.useItem(pot.slot, pot.id); this.potionAt = now; this.usedOne(pot); return; }
      }
      // (mana under a quarter, or too little for two of its attack skills)
      const need = this.skillMp();
      if (s.maxMp && (s.mp < s.maxMp * 0.25 || (need && s.mp < need * 2))) {
        const pot = this.find(2, (id) => MP_POTIONS.has(id));
        if (pot) { bot.ch?.useItem(pot.slot, pot.id); this.potionAt = now; this.usedOne(pot); return; }
      }
    }
    // natural recovery, as the client does it: HP every 10s while it keeps still (standing or sitting, not mid-swing;
    // on a rope too with Endure, every its time), MP every 10s whatever it does (a magician's 3 and a tenth of its INT,
    // another's 3 and Endure's); the map's recovery over both
    const still = b.fh && !b.vx && now >= this.busyUntil && this.regenX === Math.round(b.x) && /^(stand|sit)/.test(b.action);
    this.regenX = Math.round(b.x);
    const endure = this.endure(), climbing = !!b.ladder && !!endure;
    if (!(still || climbing)) this.regenAt = now;
    if (!this.mpRegenAt) this.mpRegenAt = now;
    const k = Number(bot.map?.info?.recovery) || 1, mage = Math.floor(((s.job || 0) % 1000) / 100) === 2;
    let hp = 0, mp = 0;
    if (now - this.regenAt >= (climbing ? endure.time || 10 : 10) * 1000) {
      this.regenAt = now;
      hp = s.hp < s.maxHp ? Math.min(Math.trunc((10 + (endure?.hp || 0)) * k), s.maxHp - s.hp) : 0;
    }
    if (now - this.mpRegenAt >= 10000) {
      this.mpRegenAt = now;
      const tick = mage ? 3 + Math.floor((s.int || 0) / 10) : 3 + (endure?.mp || 0);
      mp = s.mp < s.maxMp ? Math.min(Math.trunc(tick * k), 100, s.maxMp - s.mp) : 0;
    }
    if (hp || mp) bot.ch?.healOverTime(hp, mp);
  }
  /** Endure (an assassin's or a bandit's) at the level it has: { hp, mp, time }, or null. */
  endure() {
    const skills = this.bot.skills || {};
    for (const id of [4100002, 4200001]) {
      const lv = skills[id];
      if (!lv) continue;
      const key = `${id}:${lv}`;
      if (!endures.has(key)) {
        const n = readAsset(`Skill/${Math.floor(id / 10000)}.img.json`)?.skill?.[String(id)]?.level?.[String(lv)];
        endures.set(key, n ? { hp: Number(n.hp) || 0, mp: Number(n.mp) || 0, time: Number(n.time) || 10 } : null);
      }
      if (endures.get(key)) return endures.get(key);
    }
    return null;
  }
  /** A potion now when HP is under `frac` of the most (one a second at most); true when it drank one. */
  topUp(frac) {
    const bot = this.bot, s = bot.stats, now = bot.body?.now || 0;
    if (!s.maxHp || s.hp >= s.maxHp * frac || now - this.potionAt < 1000) return false;
    const pot = this.find(2, (id) => HP_POTIONS.has(id) && id !== 2000004 && id !== 2000005) || this.find(2, (id) => HP_POTIONS.has(id));
    if (!pot) return false;
    bot.ch?.useItem(pot.slot, pot.id); this.potionAt = now; this.usedOne(pot);
    return true;
  }
  usedOne(pot) { const it = this.inv[2][pot.slot]; if (it) it.qty = Math.max(0, (it.qty || 1) - 1); }

  /** How much the weapon has left to shoot (null for a weapon that shoots nothing). */
  ammoCount() {
    const w = this.weapon, test = w && AMMO[Math.floor(w.id / 10000) % 100];
    if (!test) return null;
    let n = 0; for (const it of Object.values(this.inv?.[2] || {})) if (it && test(it.id)) n += it.qty || 0;
    return n;
  }

  /** How many potions are left. */
  potionCount() { let n = 0; for (const it of Object.values(this.inv?.[2] || {})) if (it && HP_POTIONS.has(it.id)) n += it.qty || 0; return n; }
  /** How many mana potions it carries (the ones for MP alone). */
  manaCount() { let n = 0; for (const it of Object.values(this.inv?.[2] || {})) if (it && MP_POTIONS.has(it.id) && !HP_POTIONS.has(it.id)) n += it.qty || 0; return n; }
  /** The MP its cheapest attack skill takes with the weapon it holds, or null when it has none it can use. */
  skillMp() {
    const w = this.weapon, skills = this.bot.skills || {};
    if (!w) return null;
    let least = null;
    for (const sk of SKILLS) {
      const lv = skills[sk.id];
      if (!lv || !sk.weapons.includes(Math.floor(w.id / 10000))) continue;
      const d = skillLevel(sk.id, lv);
      if (d && (least === null || d.mp < least)) least = d.mp;
    }
    return least;
  }

  /** A drop we may take, near enough to walk to: ours, our party's, anyone's, or anyone's after a while. */
  drops(range = 400, dy = 120) {
    const bot = this.bot, b = bot.body, now = Date.now();
    const partyIds = new Set(bot.party?.members?.map((m) => m.id) || []);
    // (what a bot left for someone a moment ago stays theirs: its own drops for anyone, the others' unless left for it)
    const gifts = [], forMe = [];
    for (const o of bot.service?.bots?.values?.() || []) { const l = o.brain?.leftFor; if (l && now < l.until) (o !== bot && l.to === bot.charId ? forMe : gifts).push(l); }
    const near = (d, l) => Math.abs(d.x - l.x) < 150 && Math.abs(d.y - l.y) < 80;
    const out = [];
    for (const d of bot.drops.values()) {
      // (one it has failed to reach or pick up three times is left alone)
      if (Math.abs(d.x - b.x) > range || Math.abs(d.y - b.y) > dy || bot.brain?.noLoot?.has(d.id) || (d.tried || 0) > 2) continue;
      if (gifts.some((l) => near(d, l))) continue;
      // (junk it dropped itself a while ago: left where it lies)
      if (d.playerDrop && d.dropper === bot.charId && (bot.junked?.get(d.id) || 0) > now) continue;
      // (what a player put down - on a reactor, for someone - is theirs: only what was left for this bot is taken; and
      // from a party member, potions while it is short of them, or what it is collecting for a party quest's stage)
      const fromParty = d.playerDrop && partyIds.has(d.dropper) && (((HP_POTIONS.has(d.id) || MP_POTIONS.has(d.id)) && this.potionCount() < 30) || !!bot.brain?.wantsFromParty?.(d.id));
      if (d.playerDrop && d.dropper !== bot.charId && !fromParty && !forMe.some((l) => near(d, l))) continue;
      const mine = d.owner === bot.charId || d.type >= 2 || (d.type === 1 && (partyIds.has(d.owner) || d.owner === bot.party?.id)) || now - d.seen > 15000;
      if (mine) out.push(d);
    }
    return out.sort((a, c) => Math.abs(a.x - b.x) - Math.abs(c.x - b.x));
  }

  /** Picks up a drop standing at it. */
  pickup(d) {
    const b = this.bot.body;
    if (process.env.VB_DEBUG && d.id >= 4001000 && d.id < 4002000) this.bot.log(`debug: pickup ${d.oid} at ${d.x},${d.y} from ${Math.round(b.x)},${Math.round(b.y)}`);
    if (Math.abs(d.x - b.x) < 30 && Math.abs(d.y - b.y) < 40) { this.bot.ch?.pickup(d.oid, b.pos); d.tried = (d.tried || 0) + 1; return true; }
    d.tried = (d.tried || 0) + 1;
    return false;
  }
}
