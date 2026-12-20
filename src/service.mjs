/**
 * All the bots in one process: making them (a bot account on the server and a definition here), sending them in and
 * out, one scheduler that steps every bot in the game (quickly where a real player can see it, slowly where no one
 * can), orders from the page, and the daily life that logs bots in and out by themselves.
 */
import crypto from 'node:crypto';
import { threadId } from 'node:worker_threads';
import { Store } from './store.mjs';
import { serverApi } from './serverapi.mjs';
import { Bot } from './bot/bot.mjs';
import { makeName, nameAllowed, starterLook, makeSetup, jobFor, startJob, jobName, PERSONALITIES, isAmmo, weaponOf, ammoItems } from './bot/looks.mjs';
import { chooseJob, JOB_CLASSES } from './world/jobs.mjs';
import { brainOf as brainFor } from './bot/island.mjs';
import { stintFor, ROLES } from './bot/day.mjs';
import { getMap } from './world/maps.mjs';
import { troubleList, mergeTrouble } from './world/trouble.mjs';
import { Llm } from './llm.mjs';
import { nameIn, TALK_X, TALK_Y } from './bot/chat.mjs';
import { MarketBoard, parseAd, isFm } from './bot/market.mjs';
import { notePrice } from './world/prices.mjs';
import { RunBoard, an } from './bot/runs.mjs';
import { BossBoard } from './world/bosses.mjs';
import { SocialBoard } from './bot/social.mjs';

/** How often a bot steps (ms): where a real player is, as smoothly as a game's frames; elsewhere, slower. */
const WATCHED_MS = 30, ALONE_MS = 80;
const SERVICE_LOG = 500;

/** What the page may see of a bot's definition (no account details). */
export function publicDef(d) {
  return { name: d.name, gender: d.gender, cls: d.cls, job: d.job, level: d.level, personality: d.personality, role: d.role, startMap: d.startMap, town: d.town, channel: d.channel, helpWith: d.helpWith, starter: d.starter, wants: d.wantJob ? jobName(d.wantJob.branch) : null, look: d.setup?.face ? { face: d.setup.face, hair: d.setup.hair, skin: d.setup.skin } : null, equipped: d.setup?.equipped || [], manual: !!d.manual, made: !!d.charId };
}

export class BotService {
  /**
   * `opts.store`: where the definitions and settings are kept (data/bots.json by default; a thread's share of them,
   * kept by the main thread, in a thread: thread/worker.mjs). `opts.hub`: in a thread, the main thread, which answers
   * what is decided across all the threads (which bot a person's line is for, the bots in the other threads).
   */
  constructor(opts = {}) {
    this.store = opts.store || new Store();
    this.hub = opts.hub || null;
    this.bots = new Map();
    for (const def of this.store.bots) {
      // (bots have a starting map, not a home: one made with a home map started there)
      if (def.homeMap !== undefined) { def.startMap ??= def.homeMap; delete def.homeMap; }
      // (a merchant's old shopping list of goods to deal in: gone; bots buy what they need or want, see market.mjs)
      delete def.wants;
      this.bots.set(def.id, new Bot(def, this));
    }
    this.logs = [];
    this.listeners = new Set();
    this.timer = null;
    this.llm = new Llm(this);
    this.llm.apply();
    this.market = new MarketBoard(this);   // the Free Market's offers and wants
    this.runs = new RunBoard(this);        // party quests and boss hunts the bots get up
    this.bosses = new BossBoard();         // what the bots have seen of the field bosses
    this.social = new SocialBoard(this);   // bots chatting with each other, and teaming up to train or trade
    this.chatPicks = new Map();   // a line said in a map's chat -> the bot it is for (worked out once, for every bot that hears it)
    this.convos = new Map();      // a person's name (lowercase) -> { id: the bot they are talking with, until }
  }

  get settings() { return this.store.settings; }
  get secrets() { return this.store.secrets; }

  log(text, level = 'info') {
    const line = { t: Date.now(), level, text };
    this.logs.push(line);
    if (this.logs.length > SERVICE_LOG) this.logs.shift();
    console.log(`[${level}] ${text}`);
    this.emit('log', line);
  }
  emit(kind, data) { for (const fn of this.listeners) { try { fn(kind, data); } catch { /* a closed page */ } } }
  onBotLog(bot, line) { this.emit('botLog', { id: bot.id, ...line }); }
  onBotChange(bot) { this.changed ??= new Set(); this.changed.add(bot.id); }

  /** Whether a character (by id or name) is one of these bots (in a thread: or one of the other threads'). */
  isBot(charId) { for (const b of this.bots.values()) if (b.charId === charId) return true; return !!this.hub?.charIds.has(charId); }
  isBotName(name) { const n = String(name).toLowerCase(); for (const b of this.bots.values()) if (b.name.toLowerCase() === n) return true; return !!this.hub?.names.has(n); }
  online() { return [...this.bots.values()].filter((b) => b.state !== 'offline'); }
  /** How many bots are in the game, in every thread (against the settings' most). */
  onlineCount() { return this.hub ? Math.max(this.hub.online, this.online().length) : this.online().length; }

  /**
   * How many are on a map on a channel (0-based): the bots there, every thread's, and the people (not bots) the bots
   * there see; and the bots of this thread that went there in the last few seconds, which the count may not have yet.
   */
  crowdOn(map, ch) {
    let n;
    if (this.hub?.crowd) n = this.hub.crowd.get(`${map}:${ch}`) || 0;
    else {
      let bots = 0, people = 0;
      for (const b of this.bots.values()) {
        if (b.state !== 'online' || b.map?.id !== map || b.channel !== ch) continue;
        bots++;
        let p = 0; for (const o of b.others.values()) if (!o.bot) p++;
        people = Math.max(people, p);
      }
      n = bots + people;
    }
    const now = Date.now();
    for (const [k, list] of this.movedTo || []) {
      const fresh = list.filter((t) => now - t < 6000);
      if (fresh.length) this.movedTo.set(k, fresh); else this.movedTo.delete(k);
      if (k === `${map}:${ch}`) n += fresh.length;
    }
    return n;
  }
  /** A bot of this thread on its way to a map on a channel (counted there at once: see crowdOn). */
  movingTo(map, ch) { (this.movedTo ??= new Map()); const k = `${map}:${ch}`; this.movedTo.set(k, [...(this.movedTo.get(k) || []), Date.now()]); }
  /**
   * What a bot (by character, any thread's) still needs on a party quest's stage, { map, item, need, have }, or null:
   * for its party's other bots to bring it.
   */
  needOf(charId) {
    for (const b of this.bots.values()) {
      if (b.charId !== charId) continue;
      const n = b.brain?.partyNeed;
      return n && b.map ? { map: b.map.id, item: n.item, need: n.need, have: b.count(n.item) } : null;
    }
    return this.hub?.needs?.get(charId) || null;
  }
  /** The world's channels (0-based), as the login server listed them. */
  channels() { return Array.from({ length: Math.max(1, this.channelCount || 1) }, (_, i) => i); }

  // ---------------------------------------------------------------- for the page (thread/hub.mjs answers the same)
  need(id) { const b = this.bots.get(Number(id)); if (!b) throw new Error('no such bot'); return b; }
  hasBot(id) { return this.bots.has(Number(id)); }
  botName(id) { return this.bots.get(Number(id))?.name; }
  listBots() { return [...this.bots.values()].map((b) => ({ ...b.summary(), def: publicDef(b.def) })); }
  async botLog(id) { return this.need(id).logs; }
  async botMemory(id) { return this.need(id).memory.view(); }
  async botSummary(id) { return this.need(id).summary(); }
  /** In by hand (it stays until sent out). */
  async sendIn(id, opts = {}) { const b = this.need(id); b.def.manual = true; await this.login(b.id, opts); return b.summary(); }
  /** Out by hand (and not back by itself for half an hour). */
  async sendOut(id) { const b = this.need(id); b.def.manual = false; b.def.nextSession = Date.now() + 30 * 60000; this.logout(b.id); return b.summary(); }
  async order(id, o) { this.command(Number(id), o || {}); return this.need(id).summary(); }
  /** The page's changes to a bot: personality, role, who it helps, its channel. */
  async edit(id, b = {}) {
    const bot = this.need(id);
    for (const k of ['personality', 'role', 'helpWith', 'channel']) if (b[k] !== undefined) bot.def[k] = k === 'channel' ? Number(b[k]) : b[k];
    this.store.save();
    if (b.role && bot.state === 'online') this.command(bot.id, { role: b.role });
    return bot.summary();
  }
  async runsView() { return { ...this.runs.summary(), bosses: this.bosses.summary() }; }
  /** Places the bots could not get through (world/trouble.mjs), the latest first. */
  async troubleView() { return mergeTrouble([troubleList()]); }
  runChoices() { return this.runs.choices(); }
  /** The settings were changed on the page (the hub passes them on to its threads). */
  settingsChanged() {}

  // ---------------------------------------------------------------- who is being talked to
  /**
   * Which bot a line a person said in a map's chat is for; only that one answers. The bot it names; else the one they
   * have been talking with, while it is still close; else the bot standing nearest them within talking distance,
   * unless another person stands nearer who has been chatting too (then it is that person they are talking with).
   * null: none of them. Worked out once per line, as each bot on the map hears it.
   */
  listenerFor(heard, speakerId, speaker, text) {
    // (in a thread: the main thread decides, with every thread's bots in view, so only one of them answers)
    if (this.hub) return this.hub.listenerFor(heard, speakerId, speaker, text);
    const now = Date.now(), key = `${heard.channel}:${heard.map?.id}:${speakerId}:${text}`;
    const kept = this.chatPicks.get(key);
    if (kept && now - kept.at < 5000) return kept.id;
    for (const [k, v] of this.chatPicks) if (now - v.at > (v.ttl || 5000)) this.chatPicks.delete(k);
    const id = this.pickListener(heard, speakerId, speaker, text, now);
    this.chatPicks.set(key, { id, at: now });
    this.spoke(heard, speakerId, now);
    return id;
  }

  /** When each person last said something on a map (channel:map:id -> time), for telling two people chatting. */
  spoke(heard, id, now) {
    (this.saidAt ??= new Map()).set(`${heard.channel}:${heard.map?.id}:${id}`, now);
    if (this.saidAt.size > 2000) for (const [k, t] of this.saidAt) if (now - t > 60000) this.saidAt.delete(k);
  }
  chatting(heard, id, now) { return now - (this.saidAt?.get(`${heard.channel}:${heard.map?.id}:${id}`) || 0) < 30000; }

  pickListener(heard, speakerId, speaker, text, now) {
    const here = [...this.bots.values()].filter((b) => b.state === 'online' && b.body && b.map?.id === heard.map?.id && b.channel === heard.channel && b.charId !== speakerId);
    const named = here.find((b) => nameIn(text, b.name));
    if (named) return named.id;
    const who = heard.others.get(speakerId);
    if (!who) return null;
    const near = (x, y, r = 1) => Math.abs(x - who.x) <= TALK_X * r && Math.abs(y - who.y) <= TALK_Y * r;
    const dist = (x, y) => Math.hypot(x - who.x, (y - who.y) * 2);
    const talk = this.convos.get(speaker.toLowerCase());
    if (talk && talk.until > now) {
      const b = here.find((x) => x.id === talk.id);
      if (b && near(b.body.x, b.body.y, 2)) return b.id;
    }
    let best = null, bd = Infinity;
    for (const b of here) if (near(b.body.x, b.body.y)) { const d = dist(b.body.x, b.body.y); if (d < bd) { bd = d; best = b; } }
    if (!best) return null;
    for (const o of heard.others.values()) if (!o.bot && o.id !== speakerId && near(o.x, o.y) && dist(o.x, o.y) < bd && this.chatting(heard, o.id, now)) return null;
    return best.id;
  }

  /**
   * A bot taking up another role, for a stint of `minutes` (0: the role's usual, day.mjs) after which it moves on to
   * another; `baseRole` is the one it was made with (or given on the page), a little ahead when it picks. Its brain
   * changes at once, and what it was doing is left behind.
   */
  switchRole(bot, role, minutes, why) {
    const d = bot.def;
    d.baseRole ??= d.role;
    if (d.role === role) return;
    if (d.role === 'merchant') d.leftMarket = Date.now();
    // (one that was looking for a party quest's party and takes up something else is no longer looking: else it counts
    // as one waiting at the NPC, and nobody else is sent there)
    if (role !== 'helper' && d.lookingFor) { delete d.lookingFor; d.lastLook = Date.now(); }
    d.role = role;
    d.roleSince = Date.now();
    d.roleUntil = Date.now() + (minutes > 0 ? minutes : stintFor(role)) * 60000;
    d.doing = null;
    bot.log(role === d.baseRole ? `back to being a ${role}: ${why}` : `now a ${role}: ${why}`);
    this.store.save();
    if (bot.state === 'online') { bot.walker?.stop(); bot.brain = brainFor(bot); }
    this.onBotChange(bot);
  }

  /** An ad heard in the Free Market (anyone's: "S>Elixirs 2k ea"): its price noted for the market's memory, once a line. */
  heardAd(heard, speakerId, text) {
    // (a bot's own ad says what it hopes for, from prices it learned: taken as the market's word, prices ran away)
    if (!isFm(heard.map?.id ?? 0) || this.isBot(speakerId)) return;
    const key = `ad:${heard.channel}:${speakerId}:${text}`;
    if (this.chatPicks.has(key)) return;
    this.chatPicks.set(key, { id: null, at: Date.now() });
    const ad = parseAd(text);
    if (ad?.price) notePrice(ad.id, ad.price, 'ad');
  }

  /** The first bot to claim a line (by key) answers it; the others hearing it get false. */
  claimLine(key, botId, ttl = 5000) {
    if (this.hub) return this.hub.claimLine(key, botId, ttl);
    const now = Date.now(), kept = this.chatPicks.get(key);
    if (kept && now - kept.at < (kept.ttl || 5000)) return kept.id === botId;
    this.chatPicks.set(key, { id: botId, at: now, ttl });
    return true;
  }

  /** A person and a bot talking: their next lines go to it while it stays close (for half a minute after each). */
  talkingWith(name, botId) {
    if (this.hub) { this.hub.talkingWith(name, botId); return; }
    const now = Date.now();
    this.convos.set(String(name).toLowerCase(), { id: botId, until: now + 30000 });
    if (this.convos.size > 500) for (const [k, v] of this.convos) if (v.until < now) this.convos.delete(k);
  }

  // ---------------------------------------------------------------- the beat
  start() {
    let last = 0;
    this.timer = setInterval(() => {
      const now = performance.now();
      // (a beat that came late: the thread was held up - said, a few seconds apart at most, to find what holds it)
      const gap = now - (this.beatAt || now);
      this.beatAt = now;
      if (gap > 150 && now - (this.stallSaid || 0) > 5000) { this.stallSaid = now; console.warn(`[beat] thread ${threadId}: ${Math.round(gap)} ms between beats`); }
      for (const b of this.bots.values()) {
        if (b.state !== 'online') continue;
        const every = b.watched ? WATCHED_MS : ALONE_MS;
        if (now - b.lastTick >= every) {
          const t0 = performance.now();
          try { b.tick(now); } catch (e) { b.log(`step failed: ${e.stack || e.message}`, 'error'); b.lastTick = now; }
          const took = performance.now() - t0;
          if (took > 60) console.warn(`[slow] thread ${threadId}: ${b.name}'s step took ${Math.round(took)} ms (${b.activity || '?'}, ${b.map?.name || '?'})`);
        }
      }
      // (every five minutes, how many monsters this thread's bots stopped taking as theirs when the server never
      // answered their paths: the server had another controller for them)
      if (now - (this.lostAt || (this.lostAt = now)) > 300000) {
        this.lostAt = now;
        let lost = 0;
        for (const b of this.bots.values()) if (b.mobs?.lost) { lost += b.mobs.lost; b.mobs.lost = 0; }
        if (lost) console.log(`[mobs] thread ${threadId}: ${lost} monsters' control given up unanswered in 5 min`);
      }
      // what changed goes to the page twice a second
      if (now - last > 500) {
        last = now;
        if (this.changed?.size) { const ids = [...this.changed]; this.changed.clear(); this.emit('bots', ids.map((id) => this.bots.get(id)?.summary()).filter(Boolean)); }
      }
    }, 10);
    // (daily life, and a party quest short of people looking for a party sent one more: runs.mjs, draft)
    this.lifeTimer = setInterval(() => { this.dailyLife(); try { this.runs?.draft?.(); } catch (e) { console.warn(`[draft] ${e.message}`); } }, 30000);
  }
  /**
   * Logs everyone out, a moment apart as people leave (the server copes badly with many on one map leaving in the
   * same instant). Returns how long that takes (ms). `comeBack`: the ones in the game log back in when the service
   * next starts (a restart of the service itself, not their leaving), each on the map it was on, at what it was doing.
   */
  stop({ comeBack = false } = {}) {
    clearInterval(this.lifeTimer);
    const online = this.online();
    if (comeBack) for (const b of online) b.def.backAfterRestart = true;
    online.forEach((b, i) => setTimeout(() => b.stop('the service stopped'), i * 150));
    setTimeout(() => { clearInterval(this.timer); this.store.saveNow(); }, online.length * 150 + 200);
    this.store.saveNow();
    return online.length * 150 + 400;
  }

  /**
   * After a restart: the bots that were in the game when the service stopped back in, and the ones still waiting to go
   * in when it stopped (queueLogin), through the same line.
   */
  comeBack() {
    const back = [...this.bots.values()].filter((b) => b.def.backAfterRestart);
    for (const b of back) { delete b.def.backAfterRestart; b.def.wantIn ??= {}; }
    const waiting = [...this.bots.values()].filter((b) => b.def.wantIn && b.state === 'offline').length;
    if (back.length) this.log(`${back.length} bot${back.length === 1 ? '' : 's'} coming back in after the restart`);
    if (waiting > back.length) this.log(`${waiting - back.length} more still on their way in`);
    this.store.save();
    setTimeout(() => this.pumpLogins(), 3000);
  }

  /**
   * Bots to send in (`opts`: channel, 1-based; map to start on), through a line: a few logging in at once, a moment
   * apart, as the game's login server takes them in turn. The line is kept with each bot (`def.wantIn`), so a restart of
   * the service carries on with it; answers at once with how many joined it. Each bot's log says how its login went.
   */
  queueLogin(ids, opts = {}) {
    let n = 0;
    for (const id of ids) {
      const bot = this.bots.get(Number(id));
      if (!bot || bot.state !== 'offline') continue;
      bot.def.manual = true;
      bot.def.wantIn = { ...(opts.channel ? { channel: opts.channel } : {}), ...(opts.map ? { map: opts.map } : {}) };
      n++;
    }
    this.store.save();
    this.pumpLogins();
    return n;
  }
  /**
   * The line in: the next one waiting sent in while fewer than three are logging in (and the settings' most allows),
   * one each second or two. A login that fails is tried again later, three times in all.
   */
  pumpLogins() {
    if (this.pumping) return;
    this.pumping = true;
    const next = () => {
      const now = Date.now(), all = [...this.bots.values()];
      const waiting = all.filter((b) => b.def.wantIn && b.state === 'offline');
      if (!waiting.length) { this.pumping = false; return; }
      const ready = waiting.filter((b) => !(b.def.wantIn.after > now));
      const busy = all.filter((b) => b.state === 'connecting').length;
      if (ready.length && busy < (this.loginSlots ?? 3) && this.onlineCount() < this.settings.maxOnline) {
        const b = ready[0], want = b.def.wantIn;
        want.after = now + 60000;   // (not picked again while this login is under way)
        this.login(b.id, want).then(() => { delete b.def.wantIn; this.store.save(); }, (e) => {
          want.tries = (want.tries || 0) + 1;
          want.after = Date.now() + 20000 * want.tries;
          b.log(`could not go in: ${e.message}`, 'warn');
          if (want.tries >= 3 || e.code === 'name' || /settings allow|kept out|no such/.test(e.message)) delete b.def.wantIn;
          this.store.save();
        });
      }
      setTimeout(next, 1200 + Math.random() * 1300);
    };
    next();
  }
  /** How many are waiting in the line to go in. */
  loginsWaiting() { return [...this.bots.values()].filter((b) => b.def.wantIn && b.state === 'offline').length; }

  // ---------------------------------------------------------------- making and removing
  /**
   * Makes a bot: spec { name?, gender (0, 1, or 'random'), cls, level, job?, look (creation choices), personality, role,
   * startMap (where it first comes into the game; after that it goes where it likes), channel }. The account is made
   * on the server at once; the character the first time it logs in.
   */
  async create(spec, id = undefined) {
    const gender = spec.gender === 'random' || spec.gender === undefined ? Math.round(Math.random()) : Number(spec.gender);
    // (a name no bot and no character on the server's bot accounts has; one made up here, or by the main thread for
    // it, is made up again until it is free)
    const madeUp = !String(spec.name || '').trim() || !!spec.madeUpName;
    let name = (spec.name || '').trim() || makeName();
    for (let i = 0; madeUp && i < 30 && (this.isBotName(name) || await this.nameOnServer(name)); i++) name = makeName();
    if (!nameAllowed(name)) throw new Error(`"${name}" can't be a character name: 4-12 letters and digits, and none of the words the server blocks`);
    if (this.isBotName(name)) throw new Error(`there is already a bot called ${name}`);
    if (await this.nameOnServer(name)) throw new Error(`there is already a character called ${name}`);
    this.serverNames?.names.add(name.toLowerCase());
    const cls = spec.cls || 'beginner', level = Math.max(1, Math.min(200, Number(spec.level) || 1));
    // (the job it works toward: the one picked on the page, or a branch of its class for its level; it starts at its
    // first job whatever its level, and takes the others by the job quests, as a player does)
    const aim = spec.job !== undefined && spec.job !== '' && spec.job !== null ? Number(spec.job) : jobFor(cls, level);
    const job = startJob(cls, level);
    const startMap = Number(spec.startMap ?? spec.homeMap) || 100000000;
    if (!getMap(startMap)) throw new Error(`there is no map ${startMap}`);
    const accountName = 'vb' + crypto.randomBytes(5).toString('hex');
    const acc = await serverApi.newAccount(accountName, gender);
    const def = {
      name, gender, cls, level, job, accountName, accountId: acc.id,
      starter: starterLook(gender, spec.look || {}),
      personality: PERSONALITIES[spec.personality] ? spec.personality : 'friendly',
      role: ROLES.includes(spec.role) ? spec.role : 'townsperson',
      startMap, channel: Math.max(0, Number(spec.channel) || 0),
      helpWith: spec.helpWith || 'anyone',
    };
    // the job it wants: its own class's (a branch of it), or for a beginner the one asked for, one of its own choosing
    // (the default), or none (it stays a beginner)
    const w = spec.wantJob;
    if (cls !== 'beginner') def.wantJob = aim % 100 ? { cls, branch: aim - (aim % 10) } : chooseJob(cls);
    else if (w === 'none') def.wantJob = null;
    else def.wantJob = chooseJob(JOB_CLASSES.includes(w) ? w : undefined);
    // (helpers, and some of the others, wear the pieces that give jump: a party quest's climbs ask for it)
    def.setup = makeSetup({ cls, level, job, aim, map: startMap, potions: def.role === 'helper' || def.role === 'leader' ? 150 : 0, mobility: def.role === 'helper' || def.role === 'leader' || Math.random() < 0.3, gender, starter: def.starter });
    // (a merchant starts like anyone of its level: what it sells it gets by playing and trading, what it buys is what
    // it needs or wants, as for anyone)
    // (its face, hair, skin and clothes are the ones character creation offers, as a new player's: nothing beyond them)
    const added = this.store.add(def, id);
    const bot = new Bot(added, this);
    this.bots.set(added.id, bot);
    this.log(`made the bot ${name} (${cls}, level ${level}, ${def.role}${def.wantJob && aim % 100 ? `, on its way to ${jobName(aim)}` : ''})`);
    this.onBotChange(bot);
    return bot;
  }

  /** Several like this one, each with its own name, look and a level near it. */
  /** Whether a character on the server's bot accounts (the bots', and test characters') has this name already. */
  async nameOnServer(name) {
    const now = Date.now();
    if (!this.serverNames || now - this.serverNames.at > 10000) {
      const list = await serverApi.list();
      this.serverNames = { at: now, names: new Set((list.accounts || []).flatMap((a) => (a.characters || []).map((c) => String(c.name).toLowerCase()))) };
    }
    return this.serverNames.names.has(String(name).toLowerCase());
  }
  async createMany(spec, n) {
    const out = [], errors = [];
    for (let i = 0; i < Math.min(50, n); i++) {
      const s = { ...spec, name: '', look: {}, level: Math.max(1, Math.round((Number(spec.level) || 1) + (Math.random() * 6 - 3))) };
      if (spec.gender === 'random' || spec.gender === undefined) s.gender = 'random';
      try { out.push(await this.create(s)); } catch (e) { errors.push(e.message); }
    }
    return { made: out, errors };
  }

  async remove(id) {
    const bot = this.bots.get(id);
    if (!bot) throw new Error('no such bot');
    bot.stop('removed');
    bot.memory.forget();
    for (let i = 0; i < 10; i++) {
      try { await serverApi.deleteAccount(bot.def.accountId); break; } catch (e) {
        if (/no bot account/.test(e.message)) break;
        if (!/logged in|in the game/.test(e.message) || i === 9) throw e;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    this.bots.delete(id);
    this.store.remove(id);
    this.log(`removed the bot ${bot.name}`);
    this.emit('removed', { id });
  }

  // ---------------------------------------------------------------- in and out
  /** Sends a bot in: { channel (1-based), map (to start on, set while it is logged out) }. */
  async login(id, opts = {}) {
    const bot = this.bots.get(id);
    if (!bot) throw new Error('no such bot');
    if (bot.state !== 'offline') return bot;
    if (this.onlineCount() >= this.settings.maxOnline) throw new Error(`already ${this.settings.maxOnline} bots in the game (the most the settings allow)`);
    const channel = opts.channel ? Number(opts.channel) - 1 : bot.def.channel ?? 0;
    // a start map for a bot that already exists: set while it is logged out, as an admin would
    if (opts.map && bot.def.charId) {
      if ((this.settings.keepOut || []).includes(Number(opts.map))) throw new Error(`bots are kept out of ${getMap(Number(opts.map))?.name || opts.map} (the settings' list)`);
      // (sent somewhere else to start: what it was doing before is left behind)
      bot.def.doing = null;
      try { await serverApi.setup(bot.def.charId, { map: Number(opts.map) }); bot.def.map = Number(opts.map); } catch (e) { bot.log(`could not set the start map: ${e.message}`, 'warn'); }
    } else if (opts.map && !bot.def.charId) bot.def.setup.map = Number(opts.map);
    // (nothing is topped up for free: a bot buys its potions and ammunition with mesos it earned)
    bot.brain = brainFor(bot);
    await bot.start(channel);
    this.store.save();
    return bot;
  }
  logout(id) { const bot = this.bots.get(id); if (bot) delete bot.def.wantIn; bot?.stop('logged out'); this.store.save(); }
  /** A new brain for it as things stand (Maple Island, a job due, its role), its plan in hand dropped. */
  rebrain(bot) { if (bot.state === 'online') { bot.walker?.stop(); bot.brain = brainFor(bot); } }
  /** Out and back in after a person's pause (a bot the server left stuck). */
  relog(id) {
    const bot = this.bots.get(id);
    if (!bot) return;
    bot.stop('logging out and back in');
    setTimeout(() => { if (bot.state === 'offline') this.login(id).catch((e) => bot.log(`could not log back in: ${e.message}`, 'warn')); }, 8000 + Math.random() * 7000);
  }

  /**
   * Orders from the page: go (to a map), follow (a player), party (join a player's: ask them for an invite), lead (get
   * a party quest or boss hunt up: `what` "pq:kpq", "boss:mano"), role, stop.
   */
  command(id, order) {
    const bot = this.bots.get(id);
    if (!bot) throw new Error('no such bot');
    if (order.role) { bot.def.role = order.role; bot.def.baseRole = order.role; bot.def.roleUntil = 0; this.store.save(); if (bot.state === 'online') bot.brain = brainFor(bot); }
    if (bot.state !== 'online') { if (!order.role) throw new Error(`${bot.name} is not in the game`); return; }
    const brain = bot.brain;
    switch (order.do) {
      case 'go': brain.orderGo?.(Number(order.map)); break;
      case 'follow': brain.orderFollow?.(String(order.player)); break;
      case 'party': brain.orderParty?.(String(order.player)); break;
      case 'say': bot.say(String(order.text || '')); break;
      case 'stop': bot.def.doing = null; this.store.save(); bot.brain = brainFor(bot); break;
      case 'channel': bot.changeChannel(Number(order.channel) - 1); break;
      case 'lead': {
        const [kind, key] = String(order.what || '').split(':');
        const spec = this.runs.spec(kind, key);
        if (!spec) throw new Error('lead what?');
        const lv = bot.stats.level || bot.def.level || 1;
        if (lv < spec.levels[0] || lv > spec.levels[1]) throw new Error(`${spec.name} is for levels ${spec.levels[0]}-${spec.levels[1]}; ${bot.name} is ${lv}`);
        if (this.runs.runOf(bot)) throw new Error(`${bot.name} is already on a run`);
        if (bot.party) bot.ch?.partyLeave();
        if (this.runs.active(kind, key, bot.channel, bot)) throw new Error(`another party is already after the ${spec.name} on this channel`);
        bot.def.lead = { kind, key };
        this.runs.claim(bot, kind, key);
        if (bot.def.role === 'leader') bot.brain = brainFor(bot);
        else this.switchRole(bot, 'leader', 90, `told to get ${an(spec.name)} up`);
        break;
      }
      default: if (!order.role) throw new Error('what should it do?');
    }
  }

  // ---------------------------------------------------------------- daily life
  /**
   * With daily life on, bots come and go by themselves: each has play sessions of 20-120 minutes with breaks between,
   * never more than the settings allow at once, and everyone leaves in the quiet hours.
   */
  dailyLife() {
    const s = this.settings;
    if (!s.dailyLife) return;
    const hour = new Date().getHours(), q = s.quietHours;
    const quiet = q.on && (q.from <= q.to ? hour >= q.from && hour < q.to : hour >= q.from || hour < q.to);
    const now = Date.now();
    for (const bot of this.bots.values()) {
      const d = bot.def;
      if (d.manual) continue;   // sent in by hand: stays until sent out
      if (bot.state === 'online') {
        if (quiet || now > (d.sessionEnd || 0)) {
          setTimeout(() => bot.stop('logged off for now'), 2000 + Math.random() * 4000);
          d.nextSession = now + (20 + Math.random() * 160) * 60000;
        }
      } else if (bot.state === 'offline' && !quiet && now > (d.nextSession || 0) && this.onlineCount() < s.maxOnline) {
        // at most two trying at once: the login server and the game server's connection pool take them in turn
        const busy = [...this.bots.values()].filter((b) => b.state === 'connecting').length;
        if (Math.random() < 0.15 && busy < 2) {
          d.sessionEnd = now + (20 + Math.random() * 100) * 60000;
          this.login(d.id).then(() => { d.loginFails = 0; }, (e) => {
            // back off after a failure: without one, a failed bot stayed eligible every 30 s, and a whole fleet
            // of them kept the game server's connection pool starved while it was already struggling
            d.loginFails = (d.loginFails || 0) + 1;
            const wait = Math.min(30 * 60000, 2 * 60000 * 2 ** Math.min(4, d.loginFails - 1));
            d.nextSession = Date.now() + wait * (0.6 + Math.random() * 0.8);
            this.log(`${bot.name} could not log in (try ${d.loginFails}, next in ${Math.round(wait / 60000)} min): ${e.message}`, 'warn');
          });
        }
      }
    }
  }
}
