/**
 * Over the sea: the ships between the continents (a ticket from its seller, aboard through the gate once the ship is
 * in, then a ride of a few minutes), the rides paid for on the spot (the crane, the dolphin, the camel), and the people
 * who take you on where no portal does (Orbis Station's usher to its platforms). `voyage` plans a way over them, the
 * legs in between walked; Brain.voyage takes it.
 */
import { waysFrom, portalIndex, routeBetween, onWaysChanged } from './route.mjs';
import { onMapsChanged } from './mapfiles.mjs';

/**
 * The ships, each way: who sells the ticket ([map, npc, menu choice]), who lets you aboard and where ([map, npc, menu
 * choice]), the ticket, what it costs, where the ride ends, the cabin off each deck (out of the way of whatever
 * boards the ship on the way), and the maps it is aboard on the way (its waiting room, deck, cabin).
 */
export const SHIPS = [
  { name: 'the ship to Orbis', seller: [101000300, 1032007], board: [101000300, 1032008], ticket: 4031045, cost: 5000, to: 200000100, cabins: { 200090010: 200090011 }, aboard: [101000301, 200090010, 200090011] },
  { name: 'the ship to Ellinia', seller: [200000100, 2012000, /ellinia/i], board: [200000111, 2012001], ticket: 4031047, cost: 5000, to: 101000300, cabins: { 200090000: 200090001 }, aboard: [200000112, 200090000, 200090001] },
  { name: 'the train to Ludibrium', seller: [200000100, 2012000, /ludibrium/i], board: [200000121, 2012013], ticket: 4031074, cost: 6000, to: 220000100, aboard: [200000122, 200090100] },
  { name: 'the train to Orbis', seller: [220000100, 2040000], board: [220000110, 2041000], ticket: 4031045, cost: 6000, to: 200000100, aboard: [220000111, 200090110] },
  { name: 'the flight to Leafre', seller: [200000100, 2012000, /leafre/i], board: [200000131, 2012021], ticket: 4031331, cost: 30000, to: 240000100, aboard: [200000132, 200090200] },
  { name: 'the flight to Orbis', seller: [240000100, 2082000], board: [240000110, 2082001], ticket: 4031045, cost: 30000, to: 200000100, aboard: [240000111, 200090210] },
  { name: 'the genie to Ariant', seller: [200000100, 2012000, /ariant/i], board: [200000151, 2012025], ticket: 4031576, cost: 6000, to: 260000100, aboard: [200000152, 200090400] },
  { name: 'the genie to Orbis', seller: [260000100, 2102002], board: [260000100, 2102000], ticket: 4031045, cost: 6000, to: 200000100, aboard: [260000110, 200090410] },
  { name: 'the subway to New Leaf City', seller: [103000100, 9201057], board: [103000100, 1052007, 2], ticket: 4031711, cost: 5000, to: 600010001, aboard: [600010004, 600010005] },
  { name: 'the subway to Kerning City', seller: [600010001, 9201057], board: [600010001, 9201068, 0], ticket: 4031713, cost: 5000, to: 103000100, aboard: [600010002, 600010003] },
];

/** Rides paid for on the spot (no ticket, no timetable): where, who, the menu choice, the fare, where it ends. */
export const RIDES = [
  { name: 'the crane to Mu Lung', at: 200000141, npc: 2090005, pick: 0, cost: 1500, to: 250000100, aboard: [200090300] },
  { name: 'the crane to Orbis', at: 250000100, npc: 2090005, pick: 1, cost: 1500, to: 200000141, aboard: [200090310] },
  { name: 'the crane to Herb Town', at: 250000100, npc: 2090005, pick: 2, cost: 500, to: 251000000 },
  { name: 'the crane to Mu Lung', at: 251000000, npc: 2090005, cost: 500, to: 250000100 },
  { name: 'the dolphin to Herb Town', at: 230000000, npc: 2060009, pick: 1, cost: 10000, to: 251000100 },
  { name: 'the dolphin to the Aquarium', at: 251000100, npc: 2060009, pick: 1, cost: 10000, to: 230000000 },
  { name: 'the camel to Magatia', at: 260020000, npc: 2110005, cost: 1500, to: 261000000 },
  { name: 'the camel to Ariant', at: 260020700, npc: 2110005, cost: 1500, to: 260000000 },
];

/** Free, where no portal goes: Orbis Station's usher to each platform; Jeff up to Sharp Cliff, from level 50. */
export const GATES = [
  { name: "Orbis Station's usher", at: 200000100, npc: 2012006, pick: 0, to: 200000110 },
  { name: "Orbis Station's usher", at: 200000100, npc: 2012006, pick: 1, to: 200000120 },
  { name: "Orbis Station's usher", at: 200000100, npc: 2012006, pick: 2, to: 200000130 },
  { name: "Orbis Station's usher", at: 200000100, npc: 2012006, pick: 3, to: 200000140 },
  { name: "Orbis Station's usher", at: 200000100, npc: 2012006, pick: 4, to: 200000150 },
  { name: 'Jeff', at: 211040200, npc: 2030000, to: 211040300, level: 50 },
];

/** Aboard (a waiting room, a deck, a cabin, a crane in flight): map -> the ship or ride, which carries it on to its end. */
export const AFLOAT = new Map([...SHIPS, ...RIDES].flatMap((s) => (s.aboard || []).map((m) => [m, s])));

const HOPS = [
  ...SHIPS.map((s) => ({ kind: 'ship', leg: s, from: s.seller[0], board: s.board[0], to: s.to, cost: s.cost, ticket: s.ticket })),
  ...RIDES.map((r) => ({ kind: 'ride', leg: r, from: r.at, to: r.to, cost: r.cost })),
  ...GATES.map((g) => ({ kind: 'gate', leg: g, from: g.at, to: g.to, cost: 0, level: g.level })),
];

const reach = new Map();
// (worked out from the maps' portals: again when a map's file changes)
onMapsChanged(() => reach.clear());
onWaysChanged(() => reach.clear());
/** Every map it can walk to from one (portals only, never into a map left out), kept. */
function walkable(from, avoid, fmExit) {
  const key = `${from}|${avoid.join(',')}|${fmExit || ''}`;
  let seen = reach.get(key);
  if (seen) return seen;
  const idx = portalIndex(), skip = new Set(avoid.map(Number));
  seen = new Set([Number(from)]);
  const todo = [Number(from)];
  while (todo.length) {
    const m = todo.pop();
    for (const p of waysFrom(m, Number(from), fmExit)) if (!seen.has(p.tm) && idx.has(p.tm) && !skip.has(p.tm)) { seen.add(p.tm); todo.push(p.tm); }
  }
  if (reach.size > 2000) reach.clear();
  reach.set(key, seen);
  return seen;
}

/** Whether it can walk from one map to another. */
export const canWalk = (a, b, avoid = [], fmExit = null) => Number(a) === Number(b) || walkable(a, avoid.filter((m) => Number(m) !== Number(b)), fmExit).has(Number(b));

/** A gate that gets it from here to a map it can't walk to (walking to the gate, and from where it lets out), or null. */
export function gateTo(from, to, { avoid = [], level = 1, fmExit = null } = {}) {
  return GATES.find((g) => (!g.level || level >= g.level) && canWalk(from, g.at, avoid, fmExit) && canWalk(g.to, to, avoid)) || null;
}

/**
 * A way over the sea from one map to another it can't walk to: the hops (ships, rides, gates) in order, the legs
 * between them walked (a ship's deck may be a gate away from where its ticket is sold, as Orbis's platforms are), four
 * hops at most; of those found, the one cheapest in fares, hops and walking. null when there is none, or none it can
 * pay for (`meso`; `has(ticket)` for the tickets it already holds).
 */
export function voyage(from, to, { avoid = [], level = 1, meso = Infinity, has = () => false, fmExit = null } = {}) {
  from = Number(from); to = Number(to);
  const walk = (a, b) => canWalk(a, b, avoid, a === from ? fmExit : null);
  const deck = (a, b) => walk(a, b) || GATES.some((g) => (!g.level || level >= g.level) && walk(a, g.at) && walk(g.to, b));
  // (how far on foot between two maps, in portals: a walk down a tower of twenty floors counts against a plan)
  const steps = (a, b) => (a === b ? 0 : routeBetween(a, b, avoid.filter((m) => m !== b), 80, a === from ? fmExit : null)?.length ?? 40);
  const done = [];
  let plans = [{ at: from, hops: [], cost: 0 }], found = Infinity;
  for (let depth = 0; depth < 4 && plans.length && depth <= found + 1; depth++) {
    const next = [];
    for (const p of plans) {
      for (const h of HOPS) {
        if (p.hops.includes(h) || (h.level && level < h.level)) continue;
        const holds = h.kind === 'ship' && has(h.ticket);
        const ok = h.kind === 'ship' ? (holds ? deck(p.at, h.board) : walk(p.at, h.from) && deck(h.from, h.board)) : walk(p.at, h.from);
        if (!ok) continue;
        const cost = p.cost + (holds ? 0 : h.cost);
        if (cost > meso) continue;
        const q = { at: h.to, hops: [...p.hops, h], cost };
        if (walk(h.to, to)) { done.push(q); found = Math.min(found, depth); } else next.push(q);
      }
    }
    plans = next.slice(0, 200);
  }
  if (!done.length) return null;
  const score = (q) => {
    let at = from, walked = 0;
    for (const h of q.hops) { walked += steps(at, h.kind === 'ship' ? h.board : h.from); at = h.to; }
    return q.cost / 1000 + q.hops.filter((h) => h.kind !== 'gate').length * 4 + (walked + steps(at, to)) * 0.5;
  };
  return done.map((q) => ({ q, s: score(q) })).sort((a, b) => a.s - b.s)[0].q.hops;
}

/** Whether it can get from one map to another at all: on foot, or over the sea (what it costs aside). */
export const canReach = (from, to, opts = {}) => canWalk(from, to, opts.avoid || [], opts.fmExit) || !!voyage(from, to, opts);
