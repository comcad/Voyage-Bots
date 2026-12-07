/**
 * One bot: its connection to the game (src/net), the map it is on, its body and walker,
 * what it knows of the players, monsters and drops around it, and its behaviour. The scheduler calls tick(); the
 * channel session calls the event methods below as the server's packets arrive.
 */
import { getMap, mapName } from '../world/maps.mjs';
import { Body } from '../world/body.mjs';
import { Walker } from '../world/walker.mjs';
import { openLogin, characterList, createCharacter, enterGame, enterChannel, LoginError } from '../net/session.mjs';
import { serverApi } from '../serverapi.mjs';
import { MobField } from '../world/mobs.mjs';
import { Combat } from './combat.mjs';
import { Buffs } from './buffs.mjs';
import { reactorKind } from '../world/reactors.mjs';
import { pqFor } from '../pq/index.mjs';
import { TradeDesk } from './trade.mjs';
import { Memory } from './memory.mjs';
import { Wardrobe } from './gear.mjs';
import { Growth } from './growth.mjs';
import { Friends } from './friends.mjs';
import { GuildMind } from './guilds.mjs';
import { classOf } from './looks.mjs';
import { bossById, bossesOn } from '../world/bosses.mjs';
import { inFm } from '../world/route.mjs';
import { HANGOUT } from '../world/training.mjs';
import { GameTable } from './minigame.mjs';

const LOG_KEEP = 200;

export class Bot {
  /** def: the bot as the store keeps it; service: the bots' manager (scheduler, store, settings, other bots). */
  constructor(def, service) {
    this.def = def;
    this.service = service;
    this.state = 'offline';      // offline, connecting, online, leaving
    this.ch = null; this.map = null; this.body = null; this.walker = null;
    this.charId = def.charId || 0;
    this.stats = {}; this.inventory = null; this.meso = 0; this.skills = [];
    this.channel = 0;
    this.others = new Map();     // character id -> { id, name, level, job, x, y, bot }
    this.trade = new TradeDesk(this);   // the trade window and deals agreed in chat
    this.memory = new Memory(this);     // what it said and did, where it stands, who it knows, the gear it is after
    this.wardrobe = new Wardrobe(this); // putting on better gear as it gets it
    this.growth = new Growth(this);     // its AP and SP spent as they come
    this.friends = new Friends(this);   // who it counts as a friend, and its buddy list
    this.guildMind = new GuildMind(this);   // its guild, and what it does about guilds (guilds.mjs)
    this.merchants = new Map();  // the hired merchants on the map: object id -> { owner, name, title, x, y }
    this.nx = null;              // NX: { credit, points, prepaid }, when last asked
    this.mobs = new MobField(this);   // the monsters on the map (some controlled by this bot)
    this.combat = new Combat(this);
    this.buffs = new Buffs(this);       // the buffs it keeps up where it fights
    this.drops = new Map();      // oid -> { oid, id, meso, x, y, owner }
    this.npcs = new Map();       // oid -> { oid, id, x, y }
    this.reactors = new Map();   // oid -> { oid, id, state, x, y, kind }
    this.party = null;
    this.logs = [];
    this.activity = 'offline';
    this.brain = null;
    this.table = null;           // the Omok / Match Cards room it sits in (minigame.mjs)
    this.lastTick = 0; this.interval = 100;
    this.handler = new Proxy({}, { get: (_, ev) => (...a) => this.event(String(ev), a) });
  }

  get name() { return this.def.name; }
  /** Its role's mind; a new one (another role, its next job) gets up from a game room it sat in first. */
  get brain() { return this._brain; }
  set brain(b) {
    if (this._brain && b !== this._brain && this.table?.open) { this.ch?.roomOp(0x0A); this.log('left the game room: off to something else'); this.table = null; }
    this._brain = b;
  }
  get id() { return this.def.id; }

  log(text, level = 'info') {
    const line = { t: Date.now(), level, text };
    this.logs.push(line);
    if (this.logs.length > LOG_KEEP) this.logs.shift();
    this.memory?.noteLog(text, level);
    this.service?.onBotLog?.(this, line);
  }

  setActivity(a) { if (a !== this.activity) { this.activity = a; this.service?.onBotChange?.(this); } }

  // ------------------------------------------------------------------ getting in and out
  /** Logs in and enters the game on `channel` (0-based), making the character the first time. */
  async start(channel = this.def.channel ?? 0) {
    if (this.state !== 'offline') return;
    // the chat it heard before logging out, if that was within the last two hours
    this.heardLines = (this.def.heard || []).filter((l) => Date.now() - (l.at || 0) < 2 * 3600000);
    this.state = 'connecting'; this.setActivity('logging in');
    const pause = (ms) => new Promise((r) => setTimeout(r, ms * (0.6 + Math.random())));
    let ls = null;
    try {
      let world;
      ({ ls, world } = await openLogin(this.def, pause));
      // (how many channels the world has: where a bot may move to when one is crowded)
      if (this.service && world.channels?.length) this.service.channelCount = world.channels.length;
      const list = await characterList(ls, world.id, channel);
      let me = list.chars.find((c) => c.stats.name === this.def.name);
      if (!me) {
        await pause(1500);
        me = await createCharacter(ls, { name: this.def.name, gender: this.def.gender, ...this.def.starter });
        this.log(`made the character ${me.stats.name}`);
        this.charId = me.stats.id; this.def.charId = me.stats.id;
        this.service?.store?.save();
      }
      // its level, job and gear come from the server's bot setup, which wants the bot logged out
      if (this.def.setup && !this.def.setupDone) {
        this.charId = me.stats.id;
        ls.close();
        await this.applySetup();
        ({ ls, world } = await openLogin(this.def, pause));
        await characterList(ls, world.id, channel);
      }
      this.charId = me.stats.id; this.def.charId = me.stats.id;
      await pause(800);
      const { ch, entered } = await enterGame(ls, this.charId, this.handler);
      this.ch = ch;
      this.entered(entered);
      this.state = 'online';
      this.log(`in the game on channel ${entered.channel + 1}, ${this.map?.name}`);
      this.service?.onBotChange?.(this);
    } catch (e) {
      // (the login server let go of, so a failed login doesn't leave the account marked as logged in)
      try { ls?.close(); } catch { /* closed already */ }
      this.state = 'offline'; this.setActivity('offline');
      this.log(`could not log in: ${e.message}`, 'error');
      // (a name another character has: it can't come in as it is)
      if (e.code === 'name' && !this.charId) { this.def.nameTaken = true; this.log('another character has its name: give it another name or remove it', 'error'); this.service?.store?.save(); }
      throw e;
    }
  }

  /** The server's bot setup (level, job, gear, map): only while logged out; retried while the server still has it in. */
  async applySetup() {
    for (let i = 0; i < 15; i++) {
      try { await serverApi.setup(this.charId, this.def.setup); this.def.setupDone = true; this.service?.store?.save(); this.log('set up its level and gear'); return; } catch (e) {
        if (!/logged in/.test(e.message) || i === 14) { this.log(`setup failed: ${e.message}`, 'error'); return; }
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  /** Logs out the way a player does: closing the game (the server saves and logs the character out). */
  stop(why = 'logged out') {
    if (this.state === 'offline') return;
    this.guildMind?.stop();
    if (this.inventory) { this.def.potions = this.combat.potionCount(); this.def.ammo = this.combat.ammoCount(); }
    // what it was doing and the chat around it, kept for when it logs back in: a task's time left doesn't run out while
    // it is away (the server keeps the map it was on)
    const d = this.def.doing;
    if (d?.until) d.left = Math.max(0, d.until - Date.now());
    this.def.heard = (this.heardLines || []).slice(-12);
    this.def.loggedOutAt = Date.now();
    this.trade.room = null;
    this.def.meso = this.meso;
    this.service?.store?.save?.();
    this.wardrobe.stop();
    this.growth.stop();
    if (this.inventory) this.memory.snapshot();
    this.memory.save();
    this.state = 'offline';
    try { this.body?.flush(); } catch { /* closed */ }
    const ch = this.ch; this.ch = null;
    if (ch) { ch.h = {}; ch.close(); }
    this.map = null; this.body = null; this.walker = null;
    this.others.clear(); this.mobs.clear(); this.drops.clear(); this.npcs.clear(); this.reactors.clear(); this.merchants.clear();
    this.setActivity('offline');
    this.log(why);
    this.service?.runs?.gone?.(this);
    this.service?.onBotChange?.(this);
  }

  /** The first SET_FIELD: who we are, what we carry, where we are. */
  entered(e) {
    if (e.info) {
      Object.assign(this.stats, e.info.stats);
      this.inventory = e.info.inventory; this.meso = e.info.meso; this.skills = e.info.skills || []; this.masters = { ...(this.masters || {}), ...(e.info.masters || {}) }; this.quests = e.info.quests || {};
      this.def.level = this.stats.level; this.def.job = this.stats.job;
      // in the game: where it stands remembered, and a look at its gear once it has settled
      setTimeout(() => { if (this.inventory) this.memory.snapshot(); }, 0);
      this.wardrobe.soon(8000 + Math.random() * 8000);
      this.growth.soon(10000 + Math.random() * 8000);
      this.guildMind.start();
    }
    this.channel = e.channel;
    this.fieldChanged(e);
    this.ch.flush();
    // in the game dead (it died and logged off): the death notice's OK, back on its feet in town
    if ((this.stats.hp ?? 1) <= 0 && this.body) {
      this.body.dead = true;
      this.setActivity('dead');
      this.reviveSoon(2000 + Math.random() * 3000);
    }
    this.def.potions = this.combat.potionCount();
    this.def.ammo = this.combat.ammoCount();
  }

  /** On a new map (the first, or after a portal, death or warp): loaded, placed, and the server told. */
  fieldChanged(f) {
    // (the map as its file is now: one edited since the last bot came onto it is read again)
    const map = getMap(f.mapId, true);
    this.fieldAt = Date.now();
    this.others.clear(); this.mobs.clear(); this.drops.clear(); this.npcs.clear(); this.reactors.clear(); this.merchants.clear();
    // (a game room is left with the map: the server closes it)
    if (this.table) { this.table.open = false; this.table = null; }
    if (!map) { this.log(`no map data for ${f.mapId}`, 'error'); return; }
    // the Free Market lets you out where you came in from: that map, noted on the way in (kept over a relog, as the
    // server keeps it); gone once out
    const was = this.map?.id;
    if (!inFm(map.id)) delete this.def.fmFrom;
    else if (was !== undefined && !inFm(was)) this.def.fmFrom = was;
    this.map = map;
    this.loadedMap = null;
    if (!this.body) this.body = new Body(map, (start, moves) => this.ch?.move(start, moves));
    else this.body.map = map;
    if (f.pos) this.body.placeAt(f.pos.x, f.pos.y);
    else this.body.placeAtPortal(map.portalById(f.portal ?? 0));
    this.applyMoveStats();
    this.walker = new Walker(this.body);
    if (process.env.VB_DEBUG && this.body.dead) this.log(`debug: map ${map.id} while dead, hp ${f.hp}`);
    if (f.hp !== undefined) this.stats.hp = f.hp;
    this.def.map = map.id;
    // the town it is in, or was in last: bots have no home, they go where they like and come back to the nearest town
    // (Henesys, where people hang out, kept to longest: an hour to two and a half there, else 20 minutes to an hour)
    if (map.town && this.def.town !== map.id) { this.def.town = map.id; this.def.townSince = Date.now(); this.def.stayFor = map.id === HANGOUT ? 60 + Math.random() * 90 : 20 + Math.random() * 40; }
    // a person takes a moment to load the map; the server ignores portals until it hears this
    setTimeout(() => { if (this.map === map) { this.ch?.mapLoaded(); this.loadedMap = map; } }, 300 + Math.random() * 700);
    // (the same map on another channel: the plan in hand goes on)
    if (!(this.changingChannel && was === map.id)) this.brain?.mapChanged?.(map);
    this.service?.onBotChange?.(this);
    // a boss's map: whether it is up, noted once the map's monsters have shown up
    if (bossesOn(map.id).length) setTimeout(() => { if (this.map === map && this.state === 'online') this.lookForBoss(); }, 4000);
  }

  /** Tells the boss board whether this map's bosses are here (what the bots know of when they come back). */
  lookForBoss() {
    const board = this.service?.bosses;
    if (!board || !this.map) return;
    for (const b of bossesOn(this.map.id)) board.seen(b, this.map.id, this.channel, [...this.mobs.values()].some((m) => m.id === b.id));
  }

  // ------------------------------------------------------------------ what the server tells us
  event(name, a) {
    // (a guild's founding, whispered between bots, is the guild's business, not chat to answer)
    if (name === 'whisper' && this.guildMind?.whisper(a[0])) return;
    // (buddies keeping in touch: "wyd", "come henesys?", "omw")
    if (name === 'whisper' && this.friends?.whispered(a[0]?.from, a[0]?.text)) return;
    if (name === 'chat') this.guildMind?.heardSay(a[0]);
    const fn = this['on_' + name];
    if (fn) { try { fn.apply(this, a); } catch (e) { this.log(`event ${name} failed: ${e.message}`, 'error'); } }
    this.brain?.event?.(name, a);
  }

  /**
   * The death notice's OK after `ms`; asked again (up to three times, 12s apart) while the server still has it dead,
   * as happens when its revive fails part way; after that, out and back in, as a player does (dead at login is
   * revived in town).
   */
  reviveSoon(ms, tries = 3, since = Date.now()) {
    setTimeout(() => {
      if (this.state !== 'online' || !this.body?.dead) return;
      // (in a party quest, getting up takes you out of it, and with too few left the quest ends for everyone: a helper
      // lies where it fell while the leader is still in the quest, as players do, for up to 20 minutes)
      const p = this.party, leaderMap = p?.members?.find((m) => m.id === p.leader)?.map;
      if (p && p.leader !== this.charId && this.map && pqFor(this.map.id) && leaderMap && pqFor(leaderMap)?.quest === pqFor(this.map.id).quest && Date.now() - since < 20 * 60000) {
        if (!this.waitingDead) { this.waitingDead = true; this.log('dead in the party quest: waiting for the party before getting up'); }
        this.reviveSoon(5000, tries, since);
        return;
      }
      this.waitingDead = false;
      if (tries < 1) { this.log('still dead after three tries to revive; logging out and back in', 'warn'); this.service?.relog?.(this.id); return; }
      this.ch?.respawn();
      this.reviveSoon(12000, tries - 1);
    }, ms);
  }
  on_setField(f) {
    if (f.charData && f.info) {
      Object.assign(this.stats, f.info.stats); this.inventory = f.info.inventory; this.meso = f.info.meso; this.quests = f.info.quests || {};
      // in the game: where it stands remembered, and a look at its gear once it has settled
      setTimeout(() => this.memory.snapshot(), 0);
      this.wardrobe.soon(8000 + Math.random() * 8000);
      this.growth.soon(10000 + Math.random() * 8000);
    }
    this.fieldChanged(f);
  }
  /** A packet that couldn't be read (logged once a minute per kind, so a layout mistake shows). */
  on_packetError(op, e) {
    const k = `pe${op}`, now = Date.now();
    if (now - (this[k] || 0) < 60000) return;
    this[k] = now;
    this.log(`could not read packet 0x${op.toString(16)}: ${e.message}`, 'warn');
  }
  on_disconnected() { if (this.state !== 'offline') { this.ch = null; this.stop('the server closed the connection'); } }
  on_changeChannel(addr) { this.pendingChannel?.(addr); }
  on_spawnPlayer(p) { this.others.set(p.id, { id: p.id, name: p.name, level: p.level, job: p.job, x: p.x, y: p.y, fh: p.fh, bot: this.service?.isBot?.(p.id) ?? false, seen: Date.now(), since: Date.now(), guild: p.guild || '', shop: p.shop || null, game: p.game ? { ...p.game, since: Date.now() } : null }); }
  /** A game room's box over someone on the map: put up, changed (someone sat down, a game on) or taken down. */
  on_gameBox(b) {
    const o = this.others.get(b.owner);
    if (!o) return;
    if (!b.oid) { o.game = null; return; }
    const since = o.game?.oid === b.oid ? o.game.since : Date.now();
    o.game = { type: b.type, oid: b.oid, title: b.title, locked: b.locked, piece: b.piece, count: b.count, cap: b.cap, playing: b.playing, since };
  }
  /**
   * The game room it sits in: opened or sat down in (one it didn't ask for, a moment ago, is left at once), and what
   * happens in it; or the game's no to a room it asked for.
   */
  on_game(e) {
    if (e.op === 'error') { if (this.brain) this.brain.gameError = e.code; return; }
    if (e.op === 'room') {
      if (!this.brain?.expectRoom || Date.now() - this.brain.expectRoom > 10000) { this.ch?.roomOp(0x0A); return; }
      this.brain.expectRoom = 0;
      this.table = new GameTable(this, e);
      return;
    }
    this.table?.on(e);
  }
  /** A personal shop put up or taken down over someone on the map. */
  on_shopBox(b) { const o = this.others.get(b.owner); if (o) o.shop = b.oid ? { oid: b.oid, title: b.title } : null; }
  /** Its guild's news (guilds.mjs), someone's guild name changed, a line in guild chat. */
  on_guild(e) { this.guildMind.on(e); }
  on_guildName(e) { const o = this.others.get(e.id); if (o) o.guild = e.name; }
  on_groupChat(m) { if (m?.mode === 2) this.guildMind.chat(m); }
  on_removePlayer(id) { this.others.delete(id); }
  on_movePlayer(id, moves) {
    const o = this.others.get(id);
    if (!o) return;
    for (let i = moves.length - 1; i >= 0; i--) if (moves[i].x !== undefined) { o.x = moves[i].x; o.y = moves[i].y; break; }
    o.seen = Date.now();
  }
  /**
   * A death on this map: twice on one (not a town, nor a party quest's) within twenty minutes, and it keeps away from
   * it for an hour where there is another way (Brain.travel), as a player gives up on a place that keeps killing them.
   */
  diedHere() {
    const d = this.def, now = Date.now(), map = this.map;
    if (!map || map.town || pqFor(map.id)) return;
    d.deaths = (d.deaths || []).filter((x) => now - x.at < 20 * 60000);
    d.deaths.push({ map: map.id, at: now });
    if (d.deaths.filter((x) => x.map === map.id).length >= 2) {
      d.avoidMaps = Object.fromEntries(Object.entries(d.avoidMaps || {}).filter(([, until]) => until > now));
      d.avoidMaps[map.id] = now + 60 * 60000;
      this.log(`keeps dying at ${map.name}: keeping away from it for a while`, 'warn');
    }
  }
  on_stats(s) {
    const wasAlive = (this.stats.hp ?? 1) > 0;
    if (process.env.VB_DEBUG && s.hp !== undefined && (s.hp === 0 || this.body?.dead)) this.log(`debug: hp now ${s.hp} (dead ${!!this.body?.dead})`);
    Object.assign(this.stats, s);
    // dead: the death notice's OK after a person's moment, back to town
    if (s.hp === 0 && wasAlive && this.body) {
      this.body.dead = true;
      this.buffs.cleared();
      this.log(`died: ${this.combat?.deathNote?.() || ''} (level ${this.stats.level}, ${this.stats.maxHp} HP at most, on ${this.map?.name})`, 'warn');
      this.diedHere();
      this.setActivity('dead');
      this.brain?.died?.();
      this.reviveSoon(3000 + Math.random() * 4000);
    }
    if (s.hp > 0 && this.body?.dead) { this.body.dead = false; this.setActivity('back on its feet'); }
    if (s.level !== undefined && s.level > (this.def.level || 0)) { this.log(`reached level ${s.level}`); if (this.def.level) this.brain?.leveled?.(s.level); }
    if (s.level !== undefined) this.def.level = s.level;
    if (s.job !== undefined) { this.def.job = s.job; if (s.job) this.def.cls = classOf(s.job); }
    if (s.meso !== undefined) this.meso = s.meso;
    // a new level, job or stats: maybe better gear it can wear now; and where it stands, remembered
    if (['level', 'job', 'str', 'dex', 'int', 'luk'].some((k) => s[k] !== undefined)) this.wardrobe.soon(3000 + Math.random() * 5000);
    // (points to spend: a level, a job)
    if (s.ap > 0 || s.sp > 0 || s.job !== undefined) this.growth.soon();
    this.rememberSoon();
  }
  /** A skill's new level from the server (a point put in, or given). */
  on_skills(list) {
    if (Array.isArray(this.skills)) this.skills = { ...this.skills };
    for (const k of list) { this.skills[k.id] = k.level; if (k.master) (this.masters ??= {})[k.id] = k.master; }
  }
  /** Where it stands, remembered a moment from now (once, however many changes come meanwhile). */
  rememberSoon() {
    if (this.snapTimer) return;
    this.snapTimer = setTimeout(() => { this.snapTimer = null; if (this.inventory) this.memory.snapshot(); }, 3000);
  }
  on_fame(e) { this.friends.famed(e); }
  on_buddies(list) { this.friends.listed(list); }
  on_buddyRequest(q) { this.friends.requested(q); }
  on_buffGiven() { this.buffs.given(); }
  on_buffGone() { this.buffs.gone(); }
  /** The server's answer to sitting on a map seat (its id) or standing up (-1), as the client takes it. */
  on_cancelChair(seat) {
    const b = this.body;
    if (!b) return;
    if (seat < 0) { b.seat = null; return; }
    const s = this.map.seats.find((q) => q.id === seat);
    // (the seat itself kept, not its number: the first seat on a map is number 0, which would read as no seat)
    if (s && b.x >= s.x - 10 && b.x < s.x + 10 && b.y >= s.y - 30 && b.y < s.y + 30) { b.seat = s; b.x = s.x; b.y = s.y; b.vx = 0; return; }
    b.seat = null;
    this.ch?.cancelChair(-1);
  }
  /**
   * Someone else's attack and the monsters it hit: those are theirs for the moment (who has been at one, and since
   * when), which a bot picking a monster to fight goes by (Fighting.taken).
   */
  on_playerAttack(id, oids) {
    if (id === this.charId) return;
    const now = Date.now();
    for (const oid of oids) {
      const m = this.mobs.get(oid);
      if (!m) continue;
      const f = m.foughtBy;
      if (f && f.id === id && now - f.at < 6000) f.at = now; else m.foughtBy = { id, at: now, since: now };
    }
  }
  on_spawnMob(d) {
    this.mobs.spawn(d);
    const b = bossById(d.id);
    if (b && this.map && b.maps.includes(this.map.id)) this.service?.bosses?.seen(b, this.map.id, this.channel, true);
  }
  /** A notice on the map: a boss's ("Mano appeared") says it came back just now. */
  on_notice(type, text) {
    if (type !== 6 || !this.map) return;
    for (const b of bossesOn(this.map.id)) if (String(text).toLowerCase().includes(b.name.toLowerCase())) { this.service?.bosses?.spawned(b, this.map.id, this.channel); this.log(`notice: ${text}`); }
  }
  on_controlMob(d) { this.mobs.control(d); }
  on_stopControl(oid) { this.mobs.stopControl(oid); }
  on_moveMob(oid, start, moves) { this.mobs.moved(oid, start, moves); }
  on_mobMoveResponse(oid) { this.mobs.answered(oid); }
  on_killMob(oid) {
    const dead = this.mobs.get(oid), b = dead && bossById(dead.id);
    if (b && this.map && b.maps.includes(this.map.id)) { this.bossKilledAt = Date.now(); this.service?.bosses?.killed(b, this.map.id, this.channel); }
    this.mobs.killed(oid); if (process.env.VB_DEBUG) { this.kills = (this.kills || 0) + 1; if (this.kills % 5 === 0) this.log(`debug: ${this.kills} monsters died on the map`); } }
  on_mobHp(oid, pct) { const m = this.mobs.get(oid); if (m) { m.hpPct = pct; m.unanswered = 0; } }
  /** A boss's health bar (bosses get this, for every hit by anyone, instead of the HP bar above). */
  on_bossHp(oid, hp, max) { const m = this.mobs.get(oid); if (m) { m.hpPct = max > 0 ? Math.round((hp * 100) / max) : 0; m.unanswered = 0; } }
  on_reactorSpawn(r) { this.reactors.set(r.oid, { ...r, kind: reactorKind(r.id) }); }
  on_reactorHit(oid, state) { const r = this.reactors.get(oid); if (r) { r.state = state; r.hitAt = Date.now(); } }
  on_reactorDestroy(oid) { this.reactors.delete(oid); }
  on_drop(d) { this.drops.set(d.oid, { ...d, seen: Date.now() }); if (process.env.VB_DEBUG && d.id >= 4001000 && d.id < 4002000 && this.map?.id >= 920010000) this.log(`debug: drop ${d.id} ${d.oid} owner ${d.owner} type ${d.type} at ${d.x},${d.y}; me ${Math.round(this.body?.x)},${Math.round(this.body?.y)}`); else if (process.env.VB_DEBUG && (d.id === 4001007 || d.id === 4001008)) this.log(`debug: ${d.id === 4001008 ? 'pass' : 'coupon'} drop ${d.oid} owner ${d.owner} type ${d.type} at ${d.x},${d.y}; me ${Math.round(this.body?.x)},${Math.round(this.body?.y)} party ${this.party?.id}`); }
  on_removeDrop(oid, anim, by) { const d = this.drops.get(oid); if (process.env.VB_DEBUG && (d?.id === 4001007 || d?.id === 4001008)) this.log(`debug: ${d.id === 4001008 ? 'pass' : 'coupon'} ${oid} gone (anim ${anim}, by ${by}${by === this.charId ? ' = me' : ''})`); this.drops.delete(oid); }
  /** INVENTORY_OPERATION: items added, counted, moved or gone (worn ones at negative slots). */
  on_inventory(ops) {
    const inv = this.inventory;
    if (!inv) return;
    // (something put on or taken off: its speed and jump with it)
    if (ops.some((o) => o.pos < 0 || o.to < 0)) setTimeout(() => this.applyMoveStats(), 0);
    const at = (tab, pos) => (pos < 0 ? inv.equipped : (inv[tab] ??= {}));
    // (an equip into the bag: maybe better than what it wears)
    if (ops.some((o) => o.mode === 0 && o.tab === 1 && o.pos > 0)) this.wardrobe.soon();
    this.rememberSoon();
    for (const o of ops) {
      if (o.mode === 0) at(o.tab, o.pos)[o.pos] = { ...o.item, pos: o.pos };
      else if (o.mode === 1) { const it = at(o.tab, o.pos)[o.pos]; if (it) it.qty = o.qty; }
      else if (o.mode === 2) { const from = at(o.tab, o.pos), it = from[o.pos]; delete from[o.pos]; if (it) at(o.tab, o.to)[o.to] = { ...it, pos: o.to }; }
      else if (o.mode === 3) delete at(o.tab, o.pos)[o.pos];
    }
  }
  on_trade(e) { this.trade.event(e); }
  on_cash(c) { this.nx = c; }
  on_cashShop(e) { (this.csEvents ??= []).push(e); }
  on_hiredMerchant(m) { this.merchants.set(m.oid, m); }
  on_hiredMerchantGone(owner) { for (const [oid, m] of this.merchants) if (m.owner === owner) this.merchants.delete(oid); }

  /**
   * A trip into the Cash Shop for one thing (by its serial number), paid in NX and taken out of the locker into the
   * cash tab; then back to the map as a channel change brings it (the plan in hand waits meanwhile: the bot isn't on
   * the map). The item it got, or null.
   */
  async cashShopBuy(sn) {
    if (!this.ch || this.state !== 'online') return null;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const wait = (test, ms) => new Promise((res) => { const t0 = Date.now(); const iv = setInterval(() => { const v = test(); if (v || Date.now() - t0 > ms) { clearInterval(iv); res(v || null); } }, 100); });
    try { this.body?.flush(); } catch { /* */ }
    this.csEvents = [];
    this.state = 'cashshop'; this.setActivity('in the Cash Shop');
    this.ch.enterCashShop();
    if (!(await wait(() => this.csEvents.find((e) => e.kind === 'entered'), 8000))) { this.state = 'online'; this.log('the Cash Shop would not let it in', 'warn'); return null; }
    this.log('in the Cash Shop');
    let got = null;
    await sleep(2000 + Math.random() * 3000);
    this.ch.cashBuy(sn, 1);
    const bought = await wait(() => this.csEvents.find((e) => e.kind === 'bought'), 6000);
    if (bought) {
      await sleep(1000 + Math.random() * 1500);
      this.ch.cashTake(bought.item.cashId, 5);
      const taken = await wait(() => this.csEvents.find((e) => e.kind === 'taken'), 6000);
      if (taken) { got = taken.item; this.log(`bought ${got.id} in the Cash Shop`); }
    } else this.log('the Cash Shop did not sell it (NX short, or not on sale)', 'warn');
    await sleep(1500 + Math.random() * 2000);
    // out: answered as a channel change, and in again on the map it left
    const addr = await new Promise((res) => { this.pendingChannel = res; this.ch.leaveCashShop(); setTimeout(() => res(null), 8000); });
    this.pendingChannel = null;
    if (!addr) { this.stop('stuck in the Cash Shop'); return got; }
    const old = this.ch; old.h = {}; old.close();
    // (back on the map it left: the plan that went to the Cash Shop carries on, not dropped as a new map drops one)
    const keep = this.brain?.keepPlan;
    if (this.brain) this.brain.keepPlan = true;
    try {
      const { ch, entered } = await enterChannel(addr.port, this.charId, this.handler);
      this.ch = ch;
      this.entered(entered);
      this.state = 'online';
      this.ch.checkCash();
    } catch (e) { this.ch = null; this.stop(`lost the connection leaving the Cash Shop: ${e.message}`); }
    finally { if (this.brain) this.brain.keepPlan = keep; }
    return got;
  }
  on_inventoryGrow(tab, limit) { if (this.inventory) this.inventory.limits[tab] = limit; }
  /** A quest's record from the server: started (with its progress), done, or dropped. */
  on_questRecord(rec) {
    this.quests ??= {};
    if (rec.status === 0) delete this.quests[rec.id];
    else this.quests[rec.id] = { status: rec.status, progress: rec.progress ?? this.quests[rec.id]?.progress, at: rec.at ?? Date.now() };
  }
  /** Empty slots in a tab of the bag. */
  freeSlots(tab) {
    const inv = this.inventory, lim = inv?.limits?.[tab] || 24;
    let used = 0;
    for (const [slot, it] of Object.entries(inv?.[tab] || {})) if (it && Number(slot) > 0 && Number(slot) <= lim) used++;
    return lim - used;
  }
  /** Whether `qty` more of an item fit: on top of its stacks, then in empty slots. */
  fits(id, qty, info) {
    const tab = Math.floor(id / 1000000), max = Math.max(1, info?.slotMax || 100);
    if (tab === 1) return this.freeSlots(1) >= qty;
    let room = 0;
    for (const it of Object.values(this.inventory?.[tab] || {})) if (it?.id === id) room += Math.max(0, max - (it.qty || 0));
    return room >= qty || this.freeSlots(tab) >= Math.ceil((qty - room) / max);
  }
  /** Where an item is in the bag: [{ tab, slot, qty }], fullest stacks first. */
  slotsOf(id) {
    const tab = Math.floor(id / 1000000), out = [];
    for (const [slot, it] of Object.entries(this.inventory?.[tab] || {})) if (it?.id === id && Number(slot) > 0) out.push({ tab, slot: Number(slot), qty: it.qty ?? 1, item: it });
    return out.sort((a, b) => b.qty - a.qty);
  }
  /** How many of an item the bot carries. */
  count(id) { let n = 0; const tab = Math.floor(id / 1000000); for (const it of Object.values(this.inventory?.[tab] || {})) if (it?.id === id) n += it.qty ?? 1; return n; }
  on_spawnNpc(n) { this.npcs.set(n.oid, n); }
  on_removeNpc(oid) { this.npcs.delete(oid); }

  // ------------------------------------------------------------------ the scheduler's beat
  /** Whether a real player (not one of this service's bots) is on this map with us (looked at twice a second). */
  get watched() {
    const now = Date.now();
    if (now - (this.watchedAt || 0) > 500) { this.watchedAt = now; this.isWatched = false; for (const o of this.others.values()) if (!o.bot) { this.isWatched = true; break; } }
    return this.isWatched;
  }
  tick(now) {
    if (this.state !== 'online' || !this.body || !this.map) return;
    const dt = Math.min(0.25, (now - (this.lastTick || now)) / 1000) || 0.03;
    this.lastTick = now;
    if (this.body.dead && this.stats.hp > 0) this.body.dead = false;
    // (on a seat and its plan walks off: up from it first, as a player stands up to walk; the server's answer frees it)
    if (this.body.seat && this.walker?.state === 'walking' && now - (this.stoodAt || 0) > 1000) { this.stoodAt = now; this.ch?.cancelChair(-1); }
    // in steps no longer than a game frame's (1/30 s), whatever the beat: the bot decides (and the physics runs) as
    // often as a player's game does, so a takeoff point is hit where it was planned
    let left = dt;
    while (left > 1e-6 && this.body && this.map) {
      const s = Math.min(left, 1 / 30);
      left -= s;
      // (a trade window open: it stands where it is, as a player can't move with one open; its plan waits for it)
      const inp = this.trade?.room ? {} : this.avoidDeadly(this.brain?.tick?.(s) || {});
      // (its plan may have taken it out of the game, or off this map to another being loaded or another channel: no
      // body to move then, nor a plan to step on until it is somewhere)
      if (!this.body || !this.map) break;
      if (inp.portal) { this.useInnerPortal(inp.portal); continue; }
      this.body.step(s, inp);
    }
    if (!this.body) return;
    this.mobs.tick(now);
    this.combat.touches();
    this.combat.care();
  }

  /**
   * Keeps clear of a monster it can't live through a touch of, as a player waits for one to walk past: no stepping
   * toward one close ahead on its floor, and a step back when one comes close.
   */
  avoidDeadly(inp) {
    const b = this.body;
    if (!b || inp.portal) return inp;
    // (by the gap between its body and ours: a big one reaches far past where it stands)
    const me = { left: b.x - 12, right: b.x + 12, top: b.y - 60, bottom: b.y };
    for (const m of this.mobs.values()) {
      if (!this.combat.deadly(m)) continue;
      const mb = m.box();
      const gapX = Math.max(mb.left - me.right, me.left - mb.right), gapY = Math.max(mb.top - me.bottom, me.top - mb.bottom);
      if (gapX > 130 || gapY > 50) continue;
      const toward = Math.sign(m.x - b.x) || 1;
      if (b.ladder) {
        // on a rope: no climbing toward it
        if ((inp.up && mb.bottom < b.y) || (inp.down && mb.top > b.y - 60)) return { ...inp, up: false, down: false };
        continue;
      }
      if (!b.fh) continue;
      if (gapX < 40) return { ...inp, dir: -toward, jump: false, down: false };
      if (inp.dir === toward || inp.jump) return { ...inp, dir: 0, jump: false };
    }
    return inp;
  }

  /**
   * Speed and jump as the game works them out: 100 plus what the worn items give (plus a buff's), held to 80-140 and
   * 80-123; 1 is 100%.
   */
  moveStats() {
    const c = this.combat;
    const speed = Math.max(80, Math.min(140, 100 + c.worn('speed') + (this.buffSpeed || 0)));
    const jump = Math.max(80, Math.min(123, 100 + c.worn('jump') + (this.buffJump || 0)));
    return { speed: speed / 100, jump: jump / 100 };
  }
  /** The body moves by them (the walker plans again with the ways that fit them). */
  applyMoveStats() {
    if (!this.body) return;
    const m = this.moveStats();
    if (this.body.speed === m.speed && this.body.jump === m.jump) return;
    this.body.speed = m.speed; this.body.jump = m.jump;
    if (this.walker?.state === 'walking') this.walker.path = null;
    if (process.env.VB_DEBUG) this.log(`debug: speed ${Math.round(m.speed * 100)}%, jump ${Math.round(m.jump * 100)}%`);
  }

  /** Where the bot is, for the page. */
  summary() {
    return {
      id: this.def.id, name: this.def.name, state: this.state, activity: this.activity, role: this.def.role,
      level: this.stats.level ?? this.def.level ?? 1, job: this.stats.job ?? this.def.job ?? 0,
      hp: this.stats.hp ?? 0, maxHp: this.stats.maxHp ?? 0, mp: this.stats.mp ?? 0, maxMp: this.stats.maxMp ?? 0,
      map: this.map?.id ?? this.def.map ?? 0, mapName: this.map?.name ?? (this.def.map ? mapName(this.def.map) : ''), channel: this.state === 'online' ? this.channel + 1 : 0,
      party: this.party ? { id: this.party.id, members: this.party.members?.map((m) => m.name) } : null,
      x: this.body ? Math.round(this.body.x) : null, y: this.body ? Math.round(this.body.y) : null,
      // (where it is walking to on this map and the map it is off to, for looking into one that seems stuck)
      walkingTo: this.brain?.walkingTo || null, travellingTo: this.brain?.travellingTo || null,
    };
  }

  // ------------------------------------------------------------------ doing things
  say(text) {
    if (!this.ch || !text) return;
    this.ch.chat(text.slice(0, 70)); this.log(`said: ${text}`);
    this.faceFor(text);
    // (its own lines too, so a language model answering for it knows what it said)
    (this.heardLines ??= []).push({ name: this.name, text: text.slice(0, 70), at: Date.now() });
    if (this.heardLines.length > 20) this.heardLines.shift();
  }
  whisper(to, text) { if (this.ch && text) { this.ch.whisper(to, text.slice(0, 70)); this.log(`whispered to ${to}: ${text}`); } }
  /** A face, as a player hits one; not while it sits in a game room, a trade or a shop, as the game won't take one then. */
  emote(n) {
    if (this.table || this.trade?.room || this.brain?.shopOpen || this.brain?.pshopRoom) return;
    this.ch?.faceExpression(n); if (this.brain) this.brain.facedAt = Date.now();
  }
  /** A face with a line now and then, as players hit one after a "lol" or a ":(". */
  faceFor(text) {
    const n = /\b(lol|lmao|haha+|hehe|xd)\b|:D|\^\^/i.test(text) ? 2 : /:\(|\b(noo+|ugh)\b|T_T|;_;/i.test(text) ? 4 : 0;
    if (n && Math.random() < 0.3) setTimeout(() => { if (this.state === 'online') this.emote(n); }, 300 + Math.random() * 700);
  }

  /** Takes a portal by name (as Up in it does), once standing in it. */
  usePortal(p) {
    if (!this.ch || !p) return;
    this.body.flush();
    if (p.script && p.tm === 999999999) this.ch.scriptPortal(p.pn, this.body.pos);
    else if (p.tm === this.map.id) this.useInnerPortal(p.pn);
    else this.ch.enterPortal(p.pn);
  }

  /**
   * A portal into this same map (Up in it): the game moves you to the one it names (those watching see the jump) and
   * tells the server.
   */
  useInnerPortal(name) {
    const p = this.map?.portalByName(name), to = p && this.map.portalByName(p.tn);
    if (!p || !to || !this.ch) return;
    const from = this.body.pos;
    this.body.teleportTo(to);
    this.ch.innerPortal(p.pn, from, { x: to.x, y: to.y });
  }

  /** Changes channel (0-based) as the game does: the server hands over the new channel's address. True once there. */
  async changeChannel(index) {
    if (!this.ch || index === this.channel) return false;
    this.body.flush();
    const addr = await new Promise((res) => { this.pendingChannel = res; this.ch.changeChannel(index); setTimeout(() => res(null), 8000); });
    this.pendingChannel = null;
    if (!addr) { this.log('the channel change was refused', 'warn'); return false; }
    const old = this.ch; old.h = {}; old.close();
    try {
      this.changingChannel = true;
      const { ch, entered } = await enterChannel(addr.port, this.charId, this.handler);
      this.ch = ch;
      this.entered(entered);
      this.log(`changed to channel ${entered.channel + 1}`);
      return true;
    } catch (e) {
      this.ch = null;
      this.stop(`lost the connection changing channel: ${e.message}`);
      return false;
    } finally {
      this.changingChannel = false;
    }
  }
}

export { LoginError };
