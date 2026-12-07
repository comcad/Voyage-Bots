/**
 * Hired merchants, paid for like a player pays: NX bought from Mr. Moneybags in the Free Market Entrance (2,000 mesos
 * a point), a merchant permit bought in the Cash Shop with it, the merchant set up in a Free Market room with the
 * bot's goods (it keeps selling for a day after the bot walks off), and what it earned and didn't sell collected
 * from Fredrick once it has closed.
 */
import { sellable, isFm, ENTRANCE, shopTitle } from './market.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const waitFor = function* (test, sec) { for (let t = 0; !test() && t < sec;) t += yield {}; return test(); };
const settle = function* (promise) { let done = false, out = null; promise.then((v) => { out = v; done = true; }, () => { done = true; }); while (!done) yield {}; return out; };

export const NX_RATE = 2000;                       // mesos a point, at Mr. Moneybags
export const MONEYBAGS = 9300010, FREDRICK = 9030000;
/** The merchant permits in the Cash Shop: a day's and a week's (it isn't used up when a merchant opens). */
export const PERMITS = [{ sn: 50100010, id: 5030001, nx: 1700, days: 1 }, { sn: 50100009, id: 5030000, nx: 5900, days: 7 }];
const TITLES = ['cheap stuff inside', 'scrolls ores pots', 'everything must go', 'good prices', 'come take a look', 'cheapest merchant', 'pots and scrolls', 'ores n stuff'];

export const HiredMerchanting = (Base) => class extends Base {
  /** A merchant permit in the cash tab (and still good): { slot, id }, or null. */
  merchantPermit() {
    for (const [slot, it] of Object.entries(this.bot.inventory?.[5] || {})) if (it && Math.floor(it.id / 10000) === 503 && Number(slot) > 0) return { slot: Number(slot), id: it.id };
    return null;
  }
  merchantOpen() { return (this.bot.def.hiredUntil || 0) > Date.now(); }
  /** Whether a merchant would pay for itself: goods worth a good deal more than a day's permit costs in mesos. */
  wantsMerchant() {
    const bot = this.bot, goods = sellable(bot).reduce((s, x) => s + x.qty * x.value, 0);
    return (bot.stats.level || 1) >= 16 && !this.merchantOpen() && goods >= PERMITS[0].nx * NX_RATE * 0.6;
  }

  /** NX from Mr. Moneybags: up to him in the Entrance, the number asked, the OK; true when the NX came. */
  *buyNx(points) {
    const bot = this.bot;
    if (this.map.id !== ENTRANCE && !(yield* this.travel(ENTRANCE))) return false;
    bot.setActivity('buying NX');
    const before = bot.nx?.credit ?? -1;
    const page = yield* this.talkTo(MONEYBAGS);
    if (!page) return false;
    if (page.type !== 3) { yield* this.answer(page, -1); return false; }
    yield* this.wait(rand(1.5, 3.5));
    const next = yield* this.answer(page, 1, points);
    if (next) yield* this.answer(next, 1);
    bot.ch?.checkCash();
    yield* waitFor(() => (bot.nx?.credit ?? -1) > before, 4);
    const ok = (bot.nx?.credit ?? -1) > before;
    bot.log(ok ? `bought ${points} NX for ${points * NX_RATE} mesos (now ${bot.nx.credit} NX)` : 'Mr. Moneybags gave no NX', ok ? 'info' : 'warn');
    return ok;
  }

  /** A merchant permit: NX bought for it if short, then the Cash Shop. True when one is in the cash tab. */
  *getPermit() {
    const bot = this.bot;
    if (this.merchantPermit()) return true;
    // a week's when it can easily pay for one, else a day's
    const p = bot.meso > PERMITS[1].nx * NX_RATE * 1.5 ? PERMITS[1] : PERMITS[0];
    bot.ch?.checkCash();
    yield* waitFor(() => bot.nx, 3);
    const short = p.nx - (bot.nx?.credit || 0);
    if (short > 0) {
      if (bot.meso < short * NX_RATE + 100000) return false;
      if (!(yield* this.buyNx(short))) return false;
    }
    bot.setActivity('going to the Cash Shop');
    const got = yield* settle(bot.cashShopBuy(p.sn));
    return !!(got || this.merchantPermit());
  }

  /**
   * Its hired merchant: in a room, at a free spot, asked for, made with the permit, its goods put up (what it can
   * spare, a bundle each, priced a little over what they go for) and opened; then the bot is free to go.
   */
  *openMerchant() {
    const bot = this.bot, permit = this.merchantPermit();
    if (!permit || this.merchantOpen()) return false;
    if (!isFm(this.map.id) || this.map.id === ENTRANCE) { bot.setActivity('going to set up a merchant'); if (!(yield* this.travel(this.pickRoom()))) return false; }
    const spot = this.shopSpot?.();
    if (!spot) return false;
    yield* this.walk(spot.x, spot.y, 8, 40);
    yield* this.wait(rand(1.5, 3));
    this.body.flush();
    yield* this.wait(1);
    this.hiredCheck = null;
    bot.ch?.hiredRequest();
    if (!(yield* waitFor(() => this.hiredCheck !== null, 4)) || this.hiredCheck !== 7) { bot.log(`no merchant here (${this.hiredCheck ?? 'no answer'})`, 'warn'); return false; }
    // (named after what it sells, as a player names theirs)
    const title = shopTitle(bot) || pick(TITLES);
    this.pshopRoom = null; this.pshopError = null;
    bot.ch?.hiredCreate(title, permit.id);
    if (!(yield* waitFor(() => this.pshopRoom || this.pshopError !== null, 5)) || this.pshopError !== null) { bot.log(`the merchant wasn't made (${this.pshopError ?? 'no answer'})`, 'warn'); bot.ch?.pshopExit(); return false; }
    let rows = 0;
    for (const x of sellable(bot)) {
      let left = x.qty;
      for (const st of bot.slotsOf(x.id)) {
        if (left <= 0 || rows >= 16) break;
        const qty = Math.min(st.qty, left, 2000), price = Math.max(1, Math.round((x.value * rand(1.0, 1.2)) / (x.value >= 10000 ? 1000 : 10)) * (x.value >= 10000 ? 1000 : 10));
        this.pshopRows = null;
        bot.ch?.hiredPut(st.tab, st.slot, qty, 1, price);
        if (yield* waitFor(() => this.pshopRows, 3)) { rows++; left -= qty; }
        yield* this.wait(rand(0.6, 1.2));
      }
    }
    if (!rows) { bot.ch?.pshopExit(); return false; }
    yield* this.wait(rand(1, 2));
    bot.ch?.hiredOpen();
    bot.def.hiredUntil = Date.now() + 24 * 3600000; bot.def.hiredMap = this.map.id;
    bot.service?.store?.save?.();
    bot.log(`opened a hired merchant "${title}" with ${rows} kinds of goods in fm ${this.map.id - 910000000}`);
    yield* this.wait(rand(2, 4));
    return true;
  }

  /** Once its merchant has closed: to Fredrick, and everything he holds (mesos it made, what it didn't sell) taken. */
  *collectFredrick() {
    const bot = this.bot, d = bot.def;
    if (!d.hiredUntil || Date.now() < d.hiredUntil + 15 * 60000) return false;
    if (this.map.id !== ENTRANCE && !(yield* this.travel(ENTRANCE))) return false;
    bot.setActivity('collecting from Fredrick');
    const npc = [...bot.npcs.values()].find((n) => n.id === FREDRICK);
    if (!npc) return false;
    const s = this.npcSpot(npc);
    yield* this.walk(s.x, s.y, 12, 40);
    yield* this.face(npc.x);
    yield* this.wait(rand(0.8, 1.6));
    this.fredrick = null; this.talk = null;
    bot.ch?.npcTalk(npc.oid, this.body.pos);
    yield* waitFor(() => this.fredrick || this.talk, 5);
    const meso0 = bot.meso;
    if (this.fredrick?.kind === 'store') {
      yield* this.wait(rand(1.5, 3));
      this.fredrick = null;
      bot.ch?.fredrickTake();
      yield* waitFor(() => this.fredrick?.kind === 'message', 4);
      bot.ch?.fredrickClose();
      bot.log(`collected from Fredrick (${this.fredrick?.code === 0x1e ? 'done' : `answer ${this.fredrick?.code}`}): mesos ${meso0} -> ${bot.meso}`);
    } else if (this.talk) { yield* this.answer(this.talk, -1); bot.log('Fredrick had nothing for it'); }
    d.hiredUntil = 0; d.hiredMap = 0;
    bot.service?.store?.save?.();
    return true;
  }
};
