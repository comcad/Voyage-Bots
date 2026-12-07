/**
 * Who a bot counts as a friend, as players make them: someone it has had to do with more than once - a couple of
 * chats, a hunt or a party together - becomes one, and stays one. Friends are who it walks over to in town, asks
 * along to train, takes a party invite from, and adds to its buddy list (the game's own: a request the other accepts).
 * Kept with the bot (def.friends: name -> { since, n, last }), so it knows them again after logging out.
 */
const rand = (a, b) => a + Math.random() * (b - a);
/** What each kind of thing done together counts for. */
const WEIGHT = { chatted: 1, talked: 1, traded: 1, partied: 2, 'trained together': 2 };
/** How much makes a friend, and how many friends at most. */
const FRIEND_AT = 2, MOST = 30;

export class Friends {
  constructor(bot) {
    this.bot = bot;
    this.buddies = new Map();   // lowercase name -> the server's buddy record (pending: a request not yet answered)
    this.asked = new Map();     // name -> when it last asked them to be buddies
    this.answering = new Set(); // character ids whose request it is about to answer
  }
  get all() { return (this.bot.def.friends ??= {}); }
  /** Whether someone is a friend. */
  is(name) { return !!name && !!this.all[String(name)]; }
  /** Its friends' names, the closest first. */
  list() { return Object.entries(this.all).sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last).map(([n]) => n); }
  /** Whether someone is on its buddy list (the request answered). */
  buddy(name) { const b = this.buddies.get(String(name).toLowerCase()); return !!b && !b.pending; }

  /**
   * Something done with someone (what its memory was just told): it adds up, and past a couple of times they are a
   * friend. A new friend that is a bot gets a buddy request a little later.
   */
  met(name, how) {
    const bot = this.bot, k = String(name || ''), w = WEIGHT[how] || 0, now = Date.now();
    if (!k || !w || k === bot.name) return;
    const f = this.all[k];
    if (f) { f.n += w; f.last = now; this.save(); return; }
    const p = bot.memory?.people?.[k];
    const score = p ? Object.entries(p.what || {}).reduce((s, [h, n]) => s + (WEIGHT[h] || 0) * n, 0) : w;
    if (score < FRIEND_AT || Object.keys(this.all).length >= MOST) return;
    this.all[k] = { since: now, n: score, last: now };
    bot.log(`counts ${k} as a friend now`);
    this.save();
    this.buddyUp(k);
  }
  save() { this.bot.service?.store?.save?.(); }

  /** A buddy request to a friend that is a bot (a person asks for themselves): once in a long while each, not twice. */
  buddyUp(name) {
    const bot = this.bot, now = Date.now();
    if (!bot.service?.isBotName?.(name) || this.buddies.has(String(name).toLowerCase()) || now - (this.asked.get(name) || 0) < 6 * 3600000) return;
    this.asked.set(name, now);
    setTimeout(() => {
      if (bot.state !== 'online' || !bot.ch?.buddyAdd || this.buddies.has(String(name).toLowerCase())) return;
      bot.ch.buddyAdd(name);
      bot.log(`asked ${name} to be buddies`);
    }, rand(5000, 20000));
  }
  /** The server's buddy list, as it stands: requests waiting in it are answered; friends not on it yet are asked. */
  listed(list) {
    this.buddies = new Map(list.map((b) => [String(b.name).toLowerCase(), b]));
    for (const b of list) if (b.pending) this.requested({ id: b.id, name: b.name });
    if (!this.caughtUp) { this.caughtUp = true; for (const name of this.list().slice(0, 10)) this.buddyUp(name); }
  }
  /**
   * Someone asks to be buddies. A friend, or someone it has had to do with, is taken after a person's moment; anyone
   * else is turned down a minute or two later, as a request from a stranger gets closed.
   */
  requested({ id, name }) {
    const bot = this.bot;
    if (!id || this.answering.has(id)) return;
    this.answering.add(id);
    const knows = this.is(name) || !!bot.memory?.people?.[String(name)];
    setTimeout(() => {
      this.answering.delete(id);
      if (bot.state !== 'online' || !bot.ch) return;
      if (knows) { bot.ch.buddyAccept(id); bot.log(`buddies with ${name} now`); bot.memory?.noteDid?.(`became buddies with ${name}`); }
      else { bot.ch.buddyDelete(id); bot.log(`turned down a buddy request from ${name}`); }
    }, knows ? rand(2500, 9000) : rand(60000, 120000));
  }
}
