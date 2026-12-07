/**
 * Reading what the server sends, laid out as its PacketCreator writes it: a character's stats and look, the character
 * list entries, a character's items and skills, a player arriving on the map, a monster, movement.
 */

/** addCharStats */
export function readCharStats(r) {
  const s = { id: r.int(), name: r.padded(13), gender: r.ubyte(), skin: r.ubyte(), face: r.int(), hair: r.int() };
  r.skip(24);                                   // the three pets' ids
  s.level = r.ubyte(); s.job = r.short();
  s.str = r.short(); s.dex = r.short(); s.int = r.short(); s.luk = r.short();
  s.hp = r.short(); s.maxHp = r.short(); s.mp = r.short(); s.maxMp = r.short();
  s.ap = r.short();
  if (hasSpTable(s.job)) { for (let n = r.ubyte(); n > 0; n--) r.skip(2); s.sp = 0; } else s.sp = r.short();
  s.exp = r.int(); s.fame = r.short(); s.gachaExp = r.int();
  s.mapId = r.int(); s.spawnPoint = r.ubyte();
  r.int();
  return s;
}
/** Evan jobs keep their SP per job level. */
export const hasSpTable = (job) => Math.floor(job / 100) === 22 || job === 2001;

/** addCharLook: gender, skin, face, hair and what is worn (shown, then hidden under cash items), the cash weapon, pets. */
export function readCharLook(r) {
  const l = { gender: r.ubyte(), skin: r.ubyte(), face: r.int() };
  r.bool();
  l.hair = r.int();
  l.equips = {};
  for (let slot = r.ubyte(); slot !== 0xff; slot = r.ubyte()) l.equips[slot] = r.int();
  for (let slot = r.ubyte(); slot !== 0xff; slot = r.ubyte()) r.int();
  l.cashWeapon = r.int();
  r.skip(12);
  return l;
}

/** addCharEntry (the character list): stats, look, the family byte, then the ranks unless a GM. */
export function readCharEntry(r) {
  const stats = readCharStats(r), look = readCharLook(r);
  r.ubyte();
  if (r.ubyte()) r.skip(16);
  return { stats, look };
}

export const isRechargeable = (id) => Math.floor(id / 10000) === 207 || Math.floor(id / 10000) === 233;

/** addItemInfo: an item where it lies (position unless zeroPosition), what it is, and its stats. */
export function readItem(r, withPos = true, equipShort = false) {
  const it = {};
  if (withPos) it.pos = equipShort ? r.short() : r.byte();
  it.type = r.ubyte(); it.id = r.int(); it.cash = r.bool();
  if (it.cash) r.skip(8);
  r.skip(8);                                     // its expiration
  if (it.type === 3) { r.skip(13 + 1 + 2 + 1 + 8 + 2 + 2 + 4 + 2); return it; }   // a pet
  if (it.type !== 1) {
    it.qty = r.short(); r.string(); it.flag = r.short();
    if (isRechargeable(it.id)) r.skip(8);
    return it;
  }
  it.qty = 1;
  it.slots = r.ubyte(); it.level = r.ubyte();
  for (const k of ['str', 'dex', 'int', 'luk', 'hp', 'mp', 'watk', 'matk', 'wdef', 'mdef', 'acc', 'avoid', 'hands', 'speed', 'jump']) it[k] = r.short();
  r.string(); r.short();
  if (it.cash) r.skip(10); else r.skip(1 + 1 + 4 + 4 + 8);
  r.skip(8 + 4);
  return it;
}

/** addInventoryInfo: what is worn (by slot, negative) and each tab's items by slot. */
export function readInventory(r) {
  const inv = { limits: [], equipped: {}, 1: {}, 2: {}, 3: {}, 4: {}, 5: {} };
  for (let i = 1; i <= 5; i++) inv.limits[i] = r.ubyte();
  r.skip(8);
  const list = (into, posShort, worn, cashWorn = false) => {
    for (;;) {
      const at = r.pos;
      const pos = posShort ? r.short() : r.byte();
      if (pos === 0) return;
      r.pos = at;
      const it = readItem(r, true, posShort);
      into[worn ? -(Math.abs(it.pos) + (cashWorn ? 100 : 0)) : it.pos] = it;
    }
  };
  list(inv.equipped, true, true);
  list(inv.equipped, true, true, true);
  list(inv[1], true, false);
  r.skip(2);                                    // the equip tab ends with an int: the short read, then two more bytes
  list(inv[2], false, false);
  list(inv[3], false, false);
  list(inv[4], false, false);
  list(inv[5], false, false);
  return inv;
}

/** A skill with a master level (fourth job ones). */
const hasMasterLevel = (id) => { const job = Math.floor(id / 10000); return job % 10 === 2 && job % 100 !== 0 && job < 1000; };

/** addSkillInfo: each skill and its level (its first byte, a 0, already read as the end of the cash tab). */
export function readSkills(r) {
  const skills = {}, masters = {};
  for (let n = r.short(); n > 0; n--) {
    const id = r.int(), level = r.int();
    r.skip(8);
    // (a fourth job's skill says how far it can go: its master level, from a mastery book or the job itself)
    if (hasMasterLevel(id)) { const m = r.int(); if (m > 0) masters[id] = m; }
    skills[id] = level;
  }
  for (let n = r.short(); n > 0; n--) r.skip(6);
  return { skills, masters };
}

/** addCharacterInfo, as far as the bots need it: stats, mesos, items, skills (what follows is left unread). */
export function readCharacterInfo(r) {
  r.skip(8); r.ubyte();
  const stats = readCharStats(r);
  r.ubyte();
  if (r.ubyte()) r.string();
  const meso = r.int();
  const inventory = readInventory(r);
  const { skills, masters } = readSkills(r);
  const quests = readQuests(r);
  return { stats, meso, inventory, skills, masters, quests };
}

/** A FILETIME (100ns steps since 1601) as ms since 1970. */
export const fileTimeMs = (ft) => Number(BigInt.asUintN(64, ft) / 10000n) - 11644473600000;

/** The quest records after the skills: started ones with their progress, then done ones with when. id -> record. */
export function readQuests(r) {
  const out = {};
  try {
    for (let n = r.short(); n > 0; n--) { const id = r.ushort(); out[id] = { status: 1, progress: r.string() }; }
    for (let n = r.short(); n > 0; n--) { const id = r.ushort(); out[id] = { status: 2, at: fileTimeMs(r.long()) }; }
  } catch { /* (what was read is kept) */ }
  return out;
}

/** Movement elements (the server passes them on as they came). */
export function readMovement(r) {
  const moves = [];
  for (let n = r.ubyte(); n > 0; n--) {
    const cmd = r.ubyte();
    switch (cmd) {
      case 0: case 5: case 17: moves.push({ cmd, x: r.short(), y: r.short(), vx: r.short(), vy: r.short(), fh: r.short(), stance: r.ubyte(), duration: r.short() }); break;
      case 1: case 2: case 6: case 12: case 13: case 16: case 18: case 19: case 20: case 22: moves.push({ cmd, rx: r.short(), ry: r.short(), stance: r.ubyte(), duration: r.short() }); break;
      case 3: case 4: case 7: case 8: case 9: case 11: moves.push({ cmd, x: r.short(), y: r.short(), fh: r.short(), stance: r.ubyte(), duration: r.short() }); break;
      case 15: moves.push({ cmd, x: r.short(), y: r.short(), vx: r.short(), vy: r.short(), fh: r.short(), ofh: r.short(), stance: r.ubyte(), duration: r.short() }); break;
      case 10: moves.push({ cmd, equip: r.ubyte() }); break;
      case 14: r.skip(9); break;
      default: return moves;   // (one not known: what is after it can't be read)
    }
  }
  return moves;
}

/** Movement elements as the client writes them. */
export function writeMovement(w, moves) {
  w.byte(moves.length);
  for (const m of moves) {
    w.byte(m.cmd);
    switch (m.cmd) {
      case 0: case 5: case 17: w.short(m.x).short(m.y).short(m.vx).short(m.vy).short(m.fh).byte(m.stance).short(m.duration); break;
      case 1: case 2: case 6: case 12: case 13: case 16: case 18: case 19: case 20: case 22: w.short(m.rx).short(m.ry).byte(m.stance).short(m.duration); break;
      case 3: case 4: case 7: case 8: case 9: case 11: w.short(m.x).short(m.y).short(m.fh || 0).byte(m.stance).short(m.duration || 0); break;
      case 15: w.short(m.x).short(m.y).short(m.vx).short(m.vy).short(m.fh).short(m.ofh).byte(m.stance).short(m.duration); break;
      case 10: w.byte(m.equip); break;
      default: break;
    }
  }
  return w;
}

/** A movement stance: (action << 1) | facing left. */
export const STANCE = { walk: 1, stand: 2, jump: 3, alert: 4, prone: 5, fly: 6, ladder: 7, rope: 8, dead: 9, sit: 10 };
export const stanceByte = (action, facingLeft) => (STANCE[action] << 1) | (facingLeft ? 1 : 0);

/**
 * spawnPlayerMapObject, up to where the player stands: id, level, name, guild, the foreign buffs (skipped by their
 * layout), job, look, then the position, stance and foothold.
 */
export function readSpawnPlayer(r) {
  const p = { id: r.int(), level: r.ubyte(), name: r.string() };
  p.guild = r.string(); r.skip(6);
  r.int();                                      // buff bits 96-127
  r.int();                                      // bits 64-95
  const b32 = r.int(), b0 = r.int();            // bits 32-63 (morph, ghost), 0-31 (combo...)
  if (b0 & 0x200000) r.ubyte();                 // the combo count
  if (b32 & 2) r.short();                       // a morph
  if (b32 & 0x20000) r.short();                 // a ghost
  // two bytes, then the block of two-state stats: four (13 bytes each) with a short after the first three, a fifth,
  // a byte, an int, a short, a sixth, an int, a seventh, a short
  r.skip(2 + 13 * 7 + 2 * 3 + 1 + 4 + 2 + 4 + 2);
  p.job = r.short();
  p.look = readCharLook(r);
  r.int(); r.int(); p.chair = r.int();
  p.x = r.short(); p.y = r.short(); p.stance = r.ubyte(); p.fh = r.short();
  // then its pets, its mount, and the box over it: a personal shop's (4: its object id and title) or a game room's
  // (1 Omok, 2 Match Cards: see readGameBox)
  try {
    r.ubyte();
    while (r.ubyte() === 1) { r.int(); r.string(); r.skip(8 + 2 + 2 + 1 + 2 + 1 + 1); }
    r.skip(12);
    const box = r.available ? r.ubyte() : 0;
    if (box === 4) p.shop = { oid: r.int(), title: r.string() };
    else if (box === 1 || box === 2) p.game = readGameBox(r, box);
  } catch { /* (what was read is kept) */ }
  return p;
}

/**
 * A game room's box over its owner (addAnnounceBox): the game (1 Omok, 2 Match Cards), the room's object id, its title,
 * whether it has a password, the stone set (or the cards' size), how many sit in it of how many, and whether a game is
 * on.
 */
export function readGameBox(r, type) {
  const g = { type, oid: r.int(), title: r.string(), locked: r.bool(), piece: r.ubyte(), count: r.ubyte(), cap: r.ubyte() };
  g.playing = r.ubyte() !== 0;
  return g;
}

/** spawnMonsterInternal: object id, controller byte, mob id, statuses, where, stance, footholds, how it appears. */
export function readMob(r) {
  const oid = r.int(); r.ubyte(); const id = r.int();
  // the status mask (four ints), then each status set: its value, source and time
  const m = [r.int(), r.int(), r.uint(), r.uint()];
  let bits = 0;
  for (const v of m) for (let x = v >>> 0; x; x &= x - 1) bits++;
  r.skip(bits * 8);
  const x = r.short(), y = r.short(), stance = r.ubyte(), fh = r.short();
  r.short();
  return { oid, id, x, y, stance, fh, facingRight: !(stance & 1) };
}

/** A party's members (addPartyStatus): six slots of ids, names, jobs, levels, channels, then the leader and maps. */
export function readPartyStatus(r) {
  const ids = Array.from({ length: 6 }, () => r.int()), names = ids.map(() => r.padded(13));
  const jobs = ids.map(() => r.int()), levels = ids.map(() => r.int()), channels = ids.map(() => r.int());
  const leader = r.int(), maps = ids.map(() => r.int());
  const members = ids.map((id, i) => ({ id, name: names[i], job: jobs[i], level: levels[i], channel: channels[i], map: maps[i] })).filter((m) => m.id);
  return { leader, members };
}
