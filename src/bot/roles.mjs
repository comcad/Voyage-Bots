/**
 * The roles a bot plays, and the orders every role takes from the page: go to a map, follow a player, join a player's
 * party. The townsperson lives in brain.mjs, the grinder in grind.mjs, the party-quest helper here (its quests in pq/).
 */
import { Brain, TownBrain, rand, chance } from './brain.mjs';
import { GrindBrain, Fighting } from './grind.mjs';
import { line, asks } from './chat.mjs';
import { pqFor } from '../pq/index.mjs';
import '../pq/kpq.mjs';
import '../pq/lpq.mjs';
import '../pq/opq.mjs';

/** Orders any role takes: a plan that runs instead of the role's own until it ends. */
const Orders = (Base) => class extends Base {
  orderGo(map) {
    this.bot.setActivity(`going to map ${map}`);
    const self = this;
    this.switchTo((function* () { yield* self.travel(map); })());
  }
  orderFollow(name) { this.following = name; this.switchTo(this.follow(name)); }
  orderParty(name) {
    this.expectInviteFrom = { name, until: Date.now() + 180000 };
    this.bot.whisper(name, ['can i join ur party?', 'inv me pls', 'party?', 'hey can u invite me'][Math.floor(Math.random() * 4)]);
  }

  /** Keeps close to a player on this map, and goes after them when they leave it (their portal, or their map in the party list). */
  *follow(name, opts = {}) {
    const bot = this.bot;
    this.keepPlan = true;
    let lastSeen = null, lostFor = 0;
    try {
      for (;;) {
        if ((this.following !== name && !opts.leader) || opts.until?.()) return;
        const o = [...bot.others.values()].find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (o) {
          lastSeen = { x: o.x, y: o.y, map: this.map.id, at: Date.now() }; lostFor = 0;
          bot.setActivity(`following ${o.name}`);
          const d = Math.hypot(o.x - this.body.x, o.y - this.body.y);
          if (d > (opts.close || 90)) {
            const spot = this.spotNear(o.x, o.y, 35) || { x: o.x, y: o.y };
            // walk a while toward them, then look again (they move too)
            const w = bot.walker;
            if (w.goTo(spot.x, spot.y, 25)) { let t = 0, dt = 1 / 30; while (w.state === 'walking' && t < 1.5) { dt = yield w.tick(dt); t += dt; } if (w.state === 'walking') w.stop(); }
            else yield* this.wait(0.5);
          } else {
            yield* this.face(o.x);
            yield* this.wait(rand(0.3, 0.9));
          }
          continue;
        }
        // gone from the map: through the portal they were standing at, or to their map as the party sees it
        lostFor += yield* this.waitFor(0.4);
        const member = bot.party?.members?.find((m) => m.name.toLowerCase() === name.toLowerCase());
        // (not where a party quest's doors are scripts: there the party list says which room they went into, while where
        // they were last seen can be a door they only walked past)
        if (lastSeen && lastSeen.map === this.map.id && Date.now() - lastSeen.at < 15000 && !pqFor(this.map.id)?.hasWays) {
          const portal = this.map.portals.filter((p) => p.pn && (p.tm !== 999999999 || p.script)).map((p) => ({ p, d: Math.hypot(p.x - lastSeen.x, p.y - lastSeen.y) })).sort((a, b) => a.d - b.d)[0];
          lastSeen = null;
          if (portal && portal.d < 120) {
            bot.setActivity(`following ${name} through a portal`);
            if (chance(0.3)) this.speak(line('pqWait', {}, bot.name), { party: !!bot.party });
            yield* this.takePortal(portal.p.pn);
            continue;
          }
        }
        if (member && member.map && member.map !== this.map.id && member.map > 0 && lostFor > 2) {
          // (a party quest's maps can't be walked into: whoever is still in one is waited for outside, as players do)
          if (pqFor(member.map) && !pqFor(this.map.id)) {
            bot.setActivity(`waiting for ${name} to come out of the party quest`);
            yield* this.idle(rand(10, 25));
            continue;
          }
          bot.setActivity(`going after ${name}`);
          // (a party quest's own doors first, where its map data has none)
          const way = pqFor(this.map.id)?.wayTo(member.map);
          if (way) { if (!(yield* this.takePortal(way))) yield* this.wait(3); continue; }
          if (!(yield* this.travel(member.map))) yield* this.wait(3);
          continue;
        }
        bot.setActivity(`waiting for ${name}`);
        if (lostFor > 120 && !opts.leader) { this.following = null; return; }
      }
    } finally { this.keepPlan = false; }
  }
  *waitFor(sec) { let t = 0; while (t < sec) t += yield {}; return t; }
};

export class Townsperson extends Orders(TownBrain) {}
export class Grinder extends Orders(GrindBrain) {}

/**
 * A party-quest helper: hangs around town waiting to be asked; says yes to a party invite from whoever its settings
 * allow (anyone, or the names listed); in a party it sticks with the leader, and in a party quest it does the stage's
 * job (pq/).
 */
export class Helper extends Orders(Fighting(TownBrain)) {
  acceptsInvite(name) {
    const allow = this.bot.def.helpWith || 'anyone';
    if (this.bot.service?.isBotName?.(name)) return false;
    return allow === 'anyone' || String(allow).toLowerCase().split(/[\s,]+/).includes(name.toLowerCase());
  }

  async request(from, text, kind) {
    if (asks.party(text) && !this.bot.party && this.acceptsInvite(from)) {
      this.expectInviteFrom = { name: from, until: Date.now() + 180000 };
      this.speak(line('partyYes', {}, this.bot.name), { whisper: kind === 'whisper' ? from : null });
      return true;
    }
    if (asks.follow(text) && this.bot.party) { this.speak(line('follow', {}, this.bot.name), { party: kind === 'party', whisper: kind === 'whisper' ? from : null }); return true; }
    return super.request(from, text, kind);
  }

  leader() {
    const p = this.bot.party;
    if (!p || p.leader === this.bot.charId) return null;
    return p.members?.find((m) => m.id === p.leader) || null;
  }

  *main() {
    const bot = this.bot;
    for (;;) {
      const lead = this.leader();
      if (!lead) {
        // waiting to be asked: about town, as a townsperson does
        bot.setActivity('waiting for a party');
        const town = super.main();
        let t = 0, keys = {};
        while (!this.leader() && t < 20) { const dt = yield keys; t += dt; keys = town.next(dt).value || {}; }
        bot.walker?.stop();
        continue;
      }
      // in a party: a party quest's stage when we are in one, else with the leader
      const pq = pqFor(this.map.id);
      if (pq) { yield* pq.run(this, lead); continue; }
      yield* this.follow(lead.name, { leader: true, close: 120, until: () => this.leader()?.name !== lead.name || !!pqFor(this.map.id) });
    }
  }
}

export function brainFor(bot) {
  switch (bot.def.role) {
    case 'helper': return new Helper(bot);
    case 'grinder': return new Grinder(bot);
    default: return new Townsperson(bot);
  }
}

export { Brain };
