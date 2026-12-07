/**
 * The bots over several threads (settings.threads): the main thread keeps every bot's definition and the settings
 * (data/bots.json, written here only), serves the page (as the one-thread service does, web/server.mjs), and starts a
 * thread of bots for each share (thread/worker.mjs: a bot belongs to the thread its id falls to). Bots team up with
 * the bots of their own thread; what has to be decided with every bot in view is decided here: which bot a person's
 * line in a map's chat is for (only that one answers), which bot answers a line said in a party, whether someone is a
 * bot, and how many are in the game against the settings' most.
 */
import { Worker } from 'node:worker_threads';
import { Store } from '../store.mjs';
import { Llm } from '../llm.mjs';
import { publicDef } from '../service.mjs';
import { mapName } from '../world/maps.mjs';
import { mergeTrouble } from '../world/trouble.mjs';
import { listenerOf } from '../bot/chat.mjs';

const CHAT_X = 400, CHAT_Y = 120;   // close enough for two bots to strike up a chat (as social.mjs has it)
const FRIEND_X = 2500;              // how far across a map one walks over to a friend it sees there
import { makeName } from '../bot/looks.mjs';

const SERVICE_LOG = 500;
/** What the page shows of a bot not heard of from its thread yet. */
const idle = (d) => ({ id: d.id, name: d.name, state: 'offline', activity: 'offline', role: d.role, level: d.level ?? 1, job: d.job ?? 0, hp: 0, maxHp: 0, mp: 0, maxMp: 0, map: d.map ?? 0, mapName: d.map ? mapName(d.map) : '', channel: 0, party: null, x: null, y: null });

export class Hub {
  constructor(threads) {
    this.n = threads;
    this.store = new Store();
    this.logs = [];
    this.listeners = new Set();
    this.llm = new Llm(this);
    this.llm.apply();
    this.bots = new Map();   // id -> { def, sum }: its definition (as its thread last sent it), what the page shows
    for (const def of this.store.bots) this.bots.set(def.id, { def, sum: idle(def) });
    this.where = new Map();  // id -> { map, ch, x, y, charId, people, at }: where each bot in the game stands
    this.chatPicks = new Map(); this.convos = new Map(); this.saidAt = new Map();
    this.runClaims = new Map();  // "kind:key:channel" -> { botId, at }: whose run has a party quest's lobby or a boss
    this.workers = []; this.calls = new Map(); this.seq = 0; this.choices = []; this.stopped = 0;
  }

  get settings() { return this.store.settings; }
  get secrets() { return this.store.secrets; }
  /** The thread a bot belongs to. */
  owner(id) { return this.workers[Number(id) % this.n]; }

  start() {
    for (let i = 0; i < this.n; i++) {
      const defs = this.store.bots.filter((d) => d.id % this.n === i);
      const w = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { index: i, threads: this.n, defs, settings: this.settings, secrets: this.secrets } });
      w.on('message', (m) => this.heard(w, i, m));
      w.on('error', (e) => this.log(`thread ${i + 1} failed: ${e.stack || e.message}`, 'error'));
      w.on('exit', (code) => { if (code) this.log(`thread ${i + 1} ended (${code})`, 'warn'); });
      this.workers.push(w);
    }
    this.rosterTimer = setInterval(() => this.roster(), 2000);
    this.log(`the bots run in ${this.n} threads`);
  }

  /** Every thread told every bot's name and character, and how many are in the game in all. */
  roster() {
    const names = [], charIds = [];
    for (const { def } of this.bots.values()) { names.push(String(def.name).toLowerCase()); if (def.charId) charIds.push(def.charId); }
    // (a claim whose bot is out of the game, or hours old, is let go)
    const now = Date.now();
    for (const [k, c] of this.runClaims) if (now - c.at > 2 * 3600000 || this.bots.get(c.botId)?.sum.state === 'offline') this.runClaims.delete(k);
    // (what each bot still needs on a party quest's stage: [charId, map, item, need, have])
    const needs = [...this.where.values()].filter((w) => w.need && now - w.at < 5000).map((w) => [w.charId, w.map, ...w.need]);
    const pq = new Map();
    for (const counts of this.pqBy || []) for (const [k, [s, e]] of Object.entries(counts || {})) { const t = pq.get(k) || [0, 0]; pq.set(k, [t[0] + s, t[1] + e]); }
    const m = { t: 'roster', names, charIds, online: this.onlineCount(), runs: [...this.runClaims].map(([k, c]) => [k, c.botId]), crowd: this.crowd(now), needs, pq: [...pq].map(([k, [s, e]]) => [k, s, e]) };
    for (const w of this.workers) w.postMessage(m);
  }

  /**
   * How many are on each map on each channel: the bots there (every thread's), and the people (not bots) the bots
   * there see. [["map:channel", n]]
   */
  crowd(now) {
    const at = new Map();
    for (const [id, w] of this.where) {
      if (now - w.at > 5000 || this.bots.get(id)?.sum.state !== 'online') continue;
      const k = `${w.map}:${w.ch}`, c = at.get(k) || { bots: 0, people: 0 };
      c.bots++; c.people = Math.max(c.people, w.people || 0);
      at.set(k, c);
    }
    return [...at].map(([k, c]) => [k, c.bots + c.people]);
  }

  /** A message from a thread. */
  heard(w, i, m) {
    switch (m.t) {
      case 'ready': this.choices = m.choices || this.choices; this.roster(); break;
      case 'emit':
        if (m.kind === 'bots') for (const s of m.data) { const e = this.bots.get(s.id); if (e) e.sum = s; }
        // (the thread has printed it already: kept here for the page only)
        if (m.kind === 'log') { this.logs.push(m.data); if (this.logs.length > SERVICE_LOG) this.logs.shift(); }
        this.emit(m.kind, m.data);
        break;
      case 'defs': for (const d of m.defs) this.keep(d); this.store.save(); break;
      case 'forget': this.drop(m.id); break;
      case 'where': {
        const now = Date.now();
        for (const [id, map, ch, x, y, charId, people, need, free] of m.bots) this.where.set(id, { map, ch, x, y, charId, people: people || 0, need: need || null, free: !!free, at: now });
        // (each thread's count of those looking for a party for each party quest, and of the bots of its levels)
        (this.pqBy ??= [])[i] = m.pq || {};
        break;
      }
      case 'ask':
        // (a call passed on to another thread's bot answers when that thread has)
        if (m.q === 'remote') { this.remote(m.data).catch(() => null).then((value) => w.postMessage({ t: 'answer', id: m.id, value: value ?? null })); break; }
        w.postMessage({ t: 'answer', id: m.id, value: m.q === 'listener' ? this.listenerFor(m.data) : m.q === 'claim' ? this.claimLine(m.data.key, m.data.botId, m.data.ttl) : m.q === 'runClaim' ? this.claimRun(m.data) : m.q === 'chatPartners' ? this.chatPartners(m.data) : null });
        break;
      case 'runRelease': { const k = `${m.kind}:${m.key}:${m.channel}`; if (this.runClaims.get(k)?.botId === m.botId) this.runClaims.delete(k); break; }
      case 'talking': this.talkingWith(m.name, m.botId); break;
      case 'reply': { const c = this.calls.get(m.id); if (c) { this.calls.delete(m.id); if (m.ok) c.resolve(m.value); else c.reject(new Error(m.error)); } break; }
      case 'stopped': this.stopped++; break;
      default: break;
    }
  }

  /** A bot's definition as its thread sent it: kept (in the store's list, which is what is written). */
  keep(d) {
    const at = this.store.bots.findIndex((x) => x.id === d.id);
    if (at >= 0) this.store.bots[at] = d; else this.store.bots.push(d);
    const e = this.bots.get(d.id);
    if (e) e.def = d; else this.bots.set(d.id, { def: d, sum: idle(d) });
  }
  drop(id) { this.store.remove(id); this.bots.delete(id); this.where.delete(id); }

  /** A call to a bot's thread (a page method of its service there): its answer. */
  call(id, fn, ...args) { return this.callThread(this.owner(id), fn, ...args); }
  callThread(w, fn, ...args) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (this.calls.delete(id)) reject(new Error('its thread did not answer')); }, 120000);
      this.calls.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      w.postMessage({ t: 'call', id, fn, args });
    });
  }

  emit(kind, data) { for (const fn of this.listeners) { try { fn(kind, data); } catch { /* a closed page */ } } }
  log(text, level = 'info') {
    const line = { t: Date.now(), level, text };
    this.logs.push(line);
    if (this.logs.length > SERVICE_LOG) this.logs.shift();
    console.log(`[${level}] ${text}`);
    this.emit('log', line);
  }

  // ---------------------------------------------------------------- the page (as BotService's page methods)
  hasBot(id) { return this.bots.has(Number(id)); }
  botName(id) { return this.bots.get(Number(id))?.def.name; }
  listBots() { return [...this.bots.values()].map((e) => ({ ...e.sum, def: publicDef(e.def) })); }
  online() { return [...this.bots.values()].filter((e) => e.sum.state !== 'offline').map((e) => e.sum); }
  onlineCount() { return this.online().length; }
  botLog(id) { return this.call(id, 'botLog', Number(id)); }
  botMemory(id) { return this.call(id, 'botMemory', Number(id)); }
  botSummary(id) { return this.call(id, 'botSummary', Number(id)); }
  sendIn(id, opts) { return this.call(id, 'sendIn', Number(id), opts || {}); }
  sendOut(id) { return this.call(id, 'sendOut', Number(id)); }
  order(id, o) { return this.call(id, 'order', Number(id), o || {}); }
  edit(id, b) { return this.call(id, 'edit', Number(id), b || {}); }
  async remove(id) { await this.call(id, 'remove', Number(id)); this.drop(Number(id)); this.store.save(); this.emit('removed', { id: Number(id) }); }
  async create(spec) {
    // (the name settled here, where every thread's bots are known, and held while the bot is made: two threads making
    // bots at once can't both take one)
    this.naming ??= new Set();
    const taken = (n) => this.naming.has(n.toLowerCase()) || [...this.bots.values()].some((e) => String(e.def.name).toLowerCase() === n.toLowerCase());
    let name = String(spec.name || '').trim();
    const madeUp = !name;
    if (!madeUp && taken(name)) throw new Error(`there is already a bot called ${name}`);
    for (let i = 0; i < 50 && (!name || taken(name)); i++) name = makeName();
    this.naming.add(name.toLowerCase());
    const id = this.store.nextId++;
    this.store.save();
    let out;
    try { out = await this.call(id, 'createAs', { ...spec, name, madeUpName: madeUp }, id); } finally { this.naming.delete(name.toLowerCase()); }
    this.keep(out.def);
    const e = this.bots.get(id);
    e.sum = out.summary;
    this.store.save();
    return { summary: () => e.sum };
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
  /** Into the line to go in (each thread's line takes its own); how many joined it. */
  queueLogin(ids, opts = {}) {
    const by = new Map();
    let n = 0;
    for (const id of ids.map(Number)) {
      const e = this.bots.get(id);
      if (!e || e.sum.state !== 'offline') continue;
      const w = this.owner(id);
      if (!by.has(w)) by.set(w, []);
      by.get(w).push(id);
      e.def.wantIn = {};
      n++;
    }
    for (const [w, list] of by) this.callThread(w, 'queueLogin', list, opts).catch((e) => this.log(`a thread could not take its bots in: ${e.message}`, 'warn'));
    return n;
  }
  loginsWaiting() { return [...this.bots.values()].filter((e) => e.def.wantIn && e.sum.state === 'offline').length; }
  /** Party quests and boss hunts, every thread's. */
  async runsView() {
    const all = await Promise.all(this.workers.map((w) => this.callThread(w, 'runsView').catch(() => null)));
    const out = { on: false, running: [], history: [], bosses: null };
    for (const v of all.filter(Boolean)) {
      out.on ||= v.on;
      out.running.push(...(v.running || []));
      out.history.push(...(v.history || []));
      out.bosses ??= v.bosses;
    }
    return out;
  }
  /** Places the bots could not get through, every thread's as one list. */
  async troubleView() {
    const all = await Promise.all(this.workers.map((w) => this.callThread(w, 'troubleView').catch(() => [])));
    return mergeTrouble(all);
  }
  runChoices() { return this.choices; }
  /** The page changed the settings: every thread takes them over. */
  settingsChanged() { for (const w of this.workers) w.postMessage({ t: 'settings', settings: this.settings, secrets: this.secrets }); }

  // ---------------------------------------------------------------- across the threads
  /** As BotService.listenerFor, with every thread's bots in view (q: what the thread that heard the line knows of it). */
  listenerFor(q) {
    const now = Date.now(), key = `${q.channel}:${q.map}:${q.speakerId}:${q.text}`;
    const kept = this.chatPicks.get(key);
    if (kept && now - kept.at < 5000) return kept.id;
    for (const [k, v] of this.chatPicks) if (now - v.at > (v.ttl || 5000)) this.chatPicks.delete(k);
    const id = this.pickListener(q, now);
    this.chatPicks.set(key, { id, at: now });
    this.saidAt.set(`${q.channel}:${q.map}:${q.speakerId}`, now);
    if (this.saidAt.size > 2000) for (const [k, t] of this.saidAt) if (now - t > 60000) this.saidAt.delete(k);
    return id;
  }
  pickListener(q, now) {
    const here = [];
    for (const [id, w] of this.where) {
      const e = this.bots.get(id);
      if (e && e.sum.state === 'online' && w.map === q.map && w.ch === q.channel && w.charId !== q.speakerId && now - w.at < 3000) here.push({ id, name: e.def.name, x: w.x, y: w.y });
    }
    // (the other people on the map: whether each spoke there in the last while, or is talking with a bot of their own)
    const withBot = (name) => { const c = name && this.convos.get(String(name).toLowerCase()); return !!c && c.until > now; };
    const people = (q.people || []).map((o) => ({ ...o, chatting: now - (this.saidAt.get(`${q.channel}:${q.map}:${o.id}`) || 0) < 45000, withBot: withBot(o.name) }));
    const talk = this.convos.get(String(q.speaker).toLowerCase());
    return listenerOf({ text: q.text, at: q.at, bots: here, people, talking: talk && talk.until > now ? talk.id : null })?.id ?? null;
  }
  /**
   * Bots of other threads free for a chat and standing near one (bots of one thread find each other themselves):
   * [{ id, name, charId, level, job, role }], nearest first.
   */
  chatPartners({ botId, map, ch, x, y, friends = [] }) {
    const now = Date.now(), mine = this.owner(botId), out = [], pals = new Set(friends.map((n) => String(n).toLowerCase()));
    for (const [id, w] of this.where) {
      if (id === botId || !w.free || w.map !== map || w.ch !== ch || now - w.at > 3000 || this.owner(id) === mine) continue;
      const e = this.bots.get(id);
      if (!e || e.sum.state !== 'online') continue;
      // (those standing near; and a friend anywhere across the map, `far`)
      const friend = pals.has(String(e.def.name).toLowerCase()), far = Math.abs(w.x - x) > CHAT_X || Math.abs(w.y - y) > CHAT_Y;
      if (far && !(friend && Math.abs(w.x - x) < FRIEND_X)) continue;
      out.push({ id, name: e.def.name, charId: w.charId, level: e.sum.level || e.def.level || 1, job: e.sum.job ?? e.def.job ?? 0, role: e.def.role, d: Math.abs(w.x - x), friend, far });
    }
    return out.sort((a, b) => a.d - b.d).slice(0, 10);
  }
  /** A thread's call to a bot of another thread (its side of a chat between the two: SocialBoard.remoteCall there). */
  remote({ botId, fn, args }) {
    const e = this.bots.get(botId);
    if (!e || e.sum.state !== 'online') return Promise.resolve(null);
    return this.callThread(this.owner(botId), 'chatRemote', botId, fn, args || {});
  }
  /** A run's claim on a party quest's lobby or a boss on a channel, first come (see HubClient.claimRun). */
  claimRun({ kind, key, channel, botId }) {
    const k = `${kind}:${key}:${channel}`, c = this.runClaims.get(k);
    if (c && c.botId !== botId && Date.now() - c.at < 2 * 3600000 && this.bots.get(c.botId)?.sum.state !== 'offline') return false;
    this.runClaims.set(k, { botId, at: Date.now() });
    return true;
  }
  /** The first bot to claim a key has it for `ttl` ms (a line to answer: 5 s; a seat or a game room: longer). */
  claimLine(key, botId, ttl = 5000) {
    const now = Date.now(), kept = this.chatPicks.get(key);
    if (kept && now - kept.at < (kept.ttl || 5000)) return kept.id === botId;
    this.chatPicks.set(key, { id: botId, at: now, ttl });
    return true;
  }
  talkingWith(name, botId) {
    const now = Date.now();
    this.convos.set(String(name).toLowerCase(), { id: botId, until: now + 30000 });
    if (this.convos.size > 500) for (const [k, v] of this.convos) if (v.until < now) this.convos.delete(k);
  }

  // ---------------------------------------------------------------- in and out
  /** The threads come back by themselves (each its own bots that were in the game). */
  comeBack() {}
  /** Every thread logs its bots out (comeBack: they log back in when the service next starts); ms to wait for it. */
  stop({ comeBack = false } = {}) {
    clearInterval(this.rosterTimer);
    for (const w of this.workers) w.postMessage({ t: 'stop', comeBack });
    const most = this.onlineCount() * 150 + 1500;
    setTimeout(() => this.store.saveNow(), most);
    return most + 200;
  }
}
