/**
 * The party quests a helper knows, by the maps they run on: each one's run(brain, leader) does what its stage needs.
 */
const quests = [];
export function registerPq(pq) { quests.push(pq); }
/**
 * The party quest (and stage) a map belongs to, or null. `wayTo(map)`: the portal to take toward another of its maps,
 * for a quest whose doors are scripts the map data doesn't lead anywhere (or null: the usual routes).
 */
export function pqFor(mapId) {
  for (const q of quests) {
    const s = q.stageOf(mapId);
    if (s) return { ...s, run: (brain, lead) => q.run(brain, lead, s), wayTo: (to) => q.wayTo?.(mapId, Number(to)) || null, hasWays: !!q.wayTo };
  }
  return null;
}
