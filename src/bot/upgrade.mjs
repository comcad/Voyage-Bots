/**
 * Scrolls on its gear, as players use the ones they find: a scroll in its bag that goes with a piece it wears (the
 * scroll's kind is the equip's kind) and that has an upgrade slot left is used on it, in town, standing still. Never
 * one that can destroy the piece, nor the special ones (clean slates, chaos, white).
 */
import { readAsset } from '../world/maps.mjs';
import { itemName } from '../world/items.mjs';

const rand = (a, b) => a + Math.random() * (b - a);
const info = new Map();
/** A scroll's data: { success, cursed } or null. */
function scrollInfo(id) {
  if (!info.has(id)) {
    const n = readAsset('Item/Consume/0204.img.json')?.[String(id).padStart(8, '0')]?.info;
    info.set(id, n ? { success: Number(n.success) || 0, cursed: Number(n.cursed) || 0 } : null);
  }
  return info.get(id);
}
/** The scroll to use and the worn piece to use it on, or null: { scroll: { slot, id }, equip: { pos, id }, success }. */
export function scrollFor(bot) {
  const inv = bot.inventory;
  if (!inv) return null;
  for (const [slot, it] of Object.entries(inv[2] || {})) {
    if (!it || Math.floor(it.id / 10000) !== 204 || Math.floor(it.id / 1000) === 2049 || !((it.qty ?? 1) > 0)) continue;
    const s = scrollInfo(it.id);
    if (!s || !s.success || s.cursed) continue;
    for (const [pos, eq] of Object.entries(inv.equipped || {})) {
      if (!eq || Number(pos) >= 0 || Number(pos) <= -100 || !(eq.slots > 0)) continue;
      if (Math.floor(it.id / 100) % 100 === Math.floor(eq.id / 10000) % 100) return { scroll: { slot: Number(slot), id: it.id }, equip: { pos: Number(pos), id: eq.id }, success: s.success };
    }
  }
  return null;
}
/**
 * Uses one (a plan's step, for a brain): its bag opened a moment, the scroll put on the piece, and what came of it
 * seen: the piece is a level up when it took, a slot down either way. True when a scroll was used.
 */
export function* useScroll(brain) {
  const bot = brain.bot, pickd = scrollFor(bot);
  if (!pickd || !bot.ch?.useScroll) return false;
  const eq0 = bot.inventory.equipped[pickd.equip.pos], level0 = eq0.level || 0, slots0 = eq0.slots;
  bot.walker?.stop();
  yield* brain.wait(rand(1.5, 4));
  if (bot.state !== 'online' || !bot.inventory?.equipped?.[pickd.equip.pos] || bot.inventory.equipped[pickd.equip.pos].id !== pickd.equip.id) return false;
  bot.ch.useScroll(pickd.scroll.slot, pickd.equip.pos);
  let eq = eq0;
  for (let t = 0; t < 3; t += yield {}) { eq = bot.inventory?.equipped?.[pickd.equip.pos] || eq; if (eq.slots !== slots0 || (eq.level || 0) !== level0) break; }
  const took = (eq.level || 0) > level0, used = took || eq.slots < slots0;
  bot.log(used ? `used ${itemName(pickd.scroll.id)} (${pickd.success}%) on its ${itemName(pickd.equip.id)}: ${took ? 'it took' : 'it failed'}` : `tried ${itemName(pickd.scroll.id)} on its ${itemName(pickd.equip.id)}: nothing came of it`, used ? 'info' : 'warn');
  yield* brain.wait(rand(0.8, 2));
  return used;
}
