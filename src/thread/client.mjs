/**
 * In a thread: the main thread (thread/hub.mjs), as the service there sees it. It answers what is decided with every
 * thread's bots in view: which bot a person's line in a map's chat is for, which bot answers a line said in a party,
 * and it keeps the thread told of every bot's name and character (whether someone is a bot) and of how many are in
 * the game in all.
 */
export class HubClient {
  constructor(port) {
    this.port = port;
    this.names = new Set();     // every bot's name, lowercase
    this.charIds = new Set();   // every bot's character id
    this.online = 0;            // bots in the game, in all the threads
    this.runClaims = new Map(); // "kind:key:channel" -> the bot (id) whose run has it, any thread's (as of the last roster)
    this.crowd = new Map();     // "map:channel" -> how many are there: every thread's bots, and the people they see
    this.needs = new Map();     // character id -> { map, item, need, have }: what a bot still needs on a party quest's stage
    this.pq = new Map();        // party quest -> { seekers, eligible }: looking for a party at its NPC, and of its levels
    this.seq = 0;
    this.waiting = new Map();   // question id -> its answer's resolve
  }

  /** A question for the main thread; its answer, or null after a couple of seconds without one. */
  ask(q, data, ms = 2000) {
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve(null); }, ms);
      this.waiting.set(id, (v) => { clearTimeout(timer); resolve(v); });
      this.port.postMessage({ t: 'ask', id, q, data });
    });
  }
  answered(m) { const fn = this.waiting.get(m.id); if (fn) { this.waiting.delete(m.id); fn(m.value); } }
  roster(m) { this.names = new Set(m.names); this.charIds = new Set(m.charIds); this.online = m.online; this.runClaims = new Map(m.runs || []); this.crowd = new Map(m.crowd || []); this.needs = new Map((m.needs || []).map(([charId, map, item, need, have]) => [charId, { map, item, need, have }])); this.pq = new Map((m.pq || []).map(([k, seekers, eligible]) => [k, { seekers, eligible }])); }

  /**
   * A party quest's lobby or a field boss on a channel is one for the whole server: a bot's run claims it here, first
   * come (true: it has it, or had it already). Released when the run is over.
   */
  async claimRun(kind, key, channel, botId) { const v = await this.ask('runClaim', { kind, key, channel, botId }); return v === null ? false : v; }
  releaseRun(kind, key, channel, botId) { this.port.postMessage({ t: 'runRelease', kind, key, channel, botId }); }

  /** Which bot (id) a line a person said near `heard` (a bot of this thread that heard it) is for, or null. */
  listenerFor(heard, speakerId, speaker, text) {
    const who = heard.others?.get(speakerId);
    const people = [...(heard.others?.values() || [])].filter((o) => !o.bot && o.id !== speakerId).map((o) => ({ id: o.id, name: o.name, x: o.x, y: o.y }));
    return this.ask('listener', { channel: heard.channel, map: heard.map?.id, speakerId, speaker, text, at: who ? { x: who.x, y: who.y } : null, people });
  }
  /** Bots of other threads free for a chat near one of this thread's: [{ id, name, charId, level, job, role }]. */
  async chatPartners(bot) { return (await this.ask('chatPartners', { botId: bot.id, map: bot.map?.id, ch: bot.channel, x: Math.round(bot.body.x), y: Math.round(bot.body.y), friends: bot.friends?.list().slice(0, 30) || [] })) || []; }
  /** A call to another thread's bot, its side of a chat with one of this thread's; null when no answer came in `ms`. */
  remote(botId, fn, args, ms = 5000) { return this.ask('remote', { botId, fn, args }, ms); }
  /** Whether this bot is the one to answer a line (the first to claim it does). */
  async claimLine(key, botId, ttl) { const v = await this.ask('claim', { key, botId, ttl }); return v === null ? true : v; }
  /** A person talking with a bot: their next lines go to it while it stays close. */
  talkingWith(name, botId) { this.port.postMessage({ t: 'talking', name, botId }); }
}
