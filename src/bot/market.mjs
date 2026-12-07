/**
 * The Free Market as players used it: merchants hanging about its rooms calling out what they sell and what they want
 * ("S>Elixirs 2k ea@@@@@@", "B>Black Crystal Ore@@@@@@@@"), and the board behind it that matches one bot's offer with
 * another's want: the buyer whispers, goes to the seller's room, and the two trade through the window.
 */

import { valueOf, priceOf, notePrice } from '../world/prices.mjs';
import { itemInfo, itemName, findItem } from '../world/items.mjs';
import { botQuests } from '../world/quests.mjs';
import { TOWN_SCROLLS } from '../world/scrolls.mjs';
import { equipInfo, posOf, canWear, worth, shootsAmmo } from './gear.mjs';
import { gameKeeps } from './minigame.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** What changes hands in the Free Market: { id, ad (as players write it), value (mesos, each), qty (a merchant's stock) }. */
export const GOODS = [
  { id: 2000002, ad: 'White Pots', value: 300, qty: [100, 400] },
  { id: 2000001, ad: 'Orange Pots', value: 140, qty: [100, 400] },
  { id: 2000003, ad: 'Blue Pots', value: 180, qty: [100, 300] },
  { id: 2000006, ad: 'Mana Elixirs', value: 560, qty: [50, 200] },
  { id: 2000004, ad: 'Elixirs', value: 2000, qty: [20, 100] },
  { id: 2000005, ad: 'Power Elixirs', value: 4500, qty: [10, 60] },
  { id: 2070001, ad: 'Wolbis', value: 30000, qty: [1, 3], set: true },
  { id: 2070002, ad: 'Mokbis', value: 120000, qty: [1, 2], set: true },
  { id: 2040001, ad: 'Helm DEF 60%', value: 30000, qty: [1, 5] },
  { id: 2040501, ad: 'Overall DEX 60%', value: 600000, qty: [1, 2] },
  { id: 2040801, ad: 'Glove DEX 60%', value: 450000, qty: [1, 2] },
  { id: 2041001, ad: 'Cape MDEF 60%', value: 8000, qty: [1, 5] },
  { id: 2043001, ad: '1h Sword ATT 60%', value: 400000, qty: [1, 2] },
  { id: 2044001, ad: '2h Sword ATT 60%', value: 250000, qty: [1, 2] },
  { id: 2044501, ad: 'Bow ATT 60%', value: 400000, qty: [1, 2] },
  { id: 2044601, ad: 'Xbow ATT 60%', value: 300000, qty: [1, 2] },
  { id: 2044701, ad: 'Claw ATT 60%', value: 1500000, qty: [1, 1] },
  { id: 2043301, ad: 'Dagger ATT 60%', value: 800000, qty: [1, 1] },
  { id: 2043701, ad: 'Wand MATK 60%', value: 300000, qty: [1, 2] },
  { id: 2043801, ad: 'Staff MATK 60%', value: 200000, qty: [1, 2] },
  { id: 4004000, ad: 'Power Crystal Ore', value: 25000, qty: [5, 30] },
  { id: 4004001, ad: 'Wisdom Crystal Ore', value: 30000, qty: [5, 30] },
  { id: 4004002, ad: 'DEX Crystal Ore', value: 25000, qty: [5, 30] },
  { id: 4004003, ad: 'LUK Crystal Ore', value: 30000, qty: [5, 30] },
  { id: 4020008, ad: 'Black Crystal Ore', value: 45000, qty: [3, 20] },
  { id: 4020007, ad: 'Diamond Ore', value: 9000, qty: [5, 30] },
  { id: 4010006, ad: 'Gold Ore', value: 6000, qty: [5, 40] },
  { id: 4010005, ad: 'Orihalcon Ore', value: 5000, qty: [5, 40] },
  { id: 4010001, ad: 'Steel Ore', value: 2500, qty: [10, 60] },
  { id: 4010000, ad: 'Bronze Ore', value: 2000, qty: [10, 60] },
  { id: 4020000, ad: 'Garnet Ore', value: 3000, qty: [10, 40] },
  { id: 4020005, ad: 'Sapphire Ore', value: 3000, qty: [10, 40] },
  { id: 4003002, ad: 'Piece of Ice', value: 3500, qty: [10, 50] },
  { id: 4000021, ad: 'Leather', value: 1200, qty: [20, 100] },
  { id: 4003000, ad: 'Screws', value: 1500, qty: [20, 100] },
];
const BY_ID = new Map(GOODS.map((g) => [g.id, g]));
/**
 * What an item is to the market: its ad name (as players write it, or its own name), whether it goes as a set, and
 * what it goes for now (learned). null for what can't be traded.
 */
export function good(id) {
  const g = BY_ID.get(id), info = itemInfo(id);
  if (info.tradeBlock || info.quest || info.cash || Math.floor(id / 1000000) === 3) return null;
  const name = itemName(id), p = priceOf(id);
  // (before the market or the guide has priced it: what Free Market players paid, where known)
  return { id, ad: g?.ad || name.replace(/^Scroll for /, '').replace(/ for /g, ' '), set: !!g?.set, value: p.known ? p.each : (g?.value ?? p.each) };
}
/** Rounded as prices are: to 10 below 10k, to 1k above. */
const round = (n) => { const step = n >= 10000 ? 1000 : n >= 1000 ? 100 : 10; return Math.max(step, Math.round(n / step) * step); };

const HP_POTIONS = [2000000, 2000001, 2000002, 2000004, 2000005, 2001000, 2001001, 2001002, 2002000, 2022000, 2022003];
const MP_POTIONS = [2000003, 2000006];
const USED_UP = new Set([...HP_POTIONS, ...MP_POTIONS]);
/**
 * What it can spend on something it wants: its mesos less what it keeps back for potions (2,000 and 200 a level), as a
 * player never spends their pot money; potions themselves come out of all of it.
 */
export const purse = (bot, id = 0) => Math.max(0, (bot.meso || 0) - (USED_UP.has(id) ? 200 : 2000 + 200 * (bot.stats?.level || 1)));
const DAY = 86400000;
const isAmmoId = (id) => [206, 207, 233].includes(Math.floor(id / 10000));

/** A purchase or a sale, remembered a day: what it bought it doesn't sell on, what it sold it doesn't buy back. */
export function noteBought(bot, id) { (bot.def.lastBought ??= {})[id] = Date.now(); }
export function noteSold(bot, id) { (bot.def.lastSold ??= {})[id] = Date.now(); }
const recently = (map, id) => Date.now() - (map?.[id] || 0) < DAY;

/** The potion of its level it uses, how many it likes to carry, and whether it needs mana potions (a magician). */
function supplies(bot) {
  const level = bot.stats.level || 1, job = bot.stats.job || 0;
  return {
    hp: level < 15 ? 2000000 : level < 35 ? 2000001 : 2000002,
    want: bot.brain?.wantPotions?.() || (['helper', 'leader'].includes(bot.def.role) ? 150 : 80),
    mp: Math.floor(job / 100) % 10 === 2 ? (level < 30 ? 2000003 : 2000006) : null,
  };
}

/**
 * What a bot needs to keep, id -> how many: its potions (half again what it likes to carry), mana potions for a
 * magician, all its ammunition, what its quests (started, or ones it could soon take) ask for, the gear it works
 * toward and any piece in its bag it will wear within a few levels that beats what it wears, its chair, and
 * anything it bought in the last day (nothing is resold on the spot).
 */
export function keeps(bot) {
  const keep = new Map(), add = (id, n) => keep.set(id, Math.max(keep.get(id) || 0, n));
  const level = bot.stats.level || 1, sup = supplies(bot);
  for (const id of HP_POTIONS) add(id, Math.round(sup.want * 1.5));
  for (const id of MP_POTIONS) add(id, sup.mp ? 150 : 30);
  const recs = bot.quests || {};
  for (const q of botQuests()) {
    const started = recs[q.id]?.status === 1, could = !recs[q.id] && level >= q.lvmin - 2 && level <= q.lvmin + 15;
    if (started || could) for (const i of q.items) add(i.id, i.count);
  }
  for (const g of bot.memory?.goals || []) if (!g.got) add(g.id, 1);
  for (const id of TOWN_SCROLLS) add(id, 3);
  for (const tab of [1, 2, 4]) for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) {
    if (!it || Number(slot) <= 0) continue;
    // (ammunition: what its weapons shoot, all of it; arrows a thief picked up go, as a player's would)
    if ((isAmmoId(it.id) && shootsAmmo(bot, it.id)) || recently(bot.def.lastBought, it.id)) add(it.id, 1e9);
    if (tab === 1 && willWear(bot, it)) add(it.id, 1);
  }
  // (game sets, and what makes one while it has none)
  if (bot.count) gameKeeps(bot, add);
  return keep;
}

/** A piece in its bag it will wear soon: one it can wear within five levels that beats what it wears there. */
function willWear(bot, it) {
  const e = equipInfo(it.id), pos = posOf(it.id), level = bot.stats.level || 1;
  if (!e || pos === null || e.lv > level + 5 || !canWear(bot, e, Math.max(level, e.lv), { ...bot.stats, str: 999, dex: 999, int: 999, luk: 999 })) return false;
  const cur = bot.inventory?.equipped?.[pos];
  return worth(bot, it, e) > (cur ? worth(bot, cur) : 0) + 1;
}

/** Whether it would take an item in a trade: something it wants (see wanted), or gear it will wear soon that beats what it wears. */
export function wouldWant(bot, id) {
  return wanted(bot).some((g) => g.id === id) || (Math.floor(id / 1000000) === 1 && willWear(bot, { id }));
}
/** How many of an item it can spare: what it has, less what it keeps (see keeps). */
export const spare = (bot, id) => Math.max(0, (bot.count?.(id) || 0) - (keeps(bot).get(id) || 0));

/** What a bot has worth selling and no use for: [{ id, qty, value (each) }], what it keeps (see keeps) held back. */
export function sellable(bot) {
  const out = [], keep = keeps(bot);
  for (const tab of [1, 2, 4]) {
    const counts = new Map();
    for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) if (it && Number(slot) > 0) counts.set(it.id, (counts.get(it.id) || 0) + (it.qty || 1));
    for (const [id, n] of counts) {
      const g = good(id);
      // (stars and bullets: a store takes the ones it doesn't throw or fire, whole sets; to players they are no stock)
      if (!g || [207, 233].includes(Math.floor(id / 10000))) continue;
      const qty = Math.max(0, n - (keep.get(id) || 0));
      if (qty > 0 && g.value * qty >= 1000) out.push({ id, qty, value: g.value });
    }
  }
  return out;
}
/** What all of that is worth. */
export const stockValue = (bot) => sellable(bot).reduce((s, x) => s + x.qty * x.value, 0);

/**
 * What a bot needs or wants, and so would buy: its potions when down to half of what it likes, mana potions for a
 * magician running low, what its started quests still ask for, and the gear it works toward. Never something it
 * sold in the last day (potions aside: those get used up). Nothing bought just to sell again.
 */
export function wanted(bot) {
  const ids = new Set(), sup = supplies(bot);
  const count = (list) => list.reduce((n, id) => n + (bot.count?.(id) || 0), 0);
  if (bot.inventory && count(HP_POTIONS) < sup.want * 0.5) ids.add(sup.hp);
  if (bot.inventory && sup.mp && count(MP_POTIONS) < 40) ids.add(sup.mp);
  const recs = bot.quests || {};
  for (const q of botQuests()) if (recs[q.id]?.status === 1) for (const i of q.items) if ((bot.count?.(i.id) || 0) < i.count) ids.add(i.id);
  for (const g of bot.memory?.goals || []) if (!g.got) ids.add(g.id);
  return [...ids].filter((id) => USED_UP.has(id) || !recently(bot.def.lastSold, id)).map(good).filter(Boolean);
}

/** An ad heard in the Free Market ("S>Elixirs 2k ea@@@", "B>Black Crystal Ore 40k"): { side, id, price } or null. */
export function parseAd(text) {
  const m = String(text).replace(/@+/g, ' ').trim().match(/^([SB])\s*>\s*(.+?)\s*$/i);
  if (!m) return null;
  let rest = m[2].replace(/\b(pm|me|offers?|ea|each|cheap|fast|plz|pls)\b/gi, ' ').trim();
  const p = rest.match(/([\d.]+)\s*(k|m|mil)?\s*$/i);
  let price = 0;
  if (p) { price = Math.round(Number(p[1]) * (/k/i.test(p[2] || '') ? 1000 : p[2] ? 1000000 : 1)); rest = rest.slice(0, p.index).trim(); }
  rest = rest.replace(/\bx\s*\d+\b/gi, ' ').trim();
  // (the way players write it first: "1h Sword ATT 60%", "Elixirs"; then the item's own name)
  const low = rest.toLowerCase(), known = GOODS.find((g) => low === g.ad.toLowerCase() || low.includes(g.ad.toLowerCase()));
  const id = known?.id || findItem(rest);
  return id ? { side: m[1].toUpperCase(), id, price } : null;
}

/**
 * A shop's title from what it stocks, as players name theirs: the kind most of the goods' worth is in (pots, scrolls,
 * ores, equips), the two biggest kinds, or the best piece by the name players call it; null with nothing to sell.
 */
export function shopTitle(bot) {
  const goods = sellable(bot);
  if (!goods.length) return null;
  const kindOf = (id) => { const t = Math.floor(id / 10000); return Math.floor(id / 1000000) === 1 ? 'equips' : t === 200 || t === 201 || t === 202 ? 'pots' : t === 204 ? 'scrolls' : t === 401 || t === 402 ? 'ores' : 'etc'; };
  const worth = new Map();
  for (const g of goods) worth.set(kindOf(g.id), (worth.get(kindOf(g.id)) || 0) + g.qty * g.value);
  const kinds = [...worth].sort((a, b) => b[1] - a[1]), total = kinds.reduce((s, k) => s + k[1], 0);
  const best = goods.reduce((a, g) => (g.value > a.value ? g : a)), ad = good(best.id)?.ad || '';
  const BY = { pots: ['cheap pots!!', 'pots cheap', 'pots pots pots', 'all kinds of pots'], scrolls: ['scrolls cheap', 'scrolls inside', 'scrolls n stuff', 'good scrolls'],
    ores: ['ores ores ores', 'ores cheap', 'ores n jewels', 'cheap ores'], equips: ['equips cheap', 'good equips', 'gear for sale', 'cheap equips'], etc: ['etc cheap', 'selling etc', 'monster drops cheap'] };
  const r = Math.random();
  // (a piece worth most of the shop: named, when its name is short enough for a title)
  if (ad && ad.length <= 15 && best.value * best.qty >= total * 0.4 && r < 0.6) return pick([`${ad} cheap`, `selling ${ad}`, `${ad} n more`, `${ad} inside`]).slice(0, 22);
  if (kinds.length > 1 && kinds[1][1] >= total * 0.25 && r < 0.8) return `${kinds[0][0]} n ${kinds[1][0]}${Math.random() < 0.4 ? ' cheap' : ''}`;
  return pick(BY[kinds[0][0]] || ['selling stuff', 'good prices']);
}

/** A price as the Free Market writes it: 1.5k, 400k, 1.2m. */
export function priceWords(n) {
  if (n >= 1000000) return `${+(n / 1000000).toFixed(n % 1000000 ? 1 : 0)}m`;
  if (n >= 1000) return `${+(n / 1000).toFixed(n % 1000 && n < 10000 ? 1 : 0)}k`;
  return String(n);
}
/**
 * The run of @s players put after a line they call out again and again ("J>KPQ@@@@", "S>Elixirs 2k ea@@@@@@"): the game
 * won't take the same line twice running, so each time a different number of them than the bot's last.
 */
export function ats(bot, least = 3, most = 12) {
  let n;
  do n = least + Math.floor(Math.random() * (most - least + 1)); while (n === bot?.lastAts && most > least);
  if (bot) bot.lastAts = n;
  return '@'.repeat(n);
}
export const FM_ROOMS = Array.from({ length: 22 }, (_, i) => 910000001 + i);
export const isFm = (map) => map >= 910000000 && map <= 910000022;
export const roomNumber = (map) => map - 910000000;
export const ENTRANCE = 910000000;
/** Where in the Free Market, as players say it: "fm entrance", "fm 3". */
export const fmPlace = (map) => (map === ENTRANCE ? 'fm entrance' : `fm ${roomNumber(map)}`);


/**
 * The board: each merchant's standing offers and wants, and the matching of one with another. An ad is
 * { bot, side 'S' | 'B', id, qty, price (each) }.
 */
export class MarketBoard {
  constructor(service) { this.service = service; this.ads = new Map(); this.busy = new Set(); }

  /**
   * A line a merchant calls out, and its ad on the board: something it really has to sell, or something it wants and
   * can pay for, priced from what the market has been paying (a little more when prices are rising).
   */
  advertise(bot) {
    const sells = sellable(bot), wants = wanted(bot).filter((g) => purse(bot, g.id) >= g.value);
    const side = sells.length && (!wants.length || Math.random() < 0.65) ? 'S' : wants.length ? 'B' : null;
    if (!side) return null;
    const pickd = pick(side === 'S' ? sells : wants), g = good(pickd.id), { trend } = priceOf(g.id);
    const lean = Math.min(1.15, Math.max(0.9, trend));
    const price = round(g.value * lean * (side === 'S' ? rand(1.0, 1.25) : rand(0.8, 1.0)));
    const qty = side === 'S' ? (g.set ? 1 : Math.min(pickd.qty, Math.max(1, Math.round(rand(10, 100))))) : (g.set ? 1 : Math.max(1, Math.min(Math.round(rand(5, 50)), Math.floor(purse(bot, g.id) / price))));
    const ad = { bot: bot.id, name: bot.name, side, id: g.id, qty, price, map: bot.map?.id, channel: bot.channel, at: Date.now() };
    this.ads.set(`${bot.id}:${side}:${g.id}`, ad);
    const each = g.value < 100000 && qty > 1 ? ' ea' : '';
    const lines = side === 'S'
      ? [`S>${g.ad} ${priceWords(price)}${each}`, `S>${g.ad}${qty > 1 && !g.set ? ` x${qty}` : ''} ${priceWords(price)}${each}`, `S>${g.ad} pm offers`]
      : [`B>${g.ad}`, `B>${g.ad} ${priceWords(price)}${each}`, `B>${g.ad} pm me`];
    setTimeout(() => this.match(ad), rand(4000, 12000));
    // (the line, then its @s: a different number of them than its last ad)
    return pick(lines).slice(0, 60) + ats(bot, 4, 9);
  }

  /** Whether a bot is free to deal (not in one already, not in a trade window). */
  free(bot) { return bot?.state === 'online' && !this.busy.has(bot.id) && !bot.trade.room; }

  /**
   * Someone to answer an ad among the other merchants in the Free Market on its channel: for a want, one who has the
   * item; for an offer, one who wants it. Each has a price it won't go past (a seller's lowest, a buyer's highest,
   * near what the item is worth); when those meet, they settle between them and the deal starts.
   */
  match(ad) {
    const me = this.service.bots.get(ad.bot), g = good(ad.id);
    if (!g || !this.free(me) || Math.random() < 0.25) return;   // (not every call gets an answer)
    const others = [...this.service.bots.values()].filter((b) => b !== me && b.def.role === 'merchant' && this.free(b) && isFm(b.map?.id ?? 0) && b.channel === me.channel);
    const cands = (ad.side === 'B' ? others.filter((b) => sellable(b).some((x) => x.id === ad.id)) : others.filter((b) => wanted(b).some((x) => x.id === ad.id))).sort(() => Math.random() - 0.5);
    for (const them of cands) {
      const [buyer, seller] = ad.side === 'B' ? [me, them] : [them, me];
      // (each side's limit near what the market has been paying, or what its ad said)
      const lowest = ad.side === 'S' ? Math.min(ad.price, g.value) * rand(0.85, 1.0) : g.value * rand(0.85, 1.05);
      const highest = ad.side === 'B' ? Math.max(ad.price, g.value) * rand(1.0, 1.15) : g.value * rand(0.95, 1.15);
      if (highest < lowest) continue;
      const step = g.value >= 10000 ? 1000 : 10, price = Math.max(step, Math.round((lowest + highest) / 2 / step) * step);
      const want = ad.side === 'B' ? ad.qty : g.set ? 1 : Math.round(rand(5, 60));
      const qty = Math.min(want, sellable(seller).find((x) => x.id === ad.id)?.qty || 0, Math.floor(buyer.meso / price));
      if (qty < 1) continue;
      this.deal(buyer, seller, ad.id, qty, price);
      return;
    }
  }

  /**
   * One deal between two merchants: the buyer whispers, the seller answers with its room, the buyer goes there and the
   * seller opens the trade window; each side's trade desk knows the deal.
   */
  deal(buyer, seller, id, qty, price) {
    const g = good(id), total = qty * price;
    this.busy.add(buyer.id); this.busy.add(seller.id);
    const done = () => { this.busy.delete(buyer.id); this.busy.delete(seller.id); this.ads.delete(`${buyer.id}:B:${id}`); this.ads.delete(`${seller.id}:S:${id}`); };
    buyer.log(`market: buying ${qty} ${g.ad} from ${seller.name} for ${total}`);
    buyer.whisper(seller.name, pick([`ill buy ur ${g.ad} ${priceWords(price)}${qty > 1 ? ' ea' : ''}`, `still selling ${g.ad}?`, `${g.ad} for ${priceWords(total)}?`]));
    setTimeout(() => {
      if (seller.state !== 'online' || buyer.state !== 'online') return done();
      const room = seller.map?.id;
      seller.whisper(buyer.name, buyer.map?.id === room ? pick(['sure', 'k sec', 'ya', 'sure opening trade']) : pick([`sure im in ${fmPlace(room)}`, `ya come ${fmPlace(room)}`, `k ${fmPlace(room)}`]));
      seller.trade.agreeParsed(buyer.name, { meso: 0, items: [{ id, qty }] }, { meso: total, items: [] }, { open: true, minutes: 4 });
      buyer.trade.agreeParsed(seller.name, { meso: total, items: [] }, { meso: 0, items: [{ id, qty }] }, { open: false, minutes: 4 });
      buyer.brain.meetSeller?.(seller.name, room);
      setTimeout(done, 4 * 60000);
      seller.trade.onEnd = buyer.trade.onEnd = (ok) => { if (ok) done(); };
    }, rand(3000, 9000));
  }
}
