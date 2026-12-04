/**
 * Reactors: the things on a map that react to being hit or to an item dropped on them (boxes, the stones a party
 * quest summons a monster with). From Reactor/<id>.img (through its link): each state's event, its kind (0 a hit,
 * 100 an item dropped in its box, given relative to it, in the quantity it names) and the state it leads to; the last
 * state has none.
 */
import { readAsset } from './maps.mjs';

const kinds = new Map();
/** { id, states: [{ type, next, item, lt, rb } | null], hits: states before the last, item: the item it takes or 0 } */
export function reactorKind(id) {
  id = Number(id);
  if (kinds.has(id)) return kinds.get(id);
  let src = readAsset(`Reactor/${id}.img.json`);
  if (src?.info?.link) src = readAsset(`Reactor/${src.info.link}.img.json`) || src;
  const states = [];
  for (let s = 0; src && src[s]; s++) {
    const ev = src[s].event?.['0'];
    // (an item-taking state wants exactly `qty` of it in one drop)
    states.push(ev ? { type: Number(ev.type), next: Number(ev.state), item: Number(ev.type) === 100 ? Number(ev['0']) || 0 : 0, qty: Number(ev['1']) || 1, lt: ev.lt || [-30, -30], rb: ev.rb || [30, 10] } : null);
  }
  const first = states[0];
  // its body, from its first picture (where an attack must reach): [left, top] and [right, bottom] about its position;
  // one that starts out empty (a box that appears when a stage is solved) by the first state that shows something
  let pic = {};
  for (let s = 0; src && src[s]; s++) { const p = src[s]['0']; if (p && (p._w || 0) > 2 && (p._h || 0) > 2) { pic = p; break; } }
  const o = pic.origin || [24, 17], w = pic._w || 48, h = pic._h || 34;
  const k = { id, states, hits: Math.max(0, states.length - 1), item: first?.type === 100 ? first.item : 0, lt: first?.lt, rb: first?.rb, box: { lt: [-o[0], -o[1]], rb: [w - o[0], h - o[1]] } };
  kinds.set(id, k);
  return k;
}

/** Has this reactor gone through all its states (nothing left to do to it)? */
export function reactorDone(r) { const st = r.kind.states[r.state]; return !st || r.state >= r.kind.hits; }
