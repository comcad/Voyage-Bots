/**
 * What the game data says about items: names, how many stack in one slot, what a shop pays, and whether one can be
 * traded. Read from the assets (Item/<kind>/<group>.img, Character/<category>/<id>.img, String/*.img) as needed.
 */
import { readAsset } from './maps.mjs';

const KIND = { 2: 'Consume', 3: 'Install', 4: 'Etc', 5: 'Cash' };
const EQUIP_DIRS = ['Accessory', 'Cap', 'Cape', 'Coat', 'Glove', 'Longcoat', 'Pants', 'Ring', 'Shield', 'Shoes', 'Weapon', 'Face', 'Hair'];
const groups = new Map(), equips = new Map();
const pad8 = (id) => String(id).padStart(8, '0');

/** An item's info block from the game data, or {}. */
function rawInfo(id) {
  const tab = Math.floor(id / 1000000);
  if (tab === 1) {
    if (!equips.has(id)) {
      let info = {};
      for (const d of EQUIP_DIRS) { const j = readAsset(`Character/${d}/${pad8(id)}.img.json`); if (j?.info) { info = j.info; break; } }
      equips.set(id, info);
    }
    return equips.get(id);
  }
  const kind = KIND[tab];
  if (!kind) return {};
  const file = `Item/${kind}/${String(Math.floor(id / 10000)).padStart(4, '0')}.img.json`;
  if (!groups.has(file)) groups.set(file, readAsset(file) || {});
  return groups.get(file)[pad8(id)]?.info || {};
}

/** A use item's spec block (what using it does: a return scroll's moveTo, a potion's hp), or {}. */
export function itemSpec(id) {
  const kind = KIND[Math.floor(id / 1000000)];
  if (!kind || kind === 'Install') return {};
  const file = `Item/${kind}/${String(Math.floor(id / 10000)).padStart(4, '0')}.img.json`;
  if (!groups.has(file)) groups.set(file, readAsset(file) || {});
  return groups.get(file)[pad8(id)]?.spec || {};
}

const num = (v, d = 0) => { const n = Number(v?.value ?? v); return Number.isFinite(n) ? n : d; };

/** { name, slotMax, price, unitPrice, reqLevel, tradeBlock, quest, only, cash } for an item. */
export function itemInfo(id) {
  const i = rawInfo(id), tab = Math.floor(id / 1000000);
  return {
    name: itemName(id),
    slotMax: tab === 1 ? 1 : num(i.slotMax, 100),
    price: num(i.price),
    unitPrice: num(i.unitPrice),
    reqLevel: num(i.reqLevel),
    tradeBlock: !!num(i.tradeBlock),
    quest: !!num(i.quest),
    only: !!num(i.only),
    cash: !!num(i.cash),
  };
}

let names = null;
/** Every item's name: id -> name. */
export function allItemNames() {
  if (names) return names;
  names = new Map();
  const add = (o) => { for (const [k, v] of Object.entries(o || {})) if (/^\d+$/.test(k) && v?.name) names.set(Number(k), String(v.name)); };
  add(readAsset('String/Consume.img.json'));
  add(readAsset('String/Ins.img.json'));
  add(readAsset('String/Cash.img.json'));
  add(readAsset('String/Etc.img.json')?.Etc);
  for (const cat of Object.values(readAsset('String/Eqp.img.json')?.Eqp || {})) add(cat);
  // scrolls of one name told apart by their success rate, as players write them ("Scroll for Gun for ATT 60%"): the
  // game's own names leave it to the description, so a 10% and a 60% would read the same in an ad or a deal
  for (const [id, n] of names) {
    if (id < 2040000 || id >= 2050000 || /%/.test(n)) continue;
    const s = num(rawInfo(id).success);
    if (s > 0 && s <= 100) names.set(id, `${n} ${s}%`);
  }
  return names;
}
export function itemName(id) { return allItemNames().get(Number(id)) || `item ${id}`; }

/**
 * The item a name in chat means ("red pots", "20 snail shells", "subi"), among `ids` (what the bot carries) when given,
 * else any: the one whose name holds every word asked for, the shortest name first. null when none fits.
 */
const SHORT = { pot: 'potion', pots: 'potion', potions: 'potion', reds: 'red potion', red: 'red', oranges: 'orange potion', whites: 'white potion', blues: 'blue potion', elixirs: 'elixir', shells: 'shell', caps: 'cap', subis: 'subi', stars: 'subi', arrows: 'arrow' };
export function findItem(words, ids = null) {
  // (a success rate named, "60%": only a scroll of that rate; several of the same name: the first of `ids`)
  const pct = /(\d+)\s*%/.exec(String(words))?.[1];
  const want = String(words).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !/^\d+$/.test(w) && !['the', 'a', 'of', 'some', 'my', 'ur', 'your', 'x'].includes(w))
    .flatMap((w) => (SHORT[w] ? SHORT[w].split(' ') : [w.replace(/s$/, '')]));
  if (!want.length) return null;
  let best = null;
  for (const id of ids ?? allItemNames().keys()) {
    const n = itemName(id).toLowerCase();
    if (!want.every((w) => n.includes(w)) || (pct && !n.includes(`${pct}%`))) continue;
    if (!best || n.length < itemName(best).length) best = id;
  }
  return best;
}
