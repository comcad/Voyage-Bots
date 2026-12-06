/**
 * Who a bot is: a name like a player's, a look the server's character creation accepts (Etc/MakeCharInfo.img), and a
 * job, level, stats and gear that fit each other, picked from the assets' own equipment data (an index of it is kept
 * in data/cache, built the first time; nothing made from the assets leaves this machine).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { readAsset } from '../world/maps.mjs';
import { writeWhole } from '../files.mjs';

const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const chance = (p) => Math.random() < p;

// ---------------------------------------------------------------- names
const SYL_A = ['ka', 'ri', 'mi', 'lu', 'to', 'sa', 'ne', 'ro', 'ya', 'shi', 'ke', 'na', 'ze', 'ai', 'ra', 'el', 'ly', 'jo', 'ha', 'vi', 'mo', 'ki', 'da', 'su', 'ma'];
const SYL_B = ['ra', 'en', 'in', 'ka', 'ri', 'na', 'lo', 'mi', 'ru', 'ko', 'el', 'sa', 'th', 'ne', 'ya', 'ro', 'zu', 'ki', 'li', 'an', 'ia', 'yn', 'os'];
const SYL_C = ['n', 'a', 'o', 'i', 'el', 'ia', 'ra', 'x', 'th', 'is', 'yn', 'e', 'us', 'ie', 'ko', 'ri'];
const ADJ = ['Silent', 'Lucky', 'Tiny', 'Dark', 'Ice', 'Fire', 'Sweet', 'Lazy', 'Happy', 'Swift', 'Blue', 'Red', 'Shy', 'Wild', 'Sleepy', 'Moon', 'Star', 'Sky', 'Snow', 'Little', 'Mighty', 'Cozy', 'Pink', 'Mint'];
const NOUN = ['Fox', 'Cat', 'Wolf', 'Bunny', 'Blade', 'Arrow', 'Mage', 'Bean', 'Cloud', 'Star', 'Paws', 'Tiger', 'Snail', 'Shroom', 'Panda', 'Leaf', 'Rose', 'Knight', 'Bear', 'Owl', 'Drop', 'Dust', 'Fang', 'Pie'];
const CUTE = ['Mochi', 'Lulu', 'Nana', 'Kiki', 'Popo', 'Mimi', 'Toto', 'Yuyu', 'Coco', 'Pudding', 'Tofu', 'Nyan', 'Boba', 'Peach', 'Kumo', 'Hana', 'Riri', 'Momo'];
const BLOCKED = ['admin', 'owner', 'moderator', 'intern', 'donor', 'fredrick', 'help', 'alert', 'notice', 'maplestory', 'wizet', 'security', 'official', 'support',
  'gamemaster', 'gm', 'operate', 'master', 'sysop', 'party', 'community', 'message', 'event', 'test', 'meso', 'scania', 'yata', 'asiasoft', 'henesys', 'bot',
  'fuk', 'fuc', 'sex', 'tit', 'cum', 'homo', 'gay', 'suck', 'shit', 'rape', 'cock', 'orgy', 'clit', 'boner', 'penis'];

const cap = (s) => s[0].toUpperCase() + s.slice(1);
export function makeName() {
  for (let guard = 0; guard < 50; guard++) {
    let n;
    const r = Math.random();
    if (r < 0.35) n = cap(pick(SYL_A) + pick(SYL_B) + (chance(0.6) ? pick(SYL_C) : ''));
    else if (r < 0.6) n = pick(ADJ) + pick(NOUN);
    else if (r < 0.75) n = (chance(0.5) ? cap : (s) => s)(pick(SYL_A) + pick(SYL_B) + pick(SYL_C)) + (rnd(90) + 10);
    else if (r < 0.9) n = pick(CUTE) + (chance(0.4) ? pick(['x', 'ii', 'y', 'chan', 'kun', 'z']) : '') + (chance(0.3) ? rnd(100) : '');
    else n = cap(pick(SYL_A) + pick(SYL_B)) + pick(['Mage', 'Fox', 'Star', 'Kun', 'Chan', 'Ace', 'Jr', 'Xo']);
    n = n.replace(/[^A-Za-z0-9]/g, '');
    if (n.length < 4 || n.length > 12) continue;
    if (BLOCKED.some((b) => n.toLowerCase().includes(b))) continue;
    return n;
  }
  return 'Maple' + (rnd(9000) + 1000);
}
export const nameAllowed = (n) => /^[A-Za-z0-9]{4,12}$/.test(n) && !BLOCKED.some((b) => n.toLowerCase().includes(b));

// ---------------------------------------------------------------- the look at creation
let makeInfo = null;
/** The creation choices the server checks a new Explorer against, by gender: [faces, hairs, hairColours, skins, tops, bottoms, shoes, weapons]. */
function starterChoices(gender) {
  makeInfo ??= readAsset('Etc/MakeCharInfo.img.json');
  const node = makeInfo?.Info?.[gender ? 'CharFemale' : 'CharMale'] || {};
  return [0, 1, 2, 3, 4, 5, 6, 7].map((k) => Object.entries(node[k] || {}).filter(([i]) => !i.startsWith('_')).map(([, v]) => Number(v)));
}
export function starterLook(gender, want = {}) {
  const c = starterChoices(gender);
  const choose = (i, v) => (v !== undefined && c[i].includes(Number(v)) ? Number(v) : pick(c[i]));
  return { face: choose(0, want.face), hair: choose(1, want.hair), hairColor: choose(2, want.hairColor), skin: choose(3, want.skin), top: choose(4, want.top), bottom: choose(5, want.bottom), shoes: choose(6, want.shoes), weapon: choose(7, want.weapon) };
}
export const starterOptions = (gender) => { const c = starterChoices(gender); return { faces: c[0], hairs: c[1], hairColors: c[2], skins: c[3], tops: c[4], bottoms: c[5], shoes: c[6], weapons: c[7] }; };

// ---------------------------------------------------------------- equipment from the assets
const FOLDERS = ['Cap', 'Coat', 'Longcoat', 'Pants', 'Shoes', 'Glove', 'Shield', 'Weapon', 'Cape', 'Accessory'];
let equips = null;
/**
 * Every equip with its slot, level and job needs, what it adds (attack, defence, stats...), whether it takes both
 * hands (a weapon that also fills the shield's place) and whether it is a cash item: built once, then read from
 * data/cache.
 */
export function equipIndex() {
  if (equips) return equips;
  const file = path.join(config.data, 'cache', 'equips-2.json');
  try { equips = JSON.parse(fs.readFileSync(file, 'utf8')); return equips; } catch { /* build it */ }
  const names = readAsset('String/Eqp.img.json')?.Eqp || {};
  const named = new Map();
  for (const [, group] of Object.entries(names)) if (group && typeof group === 'object') for (const [id, v] of Object.entries(group)) if (v?.name) named.set(Number(id), v.name);
  const list = [];
  for (const folder of FOLDERS) {
    const dir = path.join(config.assets, 'Character', folder);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.img.json')); } catch { continue; }
    for (const f of files) {
      const id = Number(f.slice(0, 8));
      const name = named.get(id);
      if (!name || /wizet|gm |event|test|\(|unknown/i.test(name)) continue;
      let info;
      try { info = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).info; } catch { continue; }
      if (!info || info.quest || info.only || info.tradeBlock && !info.cash && info.reqLevel === 0 && id % 10000 > 9000) continue;
      list.push({ id, name, kind: Math.floor(id / 10000), cash: !!Number(info.cash), lv: Number(info.reqLevel) || 0, job: Number(info.reqJob) || 0,
        str: Number(info.reqSTR) || 0, dex: Number(info.reqDEX) || 0, int: Number(info.reqINT) || 0, luk: Number(info.reqLUK) || 0,
        pad: Number(info.incPAD) || 0, mad: Number(info.incMAD) || 0, speed: Number(info.attackSpeed) || 6,
        pdd: Number(info.incPDD) || 0, mdd: Number(info.incMDD) || 0, istr: Number(info.incSTR) || 0, idex: Number(info.incDEX) || 0,
        iint: Number(info.incINT) || 0, iluk: Number(info.incLUK) || 0, acc: Number(info.incACC) || 0, eva: Number(info.incEVA) || 0,
        ispeed: Number(info.incSpeed) || 0, ijump: Number(info.incJump) || 0, hp: Number(info.incMHP) || 0, mp: Number(info.incMMP) || 0,
        two: /Si/.test(String(info.vslot || '')) && Math.floor(id / 10000) >= 130 });
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWhole(file, JSON.stringify(list));
  equips = list;
  return list;
}

// ---------------------------------------------------------------- jobs, levels, stats and gear
/** The job classes: their first job, second jobs (each with its weapon kinds and ammo), stat order and HP/MP growth. */
export const CLASSES = {
  beginner: { job: 0, mask: 0, main: 'str', second: 'dex', hp: [12, 50], mp: [10, 5], branches: [{ job: 0, weapons: [130, 131, 132, 140, 141, 142, 143, 144] }] },
  warrior: { job: 100, mask: 1, main: 'str', second: 'dex', hp: [52, 50], mp: [4, 5], branches: [
    { job: 110, weapons: [130, 131, 140, 141] }, { job: 120, weapons: [130, 132, 140, 142] }, { job: 130, weapons: [143, 144] }] },
  magician: { job: 200, mask: 2, main: 'int', second: 'luk', hp: [14, 50], mp: [24, 5], first: 8, branches: [
    { job: 210, weapons: [137, 138] }, { job: 220, weapons: [137, 138] }, { job: 230, weapons: [137, 138] }] },
  bowman: { job: 300, mask: 4, main: 'dex', second: 'str', hp: [22, 50], mp: [14, 5], branches: [
    { job: 310, weapons: [145], ammo: 2060000 }, { job: 320, weapons: [146], ammo: 2061000 }] },
  thief: { job: 400, mask: 8, main: 'luk', second: 'dex', hp: [22, 50], mp: [14, 5], branches: [
    { job: 410, weapons: [147], ammo: 2070000 }, { job: 420, weapons: [133] }] },
  pirate: { job: 500, mask: 16, main: 'str', second: 'dex', hp: [24, 50], mp: [16, 5], branches: [
    { job: 510, weapons: [148] }, { job: 520, weapons: [149], ammo: 2330000, main: 'dex', second: 'str' }] },
};
export const classOf = (job) => (job === 0 ? 'beginner' : ['beginner', 'warrior', 'magician', 'bowman', 'thief', 'pirate'][Math.floor((job % 1000) / 100)] || 'beginner');

const JOB_NAMES = { 0: 'Beginner', 100: 'Warrior', 110: 'Fighter', 111: 'Crusader', 120: 'Page', 121: 'White Knight', 130: 'Spearman', 131: 'Dragon Knight',
  200: 'Magician', 210: 'Wizard (F/P)', 211: 'Mage (F/P)', 220: 'Wizard (I/L)', 221: 'Mage (I/L)', 230: 'Cleric', 231: 'Priest', 300: 'Bowman', 310: 'Hunter', 311: 'Ranger',
  320: 'Crossbowman', 321: 'Sniper', 400: 'Thief', 410: 'Assassin', 411: 'Hermit', 420: 'Bandit', 421: 'Chief Bandit', 500: 'Pirate', 510: 'Brawler', 511: 'Marauder',
  520: 'Gunslinger', 521: 'Outlaw', 112: 'Hero', 122: 'Paladin', 132: 'Dark Knight', 212: 'Arch Mage (F/P)', 222: 'Arch Mage (I/L)',
  232: 'Bishop', 312: 'Bowmaster', 322: 'Marksman', 412: 'Night Lord', 422: 'Shadower', 512: 'Buccaneer', 522: 'Corsair' };
export const jobName = (job) => JOB_NAMES[job] || `Job ${job}`;

/** The job a character of this class has at this level (a branch picked at random, or the one given). */
export function jobFor(cls, level, branchJob = null) {
  const c = CLASSES[cls] || CLASSES.beginner;
  if (cls === 'beginner' || level < (c.first || 10)) return 0;
  if (level < 30) return c.job;
  const b = c.branches.find((x) => x.job === branchJob || x.job === branchJob - 1) || pick(c.branches);
  return level >= 70 ? b.job + 1 : b.job;
}
const branchOf = (cls, job) => (CLASSES[cls].branches.find((b) => b.job === job || b.job + 1 === job || b.job + 2 === job) || CLASSES[cls].branches[0]);
/** The job a new character of this class starts at, whatever its level: its first (a beginner under the first's level). */
export function startJob(cls, level) {
  const c = CLASSES[cls] || CLASSES.beginner;
  return cls === 'beginner' || level < (c.first || 10) ? 0 : c.job;
}

/** Whether an equip is made for this gender (0 male, 1 female): the id's thousands digit says so (0 or 1), weapons aside. */
export const forGender = (id, gender) => { if (Math.floor(id / 10000) >= 130) return true; const g = Math.floor(id / 1000) % 10; return g > 1 || g === gender; };

/**
 * A body of gear for a level and job: one item for each slot it fills, near its level, made for its gender. No cash
 * items: a new bot has its creation look and nothing bought for show. Under level 10 nothing (a new character's
 * clothes are as good as anything there is for it); and from 10, the clothes and weapon only where something of level
 * 10 or more fits, the look it was made with staying in the rest (see makeSetup).
 */
function gearFor(cls, job, level, stats, gender = 0) {
  const all = equipIndex(), c = CLASSES[cls], mask = c.mask;
  if (level < 10) return { equipped: [], weapon: null, ammo: null };
  // (nothing that turns its wearer into something else)
  const fits = (e) => !e.cash && e.lv <= level && forGender(e.id, gender) && !/^transform/i.test(e.name) && (e.job === 0 || (e.job & mask) || (mask === 0 && e.job === 0)) && e.str <= stats.str && e.dex <= stats.dex && e.int <= stats.int && e.luk <= stats.luk;
  // near its level: from 20 levels under it (or anything when there is nothing there)
  const near = (list) => { const n = list.filter((e) => e.lv >= level - 20); return n.length ? n : list; };
  const out = [];
  // (what the creation look already has - clothes, shoes, a weapon - only for something of level 10 or more)
  const looked = new Set([104, 105, 106, 107]);
  const choose = (kinds, p = 1) => {
    if (!chance(p)) return null;
    const better = (e) => !(looked.has(e.kind) || e.kind >= 130) || e.lv >= 10;
    const list = near(all.filter((e) => kinds.includes(e.kind) && fits(e) && better(e)));
    if (!list.length) return null;
    const e = pick(list);
    out.push(e.id);
    return e;
  };
  const b = cls === 'beginner' || job % 100 === 0 ? null : branchOf(cls, job);
  const weaponKinds = b ? b.weapons : cls === 'beginner' ? CLASSES.beginner.branches[0].weapons : [...new Set(c.branches.flatMap((x) => x.weapons))];
  const weapon = choose(weaponKinds);
  choose([100], 0.8);
  if (chance(0.45)) choose([105]); else { choose([104]); choose([106]); }
  choose([107]);
  choose([108], level >= 10 ? 0.7 : 0.2);
  if (weapon && Math.floor(weapon.id / 100000) === 13 && weapon.kind !== 133 && (cls === 'warrior' || cls === 'magician')) choose([109], 0.4);
  choose([110], level >= 20 ? 0.5 : 0.15);
  // what it shoots: by the weapon it got (a first job has no branch to say)
  return { equipped: out, weapon, ammo: (weapon && AMMO_FOR[weapon.kind]) || b?.ammo || null };
}

/**
 * The pieces a player gathers for the jumping a party quest asks (and a little speed): ordinary gear, no event or
 * time-limited items, each by its level taking its slot's place (pants only under a top, not over an overall).
 */
const MOBILITY = [
  { id: 1072264, lv: 21 },              // Silver Strap Shoes: jump +5
  { id: 1012109, lv: 25 },              // Crying Mask: jump +5
  { id: 1060129, lv: 40, gender: 0 },   // Stirgeman Utility Pants Mk III: speed +5, jump +3
  { id: 1061151, lv: 40, gender: 1 },   // Stirgeman Utility Skirt Mk III: speed +5, jump +3
  { id: 1002006, lv: 42 },              // Bone Helm: speed +8, jump +5
  { id: 1102056, lv: 42 },              // Icarus Cape (3): jump +5
  { id: 1032050, lv: 45 },              // Snail's Eye: speed +2, jump +3
];
/** A worn list with the jump pieces its level allows in place of what it had in their slots (its cash items stay). */
export function withMobility(equipped = [], level = 1, gender = 0) {
  const cash = new Set(equipIndex().filter((e) => e.cash).map((e) => e.id)), kind = (id) => Math.floor(id / 10000);
  const out = [...equipped];
  const overall = out.some((id) => kind(id) === 105 && !cash.has(id));
  for (const m of MOBILITY) {
    if (m.lv > level || (m.gender !== undefined && m.gender !== gender) || (kind(m.id) === 106 && overall)) continue;
    const i = out.findIndex((id) => kind(id) === kind(m.id) && !cash.has(id));
    if (i >= 0) out[i] = m.id; else out.push(m.id);
  }
  return out;
}

/** What each ranged weapon kind shoots: bows arrows for bows, crossbows their own arrows, claws stars, guns bullets. */
const AMMO_FOR = { 145: 2060000, 146: 2061000, 147: 2070000, 149: 2330000 };
/** Is this item something a weapon shoots (arrows, stars, bullets)? */
export const isAmmo = (id) => [206, 207, 233].includes(Math.floor(id / 10000));
/** The worn weapon among item ids, or null. */
export const weaponOf = (equipped = []) => equipped.find((id) => { const k = Math.floor(id / 10000); return k >= 130 && k < 170; }) || null;
/** A bag's worth of this ammunition, as the setup gives it: two stacks of arrows or bullets, three of stars. */
const ammoBag = (id) => (id ? Array.from({ length: id === 2070000 ? 3 : 2 }, () => ({ id, count: id === 2070000 ? 800 : 1000 })) : []);
/** A bag's worth of what this weapon shoots ([] for a weapon that shoots nothing). */
export const ammoItems = (weaponId) => ammoBag(weaponId && AMMO_FOR[Math.floor(weaponId / 10000)]);

/**
 * Everything the server's bot setup sets for a new bot: its level, job, stats (spent the way that class spends them),
 * HP and MP, gear, potions (and stars, arrows or bullets), mesos, the map it starts on, and its first job's skills
 * with the rest of the SP it has earned to spend. `aim`: the job it works toward (its stats and gear are for that
 * branch, as a player's are on the way there).
 */
export function makeSetup({ cls = 'beginner', level = 1, job = null, aim = null, map = 100000000, potions = 0, mobility = false, gender = 0, starter = null }) {
  level = Math.max(1, Math.min(200, Math.round(level)));
  job ??= jobFor(cls, level);
  const c = CLASSES[cls] || CLASSES.beginner, target = aim ?? job;
  const b = target % 100 ? branchOf(cls, target) : null;
  const main = b?.main || c.main, second = b?.second || c.second;
  const stats = { str: 4, dex: 4, int: 4, luk: 4 };
  const ap = 25 + 5 * (level - 1);   // what a character has spent by this level
  const secondShare = cls === 'beginner' ? 0.45 : 0.25;
  stats[second] += Math.round(ap * secondShare * (0.8 + Math.random() * 0.3));
  stats[main] += ap - (stats[second] - 4);
  const maxHp = Math.min(30000, Math.round(c.hp[1] + c.hp[0] * (level - 1) * (0.9 + Math.random() * 0.2)));
  const maxMp = Math.min(30000, Math.round(c.mp[1] + c.mp[0] * (level - 1) * (0.9 + Math.random() * 0.2)));
  const gear = gearFor(cls, target, level, stats, gender);
  // (what it wears replaces everything: the look it was made with stays wherever the level gave nothing better)
  if (starter) {
    const has = (kinds) => gear.equipped.some((id) => kinds.includes(Math.floor(id / 10000)));
    if (starter.top && !has([104, 105])) gear.equipped.push(starter.top);
    if (starter.bottom && !has([105, 106])) gear.equipped.push(starter.bottom);
    if (starter.shoes && !has([107])) gear.equipped.push(starter.shoes);
    if (starter.weapon && !gear.weapon) gear.equipped.push(starter.weapon);
  }
  const items = [];
  const hpPot = level < 20 ? 2000000 : level < 40 ? 2000001 : 2000002, mpPot = level < 30 ? 2000003 : 2000006;
  // (`potions`: at least that many HP potions, as a player brings to a party quest)
  items.push({ id: hpPot, count: potions ? potions + rnd(50) : 30 + rnd(70) }, { id: mpPot, count: potions ? Math.round(potions / 2) + rnd(30) : 20 + rnd(60) });
  // (and from level 50, some Elixirs for a party quest's boss, whose blows outrun a White Potion)
  if (potions && level >= 50) items.push({ id: 2000004, count: 30 + rnd(20) });
  items.push(...ammoBag(gear.ammo));
  if (chance(0.6)) items.push({ id: 3010000, count: 1 });   // the Relaxer chair
  // (the SP a character of its first job has earned by this level: one with the job, three a level after; what its
  // first job's attacks don't take is left to spend, as it does once in the game)
  const skills = skillsFor(cls, job, level), spent = Object.values(skills).reduce((n, v) => n + v, 0);
  const earned = job && job % 100 === 0 ? Math.max(0, (level - (c.first || 10)) * 3 + 1) : 0;
  return { level, job, ...stats, maxHp, maxMp, ap: 0, sp: Math.max(0, earned - spent), meso: 1000 * level + rnd(5000 * level), map, equipped: mobility ? withMobility(gear.equipped, level, gender) : gear.equipped, items, skills };
}

/** The attack skills a character of this class has by its level (first job's, at the levels a player would have them). */
const FIRST_SKILLS = {
  warrior: [[1001004, 20], [1001005, 10]], bowman: [[3001004, 20], [3001005, 20]], thief: [[4001344, 20], [4001334, 20]],
  magician: [[2001004, 20], [2001005, 20]], pirate: [[5001001, 20], [5001002, 10], [5001003, 20]],
};
function skillsFor(cls, job, level) {
  if (!job || job % 1000 === 0 || !FIRST_SKILLS[cls]) return {};
  const out = {}, have = Math.max(0, (Math.min(level, 30) - 10) * 3 + 1);   // the SP of the first job
  let left = have;
  for (const [id, most] of FIRST_SKILLS[cls]) { const n = Math.min(most, left); if (n > 0) { out[id] = n; left -= n; } }
  return out;
}

export const PERSONALITIES = {
  friendly: { talk: 1, greet: 0.6, react: 0.5 },
  quiet: { talk: 0.3, greet: 0.2, react: 0.2 },
  chatty: { talk: 1.8, greet: 0.8, react: 0.8 },
  shy: { talk: 0.5, greet: 0.3, react: 0.1 },
};
