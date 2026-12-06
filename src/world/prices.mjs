/**
 * What things go for, as the bots learn it: every price they see (a trade done, a shop's price, an ad called out in
 * the Free Market by anyone, a store's price) noted with its weight and when, and an item's price worked out from the
 * recent ones (newer and surer ones counting for more). Kept in data/prices.json, so the market's memory outlives a
 * restart. Before anything is seen: the market guide's price where it has one (data/price-guide.json, made by
 * tools/owlrepo-import.mjs from players' searches of an old-school server's Free Market), else a guess from what the
 * game says an item is worth.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';
import { itemInfo } from './items.mjs';
import { writeWhole } from '../files.mjs';

const FILE = path.join(config.data, 'prices.json');
const GUIDE = path.join(config.data, 'price-guide.json');
const KEEP = 40;                       // the last so many prices of an item
const HALF_LIFE = 3 * 24 * 3600000;    // a price counts half as much after three days
/** How sure each kind of sighting is. */
export const WEIGHT = { trade: 1, shop: 0.7, bought: 1, ad: 0.25, store: 0.15 };

let guide = null, guideLooked = 0, guideMtime = 0;
/** The market guide's { each, low, listed, date } for an item, or null (looked at again a minute after it changes). */
export function guideOf(id) {
  const now = Date.now();
  if (now - guideLooked > 60000) {
    guideLooked = now;
    try { const m = fs.statSync(GUIDE).mtimeMs; if (m !== guideMtime) { guide = JSON.parse(fs.readFileSync(GUIDE, 'utf8')); guideMtime = m; } } catch { /* none yet */ }
  }
  return guide?.items?.[id] || null;
}

let book = null, dirty = false, timer = null;
function load() {
  if (book) return book;
  try { book = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { book = {}; }
  // (prices that ran away - far past what the game says a thing is worth - left out, as no one pays them; and for an
  // item the guide prices, what the bots saw before the guide came, when they went by the game's far too low guess)
  for (const [id, list] of Object.entries(book)) {
    const g = guideOf(Number(id)), since = g ? guide.madeAt || 0 : 0;
    const keep = list.filter(([p, , at]) => p >= floorOf(Number(id)) && p <= capOf(Number(id)) && (at || 0) >= since);
    if (keep.length !== list.length) { dirty = true; if (keep.length) book[id] = keep; else delete book[id]; }
  }
  if (dirty) save();
  return book;
}
function save() {
  dirty = true;
  if (timer) return;
  timer = setTimeout(() => { timer = null; if (!dirty) return; dirty = false; try { writeWhole(FILE, JSON.stringify(book)); } catch { /* next time */ } }, 5000);
}

/**
 * The most an item goes for as the market's memory takes it: ten times the guide's price, or without one thirty times
 * what the game says it is worth (a hundred for gear, two hundred for a scroll). Past that a price has run away, each
 * asking more than the last asked, and no one pays it. And the least: a fifth of the guide's, else a twentieth.
 */
function capOf(id) {
  const g = guideOf(id);
  if (g) return g.each * 10;
  const tab = Math.floor(id / 1000000), b = baseValue(id);
  return b * (tab === 2 && Math.floor(id / 10000) === 204 ? 200 : tab === 1 ? 100 : 30);
}
const floorOf = (id) => { const g = guideOf(id); return Math.max(1, Math.floor(g ? g.each / 5 : baseValue(id) / 20)); };

/** A price seen for one of an item (mesos each), and how it was seen. */
export function notePrice(id, each, kind = 'ad') {
  id = Number(id); each = Math.round(Number(each));
  if (!id || !(each > 0) || each > 2e9 || each > capOf(id) || each < floorOf(id)) return;
  const b = load(), list = (b[id] ??= []);
  // (one far over what it goes for now is someone's wishful asking, not the market)
  if (list.length >= 3 && each > priceOf(id).each * 4) return;
  list.push([each, WEIGHT[kind] ?? 0.25, Date.now()]);
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
  save();
}

/**
 * What an item is worth before the bots' own market has a say: the guide's price, else a guess from the game data, a
 * few times what a store pays (for gear, more the higher its level: a store gives next to nothing for any of it).
 */
export function baseValue(id) {
  const g = guideOf(id);
  if (g) return g.each;
  const i = itemInfo(id), tab = Math.floor(id / 1000000), p = i.price || 1;
  if (tab === 2 && Math.floor(id / 10000) === 204) return 50000;   // a scroll the market hasn't priced yet
  if (tab === 1) return Math.max(1000, p * 3, (i.reqLevel || 0) ** 2 * 40);
  return Math.max(1, Math.round(p * (tab === 4 ? 6 : 2.2)));
}

/**
 * An item's price now (mesos each): the recent prices weighed by how sure and how fresh, or the guide's or the game
 * data's. `trend` is how the newer half compares with the older (1.1: up a tenth). `seen`: how many prices it rests
 * on. `known`: whether anyone has a price for it (seen, or in the guide).
 */
export function priceOf(id) {
  const list = load()[Number(id)] || [], now = Date.now(), known = list.length > 0 || !!guideOf(Number(id));
  if (!list.length) return { each: baseValue(id), trend: 1, seen: 0, known };
  let sum = 0, w = 0;
  for (const [p, wt, at] of list) { const f = wt * Math.pow(0.5, (now - at) / HALF_LIFE); sum += p * f; w += f; }
  const half = Math.floor(list.length / 2);
  const avg = (xs) => xs.reduce((s, x) => s + x[0], 0) / Math.max(1, xs.length);
  const trend = list.length >= 6 ? avg(list.slice(half)) / Math.max(1, avg(list.slice(0, half))) : 1;
  const each = Math.round(w ? sum / w : baseValue(id));
  return { each: Math.max(floorOf(Number(id)), Math.min(capOf(Number(id)), each)), trend, seen: list.length, known };
}
export const valueOf = (id) => priceOf(id).each;
