/**
 * The party quests the bots know, by the maps they run on: each one's run(brain, leader) does what a helper's stage
 * needs, and lead(brain, run) the leader's part. `info`: its name, levels, party size, where it is got up (the map
 * and the NPC that starts it), and whether bots get it up by themselves (`auto`).
 */
const quests = [];
export function registerPq(pq) { quests.push(pq); }
export const allPqs = () => quests.filter((q) => q.info);
export const pqByKey = (key) => quests.find((q) => q.info?.key === key) || null;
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
