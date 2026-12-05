/**
 * Victoria Island's field bosses, where each lives and how it comes back, and what the bots have seen of them.
 *
 * Two ways back, as the server does it:
 * - a timer (Mano, Stumpy, Faust, Dyle): from the server's start it looks every three hours and brings the boss back
 *   when it is gone, with a notice on its map. So after a kill it is back at the next of those looks, never sooner.
 * - its map's own spawn point (Mushmom, Zombie Mushmom, Jr. Balrog): back a set while after the last one died, but
 *   only while someone is on the map (and at once on a map nobody has been on yet).
 *
 * Nobody tells the bots when the server started: they learn when the three-hourly looks fall from what they see. A
 * boss gone when one bot looked and there when the next looked came back between the two; the notice on its map
 * says exactly when. The timer's hour is the same on every channel (each starts its timers with the server); what is
 * up or down is each channel's own.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';

const MIN = 60000, HOUR = 60 * MIN;

/**
 * key, the boss (monster id) and name, its maps, the levels that hunt it (a party of `party` [fewest, most]), and how
 * it comes back: `timer` (the server's looks, ms apart) or `respawn` (after a death, ms). `alone`: a level that takes
 * it on without a party.
 */
export const BOSSES = [
  { key: 'mano', id: 2220000, name: 'Mano', maps: [104000400], levels: [16, 34], party: [2, 4], alone: 40, timer: 3 * HOUR, words: ['mano'] },
  { key: 'stumpy', id: 3220000, name: 'Stumpy', maps: [101030404], levels: [28, 48], party: [2, 4], alone: 55, timer: 3 * HOUR, words: ['stumpy'] },
  { key: 'faust', id: 5220002, name: 'Faust', maps: [100040105, 100040106], levels: [42, 65], party: [2, 4], alone: 70, timer: 3 * HOUR, words: ['faust'] },
  { key: 'mushmom', id: 6130101, name: 'Mushmom', maps: [100000005], levels: [48, 75], party: [3, 4], alone: 80, respawn: 30 * MIN, words: ['mushmom', 'mush mom'] },
  { key: 'dyle', id: 6220000, name: 'Dyle', maps: [107000300], levels: [55, 85], party: [3, 4], alone: 90, timer: 3 * HOUR, words: ['dyle'] },
  { key: 'zmushmom', id: 6300005, name: 'Zombie Mushmom', maps: [105070002], levels: [58, 90], party: [3, 4], alone: 95, respawn: 30 * MIN, words: ['zombie mushmom', 'zmm', 'zombie mush'] },
  { key: 'jrbalrog', id: 8130100, name: 'Jr. Balrog', maps: [105090900], levels: [70, 120], party: [3, 5], alone: 110, respawn: 3 * HOUR, words: ['jr balrog', 'jr. balrog', 'balrog'] },
];
export const bossByKey = (key) => BOSSES.find((b) => b.key === key) || null;
export const bossById = (id) => BOSSES.find((b) => b.id === id) || null;
export const bossesOn = (mapId) => BOSSES.filter((b) => b.maps.includes(mapId));
/** The boss a line names ("anyone for stumpy?"), or null. */
export const bossNamed = (text) => { const t = String(text).toLowerCase(); return BOSSES.find((b) => b.words.some((w) => t.includes(w))) || null; };

/** What the bots know of the bosses: data/bosses.json, kept between runs of the service. */
export class BossBoard {
  constructor(file = path.join(config.data, 'bosses.json')) {
    this.file = file;
    let data = {};
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nothing seen yet */ }
    this.spots = data.spots || {};      // `${key}:${map}:${channel}` -> { alive, at, killedAt, spawnedAt }
    this.phase = data.phase || {};      // key -> { lo, hi }: when the timer's looks fall, ms into its period
    this.timer = null;
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try { const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ spots: this.spots, phase: this.phase })); fs.renameSync(tmp, this.file); } catch { /* read-only: kept in memory */ }
    }, 1000);
  }
  spot(boss, map, channel) { const k = `${boss.key}:${map}:${channel}`; return (this.spots[k] ??= { alive: null, at: 0, killedAt: 0, spawnedAt: 0 }); }

  /**
   * A look at the boss's map: there (`alive`) or not. One that is there now and was not at the last look came back in
   * between; for a timer boss that narrows when its looks fall.
   */
  seen(boss, map, channel, alive, now = Date.now()) {
    const s = this.spot(boss, map, channel);
    if (alive && s.alive === false && boss.timer && now - s.at < boss.timer) this.narrow(boss, s.at, now);
    if (alive && s.alive !== true) s.since = now;
    s.alive = alive; s.at = now;
    this.save();
  }
  /** Its notice on the map: it came back just now. */
  spawned(boss, map, channel, now = Date.now()) {
    const s = this.spot(boss, map, channel);
    if (boss.timer) this.narrow(boss, now - 5000, now + 1000);
    Object.assign(s, { alive: true, at: now, spawnedAt: now, since: now });
    this.save();
  }
  /** It died (in front of a bot). */
  killed(boss, map, channel, now = Date.now()) {
    const s = this.spot(boss, map, channel);
    Object.assign(s, { alive: false, at: now, killedAt: now });
    this.save();
  }

  /** A timer boss came back between `a` and `b`: the looks' place in the period is kept to what fits every such. */
  narrow(boss, a, b) {
    const P = boss.timer, lo = ((a % P) + P) % P, len = Math.min(P, b - a);
    const old = this.phase[boss.key];
    if (!old || old.len >= P) { this.phase[boss.key] = { lo, len }; return; }
    // the overlap of the two windows (on a circle); none means the server has started again since: the new one stands
    const overlap = circleOverlap(old.lo, old.len, lo, len, P);
    this.phase[boss.key] = overlap || { lo, len };
  }

  /**
   * The soonest it could be up on a channel (ms since 1970; now or before when it may well be there now). From the last
   * look or kill: a timer boss is back at the timer's next look after it (its earliest place in the window), or at
   * most a period after a kill, a respawn boss a set while after its death. Never looked at: worth a look now.
   */
  nextUp(boss, channel, now = Date.now()) {
    let best = Infinity;
    for (const map of boss.maps) best = Math.min(best, this.nextUpOn(boss, map, channel, now));
    return best;
  }
  nextUpOn(boss, map, channel, now = Date.now()) {
    const s = this.spot(boss, map, channel);
    if (s.alive === null) return now;
    // (there at the last look, under half an hour ago: likely still there, unless someone has had it since)
    if (s.alive) return now - s.at < 30 * MIN ? s.at : now;
    const gone = s.killedAt && s.killedAt >= s.at - 1000 ? s.killedAt : s.at;
    if (boss.respawn) return s.killedAt && s.killedAt >= s.at - 1000 ? s.killedAt + boss.respawn : s.at + boss.respawn / 2;
    const ph = this.phase[boss.key];
    if (ph && ph.len < boss.timer) {
      const P = boss.timer, into = ((gone % P) + P) % P;
      let wait = ph.lo - into;
      while (wait <= 0) wait += P;
      return gone + wait;
    }
    // (when the looks fall isn't known yet: another look after a while)
    return gone + (s.killedAt ? boss.timer / 2 : 45 * MIN);
  }

  /** For the page: each boss, channel by channel. */
  summary(channels = [0, 1, 2]) {
    const now = Date.now();
    return BOSSES.map((b) => ({
      key: b.key, name: b.name, levels: b.levels, maps: b.maps,
      phase: this.phase[b.key] || null,
      channels: channels.map((c) => ({ channel: c + 1, up: Math.max(0, this.nextUp(b, c, now) - now), spots: b.maps.map((m) => ({ map: m, ...this.spot(b, m, c) })) })),
    }));
  }
}

/** Where two windows on a circle of length P overlap ({ lo, len }), or null. */
function circleOverlap(lo1, len1, lo2, len2, P) {
  for (const shift of [-P, 0, P]) {
    const a = Math.max(lo1, lo2 + shift), b = Math.min(lo1 + len1, lo2 + shift + len2);
    if (b > a) return { lo: ((a % P) + P) % P, len: b - a };
  }
  return null;
}
