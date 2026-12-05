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
    this.seq = 0;
    this.waiting = new Map();   // question id -> its answer's resolve
  }

  /** A question for the main thread; its answer, or null after a couple of seconds without one. */
  ask(q, data) {
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve(null); }, 2000);
      this.waiting.set(id, (v) => { clearTimeout(timer); resolve(v); });
      this.port.postMessage({ t: 'ask', id, q, data });
    });
  }
  answered(m) { const fn = this.waiting.get(m.id); if (fn) { this.waiting.delete(m.id); fn(m.value); } }
  roster(m) { this.names = new Set(m.names); this.charIds = new Set(m.charIds); this.online = m.online; }

  /** Which bot (id) a line a person said near `heard` (a bot of this thread that heard it) is for, or null. */
  listenerFor(heard, speakerId, speaker, text) {
    const who = heard.others?.get(speakerId);
    const people = [...(heard.others?.values() || [])].filter((o) => !o.bot && o.id !== speakerId).map((o) => ({ id: o.id, x: o.x, y: o.y }));
    return this.ask('listener', { channel: heard.channel, map: heard.map?.id, speakerId, speaker, text, at: who ? { x: who.x, y: who.y } : null, people });
  }
  /** Whether this bot is the one to answer a line (the first to claim it does). */
  async claimLine(key, botId) { const v = await this.ask('claim', { key, botId }); return v === null ? true : v; }
  /** A person talking with a bot: their next lines go to it while it stays close. */
  talkingWith(name, botId) { this.port.postMessage({ t: 'talking', name, botId }); }
}
