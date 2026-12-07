/**
 * Jobs, as a player goes for them: the job a bot wants to be, the advancement it can take next (level and job), who
 * gives it and where (the server's own job scripts), how its AP goes (its job's main stat, and some of its second) and
 * the order it puts SP into its skills (the attacks it fights with first, then what helps without casting, then the
 * rest), from the skill data itself.
 */
import { CLASSES, classOf, jobName } from '../bot/looks.mjs';
import { readAsset } from './maps.mjs';
import { onMapleIsland } from './quests.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';

const pick = (a) => a[Math.floor(Math.random() * a.length)];
export const JOB_CLASSES = ['warrior', 'magician', 'bowman', 'thief', 'pirate'];

/** The first job: its instructor, where they are, and the level they ask. */
export const FIRST = {
  warrior: { job: 100, level: 10, npc: 1022000, map: 102000003, town: 'Perion' },
  magician: { job: 200, level: 8, npc: 1032001, map: 101000003, town: 'Ellinia' },
  bowman: { job: 300, level: 10, npc: 1012100, map: 100000201, town: 'Henesys' },
  thief: { job: 400, level: 10, npc: 1052001, map: 103000003, town: 'Kerning City' },
  pirate: { job: 500, level: 10, npc: 1090000, map: 120000101, town: 'Nautilus' },
};

/**
 * The second job (level 30), the explorers' way: the first instructor's letter, to their colleague (the tester), into
 * the test map for 30 Dark Marbles, the colleague inside for the Proof of a Hero, and back to the instructor to choose
 * the branch.
 */
export const SECOND = {
  warrior: { letter: 4031008, tester: 1072000, testerMap: 102020300, test: 108000300, exitNpc: 1072004 },
  magician: { letter: 4031009, tester: 1072001, testerMap: 101020000, test: 108000200, exitNpc: 1072005 },
  bowman: { letter: 4031010, tester: 1072002, testerMap: 106010000, test: 108000100, exitNpc: 1072006 },
  thief: { letter: 4031011, tester: 1072003, testerMap: 102040000, test: 108000400, exitNpc: 1072007 },
};
export const MARBLE = 4031013, PROOF = 4031012;
/**
 * The pirates' second job, Kyrin's way: her quest for the side it wants (Brawler or Gunslinger), her test room, 15
 * crystals from its octopuses (only Flash Fist, or Double Shot, hurts them), the room's NPC to be let out, the quest
 * handed in, and Kyrin again for the job.
 */
export const PIRATE2 = {
  npc: 1090000, map: 120000101, roomNpc: 1072008,
  510: { quest: 2191, room: 108000502, crystal: 4031856, skill: 5001001 },
  520: { quest: 2192, room: 108000501, crystal: 4031857, skill: 5001003 },
};
/** The second job's test maps: a bot in one is on its test, whatever else. */
export const TEST_MAPS = new Set([...Object.values(SECOND).map((s) => s.test), PIRATE2[510].room, PIRATE2[520].room]);

/**
 * The third job (level 70), the explorers' way: the chief in El Nath (Chief's Residence) for the test, the first
 * instructor for the physical half (the clone behind the Door of Dimension, its Black Charm for the Necklace of
 * Strength), the chief again, the Holy Stone's questions (a Dark Crystal to begin) for the Necklace of Wisdom, and the
 * chief for the job.
 */
export const THIRD = {
  warrior: { npc: 2020008, door: 105070001, entry: 108010300, inner: 108010301 },
  magician: { npc: 2020009, door: 100040106, entry: 108010200, inner: 108010201 },
  bowman: { npc: 2020010, door: 105040305, entry: 108010100, inner: 108010101 },
  thief: { npc: 2020011, door: 107000402, entry: 108010400, inner: 108010401 },
  pirate: { npc: 2020013, door: 105070200, entry: 108010500, inner: 108010501 },
};
export const CHIEFS = 211000001, DOOR_NPC = 1061009, HOLY_STONE = { npc: 2030006, map: 211040401 };
export const CHARM = 4031059, STRENGTH = 4031057, WISDOM = 4031058, DARK_CRYSTAL = 4005004;
/** Where a Dark Crystal can be had by hunting: the Yetis of Ice Valley I drop them now and then. */
export const CRYSTAL_HUNT = { mob: 6300000, map: 211040100 };

let quiz = null;
/**
 * The Holy Stone's questions and their right answers, read from the game server's own script for it (the server's
 * scripts folder, read only): [{ q, a }], the text as the game shows it.
 */
export function holyStoneQuiz() {
  if (quiz) return quiz;
  quiz = [];
  try {
    const src = fs.readFileSync(path.join(config.serverScripts, 'npc', `${HOLY_STONE.npc}.js`), 'utf8');
    const str = (s) => JSON.parse(s);
    for (const m of src.matchAll(/\[\s*("(?:[^"\\]|\\.)*")\s*,\s*\[((?:\s*"(?:[^"\\]|\\.)*"\s*,?)+)\]\s*,\s*(\d+)\s*\]/g)) {
      const opts = [...m[2].matchAll(/"(?:[^"\\]|\\.)*"/g)].map((x) => str(x[0]));
      const a = opts[Number(m[3])];
      if (a !== undefined) quiz.push({ q: str(m[1]), a });
    }
  } catch { /* no scripts folder: it will have to guess */ }
  return quiz;
}

/**
 * The fourth job (level 120): five quests, the first from the chief in El Nath (a letter for the instructor in
 * Leafre's Forest of the Priest), three of the instructor's stories, and their Hero's Quality (two things Manon and
 * Griffey drop for it); then the instructor makes it the job and teaches its skills.
 */
export const FOURTH = {
  warrior: { npc: 2081100, first: 6900 }, magician: { npc: 2081200, first: 6910 }, bowman: { npc: 2081300, first: 6920 },
  thief: { npc: 2081400, first: 6930 }, pirate: { npc: 2081500, first: 6940 },
};
export const PRIEST_FOREST = 240010501;

/** The steps it can do (each built and tried): an advancement past these waits until it is. */
export const STEPS = new Set(['first', 'second', 'third', 'fourth']);

/**
 * The job it wants: { cls, branch } (branch the second job's, e.g. 230 for a Cleric). One that has a job wants its
 * own; a beginner that came into the world on Maple Island wants one of its own choosing; another beginner only if
 * it was made wanting one (null: it stays a beginner).
 */
export function wantedJob(bot) {
  const d = bot.def, job = bot.stats?.job ?? d.job ?? 0;
  if (d.wantJob === null) return null;
  if (job) {
    const cls = classOf(job), c = CLASSES[cls];
    const own = job % 100 ? job - (job % 10) : null;
    if (!d.wantJob || d.wantJob.cls !== cls || (own && d.wantJob.branch !== own)) {
      d.wantJob = { cls, branch: own ?? (d.wantJob?.cls === cls && c.branches.some((b) => b.job === d.wantJob.branch) ? d.wantJob.branch : pick(c.branches).job) };
    }
    return d.wantJob;
  }
  if (d.wantJob) return d.wantJob;
  // (a beginner with none chosen - one from Maple Island, or made before bots chose one - picks one, as players do;
  // one set to stay a beginner (wantJob null, above) stays one)
  d.wantJob = chooseJob(); bot.service?.store?.save?.();
  return d.wantJob;
}
/** A job to want, and its branch: as players pick them, more or less evenly. */
export function chooseJob(cls = pick(JOB_CLASSES)) {
  const c = CLASSES[cls] || CLASSES[pick(JOB_CLASSES)];
  return { cls: CLASSES[cls] ? cls : classOf(c.job), branch: pick(c.branches).job };
}
/** "Cleric", "Magician": what it wants to be, for its log and lines. */
export const wantName = (w) => (w ? jobName(w.branch) : 'Beginner');

/**
 * The advancement it can take now, or null: { kind, job (the one it becomes), ...where }. Not while one tried
 * lately failed (a while before the next try).
 */
export function jobStep(bot) {
  const d = bot.def, s = bot.stats || {}, level = s.level || d.level || 0, job = s.job ?? d.job ?? 0;
  if (!level || (d.jobTriedAt && Date.now() - d.jobTriedAt < (d.jobWait || 30) * 60000)) return null;
  const want = wantedJob(bot);
  if (!want) return null;
  let step = null;
  const cls = classOf(job);
  if (job === 0) { const f = FIRST[want.cls]; if (f && level >= f.level) step = { kind: 'first', cls: want.cls, ...f }; }
  else if (job % 100 === 0) { if (level >= 30 && (SECOND[cls] || (cls === 'pirate' && PIRATE2[want.branch]))) step = { kind: 'second', cls, job: want.branch }; }
  else if (job % 10 === 0) { if (level >= 70 && THIRD[cls]) step = { kind: 'third', cls, job: job + 1 }; }
  else if (job % 10 === 1) { if (level >= 120 && FOURTH[cls]) step = { kind: 'fourth', cls, job: job + 1 }; }
  return step && STEPS.has(step.kind) ? step : null;
}

// ---------------------------------------------------------------- AP
const AP_FLAG = { str: 0x40, dex: 0x80, int: 0x100, luk: 0x200 };
/**
 * Where its next AP point goes: the stat's flag (as the client sends it), or null when it has none to spend. Its
 * job's second stat gets a share (a quarter, near half for a beginner, as a bot is set up at its level), the main
 * stat the rest.
 */
export function apTarget(bot) {
  const s = bot.stats || {}, job = s.job || 0;
  if (!(s.ap > 0)) return null;
  // (a beginner up to level 10 has its AP put in for it by the server)
  if (job === 0 && (s.level || 1) <= 10) return null;
  const cls = classOf(job), c = CLASSES[cls] || CLASSES.beginner;
  const branchJob = job % 100 ? job - (job % 10) : bot.def?.wantJob?.branch;
  const b = c.branches.find((x) => x.job === branchJob);
  const main = b?.main || c.main, second = b?.second || c.second;
  const spent = ['str', 'dex', 'int', 'luk'].reduce((t, k) => t + Math.max(0, (s[k] || 4) - 4), 0);
  const share = job === 0 ? 0.45 : 0.25;
  const k = (s[second] || 4) - 4 < spent * share ? second : main;
  return (s[k] || 0) >= 999 ? null : { stat: k, flag: AP_FLAG[k] };
}

// ---------------------------------------------------------------- SP
const books = new Map();
/**
 * The weapons a warrior's skill goes with (weapon types), where its name says so - "Sword Mastery", "Final Attack :
 * Axe", "Flame Charge: BW" - or its data names one; null for a skill that goes with any. A warrior's book is split in
 * two this way, and a player takes the half for the weapon they hold.
 */
const WEAPON_WORDS = [[/\bSword\b/i, [130, 140]], [/\bAxe\b/i, [131, 141]], [/\bBW\b/, [132, 142]], [/\bSpear\b/i, [143]], [/\bPole ?Arm\b/i, [144]]];
function weaponsFor(book, id, node) {
  if (Math.floor(book / 100) !== 1) return null;
  const cat = Number(node.weapon) || 0;
  if (cat) return [100 + cat];
  const name = skillName(id) || '';
  for (const [re, types] of WEAPON_WORDS) if (re.test(name)) return types;
  return null;
}
/** A skill book's skills: id -> { max, req: {id: level}, attack, passive, buff, weapons }. */
export function skillBook(book) {
  if (books.has(book)) return books.get(book);
  const node = readAsset(`Skill/${String(book).padStart(3, '0')}.img.json`)?.skill || {};
  const out = new Map();
  for (const [k, v] of Object.entries(node)) {
    const id = Number(k);
    if (!id || !v?.level) continue;
    const l1 = v.level['1'] || {};
    const attack = !!(Number(l1.damage) || Number(l1.mad));
    const buff = !!Number(l1.time);
    out.set(id, { id, max: Object.keys(v.level).length, req: Object.fromEntries(Object.entries(v.req || {}).map(([a, b]) => [Number(a), Number(b)])),
      attack, buff, passive: !attack && !buff && !Number(l1.mpCon), invisible: !!Number(v.invisible), master: Number(v.masterLevel) || 0,
      weapons: weaponsFor(book, id, v) });
  }
  books.set(book, out);
  return out;
}
/** The books of a job's line, its own first: 230 -> [230, 200]; 232 -> [232, 231, 230, 200]. */
export function jobBooks(job) {
  if (!job) return [];
  const out = [job];
  if (job % 10 > 0) for (let j = job - 1; j >= job - (job % 10); j--) out.push(j);
  if (job % 100) out.push(job - (job % 100));
  return out;
}

/** First-job orders, by the branch it is going for (what it fights with first). */
const FIRST_PLANS = {
  100: [[1001004, 20], [1000000, 5], [1000001, 10], [1001005, 20], [1000000, 16], [1000002, 8], [1001003, 20]],
  200: [[2001004, 1], [2001005, 20], [2000000, 5], [2000001, 10], [2000000, 16], [2001002, 20], [2001004, 20], [2001003, 20]],
  300: [[3001004, 1], [3001005, 20], [3000001, 20], [3000000, 3], [3000002, 8], [3000000, 16], [3001004, 20], [3001003, 20]],
  410: [[4001344, 20], [4000000, 3], [4000001, 8], [4000000, 20], [4001334, 20], [4001002, 20], [4001003, 20]],
  420: [[4001334, 20], [4000000, 3], [4000001, 8], [4000000, 20], [4001344, 20], [4001002, 20], [4001003, 20]],
  510: [[5001001, 20], [5001002, 20], [5000000, 20], [5001005, 10], [5001003, 20]],
  520: [[5001003, 20], [5000000, 20], [5001001, 20], [5001002, 20], [5001005, 10]],
};
/**
 * A book's order for one that fights with `attacks` (the skill ids its fighting knows, best first): those of them in
 * the book, then what helps without casting, then its other attacks, then the buffs, each with what it asks for
 * first. [[id, level], ...].
 */
export function bookPlan(book, attacks = [], masters = {}, buffs = [], weapon = 0) {
  const sk = skillBook(book), plan = [];
  // (not one for a weapon it doesn't hold: a sword's fighter leaves Axe Mastery be)
  const usable = (s) => !s.invisible && (book % 10 !== 2 || (masters[s.id] || 0) > 0) && (!weapon || !s.weapons || s.weapons.includes(weapon));
  const top = (s) => (book % 10 === 2 ? Math.min(s.max, masters[s.id] || 0) : s.max);
  const add = (id, lv, seen = new Set()) => {
    const s = sk.get(id);
    if (!s || seen.has(id)) return;
    seen.add(id);
    for (const [r, rl] of Object.entries(s.req)) add(Number(r), rl, seen);
    plan.push([id, lv]);
  };
  const list = [...sk.values()].filter(usable);
  const used = attacks.map((id) => sk.get(id)).filter((s) => s && usable(s));
  // (as players build: the attack it fights with to a working level, then a first few points in each buff it keeps
  // up - about a third of it, a minute's worth - with what that asks for, and only then everything to the top)
  if (used[0]) add(used[0].id, Math.min(top(used[0]), 10));
  for (const id of buffs) { const s = sk.get(id); if (s && usable(s)) add(id, Math.min(top(s), Math.ceil(s.max * 0.3))); }
  const order = [
    ...used,
    ...list.filter((s) => s.passive), ...list.filter((s) => s.attack), ...list.filter((s) => s.buff), ...list,
  ];
  const done = new Set();
  for (const s of order) { if (done.has(s.id)) continue; done.add(s.id); add(s.id, top(s)); }
  return plan;
}
/** Its whole SP order for its job now: its own book's, then the earlier books' (the first job's from FIRST_PLANS). */
export function spPlan(job, want, attacks = [], masters = {}, buffs = [], weapon = 0) {
  const out = [];
  for (const book of jobBooks(job)) {
    if (book % 100 === 0) {
      const key = FIRST_PLANS[book] ? book : (want?.branch && FIRST_PLANS[want.branch]) ? want.branch : FIRST_PLANS[book + 10] ? book + 10 : null;
      if (key) { out.push(...FIRST_PLANS[key]); continue; }
    }
    out.push(...bookPlan(book, attacks, masters, buffs, weapon));
  }
  return out;
}
/** The next skill to put a point in, by the plan and what it has: its id, or null. */
export function spTarget(bot, attacks = [], buffs = []) {
  const s = bot.stats || {}, job = s.job || 0;
  if (!(s.sp > 0) || !job) return null;
  const have = bot.skills || {};
  const worn = bot.inventory?.equipped?.[-11], weapon = worn ? Math.floor(worn.id / 10000) : 0;
  for (const [id, lv] of spPlan(job, bot.def?.wantJob, attacks, bot.masters || {}, buffs, weapon)) {
    if ((have[id] || 0) >= lv) continue;
    const book = Math.floor(id / 10000), info = skillBook(book).get(id);
    if (!info) continue;
    // (what it asks for has to be there first)
    if (Object.entries(info.req).some(([r, rl]) => (have[r] || 0) < rl)) continue;
    return id;
  }
  return null;
}

let skillNames = null;
/** A skill's name (String/Skill.img), or its id. */
export function skillName(id) {
  skillNames ??= readAsset('String/Skill.img.json') || {};
  const node = skillNames['Skill.img'] || skillNames;
  return node[String(id)]?.name || node[String(id).padStart(7, '0')]?.name || String(id);
}
