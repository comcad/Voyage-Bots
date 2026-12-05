/**
 * The roles a bot plays, and the orders every role takes from the page: go to a map, follow a player, join a player's
 * party. The townsperson lives in brain.mjs, the grinder in grind.mjs, the party-quest helper here (its quests in pq/).
 */
import { Brain, TownBrain, rand, chance } from './brain.mjs';
import { GrindBrain, Fighting } from './grind.mjs';
import { line, asks } from './chat.mjs';
import { pqFor } from '../pq/index.mjs';
import { findPlace } from '../world/places.mjs';
import { Questing } from './questing.mjs';
import { Shopping } from './shop.mjs';
import { mapName } from '../world/maps.mjs';
import '../pq/kpq.mjs';
import '../pq/lpq.mjs';
import '../pq/opq.mjs';

/** Orders any role takes: a plan that runs instead of the role's own until it ends. */
const Orders = (Base) => class extends Base {
  // Each order is kept as the bot's task (`remember`), so a bot that logs out and back in carries on with it (`resume`).
  orderGo(map) { this.remember({ kind: 'go', map }); this.switchTo(this.goTo(map)); }
  *goTo(map) {
    this.bot.setActivity(`going to ${mapName(map)}`);
    yield* this.travel(map);
    if (this.bot.def.doing?.kind === 'go') this.remember(null);
  }
  orderFollow(name) { this.following = name; this.remember({ kind: 'follow', name }); this.switchTo(this.keepUp(name)); }
  *keepUp(name) {
    yield* this.follow(name);
    if (this.bot.def.doing?.kind === 'follow' && this.bot.def.doing.name === name) this.remember(null);
  }
  /** Goes to a map to train there a while (a quarter of an hour or so), then back to town. */
  orderTrain(map, sec = rand(600, 1500)) { this.remember({ kind: 'train', map, until: Date.now() + sec * 1000 }); this.switchTo(this.trainAt(map, sec)); }
  *trainAt(map, sec) {
    const bot = this.bot;
    bot.setActivity(`going to train at ${mapName(map)}`);
    const end = Date.now() + sec * 1000;
    while (Date.now() < end) {
      if (this.map.id !== map && !(yield* this.travel(map))) { bot.log(`could not get to ${mapName(map)} to train`, 'warn'); break; }
      yield* this.session((end - Date.now()) / 1000);
      // (cut short for the store: stocked up, and back to it)
      if (Date.now() < end - 60000 && this.needsShopping?.()) yield* this.restock(); else break;
    }
    this.remember(null);
    bot.setActivity('back to town');
    yield* this.travel(this.map.returnMap || bot.def.homeMap);
  }
  /** Trains alongside someone: keeps with them, map to map, and fights the monsters near them, for a while. */
  orderTrainWith(name, sec = rand(600, 1500)) {
    this.following = name;
    this.remember({ kind: 'trainWith', name, until: Date.now() + sec * 1000 });
    this.switchTo(this.trainWith(name, sec));
  }
  *trainWith(name, sec) {
    const bot = this.bot, end = Date.now() + sec * 1000;
    const them = () => [...bot.others.values()].find((p) => p.name.toLowerCase() === name.toLowerCase());
    const nearThem = () => { const o = them(); return o && this.pickMob((m) => Math.abs(m.x - o.x) < 500 && Math.abs(m.y - o.y) < 300); };
    try {
      while (Date.now() < end && this.following === name) {
        const m = nearThem();
        if (m) { bot.setActivity(`training with ${name}`); yield* this.fight(m); yield* this.loot(); continue; }
        yield* this.follow(name, { until: () => Date.now() >= end || !!nearThem() });
      }
    } finally {
      if (this.following === name) this.following = null;
      if (this.bot.def.doing?.kind === 'trainWith') this.remember(null);
    }
  }

  /**
   * Back in the game: what it was doing when it logged out, taken up again (it is back on the map it left), as a
   * plan; or null to live its role as usual. A task's time left is what was left when it logged out.
   */
  resume() {
    const bot = this.bot, d = bot.def.doing;
    if (!d) return null;
    const left = (d.left ?? (d.until ? d.until - Date.now() : 0)) / 1000;
    const again = (what) => bot.log(`back in: ${what}`);
    if (d.kind === 'go' && this.map.id !== d.map) { again(`still on the way to ${mapName(d.map)}`); return this.goTo(d.map); }
    if (d.kind === 'follow' && !this.leader?.()) { again(`following ${d.name} again`); this.following = d.name; return this.keepUp(d.name); }
    if (d.kind === 'train' && left > 60) {
      again(`back to training at ${mapName(d.map)}`);
      this.remember({ kind: 'train', map: d.map, until: Date.now() + left * 1000 });
      return this.trainAt(d.map, left);
    }
    if (d.kind === 'trainWith' && left > 60 && !this.leader?.()) {
      again(`training with ${d.name} again`);
      this.following = d.name;
      this.remember({ kind: 'trainWith', name: d.name, until: Date.now() + left * 1000 });
      return this.trainWith(d.name, left);
    }
    if (d.kind === 'grind' && left > 60) return null;   // (the grinder's own plan takes that up)
    if (d.kind === 'quest' && this.questToResume) { const g = this.questToResume(d.id); if (g) { again(`back to a quest`); return g; } }
    this.remember(null);
    return null;
  }

  /**
   * What it said yes to in chat, done ({ do, place } from its answer; `from` asked): following them, going or training
   * somewhere, joining their party, staying put. A helper in a party keeps with its leader instead.
   */
  act(a, from) {
    const bot = this.bot, what = a?.do;
    if (!what || what === 'nothing') return;
    if (what === 'party') {
      // (their invite may already be open: taken now; else the next one they send is)
      this.expectInviteFrom = { name: from, until: Date.now() + 180000 };
      if (!this.acceptPending(from)) bot.log(`said yes to ${from}'s party`);
      return;
    }
    if (what === 'trade') {
      const r = bot.trade.agree(from, a.give, a.get);
      if (!r.ok) this.speak(r.why === 'broke' ? 'oh wait i dont have that many mesos' : ['oh wait i dont have that lol', 'hmm actually i dont have that', 'nvm i dont have it'][Math.floor(Math.random() * 3)]);
      return;
    }
    if (this.leader?.()) return;
    const keepOut = this.settings.keepOut || [];
    const place = a.place ? findPlace(a.place, this.map.id, keepOut, { training: what === 'train' }) : null;
    if (a.place && !place) { bot.log(`agreed to go to "${a.place}" but found no way there`, 'warn'); this.speak(['wait where is that', 'hmm idk the way there', 'nvm cant find it lol'][Math.floor(Math.random() * 3)]); return; }
    if (what === 'follow') { bot.log(`following ${from}, as agreed`); this.orderFollow(from); }
    else if (what === 'stay') { bot.log(`staying here, as ${from} asked`); this.following = null; this.remember(null); this.switchTo(this.idle(rand(30, 90))); }
    else if (what === 'go' && place) { bot.log(`going to ${mapName(place)}, as agreed with ${from}`); this.orderGo(place); }
    else if (what === 'train' && place) { bot.log(`going to train at ${mapName(place)}, as agreed with ${from}`); this.orderTrain(place); }
    else if (what === 'train') { bot.log(`training with ${from}, as agreed`); this.orderTrainWith(from); }
  }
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

export class Townsperson extends Orders(Questing(Shopping(Fighting(TownBrain)))) {}
export class Grinder extends Orders(GrindBrain) {}

/**
 * A party-quest helper: hangs around town waiting to be asked; says yes to a party invite from whoever its settings
 * allow (anyone, or the names listed); in a party it sticks with the leader, and in a party quest it does the stage's
 * job (pq/).
 */
export class Helper extends Orders(Shopping(Fighting(TownBrain))) {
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

  /** Waiting about town it stops to talk; in a party it keeps with the leader (and answers on the way). */
  stopsToTalk() { return !this.leader() && super.stopsToTalk(); }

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
        // (stocked up while waiting: a party quest takes potions)
        if (this.needsShopping()) { yield* this.restock(); continue; }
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
