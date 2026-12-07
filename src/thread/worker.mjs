/**
 * A thread of bots: its share of them (a bot's id, counted over the threads), run by a service of its own as one
 * thread runs them all: their connections, bodies and minds, and the boards they team up through (chats, the market,
 * party quests and boss hunts) among the bots of this thread. The main thread (thread/hub.mjs) keeps their
 * definitions and the settings, answers the page through this thread, and decides what goes across the threads.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { BotService } from '../service.mjs';
import { WorkerStore } from '../store.mjs';
import { HubClient } from './client.mjs';

const post = (m) => parentPort.postMessage(m);
// (a mistake in one bot's handling of something - a chat line, a packet - is written to the log, not the end of the
// thread and of every bot on it; the same one again within a minute is counted, not written out each time)
const seen = new Map();
const oops = (kind) => (e) => {
  const key = String(e?.stack || e).split('\n').slice(0, 2).join(' '), now = Date.now(), s = seen.get(key);
  if (s && now - s.at < 60000) { s.n++; return; }
  seen.set(key, { at: now, n: 0 });
  if (seen.size > 200) seen.delete(seen.keys().next().value);
  console.error(`[error] thread ${(workerData.index ?? 0) + 1}: ${kind}${s?.n ? ` (and ${s.n} more like it in the last minute)` : ''}: ${e?.stack || e}`);
};
process.on('unhandledRejection', oops('unhandled rejection'));
process.on('uncaughtException', oops('uncaught exception'));
const hub = new HubClient(parentPort);
const store = new WorkerStore(workerData, post);
const svc = new BotService({ store, hub });
svc.thread = workerData.index;
// (the language model's limit a minute is the whole service's: each thread its share of it)
svc.llm.threadShare = 1 / (workerData.threads || 1);
// (and the line in: three logging in at once for the whole service, so a thread's share of them, one at least)
svc.loginSlots = Math.max(1, Math.round(3 / (workerData.threads || 1)));
svc.listeners.add((kind, data) => post({ t: 'emit', kind, data }));

/** What the main thread may call here for the page, beyond the service's own page methods. */
const extra = {
  /** A new bot of this thread (its id given by the main thread): what the page shows of it, and its definition. */
  async createAs(spec, id) { const bot = await svc.create(spec, id); return { summary: bot.summary(), def: bot.def }; },
  /** Another thread's bot chatting with one of this thread's: this side of it (open, a turn, close). */
  chatRemote(botId, fn, args) { return svc.social.remoteCall(botId, fn, args); },
};

parentPort.on('message', async (m) => {
  if (m.t === 'answer') hub.answered(m);
  else if (m.t === 'roster') hub.roster(m);
  else if (m.t === 'settings') {
    // (the page's settings, the main thread's: taken over as they are, in the same object the service reads)
    for (const k of Object.keys(store.settings)) if (!(k in m.settings)) delete store.settings[k];
    Object.assign(store.settings, m.settings);
    store.secrets = m.secrets || {};
    svc.llm.apply();
  } else if (m.t === 'call') {
    try {
      const fn = extra[m.fn] || svc[m.fn];
      if (typeof fn !== 'function') throw new Error(`no such call: ${m.fn}`);
      const value = await fn.apply(extra[m.fn] ? extra : svc, m.args || []);
      post({ t: 'reply', id: m.id, ok: true, value: value === undefined ? null : value });
    } catch (e) { post({ t: 'reply', id: m.id, ok: false, error: e.message }); }
  } else if (m.t === 'stop') {
    const ms = svc.stop({ comeBack: !!m.comeBack });
    setTimeout(() => { store.saveNow(); post({ t: 'stopped' }); }, ms + 300);
  }
});

// where its bots are, twice a second, for the main thread to tell which bot a person's line is for (and how many
// people, not bots, each one sees about it: how crowded its map is; and what each still needs on a party quest's
// stage, for its party's other bots to help with; and whether it is free for a chat with another bot)
setInterval(() => {
  const people = (b) => { let n = 0; for (const o of b.others.values()) if (!o.bot) n++; return n; };
  const need = (b) => { const n = b.brain?.partyNeed; return n ? [n.item, n.need, b.count(n.item)] : 0; };
  post({ t: 'where', bots: svc.online().filter((b) => b.body && b.map).map((b) => [b.id, b.map.id, b.channel, Math.round(b.body.x), Math.round(b.body.y), b.charId || 0, people(b), need(b), svc.social?.free(b) ? 1 : 0]), pq: svc.runs?.pqCounts?.() || {} });
}, 500);

svc.start();
svc.comeBack();
post({ t: 'ready', choices: svc.runChoices() });
