/**
 * Personal shops in the Free Market's rooms: a shopkeeper with a store permit puts its goods up and sits in its shop
 * (the server sells to whoever buys, the mesos straight to it); a merchant now and then looks into the shops in its
 * room and buys what it is after when the price is fair.
 */
import { good, isFm, sellable, wanted, noteBought, priceWords, shopTitle } from './market.mjs';
import { itemName } from '../world/items.mjs';
import { notePrice, valueOf } from '../world/prices.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const TITLES = ['cheap pots!!', 'scrolls n ores', 'everything cheap', 'pots and stuff', 'ores ores ores', '60% scrolls cheap', 'selling stuff', 'good prices', 'buy my stuff pls', 'cheapest in fm'];
const isPermit = (id) => Math.floor(id / 10000) === 514;
const waitFor = function* (brain, test, sec) { for (let t = 0; !test() && t < sec;) t += yield {}; return test(); };

export const ShopKeeping = (Base) => class extends Base {
  /** A store permit in the cash tab: { slot, id }, or null. */
  permit() {
    for (const [slot, it] of Object.entries(this.bot.inventory?.[5] || {})) if (it && isPermit(it.id) && Number(slot) > 0) return { slot: Number(slot), id: it.id };
    return null;
  }

  /** The server's word on a personal shop (its room, its rows, a sale, someone leaving, an error). */
  pshopEvent(e) {
    const bot = this.bot;
    if (e.kind === 'room') this.pshopRoom = e;
    else if (e.kind === 'rows') this.pshopRows = e.rows;
    else if (e.kind === 'error') this.pshopError = e.code;
    else if (e.kind === 'sold' && this.shopOpen) {
      const row = (this.pshopRows || this.pshopRoom?.rows || [])[e.row];
      bot.log(`shop: sold ${e.bundles * (row?.per || 1)} ${row ? itemName(row.item.id) : 'items'} to ${e.buyer} for ${e.bundles * (row?.price || 0)}`);
      if (row) notePrice(row.item.id, row.price / Math.max(1, row.per), 'trade');
    } else if (e.kind === 'left' && (e.code === 3 || e.code === 5) && this.pshopRoom?.visitor) this.pshopRoom = null;
    else if (e.kind === 'visitor' && this.shopOpen) this.shopVisitor(e.name);
    else if (e.kind === 'chat' && this.shopOpen) this.shopHeard(e.text);
  }
  /** Whether the owner is at its shop to talk (most are; some are away from the keyboard), decided as it opens. */
  get shopPresent() { return (this.present ??= Math.random() < 0.6); }
  /** Someone came into its shop: a word of welcome from an owner who is there, to a person. */
  shopVisitor(name) {
    if (!this.shopPresent || !name || this.bot.service?.isBotName?.(name)) return;
    setTimeout(() => { if (this.shopOpen && this.bot.state === 'online') this.bot.ch?.tradeChat(pick(['hi', 'welcome', 'hey', 'hi :)', `hey ${name}`, 'yo, take a look'])); }, rand(1500, 3500));
  }
  /**
   * A visitor's word in its shop ("Name : 40k for the pots?"): an offer weighed against the price of the item it is for
   * (the one they name, or the only one), else a short answer to a hi, a thanks or a "how much".
   */
  shopHeard(text) {
    const bot = this.bot, m = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(String(text || ''));
    if (!m || !this.shopPresent) return;
    const [, who, said] = m;
    if (who === bot.name || bot.service?.isBotName?.(who)) return;
    const reply = (t) => setTimeout(() => { if (this.shopOpen && bot.state === 'online') bot.ch?.tradeChat(t); }, rand(1500, 4000));
    const rows = (this.pshopRows || this.pshopRoom?.rows || []).filter((r) => r?.item);
    const low = said.toLowerCase();
    const named = rows.find((r) => itemName(r.item.id).toLowerCase().split(/\s+/).some((w) => w.length >= 4 && low.includes(w)));
    const row = named || (rows.length === 1 ? rows[0] : null);
    const num = /(\d+(?:\.\d+)?)\s*(k|m|mil)?\b/i.exec(said);
    if (num && (num[2] || Number(num[1]) >= 100)) {
      const offer = Math.round(Number(num[1]) * (num[2] ? (num[2].toLowerCase() === 'k' ? 1000 : 1000000) : 1));
      if (!row) return reply(pick(['which one?', 'for what?', 'which item?']));
      if (offer >= row.price) return reply(pick(['its already that price, go ahead', 'thats the price lol, buy it', 'sure, its up for that']));
      if (offer >= row.price * 0.85) return reply(pick([`best i can do is ${priceWords(Math.round(row.price * 0.95))}`, 'price is firm sorry', `cant go lower than ${priceWords(Math.round(row.price * 0.95))}`]));
      return reply(pick(['too low sorry', 'nah', 'lol no', 'way too low']));
    }
    if (/how much|price|\bpc\b/i.test(said)) return reply(pick(['prices are on the items', 'its all on there', 'check the items']));
    if (/^\s*(hi|hey|hello|yo|sup)\b/i.test(said)) return reply(pick(['hi', 'hey', 'yo']));
    if (/\b(ty|thx|thanks)\b/i.test(said)) return reply(pick(['np', 'ty for coming', 'np :)']));
  }

  /** A spot for a shop: on a floor, away from the room's portals and from other shops (as the server requires). */
  shopSpot() {
    const shops = [...[...this.bot.others.values()].filter((o) => o.shop), ...this.bot.merchants.values()];
    for (let i = 0; i < 40; i++) {
      const s = this.randomSpot(40);
      if (!s) continue;
      if (this.map.portals.some((p) => Math.hypot(p.x - s.x, p.y - s.y) < 135)) continue;
      if (shops.some((o) => Math.hypot(o.x - s.x, o.y - s.y) < 170)) continue;
      return s;
    }
    return null;
  }

  /**
   * Its own shop: to a free spot, the shop made with a permit, its goods put up (a bundle each, priced from what they
   * are worth), opened, and kept (standing still) until it closes. False when it couldn't open one.
   */
  *keepShop() {
    const bot = this.bot, permit = this.permit();
    if (!permit || !isFm(this.map.id) || this.map.id === 910000000) return false;
    const spot = this.shopSpot();
    if (!spot) return false;
    bot.setActivity('setting up a shop');
    yield* this.walk(spot.x, spot.y, 8, 40);
    yield* this.wait(rand(1.5, 3));
    this.body.flush();
    yield* this.wait(1);
    // (named after what it sells, as a player names theirs)
    const title = shopTitle(bot) || pick(TITLES);
    this.pshopRoom = null; this.pshopError = null; this.pshopRows = null;
    bot.ch?.pshopCreate(title, permit.slot, permit.id);
    if (!(yield* waitFor(this, () => this.pshopRoom || this.pshopError !== null, 5)) || this.pshopError !== null) {
      bot.log(`could not make a shop here (${this.pshopError ?? 'no answer'})`, 'warn');
      bot.ch?.pshopExit();
      return false;
    }
    // the goods: what it can spare (its own potions and ammunition kept back), one bundle a piece, at a little over
    // what the market has been paying
    let rows = 0;
    for (const x of sellable(bot)) {
      let left = x.qty;
      for (const st of bot.slotsOf(x.id)) {
        if (left <= 0 || rows >= 12) break;
        const qty = Math.min(st.qty, left, 2000), price = Math.max(1, Math.round((x.value * rand(1.0, 1.25)) / (x.value >= 10000 ? 1000 : 10)) * (x.value >= 10000 ? 1000 : 10));
        this.pshopRows = null;
        bot.ch?.pshopPut(st.tab, st.slot, qty, 1, price);
        if (yield* waitFor(this, () => this.pshopRows, 3)) { rows++; left -= qty; }
        yield* this.wait(rand(0.5, 1.2));
      }
    }
    if (!rows) { bot.ch?.pshopExit(); return false; }
    yield* this.wait(rand(1, 2));
    bot.ch?.pshopOpen();
    this.shopOpen = true;
    bot.log(`opened a shop "${title}" with ${rows} kinds of goods`);
    try {
      while (this.shopOpen && bot.state === 'online') {
        bot.setActivity(`keeping a shop: "${title}"`);
        yield* this.wait(5);
      }
    } finally { this.shopOpen = false; }
    bot.log('the shop closed');
    return true;
  }

  /**
   * A look into a shop in this room: in, the rows read, what it is after bought when the price is fair, and out.
   * True when it went in.
   */
  *browseShops() {
    const bot = this.bot, wants = new Set(wanted(bot).map((g) => g.id));
    // (personal shops over their owners, and hired merchants standing on their own)
    const shops = [...[...bot.others.values()].filter((o) => o.shop).map((o) => ({ name: o.name, x: o.x, y: o.y, oid: o.shop.oid, merchant: false })),
      ...[...bot.merchants.values()].filter((m) => m.owner !== bot.charId).map((m) => ({ name: m.name, x: m.x, y: m.y, oid: m.oid, merchant: true }))];
    if (!shops.length || this.shopOpen) return false;
    const o = pick(shops);
    const s = this.spotNear(o.x + (Math.random() < 0.5 ? -60 : 60), o.y, 30);
    if (s) yield* this.walk(s.x, s.y, 12, 30);
    yield* this.face(o.x);
    yield* this.wait(rand(0.8, 1.8));
    this.pshopRoom = null; this.pshopRows = null;
    bot.ch?.pshopVisit(o.oid);
    if (!(yield* waitFor(this, () => this.pshopRoom?.visitor, 3))) return false;
    bot.setActivity(`looking in ${o.name}'s shop`);
    yield* this.wait(rand(2, 5));
    let bought = 0;
    for (const row of this.pshopRows || this.pshopRoom.rows) if (row.bundles > 0) notePrice(row.item.id, row.price / Math.max(1, row.per), 'shop');
    for (const row of this.pshopRows || this.pshopRoom.rows) {
      const g = good(row.item.id);
      if (!g || !wants.has(g.id) || row.bundles < 1) continue;
      const each = row.price / Math.max(1, row.per);
      if (each > g.value * 1.15) continue;
      const n = Math.min(row.bundles, Math.max(1, Math.floor((bot.meso * 0.4) / row.price)), g.value >= 100000 ? 1 : 50);
      if (n < 1 || bot.meso < n * row.price) continue;
      this.pshopRows = null;
      if (o.merchant) bot.ch?.hiredBuy(row.row, n); else bot.ch?.pshopBuy(row.row, n);
      if (yield* waitFor(this, () => this.pshopRows, 3)) { bought++; notePrice(g.id, each, 'bought'); noteBought(bot, g.id); bot.wardrobe?.soon(); bot.log(`bought ${n * row.per} ${g.ad} from ${o.name}'s shop for ${n * row.price}`); }
      yield* this.wait(rand(0.8, 1.6));
    }
    yield* this.wait(rand(1, 3));
    bot.ch?.pshopExit();
    this.pshopRoom = null;
    if (!bought) bot.log(`looked in ${o.name}'s shop`);
    return true;
  }
};
