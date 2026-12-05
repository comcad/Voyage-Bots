/**
 * What things go for, as the bots learn it: every price they see (a trade done, a shop's price, an ad called out in
 * the Free Market by anyone, a store's price) noted with its weight and when, and an item's price worked out from the
 * recent ones (newer and surer ones counting for more). Kept in data/prices.json, so the market's memory outlives a
 * restart. Before anything is seen, a guess from what the game says an item is worth.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { itemInfo } from './items.mjs';
import { writeWhole } from '../files.mjs';

const FILE = path.join(config.data, 'prices.json');
const KEEP = 40;                       // the last so many prices of an item
const HALF_LIFE = 3 * 24 * 3600000;    // a price counts half as much after three days
/** How sure each kind of sighting is. */
export const WEIGHT = { trade: 1, shop: 0.7, bought: 1, ad: 0.25, store: 0.15 };

let book = null, dirty = false, timer = null;
function load() {
  if (book) return book;
  try { book = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { book = {}; }
  return book;
}
function save() {
  dirty = true;
  if (timer) return;
  timer = setTimeout(() => { timer = null; if (!dirty) return; dirty = false; try { writeWhole(FILE, JSON.stringify(book)); } catch { /* next time */ } }, 5000);
}

/** A price seen for one of an item (mesos each), and how it was seen. */
export function notePrice(id, each, kind = 'ad') {
  id = Number(id); each = Math.round(Number(each));
  if (!id || !(each > 0) || each > 2e9) return;
  const b = load(), list = (b[id] ??= []);
  list.push([each, WEIGHT[kind] ?? 0.25, Date.now()]);
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
  save();
}

/** What the game data says an item is worth, before the market has a say: a few times what a store pays. */
export function baseValue(id) {
  const i = itemInfo(id), tab = Math.floor(id / 1000000), p = i.price || 1;
  if (tab === 2 && Math.floor(id / 10000) === 204) return 50000;   // a scroll the market hasn't priced yet
  if (tab === 1) return Math.max(1000, p * 3);
  return Math.max(1, Math.round(p * (tab === 4 ? 6 : 2.2)));
}

/**
 * An item's price now (mesos each): the recent prices weighed by how sure and how fresh, or the game data's guess.
 * `trend` is how the newer half compares with the older (1.1: up a tenth). `seen`: how many prices it rests on.
 */
export function priceOf(id) {
  const list = load()[Number(id)] || [], now = Date.now();
  if (!list.length) return { each: baseValue(id), trend: 1, seen: 0 };
  let sum = 0, w = 0;
  for (const [p, wt, at] of list) { const f = wt * Math.pow(0.5, (now - at) / HALF_LIFE); sum += p * f; w += f; }
  const half = Math.floor(list.length / 2);
  const avg = (xs) => xs.reduce((s, x) => s + x[0], 0) / Math.max(1, xs.length);
  const trend = list.length >= 6 ? avg(list.slice(half)) / Math.max(1, avg(list.slice(0, half))) : 1;
  return { each: Math.max(1, Math.round(w ? sum / w : baseValue(id))), trend, seen: list.length };
}
export const valueOf = (id) => priceOf(id).each;
