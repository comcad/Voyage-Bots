/**
 * Market prices from OwlRepo (owlrepo.com), the MapleLegends price guide made from players' Owl of Minerva searches:
 * the items it lists (its sitemap) matched to the game's items by name, each item's page read in turn, slowly (one
 * every few seconds, stopping if the site asks it to), and its recent median price taken. Written to
 * data/price-guide.json, which world/prices.mjs starts each item's price from. Pages already read are kept in
 * data/cache/owlrepo/, so a rerun goes on where the last stopped.
 *   node tools/owlrepo-import.mjs [--dry] [--fresh] [--delay 3]
 *   --dry: only match the names and say how many it would read; --fresh: read every page again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.mjs';
import { readAsset } from '../src/world/maps.mjs';
import { allItemNames } from '../src/world/items.mjs';
import { writeWhole } from '../src/files.mjs';

const SITE = 'https://owlrepo.com';
const UA = 'voyage-price-import/1.0 (private game server; reads each page once)';
const args = process.argv.slice(2), flag = (f) => args.includes(f);
const DELAY = Math.max(2, Number(args[args.indexOf('--delay') + 1]) || 3) * 1000;
const CACHE = path.join(config.data, 'cache', 'owlrepo'), OUT = path.join(config.data, 'price-guide.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A name as the site writes it in an item's address: lower case, letters and digits only, words joined by _. */
export const slugOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().replace(/\s+/g, '_');

/**
 * Every item the game names, by its address name: slug -> [{ id, name }]. Scrolls carry their success rate, as the
 * bots name them and players write them ("Scroll for Claw for ATT 60%"); a mastery book its level, as the site writes
 * it ("[Mastery Book] Maple Warrior" at 20: "Mastery Book 20 Maple Warrior").
 */
function itemsBySlug() {
  const out = new Map(), add = (slug, id, name) => { if (!slug) return; if (!out.has(slug)) out.set(slug, []); out.get(slug).push({ id, name }); };
  const books = readAsset('Item/Consume/0229.img.json') || {};
  for (const [id, name] of allItemNames()) {
    add(slugOf(name), id, name);
    const book = /^\[Mastery Book\]\s*(.+)$/.exec(name), lv = book && Number(books[String(id).padStart(8, '0')]?.info?.masterLevel);
    if (lv) add(slugOf(`Mastery Book ${lv} ${book[1]}`), id, name);
  }
  return out;
}

/** "7k" -> 7000, "1.2m" -> 1200000, "350" -> 350. */
function mesos(s) {
  const m = /^([\d.,]+)\s*([kmb]?)$/i.exec(String(s).trim());
  if (!m) return 0;
  return Math.round(parseFloat(m[1].replace(/,/g, '')) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1));
}
const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

/** An item page's price table: its rows, newest first ({ date, listed, valid, p25, p50, p75 }), and its title. */
function readPage(html) {
  const title = text(/<title>(.*?)<\/title>/s.exec(html)?.[1] || '').replace(/^OwlRepo \| /, '');
  const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
  const rows = [];
  let head = null;
  for (const tr of table.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []) {
    const cells = (tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/g) || []).map(text);
    if (!head) { head = cells.map((c) => c.toLowerCase()); continue; }
    const at = (k) => cells[head.indexOf(k)];
    rows.push({ date: at('date'), listed: Number(at('listed')) || 0, valid: Number(at('valid%')) || 0, p25: mesos(at('p25')), p50: mesos(at('p50')), p75: mesos(at('p75')) });
  }
  return { title, rows: rows.filter((r) => /^\d{4}-\d\d-\d\d$/.test(r.date)).sort((a, b) => b.date.localeCompare(a.date)) };
}

/** The middle of values each counted `w` times. */
function weightedMedian(pairs) {
  const list = pairs.filter(([v, w]) => v > 0 && w > 0).sort((a, b) => a[0] - b[0]);
  const total = list.reduce((s, [, w]) => s + w, 0);
  let run = 0;
  for (const [v, w] of list) { run += w; if (run >= total / 2) return v; }
  return 0;
}

/**
 * An item's price from its rows: the newest searches with enough listings (3 and more, mostly readable), up to eight
 * within a year of the newest, their medians weighed by how many were listed; with none like that, the newest few.
 */
export function priceFrom(rows) {
  const good = rows.filter((r) => r.listed >= 3 && r.valid >= 0.6 && r.p50 > 0);
  let pool = (good.length ? good : rows.filter((r) => r.p50 > 0)).slice(0, good.length ? 8 : 3);
  if (!pool.length) return null;
  const newest = Date.parse(pool[0].date);
  pool = pool.filter((r) => newest - Date.parse(r.date) < 365 * 86400000);
  const each = weightedMedian(pool.map((r) => [r.p50, Math.max(1, r.listed)]));
  const low = weightedMedian(pool.map((r) => [r.p25, Math.max(1, r.listed)])) || each;
  if (!each) return null;
  return { each, low: Math.min(low, each), listed: pool.reduce((s, r) => s + r.listed, 0), date: pool[0].date, sure: good.length > 0 };
}

async function get(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xml' } });
  if (res.status === 429 || res.status === 403) throw Object.assign(new Error(`the site said ${res.status}: stopping`), { stop: true });
  if (!res.ok) return null;
  return res.text();
}

function writeGuide(names, prices) {
  const items = {};
  for (const [slug, p] of prices) for (const it of names.get(slug) || []) items[it.id] = { ...p, name: it.name };
  writeWhole(OUT, JSON.stringify({ source: 'owlrepo.com (MapleLegends Owl of Minerva searches)', madeAt: Date.now(), items }));
  return Object.keys(items).length;
}

async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const names = itemsBySlug();
  const map = await get(`${SITE}/sitemap.xml`);
  if (!map) throw new Error('no sitemap');
  const slugs = [...new Set([...map.matchAll(/<loc>https:\/\/owlrepo\.com\/items\/([^<]+)<\/loc>/g)].map((m) => decodeURIComponent(m[1])))];
  const known = slugs.filter((s) => names.has(s));
  console.log(`${slugs.length} items on the site, ${known.length} matched to the game's items by name`);
  if (flag('--dry')) { console.log('not matched:', slugs.filter((s) => !names.has(s)).slice(0, 40).join(', ')); return; }
  const prices = new Map();
  let read = 0, kept = 0;
  for (const [i, slug] of known.entries()) {
    const file = path.join(CACHE, `${slug.replace(/[^a-z0-9_]/g, '')}.json`);
    let page = null;
    if (!flag('--fresh') && fs.existsSync(file)) { try { page = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { page = null; } }
    if (!page) {
      try {
        const html = await get(`${SITE}/items/${encodeURIComponent(slug)}`);
        if (html) { page = { ...readPage(html), at: Date.now() }; writeWhole(file, JSON.stringify(page)); }
      } catch (e) { if (e.stop) { console.log(e.message); break; } console.log(`${slug}: ${e.message}`); }
      read++;
      await sleep(DELAY);
    } else kept++;
    const p = page && priceFrom(page.rows);
    if (p) prices.set(slug, p);
    if ((i + 1) % 50 === 0) { const n = writeGuide(names, prices); console.log(`${i + 1}/${known.length} (read ${read}, from before ${kept}): ${n} items priced so far`); }
  }
  const n = writeGuide(names, prices);
  console.log(`done: ${prices.size} of ${known.length} pages gave a price; ${n} game items priced -> ${OUT}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
