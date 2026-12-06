/**
 * A map's traps: its objects whose node (Map/Obj) has `obstacle` - spikes, thorns, stakes, saws, steam. Each frame
 * has its own box (lt / rb from where the object stands, mirrored when it is flipped), how long it shows and its fade;
 * a body touching the box takes the trap's damage (or, with forceHP, all of its HP above that), is thrown along the
 * trap's dir and catches its disease. Hidden objects are left out, and so are named ones the server switches on itself
 * (unless they start on: autoActive).
 */
import { readAsset } from './maps.mjs';

const sets = new Map();
/** An object set's traps only, by l0/l1/l2 (the rest of the set isn't kept: most of it is scenery). */
function trapNodes(oS) {
  if (sets.has(oS)) return sets.get(oS);
  const out = new Map(), set = readAsset(`Map/Obj/${oS}.img.json`) || {};
  for (const [l0, a] of Object.entries(set)) {
    if (l0.startsWith('_') || !a || typeof a !== 'object') continue;
    for (const [l1, b] of Object.entries(a)) {
      if (l1.startsWith('_') || !b || typeof b !== 'object') continue;
      for (const [l2, n] of Object.entries(b)) if (n && typeof n === 'object' && Number(n.obstacle)) out.set(`${l0}/${l1}/${l2}`, n);
    }
  }
  sets.set(oS, out);
  return out;
}
const DEFAULT_DELAY = 100;
const kids = (n) => Object.keys(n).filter((k) => /^\d+$/.test(k)).sort((a, b) => a - b).map((k) => n[k]).filter((v) => v && typeof v === 'object');

/** A frame's box where the object stands, or null (none drawn, or under 5px both ways). */
function frameBox(o, f) {
  const lt = f.lt, rb = f.rb;
  if (!Array.isArray(lt) || !Array.isArray(rb)) return null;
  if (rb[0] - lt[0] < 5 && rb[1] - lt[1] < 5) return null;
  return o.f ? { left: o.x - rb[0], top: o.y + lt[1], right: o.x - lt[0], bottom: o.y + rb[1] }
    : { left: o.x + lt[0], top: o.y + lt[1], right: o.x + rb[0], bottom: o.y + rb[1] };
}

const byMap = new WeakMap();
/** The map's traps: [{ frames: [{ box, delay, a0, a1 }], cycle, repeat, info, flip, span }]. */
export function trapsOf(map) {
  if (!map) return [];
  let out = byMap.get(map);
  if (out) return out;
  out = [];
  for (let l = 0; l < 8; l++) {
    const objs = map.data?.[l]?.obj;
    if (!objs || typeof objs !== 'object') continue;
    for (const [k, raw] of Object.entries(objs)) {
      if (k.startsWith('_') || !raw || typeof raw !== 'object') continue;
      if (!raw.oS || Number(raw.hide)) continue;
      const node = trapNodes(raw.oS).get(`${raw.l0}/${raw.l1}/${raw.l2}`);
      if (!node) continue;
      if (raw.name && !Number(node.autoActive)) continue;
      const o = { x: Number(raw.x) || 0, y: Number(raw.y) || 0, f: !!Number(raw.f) };
      const frames = kids(node).map((f) => ({ box: frameBox(o, f), delay: Number(f.delay) || DEFAULT_DELAY, a0: f.a0, a1: f.a1 }));
      if (!frames.length || frames.every((f) => !f.box)) continue;
      const cycle = frames.reduce((s, f) => s + f.delay, 0);
      // (every frame's box together: where it can hurt at some time, what a jump over it has to clear)
      const boxes = frames.filter((f) => f.box).map((f) => f.box);
      const span = { left: Math.min(...boxes.map((r) => r.left)), top: Math.min(...boxes.map((r) => r.top)), right: Math.max(...boxes.map((r) => r.right)), bottom: Math.max(...boxes.map((r) => r.bottom)) };
      out.push({ frames, cycle, repeat: frames.length > 1 ? Math.max(0, Number(node.repeat) || 0) : 0, info: node, flip: o.f, span });
    }
  }
  byMap.set(map, out);
  return out;
}

/** Whether a frame is shown enough to hurt `t` ms into it (a fade under half way through is not). */
function shown(f, t) {
  if (f.a0 === undefined && f.a1 === undefined) return true;
  const a0 = Number(f.a0 ?? 255), a1 = Number(f.a1 ?? a0), k = Math.min(1, t / f.delay);
  return a0 + (a1 - a0) * k > 125;
}

/** The box a trap hurts with `ms` after the map was entered (its animation started then), or null. */
export function trapBox(trap, ms) {
  const fr = trap.frames;
  if (fr.length === 1) return fr[0].box && shown(fr[0], 0) ? fr[0].box : null;
  let t = Math.max(0, ms);
  // (played its `repeat` times: it holds its last frame)
  if (trap.repeat > 0 && t >= trap.cycle * trap.repeat) { const f = fr[fr.length - 1]; return f.box && shown(f, f.delay) ? f.box : null; }
  t %= trap.cycle;
  for (const f of fr) {
    if (t < f.delay) return f.box && shown(f, t) ? f.box : null;
    t -= f.delay;
  }
  return null;
}
