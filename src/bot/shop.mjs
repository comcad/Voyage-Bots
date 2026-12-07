/**
 * Shopping at a town's store between hunts, as players do: the monster drops it has no use for sold (and gear it
 * picked up but doesn't wear), then potions and its weapon's ammunition bought with what it has. Each request waits
 * for the store's answer before the next, with a person's pause between.
 */
import { itemInfo } from '../world/items.mjs';
import { notePrice } from '../world/prices.mjs';
import { townsFrom } from '../world/training.mjs';
import { storeItems, storeKeepers } from '../world/stores.mjs';
import { keeps as marketKeeps, noteSold, isFm, purse } from './market.mjs';
import { isTownScroll, scrollTown } from '../world/scrolls.mjs';
import { priceOf } from '../world/prices.mjs';
import { pqFor } from '../pq/index.mjs';
import { SHIPS } from '../world/ships.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
/** Kinds of item never dropped as junk: return scrolls, scrolls, skill and mastery books. */
const NEVER_JUNK = new Set([203, 204, 228, 229]);
/** Tickets for the ships and trains: worth their fare to the one carrying them, whatever a store gives for one. */
const TICKETS = new Set(SHIPS.map((s) => s.ticket));

/** Each town's store: the map it is on and its keeper. */
export const STORES = {
  100000000: { map: 100000102, npc: 1011100 },   // Henesys (Luna)
  101000000: { map: 101000002, npc: 1031100 },   // Ellinia (Len)
  102000000: { map: 102000002, npc: 1021100 },   // Perion (Arturo)
  103000000: { map: 103000002, npc: 1051002 },   // Kerning City (Dr. Faymus)
  104000000: { map: 104000002, npc: 1001100 },   // Lith Harbor (Mina)
  // Sleepywood: Mr. Sweatbottom in the Regular Sauna, which the Sleepywood Hotel's receptionist lets one into for 499
  105040300: { map: 105040401, npc: 1061002, via: { map: 105040400, npc: 1061100, pick: 0, cost: 499, name: 'the Regular Sauna' } },
};
const RED = 2000000, ORANGE = 2000001, WHITE = 2000002, BLUE = 2000003;
const POTION_PRICE = { [RED]: 50, [ORANGE]: 160, [WHITE]: 320 };
const HP_KINDS = new Set([2000000, 2000001, 2000002, 2000004, 2000005, 2001000, 2001001, 2001002, 2002000, 2022000, 2022003]);
const MP_KINDS = new Set([2000003, 2000006]);
/** The weapon's ammunition in the stores, by weapon kind (bow, crossbow, claw, gun). */
const AMMO_FOR = { 45: 2060000, 46: 2061000, 47: 2070000, 49: 2330000 };
const isStarOrBullet = (id) => [207, 233].includes(Math.floor(id / 10000));
const isAmmoKind = (id) => [206, 207, 233].includes(Math.floor(id / 10000));
/** How many sets of stars (three) or bullets (two) a player carries; arrows: two stacks. */
const setsOf = (id) => (Math.floor(id / 10000) === 207 ? 3 : 2);
/** A full load of this ammunition, as a player carries it: two stacks of arrows, three sets of stars, two of bullets. */
const loadOf = (id) => setsOf(id) * (itemInfo(id).slotMax || 500);

export const Shopping = (Base) => class extends Base {
  /** The potion of its level: Red to 14, Orange to 34, White after. */
  potionKind() { const lv = this.bot.stats.level || 1; return lv < 15 ? RED : lv < 35 ? ORANGE : WHITE; }
  wantPotions() { return this.bot.def.role === 'helper' || this.bot.def.role === 'leader' ? 150 : 80; }
  /** Mana potions it likes to carry: a magician's for every spell, a few for another's attack skills, none without one. */
  wantMana() { return Math.floor((this.bot.stats.job || 0) / 100) % 10 === 2 ? 50 : this.bot.combat?.skillMp?.() ? 30 : 0; }
  isMage() { return Math.floor((this.bot.stats.job || 0) / 100) % 10 === 2; }
  ammoKind() { const w = this.bot.combat.weapon; return w ? AMMO_FOR[Math.floor(w.id / 10000) % 100] || null : null; }
  /** A full load of what its weapon shoots (0 for one that shoots nothing). */
  fullAmmo() { const a = this.ammoKind(); return a ? loadOf(a) : 0; }

  /**
   * Time to shop: potions or ammunition running low (or the bag nearly full of drops), with mesos to spend; not for a
   * while after a trip that didn't get to the store.
   */
  needsShopping() {
    const bot = this.bot, c = bot.combat;
    if ((bot.meso || 0) < 300 || !bot.inventory || Date.now() < (bot.noShopUntil || 0)) return false;
    const ammo = c.ammoCount();
    // (a magician out of mana potions too: with none, it has nothing to fight with; another with attack skills when it
    // has none left and the mesos for a few, as a player tired of plain swings goes for more)
    // (ammunition under a third of a full load: a player keeps it topped up, not shooting down to the last few)
    return c.potionCount() < this.wantPotions() * 0.25 || (ammo !== null && ammo < this.fullAmmo() * 0.3) || bot.freeSlots(4) < 3 || (this.isMage() && c.manaCount() < 5)
      || (this.wantMana() > 0 && c.manaCount() === 0 && purse(bot) >= 2000 && Date.now() - (bot.manaTripAt || 0) > 20 * 60000);
  }
  /**
   * Before a party quest, where there is no store: short of potions (under half of what it likes to carry) or of
   * ammunition, with mesos to spend.
   */
  lowForPq() {
    const bot = this.bot, c = bot.combat, ammo = c.ammoCount();
    if ((bot.meso || 0) < 300 || !bot.inventory || Date.now() < (bot.noShopUntil || 0)) return false;
    return c.potionCount() < this.wantPotions() * 0.5 || (ammo !== null && ammo < this.fullAmmo() * 0.6) || this.needsShopping();
  }
  /** So low it should stop hunting and go now (a magician with no mana potions and too little MP for a spell too). */
  outOfSupplies() {
    const c = this.bot.combat, ammo = c.ammoCount(), spell = this.isMage() ? c.skillMp() : null;
    return c.potionCount() < 5 || (ammo !== null && ammo < 30) || (spell !== null && c.manaCount() < 1 && (this.bot.stats.mp || 0) < spell);
  }

  /**
   * The store to go to: the potion store of the nearest town it can walk to (this one, when it is in a town), or null
   * when it can walk to none.
   */
  storeFor() {
    const bot = this.bot;
    for (const t of townsFrom(this.map.id, this.keepAway?.() || this.settings.keepOut || [], bot.def.fmFrom)) {
      if (STORES[t.id]) return STORES[t.id];
      const k = storeKeepers().find((s) => s.town === t.id && storeItems().get(s.npc)?.some((r) => HP_KINDS.has(r.id)));
      if (k) return { map: k.map, npc: k.npc };
    }
    return null;
  }

  /**
   * What it carries that is no use to it and worth next to nothing: of an item worth under `cheap` mesos (1: nothing at
   * all) to a store and to players alike, what is over what it keeps (for its quests, its potions and
   * ammunition, the gear it works toward). Use and etc items only; whole stacks first, the cheapest first.
   * [{ tab, slot, id, qty }]
   */
  junk(cheap = 1) {
    const bot = this.bot, keep = marketKeeps(bot), out = [];
    for (const tab of [2, 4]) {
      const stacks = new Map();
      for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) {
        if (!it || Number(slot) <= 0) continue;
        if (!stacks.has(it.id)) stacks.set(it.id, []);
        stacks.get(it.id).push({ slot: Number(slot), qty: it.qty || 1 });
      }
      for (const [id, list] of stacks) {
        // (scrolls and skill books are worth something to someone, whatever a store gives for them; anything else is
        // worth what a store gives or what players pay for it, whichever is more)
        const info = itemInfo(id), pr = priceOf(id), each = Math.max(info.price || 0, pr.known ? pr.each : 0);
        if (info.cash || info.quest || NEVER_JUNK.has(Math.floor(id / 10000)) || TICKETS.has(id)) continue;
        let over = list.reduce((n, s) => n + s.qty, 0) - (keep.get(id) || 0);
        for (const s of list.sort((a, b) => a.qty - b.qty)) {
          const qty = Math.min(s.qty, over);
          if (qty <= 0) break;
          if (each * qty < cheap) out.push({ tab, slot: s.slot, id, qty, whole: qty === s.qty, worth: each * qty });
          over -= qty;
        }
      }
    }
    return out.sort((a, b) => (b.whole - a.whole) || (a.worth - b.worth));
  }
  /**
   * Its bag cleared of junk, as a player clears theirs: dropped where it stands, a few stacks a moment apart (not in
   * the Free Market or a party quest), and not picked up again (combat.drops).
   */
  *dropJunk(most = 6, cheap = 1) {
    const bot = this.bot, b = this.body;
    if (!this.map || isFm(this.map.id) || pqFor(this.map.id)) return 0;
    const list = this.junk(cheap).slice(0, most);
    if (!list.length) return 0;
    let u = 0; while ((!b.fh || b.ladder) && u < 2) u += yield {};
    if (!b.fh) return 0;
    bot.setActivity('clearing out its bag');
    const names = [];
    bot.junked ??= new Map();
    for (const j of list) {
      b.flush();
      bot.ch?.moveItem(j.tab, j.slot, 0, j.qty);
      bot.junked.set(j.id, Date.now() + 10 * 60000);
      names.push(`${j.qty > 1 ? `${j.qty} ` : ''}${itemInfo(j.id).name}`);
      yield* this.wait(rand(0.6, 1.4));
    }
    bot.log(`dropped what it had no use for: ${names.join(', ')}`);
    return list.length;
  }

  /**
   * Room in a tab of its bag for what a party quest has it carry (coupons, passes), as a player makes room before or
   * during one: whole stacks dropped where it stands, the cheapest first (what a store or players give for them,
   * whichever is more), what it keeps for its quests and goals last; never a quest's or cash item, a scroll or book,
   * a ticket, or `spare` (the ids the stage itself needs). A full etc tab took every coupon and pass: the server
   * hands nothing over to a full bag. True when `want` slots are free.
   */
  *makeRoom(tab = 4, want = 1, what = 'what it needs', spare = []) {
    const bot = this.bot, b = this.body;
    if (bot.freeSlots(tab) >= want) return true;
    if (!this.map || isFm(this.map.id)) return false;
    let u = 0; while ((!b.fh || b.ladder) && u < 2) u += yield {};
    const keep = marketKeeps(bot), names = [];
    bot.junked ??= new Map();
    for (let n = 0; n < 6 && bot.freeSlots(tab) < want; n++) {
      let best = null;
      for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) {
        // (nor a party quest's own items, 4001xxx: passes, coupons, pieces, keys)
        if (!it || Number(slot) <= 0 || spare.includes(it.id) || (it.id >= 4001000 && it.id < 4002000)) continue;
        const info = itemInfo(it.id);
        if (info.cash || info.quest || NEVER_JUNK.has(Math.floor(it.id / 10000)) || TICKETS.has(it.id)) continue;
        const pr = priceOf(it.id), worth = Math.max(info.price || 0, pr.known ? pr.each : 0) * (it.qty || 1), kept = keep.has(it.id) ? 1 : 0;
        if (!best || kept < best.kept || (kept === best.kept && worth < best.worth)) best = { slot: Number(slot), id: it.id, qty: it.qty || 1, worth, kept };
      }
      if (!best) break;
      b.flush();
      bot.ch?.moveItem(tab, best.slot, 0, best.qty);
      bot.junked.set(best.id, Date.now() + 10 * 60000);
      names.push(`${best.qty > 1 ? `${best.qty} ` : ''}${itemInfo(best.id).name}`);
      // (the slot empties when the server's answer comes)
      for (let t = 0; t < 1 && bot.inventory?.[tab]?.[best.slot]?.id === best.id; ) t += yield {};
      for (let t = 0, w = rand(0.5, 1.1); t < w; ) t += yield {};
    }
    if (names.length) bot.log(`made room in its bag for ${what}: dropped ${names.join(', ')}`);
    return bot.freeSlots(tab) >= want;
  }

  /**
   * To the store, the selling and the buying, and out again. True when it got to shop. `etcRoom`: before a party quest,
   * where a full etc tab takes no coupon or pass, its cheapest goods sold there too until that many slots are free.
   */
  *restock({ etcRoom = 0 } = {}) {
    const bot = this.bot, store = this.storeFor();
    // (no store to get to, or one it couldn't reach: not tried again for a while)
    const later = () => { bot.noShopUntil = Date.now() + rand(8, 15) * 60000; return false; };
    if (!store) { bot.log('no store it can walk to from here', 'warn'); return later(); }
    bot.setActivity('going shopping');
    if (!(yield* this.openStore(store))) return later();
    bot.setActivity('shopping');
    const rows = this.shop.rows, meso0 = bot.meso;
    for (const r of rows) if (r.price > 0 && !r.unitPrice) notePrice(r.id, r.price, 'store');
    let sold = 0, bought = 0;
    yield* this.wait(rand(1, 2.5));   // (looking it over)

    // selling: drops, gear and ammunition in the bag it has no use for (what it keeps, up to what it keeps of it, stays:
    // what its quests ask for, gear it works toward or will wear soon, what its weapons shoot, anything it bought in
    // the last day)
    const keep = marketKeeps(bot), kept = new Map();
    for (const tab of [4, 1, 2]) {
      for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) {
        if (!it || Number(slot) <= 0) continue;
        const info = itemInfo(it.id);
        if (!info.price || info.quest || info.cash) continue;
        if (tab === 4 && Math.floor(it.id / 1000) !== 4000) continue;   // (monster drops only, not ores or quest items)
        if (tab === 2 && !isAmmoKind(it.id)) continue;   // (of its use items, only stars and bullets it doesn't shoot)
        const have = it.qty || 1, room = Math.max(0, (keep.get(it.id) || 0) - (kept.get(it.id) || 0));
        const qty = have - Math.min(have, room);
        kept.set(it.id, (kept.get(it.id) || 0) + Math.min(have, room));
        if (qty > 0 && (yield* this.shopDo(() => bot.ch?.shopSell(Number(slot), it.id, qty))) === 8) { sold++; noteSold(bot, it.id); }
      }
    }
    // (room for a party quest's coupons and passes: its cheapest goods, whole stacks, sold until it has the room - the
    // least worth first, what the market keeps for it last; never a quest's, a scroll, a book or a ticket)
    for (let n = 0; etcRoom && n < 8 && bot.freeSlots(4) < etcRoom; n++) {
      let best = null;
      for (const [slot, it] of Object.entries(bot.inventory?.[4] || {})) {
        if (!it || Number(slot) <= 0) continue;
        const info = itemInfo(it.id);
        if (!info.price || info.quest || info.cash || NEVER_JUNK.has(Math.floor(it.id / 10000)) || TICKETS.has(it.id)) continue;
        const pr = priceOf(it.id), worth = Math.max(info.price || 0, pr.known ? pr.each : 0) * (it.qty || 1), kp = keep.has(it.id) ? 1 : 0;
        if (!best || kp < best.kp || (kp === best.kp && worth < best.worth)) best = { slot: Number(slot), id: it.id, qty: it.qty || 1, worth, kp };
      }
      if (!best || (yield* this.shopDo(() => bot.ch?.shopSell(best.slot, best.id, best.qty))) !== 8) break;
      sold++; noteSold(bot, best.id);
      for (let t = 0; t < 1 && bot.inventory?.[4]?.[best.slot]?.id === best.id; ) t += yield {};
    }

    // buying: potions to what it wants, mana potions for a magician, then its ammunition
    const buy = function* (self, id, want) {
      const row = rows.find((r) => r.id === id && r.price > 0);
      if (!row || want <= 0) return 0;
      const info = itemInfo(id), per = Math.max(1, info.slotMax || 100);
      let got = 0;
      while (got < want) {
        const budget = Math.floor((bot.meso - 200) / row.price);
        const qty = Math.min(per, want - got, budget);
        if (qty < 1 || !bot.fits(id, qty, info)) break;
        if ((yield* self.shopDo(() => bot.ch?.shopBuy(row.row, id, qty, row.price))) !== 0) break;
        got += qty;
      }
      return got;
    };
    // (its potion if this store sells it, else the one here nearest it in price)
    const pref = this.potionKind(), hpRows = rows.filter((r) => HP_KINDS.has(r.id) && r.price > 0);
    const hp = hpRows.some((r) => r.id === pref) || !hpRows.length ? pref
      : hpRows.reduce((a, b) => (Math.abs(b.price - POTION_PRICE[pref]) < Math.abs(a.price - POTION_PRICE[pref]) ? b : a)).id;
    const haveHp = [...HP_KINDS].reduce((n, id) => n + bot.count(id), 0);
    bought += yield* buy(this, hp, Math.min(this.wantPotions() - haveHp, Math.floor((bot.meso * 0.5) / (rows.find((r) => r.id === hp)?.price || 50))));
    const ammo = this.ammoKind();
    if (ammo) {
      if (isStarOrBullet(ammo)) {
        // stars and bullets: every set it has that isn't full refilled (any kind its weapon throws or fires), and new
        // sets to a full load
        const kind = Math.floor(ammo / 10000), sets = [];
        for (const [slot, it] of Object.entries(bot.inventory?.[2] || {})) if (it && Number(slot) > 0 && Math.floor(it.id / 10000) === kind) sets.push({ slot: Number(slot), it });
        for (const s of sets) {
          if ((s.it.qty ?? 0) >= (itemInfo(s.it.id).slotMax || 500)) continue;
          if ((yield* this.shopDo(() => bot.ch?.shopRecharge(s.slot))) === 8) bought++;
        }
        const row = rows.find((r) => r.id === ammo && r.price > 0);
        for (let n = sets.length; row && n < setsOf(ammo) && bot.meso > row.price + 200 && bot.freeSlots(2) > 0; n++) {
          if ((yield* this.shopDo(() => bot.ch?.shopBuy(row.row, ammo, 1, row.price))) !== 0) break;
          bought++;
        }
      } else bought += yield* buy(this, ammo, Math.max(0, loadOf(ammo) - (bot.combat.ammoCount() || 0)));
    }
    // mana potions for its attack skills: a magician's spells, and a few for another's skills (a share of its mesos, after its ammunition)
    const mana = this.wantMana();
    if (mana > 0) {
      const haveMp = [...MP_KINDS].reduce((n, id) => n + bot.count(id), 0);
      bought += yield* buy(this, BLUE, Math.min(mana - haveMp, Math.floor((bot.meso * (this.isMage() ? 0.4 : 0.25)) / 200)));
    }
    // return scrolls, with mesos to spare after its potion money: the one back to this town the store sells (two when
    // well off; in Sleepywood the one to come back by), or the Nearest Town one where it sells none to a town
    const scrolls = rows.filter((r) => isTownScroll(r.id) && r.price > 0), townOnes = scrolls.filter((r) => scrollTown(r.id) !== null);
    for (const r of townOnes.length ? townOnes : scrolls) {
      const want = (bot.meso || 0) > 30000 ? 2 : 1, have = bot.count(r.id);
      if (have < want && purse(bot, r.id) >= r.price * (want - have)) bought += yield* buy(this, r.id, want - have);
    }
    yield* this.wait(rand(0.5, 1.5));
    bot.ch?.shopLeave();
    this.shop = null;
    bot.log(`shopped: ${sold} sold, ${bought} bought, mesos ${meso0} -> ${bot.meso}`);
    // (still no mana potion after a trip, as at a store that sells none: not off for one again for a while)
    if (this.wantMana() > 0 && bot.combat.manaCount() === 0) bot.manaTripAt = Date.now();
    // (what no store would take, out of a bag that is filling up)
    if (bot.freeSlots(4) < 6 || bot.freeSlots(2) < 4) yield* this.dropJunk();
    // (nothing it could sell or afford: not back for a while, rather than in and out of the store)
    if (!sold && !bought) bot.noShopUntil = Date.now() + rand(8, 15) * 60000;
    return true;
  }

  /** To a store keeper ({ map, npc }) and its store opened; true once open. */
  *openStore(store) {
    const bot = this.bot;
    // (a store behind an NPC who lets one in: to them, the fee paid in the talk, and on the other side)
    const v = store.via;
    if (v && this.map.id !== store.map) {
      if ((bot.meso || 0) < v.cost + 300) { bot.log(`not enough mesos for ${v.name} (${v.cost})`, 'warn'); return false; }
      if (this.map.id !== v.map && !(yield* this.travel(v.map))) { bot.log('could not get to the store', 'warn'); return false; }
      const keep = this.keepPlan;
      this.keepPlan = true;
      try {
        yield* this.wait(rand(1, 2.5));
        yield* this.talkThrough(v.npc, v.pick);
        for (let t = 0; t < 5 && this.map.id !== store.map;) t += yield {};
      } finally { this.keepPlan = keep; }
      if (this.map.id !== store.map) { bot.log(`could not get into ${v.name}`, 'warn'); return false; }
      bot.log(`paid ${v.cost} mesos for ${v.name}`);
      yield* this.wait(rand(1, 2));
    }
    if (this.map.id !== store.map && !(yield* this.travel(store.map))) { bot.log('could not get to the store', 'warn'); return false; }
    const npc = [...bot.npcs.values()].find((n) => n.id === store.npc);
    if (!npc) return false;
    const near = this.npcSpot(npc);
    yield* this.walk(near.x, near.y, 12, 40);
    yield* this.face(npc.x);
    yield* this.wait(rand(0.6, 1.6));
    this.shop = null;
    bot.ch?.npcTalk(npc.oid, this.body.pos);
    for (let t = 0; !this.shop && t < 5;) t += yield {};
    if (!this.shop) { bot.log('the store did not open', 'warn'); return false; }
    return true;
  }

  /**
   * A trip to the store that sells the piece it works toward, bought there (it goes on a moment later). A store that
   * turns out not to sell it is forgotten for that piece: drops and other players then.
   */
  *buyGear(goal) {
    const bot = this.bot;
    bot.setActivity(`going to buy ${goal.name}`);
    if (!(yield* this.openStore(goal.store))) { goal.tripFailed = Date.now(); bot.memory?.touch(); return false; }
    bot.setActivity(`buying ${goal.name}`);
    const row = this.shop.rows.find((r) => r.id === goal.id && r.price > 0);
    yield* this.wait(rand(1.5, 4));   // (looking it over)
    let ok = false;
    if (row && bot.meso >= row.price && bot.freeSlots(1) > 0) ok = (yield* this.shopDo(() => bot.ch?.shopBuy(row.row, goal.id, 1, row.price))) === 0;
    yield* this.wait(rand(0.5, 1.5));
    bot.ch?.shopLeave();
    this.shop = null;
    if (ok) { bot.log(`bought ${goal.name} for ${row.price} mesos`); bot.wardrobe?.soon(rand(1500, 4000)); }
    else { bot.log(`could not buy ${goal.name} at the store`, 'warn'); goal.store = null; bot.memory?.touch(); }
    return ok;
  }

  /** One request to the open store, and its answer (0 bought, 8 sold or refilled, else refused), then a pause. */
  *shopDo(send) {
    this.shopCode = null;
    send();
    for (let t = 0; this.shopCode === null && t < 3;) t += yield {};
    const code = this.shopCode;
    yield* this.wait(rand(0.35, 0.9));
    return code;
  }
};
