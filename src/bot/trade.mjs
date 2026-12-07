/**
 * Trading with people through the trade window, as a player does. A deal is agreed in chat first ("20 reds for 1k?"
 * "sure"): what the bot gives and what it wants back. Only a deal it would make: it gives only what it can spare,
 * takes only what it needs or wants (or a gift), and not at a price far from what things go for. Then whoever opens
 * the window, the bot puts in its side, waits for theirs, and confirms only once what it asked for is there (more
 * mesos than asked is fine), talking in the window as it goes: a hello, "ur turn", what is still missing, a thanks.
 * An invite with no deal behind it the language model weighs, when there is one; another bot's is turned down.
 * Every invite is answered, as the server holds the bot busy until it is.
 */
import { findItem, itemInfo, itemName } from '../world/items.mjs';
import { valueOf } from '../world/prices.mjs';
import { answer } from './chat.mjs';
import { notePrice } from '../world/prices.mjs';
import { noteBought, noteSold, wouldWant, spare, priceWords, good, sellable, purse } from './market.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const later = (ms, fn) => setTimeout(fn, ms);

/**
 * A side of a deal in words ("20 red potions", "1.5k mesos", "nothing") as { meso, items: [{ id, qty }] }; items looked
 * for among `ids` when given (what the bot carries). null when a named item isn't found.
 */
export function parseSide(words, ids = null) {
  const out = { meso: 0, items: [] };
  for (const part of String(words || '').toLowerCase().split(/,|\band\b|\+/).map((p) => p.trim()).filter(Boolean)) {
    if (/^(nothing|none|free|gift)$/.test(part)) continue;
    const m = part.match(/^([\d.]+)\s*(k|m|mil)?\s*(mesos?|meso|mesos)?$/) || part.match(/^([\d.]+)\s*(k|m|mil)?\s+mesos?/);
    if (m && (m[3] || m[2] || /meso/.test(part))) { out.meso += Math.round(Number(m[1]) * (m[2] === 'k' ? 1000 : m[2] ? 1000000 : 1)); continue; }
    const q = part.match(/^(\d+)\s*x?\s+(.*)$/), qty = q ? Number(q[1]) : 1, name = q ? q[2] : part;
    const id = findItem(name, ids);
    if (!id) return null;
    out.items.push({ id, qty: Math.max(1, qty) });
  }
  return out;
}
const words = (side) => [side.meso ? `${side.meso} mesos` : '', ...side.items.map((i) => `${i.qty} ${itemName(i.id)}`)].filter(Boolean).join(', ') || 'nothing';
const pickOne = (list) => list[Math.floor(Math.random() * list.length)];
/** A side in a player's words: "Gun ATT 10%", "20 Red Potion", "50k". */
const brief = (side) => [...side.items.map((i) => `${i.qty > 1 ? `${i.qty} ` : ''}${good(i.id)?.ad || itemName(i.id)}`), side.meso ? priceWords(side.meso) : ''].filter(Boolean).join(' + ') || 'nothing';
/** A deal in a player's words, what it gives first: "Gun ATT 10% for 50k". */
export const dealWords = (deal) => `${brief(deal.give)} for ${brief(deal.get)}`;
const GIFT = /^\s*(nothing|none|free|gift|a gift)\s*$/i;
/** Asked to put something in to be looked at: "can i see it", "show me", "put it in", "lemme see the scroll". */
const SHOW = /\b(can i see|could i see|lemme see|let me see|show( me)?|see (it|that|them|the)|look at (it|that|them|the)|(put|place|throw) (it|that|them|the [a-z ]+) in)\b/i;
const NOT_A_NAME = new Set(['can', 'could', 'i', 'see', 'it', 'that', 'them', 'show', 'me', 'pls', 'plz', 'please', 'lemme', 'let', 'look', 'at', 'put', 'place', 'throw', 'in', 'the', 'u', 'you', 'ur', 'your', 'first', 'item', 'one', 'this', 'thing', 'what', 'its', 'is', 'there', 'window', 'trade']);
/** A price rounded as players say one: to 10 under 10k, to 100 under 100k, to 1k above. */
const roundPrice = (n) => { const step = n >= 100000 ? 1000 : n >= 10000 ? 100 : 10; return Math.max(step, Math.round(n / step) * step); };
/** A price in what someone said ("45k", "1.2m", "8000"): mesos, or null. */
// (a number with k or m first, else one after "for", else the last: "200 elixirs for 400k" is 400k, not 200)
const priceIn = (t) => {
  const all = [...String(t).matchAll(/(\d+(?:\.\d+)?)\s*(k|m|mil)?\b/gi)];
  if (!all.length) return null;
  const m = all.find((x) => x[2]) || [...String(t).matchAll(/\bfor\s+(\d+(?:\.\d+)?)\s*(k|m|mil)?\b/gi)][0] || all[all.length - 1];
  return Math.round(Number(m[1]) * (/^k/i.test(m[2] || '') ? 1000 : m[2] ? 1000000 : 1));
};
const YES = /^\s*(ok|okay|k|kk|deal|sure|yes|ya|yea|yeah|ill take|i'll take|i will take|sold|buying|done|bet)\b/i;
const NO = /^\s*(no|nah|nope|nvm|pass|too much|too expensive|never ?mind)\b/i;
/** Asking what something costs, or whether it is for sale: "how much for ur elixirs", "pc gun att 10%", "u selling reds?". */
const ASKS_PRICE = /\b(how much|how many mesos|price (on|of|for)|whats the price|pc|(u|you|ya) (selling|sell|have|got)|do (u|you) (have|sell)|got any|have any|selling any)\b/i;
const ASK_FILLER = /\b(how much|how many mesos|price|on|of|for|whats|what is|the|pc|u|you|ya|selling|sell|have|got|do|any|ur|your|is|are|it|ea|each|pls|plz|please)\b|[?!.,]/gi;
/** What a side is worth at what things go for. */
const worthOf = (side) => side.meso + side.items.reduce((s, i) => s + i.qty * valueOf(i.id), 0);

export class TradeDesk {
  constructor(bot) { this.bot = bot; this.deal = null; this.room = null; }

  /** What the bot carries, in a few words (for the language model): mesos and the bigger stacks. */
  carrying() {
    const bot = this.bot, counts = new Map();
    for (const tab of [2, 4]) for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) if (it && Number(slot) > 0) counts.set(it.id, (counts.get(it.id) || 0) + (it.qty || 1));
    const top = [...counts].sort((a, b) => b[1] * valueOf(b[0]) - a[1] * valueOf(a[0])).slice(0, 8).map(([id, n]) => `${n} ${itemName(id)} (goes for ~${valueOf(id)} each)`);
    return `${bot.meso || 0} mesos${top.length ? ', ' + top.join(', ') : ''}`;
  }

  /**
   * A deal agreed in chat with `name`: what the bot gives and what it gets, in words. False (and why) when it can't
   * be done: something to give it doesn't have. `opts` as for agreeParsed.
   */
  agree(name, give, get, opts = {}) {
    const bot = this.bot, carried = new Set();
    for (const tab of [1, 2, 3, 4]) for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) if (it && Number(slot) > 0) carried.add(it.id);
    const g = parseSide(give, [...carried]), w = parseSide(get);
    if (!g) return { ok: false, why: 'missing' };
    // (what it wants back has to be clear: a price it can check, or plainly nothing, a gift)
    const gift = GIFT.test(String(get || ''));
    if (!w || (!gift && !w.meso && !w.items.length && (g.meso || g.items.length))) return { ok: false, why: 'unclear' };
    return this.agreeParsed(name, g, w, { ...opts, gift });
  }

  /**
   * A deal as sides ({ meso, items: [{ id, qty }] }). `open`: the bot opens the window once they are on its map (they
   * may open it first); `minutes`: how long the deal stands.
   */
  agreeParsed(name, give, get, { open = true, minutes = 3, gift = false } = {}) {
    const bot = this.bot;
    for (const i of give.items) if (bot.count(i.id) < i.qty || itemInfo(i.id).tradeBlock || itemInfo(i.id).quest) return { ok: false, why: 'missing' };
    // (not its potion money, unless it is potions it pays for)
    if (give.meso > (bot.meso || 0) || (give.meso > 0 && !gift && give.meso > Math.min(...(get.items.length ? get.items.map((i) => purse(bot, i.id)) : [bot.meso || 0])))) return { ok: false, why: 'broke' };
    // only what it can spare goes (not its own potions, ammunition, quest items, the gear it works toward or something
    // it just bought); only what it needs or wants comes, unless it gives nothing for it
    for (const i of give.items) if (spare(bot, i.id) < i.qty) return { ok: false, why: 'needs it' };
    const giving = give.meso > 0 || give.items.length > 0;
    if (giving) for (const i of get.items) if (!wouldWant(bot, i.id)) return { ok: false, why: 'no use for it' };
    // and at about what things go for: no selling for a song (a gift said plainly aside), no paying far over the odds
    // (with a price it would take instead, to say back: haggling, not a flat no)
    if (give.items.length && !give.meso && !get.items.length && !gift && get.meso < worthOf(give) * 0.7) return { ok: false, why: 'too cheap', counter: roundPrice(worthOf(give) * rand(0.88, 1.0)) };
    if (give.meso && !give.items.length && get.items.length && !get.meso && give.meso > worthOf(get) * 1.5 + 500) return { ok: false, why: 'too dear', counter: roundPrice(worthOf(get) * rand(1.0, 1.15)) };
    const deal = this.deal = { name, give, get, until: Date.now() + minutes * 60000 };
    bot.log(`trade agreed with ${name}: gives ${words(give)} for ${words(get)}`);
    if (!open) return { ok: true };
    // they may open the window; if they don't soon (or once they get here), the bot does
    const tryOpen = () => {
      if (this.deal !== deal || Date.now() > deal.until || bot.state !== 'online') return;
      if (this.room) return later(5000, tryOpen);
      const o = [...bot.others.values()].find((p) => p.name === name);
      if (!o) return later(5000, tryOpen);
      this.room = { partner: name, me: 0, waiting: true, mine: false, theirs: { meso: 0, items: [] }, at: Date.now() };
      bot.ch?.tradeStart(o.id);
      bot.log(`opened a trade with ${name}`);
    };
    later(rand(4000, 7000), tryOpen);
    return { ok: true };
  }
  dealWith(name) { return this.deal && this.deal.name === name && Date.now() < this.deal.until ? this.deal : null; }

  /**
   * A person's words about buying from it, before any window: what something costs (a quote from what it can spare,
   * at a little over what it goes for, and where it is when they aren't on its map), their answer to a quote or a
   * counter (yes: the deal, and the window opened once they are with it; a price: taken, met halfway once, or the
   * lowest it would go said; no: let be). `say` speaks the way they spoke. True when it answered.
   */
  talk(from, text, kind, say) {
    const bot = this.bot, t = String(text || ''), now = Date.now(), q = this.quote;
    if (q && q.name === from && now < q.until) {
      const total = q.each * q.qty;
      if (YES.test(t)) return this.closeQuote(q, total, say);
      if (NO.test(t)) { this.quote = null; say(pickOne(['np', 'k np', 'alright', 'ok np :)'])); return true; }
      const p = priceIn(t);
      if (p) {
        // (their price for all, or each when it reads as one)
        const offer = q.qty > 1 && p <= q.each * 3 ? p * q.qty : p, floor = q.floor * q.qty;
        if (offer >= total * 0.95 || (offer >= floor && q.rounds >= 1)) return this.closeQuote(q, offer, say);
        q.rounds++; q.until = now + 4 * 60000;
        if (offer >= floor) { const c = roundPrice((offer + total) / 2); q.each = c / q.qty; say(pickOne([`meet me halfway, ${priceWords(c)}?`, `${priceWords(c)} and its urs`, `hmm ${priceWords(c)}?`])); return true; }
        if (q.rounds > 2) { this.quote = null; say(pickOne(['nah sorry, cant go that low', 'sorry thats too low for me'])); return true; }
        const c = Math.max(floor, roundPrice(total * 0.9)); q.each = c / q.qty;
        say(pickOne([`lowest i can do is ${priceWords(c)}`, `${priceWords(c)} is the lowest`, `cant do that, ${priceWords(c)}?`]));
        return true;
      }
    }
    if (!ASKS_PRICE.test(t)) return false;
    const carried = [];
    for (const tab of [1, 2, 3, 4]) for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) if (it && Number(slot) > 0) carried.push(it.id);
    const qm = t.match(/\b(\d+)\s*x?\s+[a-z]/i), rest = t.replace(/\b\d+\s*x?\b/g, ' ').replace(ASK_FILLER, ' ').replace(/\s+/g, ' ').trim();
    if (rest.length < 3) return false;
    const id = findItem(rest, carried);
    if (!id) { if (findItem(rest)) { say(pickOne(['dont have any sorry', 'nope none left', 'sold out lol'])); return true; } return false; }
    const can = spare(bot, id);
    if (can < 1 || itemInfo(id).tradeBlock || itemInfo(id).quest) { say(pickOne(['not selling those sorry', 'need those myself', 'cant sell that one'])); return true; }
    const qty = Math.min(can, qm ? Number(qm[1]) : can), value = valueOf(id), each = roundPrice(value * rand(1.05, 1.2));
    this.quote = { name: from, id, qty, each, floor: roundPrice(value * 0.85), rounds: 0, until: now + 4 * 60000 };
    const where = [...bot.others.values()].some((o) => o.name === from) ? '' : ` (im at ${bot.map?.name || 'fm'} ch${(bot.channel || 0) + 1})`;
    say(qty > 1 ? `${qty} for ${priceWords(each * qty)} (${priceWords(each)} ea)${where}` : `${priceWords(each)}${where}`);
    bot.log(`quoted ${from} ${qty} ${itemName(id)} at ${each} each`);
    return true;
  }
  /** A counter of its own to an offer that came through the model (too cheap, too dear): kept like a quote. */
  counterOffer(from, give, counter, say) {
    if (give.items.length !== 1 || give.meso) return false;
    const i = give.items[0];
    this.quote = { name: from, id: i.id, qty: i.qty, each: counter / i.qty, floor: roundPrice(valueOf(i.id) * 0.85), rounds: 1, until: Date.now() + 4 * 60000 };
    say(pickOne([`hmm how about ${priceWords(counter)}?`, `${priceWords(counter)}?`, `id do ${priceWords(counter)}`]));
    return true;
  }
  closeQuote(q, total, say) {
    this.quote = null;
    const r = this.agreeParsed(q.name, { meso: 0, items: [{ id: q.id, qty: q.qty }] }, { meso: Math.round(total), items: [] }, { open: true, minutes: 5 });
    if (!r.ok) { say(r.why === 'needs it' ? 'actually i need those, sorry' : 'hmm nvm sorry'); return true; }
    say(pickOne(['deal', 'k deal', 'deal! ill open trade', 'sure, come trade']));
    return true;
  }

  /** A line in the trade window (a person's moment after the last, never two of a kind running). */
  say(text, kind = '') {
    const r = this.room;
    if (!r || !text || (kind && r.said?.[kind])) return;
    if (kind) (r.said ??= {})[kind] = true;
    const at = Math.max(Date.now(), (r.nextLine || 0)) + rand(900, 2200);
    r.nextLine = at + 1500;
    later(at - Date.now(), () => { if (this.room === r && this.bot.state === 'online') { this.bot.ch?.tradeChat(text); this.bot.log(`said in trade: ${text}`); } });
  }
  /** What it is still waiting for from them, in a player's words, or ''. */
  missing(deal, r) {
    const short = (deal.get.meso || 0) - r.theirs.meso;
    const got = (id) => r.theirs.items.filter((i) => i.id === id).reduce((n, i) => n + i.qty, 0);
    const items = deal.get.items.filter((i) => got(i.id) < i.qty).map((i) => `${i.qty - got(i.id)} ${itemName(i.id).toLowerCase()}`);
    return [short > 0 ? `${priceWords(short)} mesos` : '', ...items].filter(Boolean).join(' and ');
  }

  /** The server's word on the trade window. */
  event(e) {
    const bot = this.bot;
    if (e.kind === 'invite') return this.invited(e);
    if (e.kind === 'refused') { bot.log(`${e.name || 'they'} did not take the trade (${e.code})`); this.room = null; bot.ch?.tradeExit(); return; }
    if (e.kind === 'room') { this.room = { ...(this.room || {}), partner: e.partner || this.room?.partner, me: e.me, waiting: !e.partner, mine: false, theirs: { meso: 0, items: [] }, at: Date.now() }; if (e.partner) this.joined(); this.watchdog(); return; }
    const r = this.room;
    if (!r) return;
    if (e.kind === 'partner') { r.partner = e.name; r.waiting = false; this.joined(); }
    else if (e.kind === 'item' && e.side === 1) { r.theirs.items.push({ id: e.item.id, qty: e.item.qty || 1 }); this.check(); }
    else if (e.kind === 'item' && e.side === 0) this.placed(e.item);
    else if (e.kind === 'meso' && e.side === 1) { r.theirs.meso = e.total; this.check(); }
    else if (e.kind === 'confirm') { r.theyConfirmed = true; this.check(); }
    else if (e.kind === 'chat') this.chatted(e.text);
    else if (e.kind === 'end') {
      const ok = e.result === 7;
      bot.log(ok ? `traded with ${r.partner}: gave ${words(this.deal?.give || { meso: 0, items: [] })}, got ${words(r.theirs)}` : `the trade with ${r.partner} ended (${e.result})`);
      // (what it went for: one kind of item against mesos)
      const gave = this.deal?.name === r.partner ? this.deal.give : null;
      if (ok && gave && gave.items.length === 1 && !gave.meso && r.theirs.meso && !r.theirs.items.length) notePrice(gave.items[0].id, r.theirs.meso / gave.items[0].qty, 'trade');
      if (ok && gave && gave.meso && !gave.items.length && r.theirs.items.length === 1) notePrice(r.theirs.items[0].id, gave.meso / r.theirs.items[0].qty, 'trade');
      if (ok) {
        for (const i of gave?.items || []) noteSold(bot, i.id);
        for (const i of r.theirs.items) noteBought(bot, i.id);
        bot.memory?.met(r.partner, 'traded');
        bot.wardrobe?.soon();
      }
      if (ok && this.deal?.name === r.partner) this.deal = null;
      // (its bag's record was off: out and back in, which brings it the bag as the server has it)
      if (this.resync) { this.resync = false; later(rand(4000, 8000), () => bot.state === 'online' && bot.service?.relog?.(bot.id)); }
      this.onEnd?.(ok);
      if (ok && Math.random() < 0.6) later(rand(1200, 3000), () => bot.state === 'online' && bot.say(['ty', 'thx!', 'ty :)', 'pleasure doing business'][Math.floor(Math.random() * 4)]));
      this.room = null;
    }
  }

  /** An invite: taken when a deal stands with them; a bot's turned down; otherwise the model weighs it (or no). */
  invited({ name, serial }) {
    const bot = this.bot;
    const take = () => later(rand(1200, 2500), () => { if (bot.state === 'online' && !this.room) { this.room = { partner: name, me: 1, waiting: false, mine: false, theirs: { meso: 0, items: [] }, at: Date.now() }; bot.ch?.tradeAccept(serial); } });
    const no = () => later(rand(1500, 4000), () => { if (bot.state === 'online') { bot.ch?.tradeDecline(serial, 3); bot.log(`turned down ${name}'s trade`); } });
    if (this.room || bot.brain?.shopOpen || bot.brain?.pshopRoom) { bot.ch?.tradeDecline(serial, 3); return; }
    if (this.dealWith(name)) return take();
    // (a person in its party - handing it potions in a party quest, say -: the window opened, and anything they put in
    // taken for nothing)
    const mate = !bot.service?.isBotName?.(name) && (bot.party?.members || []).some((m) => String(m.name).toLowerCase() === String(name).toLowerCase());
    if (mate) { this.deal = { name, give: { meso: 0, items: [] }, get: { meso: 0, items: [] }, until: Date.now() + 120000, open: true }; return take(); }
    if (bot.service?.isBotName?.(name) || !bot.service?.llm?.cfg?.enabled) return no();
    answer(bot, '(sends you a trade request)', { name, bot: bot.name, tradeInvite: true, near: true }).then((out) => {
      if (!out || bot.state !== 'online') return no();
      later(rand(800, 1600), () => bot.state === 'online' && bot.say(out.line));
      if (out.do === 'trade' && this.agree(name, out.give, out.get).ok) return take();
      // (no deal, but happy to see what they offer: a gift is taken)
      if (out.do === 'trade' || out.do === 'nothing') { this.deal = { name, give: { meso: 0, items: [] }, get: { meso: 0, items: [] }, until: Date.now() + 120000, open: true }; return take(); }
      return no();
    }, () => no());
  }

  /** Both in the window: its side put in, one item at a time (the server takes one request at a time). */
  joined() {
    const bot = this.bot, r = this.room, deal = this.dealWith(r.partner);
    if (!deal || r.placing) return;
    r.placing = true;
    // (what it is putting in and for what, so a deal it took the wrong way shows before anything changes hands; a
    // window opened with nothing agreed yet: just a hello)
    const agreed = deal.give.meso || deal.give.items.length || deal.get.meso || deal.get.items.length;
    this.say(agreed && Math.random() < 0.75 ? pickOne([dealWords(deal), `${dealWords(deal)} right?`, `hi, ${dealWords(deal)}`]) : pickOne(['hi', 'hey', 'k sec']), 'hi');
    // (nothing from them a while after its side is in: a nudge, once)
    later(rand(22000, 32000), () => {
      if (this.room !== r || r.confirmed) return;
      const want = this.missing(deal, r);
      if (want && !r.theirs.meso && !r.theirs.items.length) this.say(pickOne([`u gonna put in the ${want}?`, `${want} pls`, `waiting on the ${want}`]), 'nudge');
    });
    const steps = [];
    let at = 1;
    for (const want of deal.give.items) {
      let left = want.qty;
      for (const s of bot.slotsOf(want.id)) {
        if (left <= 0 || at > 9) break;
        const n = Math.min(left, s.qty);
        const slot = at++;
        steps.push(() => bot.ch?.tradeItem(s.tab, s.slot, n, slot));
        left -= n;
      }
    }
    if (deal.give.meso) steps.push(() => bot.ch?.tradeMeso(deal.give.meso));
    let t = rand(1500, 3000);
    for (const s of steps) { later(t, () => this.room === r && s()); t += rand(700, 1300); }
    later(t + 300, () => {
      if (this.room !== r) return;
      r.mine = true;
      if (steps.length && Math.random() < 0.4) this.say(pickOne(['there', 'ur turn', 'ok put it in', 'k']), 'placed');
      this.check();
    });
  }

  /**
   * What the server shows of its own side: something not in the deal (its record of its bag was off, and the slot held
   * something else) and the trade is called off at once, and it logs back in afterwards to have its bag right.
   */
  placed(item) {
    const r = this.room, deal = r && this.dealWith(r.partner);
    if (!deal || deal.give.items.some((i) => i.id === item.id)) return;
    this.bot.log(`put ${itemName(item.id)} in the trade window by mistake (the deal: ${words(deal.give)}): its bag's record was off`, 'warn');
    this.say(pickOne(['oops wrong item sec', 'wait wrong thing lol', 'oops my bad, wrong item']), 'oops');
    this.resync = true;
    later(rand(700, 1400), () => { if (this.room === r) this.bot.ch?.tradeExit(); });
  }

  /** Whether what it wanted is in, and if so its confirm (after a look). */
  check() {
    const r = this.room, deal = r && this.dealWith(r.partner);
    if (!r || !r.mine || r.confirmed || !deal) return;
    const got = (id) => r.theirs.items.filter((i) => i.id === id).reduce((n, i) => n + i.qty, 0);
    // what it asked for, all of it (more mesos than asked, or more of an item, is fine)
    const enough = r.theirs.meso >= (deal.get.meso || 0) && deal.get.items.every((i) => got(i.id) >= i.qty);
    // (a deal with nothing asked: what they offer is taken once they confirm it)
    const nothingAsked = !deal.get.meso && !deal.get.items.length;
    if (!enough) {
      // they confirmed (or put in something) short of what was agreed: it says what is missing, and waits
      const want = this.missing(deal, r), odd = r.theirs.items.find((i) => !deal.get.items.some((x) => x.id === i.id));
      if (r.theyConfirmed && want) this.say(pickOne([`still need ${want}`, `thats not enough, need ${want} more`, `we said ${words(deal.get)}`, `need ${want} more pls`]), `short:${r.theirs.meso}:${r.theirs.items.length}`);
      else if (odd && !r.said?.odd) this.say(pickOne(['thats not what we said lol', `i dont need ${itemName(odd.id).toLowerCase()}`, `i asked for ${words(deal.get)}`]), 'odd');
      return;
    }
    if (nothingAsked && !r.theyConfirmed) return;
    r.confirmed = true;
    if (Math.random() < 0.5) this.say(r.theirs.meso > (deal.get.meso || 0) && deal.get.meso ? pickOne(['oh ty for the extra', 'ty!', 'nice ty']) : pickOne(['ty', 'k', 'thx', 'ok confirming', 'nice']), 'thanks');
    later(rand(1200, 2500), () => { if (this.room === r) { this.bot.ch?.tradeConfirm(); this.bot.log(`confirmed the trade with ${r.partner}`); } });
  }

  /**
   * Asked to put something in to look at: what they named, else what it is advertising, else the best it has to sell,
   * put in at its asking price (it confirms only once that is in, so a look gives nothing away). True when it did.
   */
  show(text) {
    const bot = this.bot, r = this.room, have = this.dealWith(r.partner);
    if (r.confirmed) return false;
    // (its side of a deal already in: they can see it)
    if (have?.give.items.length && r.mine) { this.say(pickOne(['its in there', 'already put it in', 'check the window']), 'shown'); return true; }
    const sells = sellable(bot), ids = sells.map((s) => s.id);
    if (!ids.length) { this.say(pickOne(['i dont have anything to sell rn', 'nothing for sale atm sry']), 'noshow'); return true; }
    const named = String(text).toLowerCase().replace(/[^a-z0-9% ]+/g, ' ').split(/\s+/).filter((w) => w && !NOT_A_NAME.has(w)).join(' ');
    const ads = [...(bot.service?.market?.ads?.values() || [])].filter((a) => a.bot === bot.id && a.side === 'S' && ids.includes(a.id)).sort((a, b) => b.at - a.at);
    const id = (named && findItem(named, ids)) || have?.give.items[0]?.id || ads[0]?.id || sells.sort((a, b) => b.value * b.qty - a.value * a.qty)[0].id;
    const s = sells.find((x) => x.id === id), ad = ads.find((a) => a.id === id), g = good(id);
    if (!s || !g) { this.say(pickOne(['i dont have that', 'dont have one sry']), 'noshow'); return true; }
    const qty = Math.min(s.qty, ad?.qty || (g.set ? 1 : s.qty));
    const each = ad ? ad.price : Math.max(1, Math.round(g.value * rand(1.0, 1.15)));
    const price = each * qty;   // (an ad's price is for one)
    const ok = this.agreeParsed(r.partner, { meso: 0, items: [{ id, qty }] }, { meso: price, items: [] }, { open: false });
    if (!ok.ok) { this.say(ok.why === 'needs it' ? 'sry not selling that one' : 'hmm cant do that one', 'noshow'); return true; }
    this.say(pickOne([`sure, ${dealWords(this.deal)}`, `here, ${dealWords(this.deal)}`, `k ${dealWords(this.deal)}`]), `show:${id}`);
    r.placing = false; r.mine = false;
    this.joined();
    bot.log(`showed ${itemName(id)} in the trade with ${r.partner} (${priceWords(price)})`);
    return true;
  }

  /** Something said in the window: answered, and a deal made there taken up (more put in). */
  chatted(text) {
    const bot = this.bot, r = this.room;
    const m = String(text).match(/^(.+?) : (.*)$/);
    if (!m || m[1] === bot.name || !r) return;
    // (another bot's lines in the window are its own say-so; answering them would only start the two talking in circles)
    if (bot.service?.isBotName?.(m[1])) return;
    // asked to see something: put in at its price, not just a "sure"
    if (SHOW.test(m[2]) && this.show(m[2])) return;
    answer(bot, m[2], { name: m[1], bot: bot.name, inTrade: { mine: this.dealWith(r.partner)?.give, theirs: r.theirs }, near: true }).then((out) => {
      if (!out || this.room !== r) return;
      this.say(out.line);
      if (out.do === 'trade' && !r.confirmed) {
        const ok = this.agree(r.partner, out.give, out.get, { open: false });
        if (ok.ok) { r.placing = false; r.mine = false; this.joined(); }
        else this.say(ok.why === 'needs it' ? 'actually i need that, sorry' : ok.why === 'no use for it' ? 'nah i dont need that' : ok.why === 'too cheap' ? 'nah thats too cheap' : ok.why === 'broke' ? 'i dont have that many mesos' : 'hmm nvm');
      }
    }, () => {});
  }

  /** A window left open too long (or never joined) is closed. */
  watchdog() {
    const r = this.room;
    later(90000, () => {
      if (this.room !== r || this.bot.state !== 'online') return;
      if (!r.waiting) this.bot.ch?.tradeChat(['nvm', 'gtg sorry', 'hmm nvm then'][Math.floor(Math.random() * 3)]);
      later(1500, () => { if (this.room === r) { this.bot.ch?.tradeExit(); this.room = null; } });
    });
  }
}
