/**
 * The roles a bot plays, and the orders every role takes from the page: go to a map, follow a player, join a player's
 * party. The townsperson lives in brain.mjs, the grinder in grind.mjs, the party-quest helper, the leader and the
 * hanger-out here (mini games in minigame.mjs; the
 * quests in pq/, leading in leading.mjs, bosses in hunting.mjs).
 */
import { Brain, TownBrain, rand, chance, pick } from './brain.mjs';
import { GrindBrain, Fighting } from './grind.mjs';
import { line, asks, pqCall } from './chat.mjs';
import { pqFor, pqByKey } from '../pq/index.mjs';
import { findPlace } from '../world/places.mjs';
import { Questing } from './questing.mjs';
import { Shopping } from './shop.mjs';
import { isFm, fmPlace, FM_ROOMS, ENTRANCE, spare, ats } from './market.mjs';
import { itemInfo, itemName } from '../world/items.mjs';
import { ShopKeeping } from './pshop.mjs';
import { HiredMerchanting } from './hired.mjs';
import { dealWords, parseSide } from './trade.mjs';
import { HP_POTIONS } from './combat.mjs';
import { mapName } from '../world/maps.mjs';
import { routeBetween } from '../world/route.mjs';
import { townOf, townsFrom, trainingMaps, trainingSpots, TOWNS, HANGOUT } from '../world/training.mjs';
import { voyage } from '../world/ships.mjs';
import { BossFighting } from './hunting.mjs';
import { Leading } from './leading.mjs';
import { Gaming, HANGOUTS } from './minigame.mjs';
import { bossByKey } from '../world/bosses.mjs';
import { an, busyWith } from './runs.mjs';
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
  /** Keeps with a player, for good or (`sec`) a while, as one tagging along goes its own way after. */
  orderFollow(name, sec = 0) {
    this.following = name;
    this.remember({ kind: 'follow', name, ...(sec ? { until: Date.now() + sec * 1000 } : {}) });
    this.switchTo(this.keepUp(name, sec));
  }
  *keepUp(name, sec = 0) {
    const end = sec ? Date.now() + sec * 1000 : 0;
    yield* this.follow(name, end ? { until: () => Date.now() > end } : {});
    if (this.following === name) this.following = null;
    if (this.bot.def.doing?.kind === 'follow' && this.bot.def.doing.name === name) this.remember(null);
  }
  /**
   * Off to train: one about town or in the market turns grinder for it, as that is what it is doing now (the
   * training its first plan as one, its stint a while longer). The grinder's brain, or null when it stays as it is.
   */
  asGrinder(why, sec) {
    const bot = this.bot, d = bot.def, svc = bot.service;
    if (!svc?.switchRole || d.manualRole || !['townsperson', 'merchant', 'hangout'].includes(d.role)) return null;
    svc.switchRole(bot, 'grinder', sec / 60 + rand(10, 30), why);
    return bot.brain !== this ? bot.brain : null;
  }
  /** Goes to a map to train there a while (a quarter of an hour or so), then back to town. */
  orderTrain(map, sec = rand(600, 1500)) {
    const g = this.asGrinder(`off to train at ${mapName(map)}`, sec);
    if (g) { g.orderTrain(map, sec); return; }
    this.remember({ kind: 'train', map, until: Date.now() + sec * 1000 });
    this.switchTo(this.trainAt(map, sec));
  }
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
    yield* this.travel(this.map.returnMap || townOf(bot));
  }
  /** Trains alongside someone: keeps with them, map to map, and fights the monsters near them, for a while. */
  orderTrainWith(name, sec = rand(600, 1500)) {
    const g = this.asGrinder(`training with ${name}`, sec);
    if (g) { g.expectInviteFrom = this.expectInviteFrom; g.orderTrainWith(name, sec); return; }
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
    if (d.kind === 'follow' && !this.leader?.() && (!d.until || left > 30)) {
      again(`following ${d.name} again`);
      this.following = d.name;
      if (d.until) this.remember({ kind: 'follow', name: d.name, until: Date.now() + left * 1000 });
      return this.keepUp(d.name, d.until ? left : 0);
    }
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
      // (a deal it wouldn't make after all: what it said yes to, taken back as a player would)
      const back = { broke: ['oh wait i dont have that many mesos'], 'needs it': ['actually i need that, sorry', 'wait i still need those lol'], 'no use for it': ['nah i dont really need that', 'hmm nvm i dont need it'],
        'too cheap': ['hmm thats too cheap actually', 'nah worth more than that'], 'too dear': ['hmm too much for me', 'nah too expensive'], unclear: ['wait what do u want for it?', 'how much tho?'] };
      // (too cheap: a price it would take instead, as a player haggles; else taken back)
      if (!r.ok && r.why === 'too cheap' && r.counter && bot.trade.counterOffer?.(from, parseSide(a.give, null) || { meso: 0, items: [] }, r.counter, (l) => this.speak(l))) return;
      if (!r.ok) this.speak(pick(back[r.why] || ['oh wait i dont have that lol', 'hmm actually i dont have that', 'nvm i dont have it']));
      // (the deal as it took it, in so many words: one it got wrong is put right before the window opens)
      else if (bot.trade.deal) this.speak(pick([`so ${dealWords(bot.trade.deal)}`, `k ${dealWords(bot.trade.deal)}`, `${dealWords(bot.trade.deal)}, opening trade`]));
      return;
    }
    if (what === 'give') return this.giveTo(from, a.give);
    // (keeping with a party's leader, or off for its next job: it doesn't wander off with someone on the way)
    if (this.leader?.() || this.onJob) return;
    const keepOut = this.settings.keepOut || [];
    const place = a.place ? findPlace(a.place, this.map.id, keepOut, { training: what === 'train' }) : null;
    if (a.place && !place) { bot.log(`agreed to go to "${a.place}" but found no way there`, 'warn'); this.speak(['wait where is that', 'hmm idk the way there', 'nvm cant find it lol'][Math.floor(Math.random() * 3)]); return; }
    if (what === 'follow') { bot.log(`following ${from}, as agreed`); this.orderFollow(from); }
    else if (what === 'lead') { bot.log(`leading ${from}${place ? ` to ${mapName(place)}` : ''}, as agreed`); this.orderLead(from, place); }
    else if (what === 'stay') { bot.log(`staying here, as ${from} asked`); this.following = null; this.remember(null); this.switchTo(this.idle(rand(30, 90))); }
    else if (what === 'go' && place) { bot.log(`going to ${mapName(place)}, as agreed with ${from}`); this.orderGo(place); }
    else if (what === 'train' && place) { bot.log(`going to train at ${mapName(place)}, as agreed with ${from}`); this.orderTrain(place); }
    else if (what === 'train') { bot.log(`training with ${from}, as agreed`); this.orderTrainWith(from); }
  }
  /**
   * Something it said it would give them, dropped at their feet as a player does: only what it has and can spare (not
   * its potions, ammunition, quest items or the gear it works toward, and nothing that can't be traded, as that is gone
   * once dropped), mesos too. Then back to what it was doing.
   */
  giveTo(name, words) {
    const bot = this.bot, carried = new Set();
    for (const tab of [1, 2, 3, 4]) for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) if (it && Number(slot) > 0) carried.add(it.id);
    const side = parseSide(words, [...carried]);
    const no = (lines, why) => { bot.log(`said it would give ${name} ${words || 'something'} but ${why}`); this.speak(pick(lines)); };
    if (!side) return no(['oh wait i dont have that lol', 'hmm actually i dont have that', 'nvm i dont have it'], 'it has none');
    if (!side.meso && !side.items.length) return no(['give u what?', 'what do u want?'], 'it was not clear what');
    for (const i of side.items) {
      if (bot.count(i.id) < i.qty) return no(['oh wait i dont have that many', 'hmm i dont have that many lol'], 'it has too few');
      if (itemInfo(i.id).tradeBlock || itemInfo(i.id).quest) return no(['oh that one cant be dropped sorry', 'cant drop that one, its untradeable'], 'it cannot be traded');
      if (spare(bot, i.id) < i.qty) return no(['actually i need that, sorry', 'wait i still need those lol'], 'it needs it');
    }
    if (side.meso && side.meso < 10) side.meso = 10;
    if (side.meso > (bot.meso || 0)) return no(['oh wait i dont have that many mesos', 'hmm im too broke for that lol'], 'it has too few mesos');
    const was = this.gen, g = this.dropFor(name, side, was);
    this.giftGen = g;
    this.switchTo(g);
  }
  *dropFor(name, side, was) {
    const bot = this.bot, b = this.body, n = name.toLowerCase();
    const them = () => [...bot.others.values()].find((p) => p.name.toLowerCase() === n);
    const what = [...side.items.map((i) => `${i.qty > 1 ? `${i.qty} ` : ''}${itemName(i.id)}`), side.meso ? `${side.meso} mesos` : ''].filter(Boolean).join(', ');
    try {
      bot.setActivity(`giving ${name} ${what}`);
      // (they may be on their way: a minute to turn up here)
      let o = them();
      for (let t = 0; !o && t < 60 && bot.state === 'online';) { t += yield* this.waitFor(1); o = them(); }
      if (!o) { bot.log(`was to give ${name} ${what}, but they never came`); this.speak(pick(['come find me and ill drop it', 'where r u? come here and ill drop it'])); return; }
      // next to them, facing them, standing on a floor
      if (Math.hypot(o.x - b.x, o.y - b.y) > 60) {
        const spot = this.spotNear(o.x + (o.x > b.x ? -35 : 35), o.y, 20) || { x: o.x, y: o.y };
        yield* this.walk(spot.x, spot.y, 20, 10);
        o = them() || o;
      }
      yield* this.face(o.x);
      let u = 0; while ((!b.fh || b.ladder) && u < 1.5) u += yield {};
      b.flush();
      yield* this.wait(rand(0.3, 0.7));
      for (const i of side.items) {
        const tab = Math.floor(i.id / 1000000);
        let left = i.qty;
        for (const [slot, it] of Object.entries(bot.inventory?.[tab] || {})) {
          if (left <= 0) break;
          if (!it || it.id !== i.id || Number(slot) <= 0) continue;
          const take = Math.min(left, it.qty || 1);
          bot.ch?.moveItem(tab, Number(slot), 0, take);
          left -= take;
          yield* this.wait(rand(0.4, 0.9));
        }
      }
      for (let m = side.meso; m >= 10; m -= 50000) {
        bot.ch?.dropMeso(Math.min(m, 50000));
        yield* this.wait(rand(0.4, 0.9));
      }
      // (left there for them: not picked up again by it or any other bot)
      this.leftFor = { x: b.x, y: b.y, until: Date.now() + 120000, to: o.id };
      bot.log(`dropped ${what} for ${name}`);
      this.speak(pick(['here u go', 'there u go', 'dropped it', 'its on the ground for u', 'here']));
      yield* this.wait(rand(1, 2));
    } finally {
      if (bot.state === 'online' && was && this.gen === this.giftGen) this.gen = was;
      this.giftGen = null;
    }
  }
  event(name, a) {
    // (a party member's line: what they still need on a party quest's stage, or that they are out of potions)
    if (name === 'groupChat' && a[0]?.mode === 1 && a[0].name !== this.bot.name) this.partyLine(a[0].name, String(a[0].text || ''));
    super.event(name, a);
  }
  /**
   * A party member's line, as players help each other in a party: a person saying how many of something they need on
   * a party quest's stage ("i need 25", kept for the stage's helpers to bring them) or that they are done; anyone out
   * of potions and asking for some.
   */
  partyLine(name, text) {
    const n = name.toLowerCase();
    if (!this.bot.service?.isBotName?.(name)) {
      const need = /\bneed\s+(\d{1,2})\b/i.exec(text);
      if (need && pqFor(this.map?.id)) { (this.heardNeed ??= new Map()).set(n, { n: Number(need[1]), at: Date.now() }); this.broughtTo?.delete(n); }
      else if (/\b(got (it|them|em|my pass|enough)|i'?m good|done|thats enough)\b/i.test(text)) this.heardNeed?.delete(n);
    }
    if (/\b(pots?|potions?)\b/i.test(text) && /\b(out|anyone|any|spare|need|some)\b/i.test(text) && !/\b(i have|i got|ill give|i can give|here|thanks?|thx|ty)\b/i.test(text)) this.potsAsked(name);
  }
  /**
   * A party member out of potions and asking: some of its own dropped at their feet (Orders.dropFor), when it has more
   * than it needs itself (a third of what it likes to carry, 30 at least). One of the party gives (the first to claim
   * it, any thread's); not while it stands on a stage's spot, fights for its life or is busy giving or trading.
   */
  async potsAsked(name) {
    const bot = this.bot, svc = bot.service, c = bot.combat;
    if (bot.state !== 'online' || this.body?.dead || this.giftGen || bot.trade?.room || (this.map && this.spotReady?.mapId === this.map.id)) return;
    const keep = Math.max(30, Math.round((this.wantPotions?.() || 80) / 3)), have = c.potionCount();
    if (have - keep < 10 || (bot.stats.maxHp && bot.stats.hp < bot.stats.maxHp * 0.3)) return;
    if (svc?.claimLine && !(await svc.claimLine(`pots:${bot.party?.id}:${name.toLowerCase()}:${Math.floor(Date.now() / 120000)}`, bot.id))) return;
    const counts = new Map();
    for (const [slot, it] of Object.entries(bot.inventory?.[2] || {})) if (it && Number(slot) > 0 && HP_POTIONS.has(it.id)) counts.set(it.id, (counts.get(it.id) || 0) + (it.qty || 1));
    const [id, n] = [...counts].sort((a, b) => b[1] - a[1])[0] || [];
    if (!id || this.giftGen) return;
    const qty = Math.min(30, n, have - keep);
    bot.log(`giving ${name} ${qty} ${itemName(id)}: they are out of potions`);
    this.speak(pick(['ill drop u some', 'sec, dropping some', 'i got u', 'here ill give u some']), { party: true });
    const was = this.gen, g = this.dropFor(name, { meso: 0, items: [{ id, qty }] }, was);
    this.giftGen = g;
    this.switchTo(g);
  }
  /**
   * Sets off with someone coming after it, as they asked ("i'll follow you"): to `place`, or where it was off to (the
   * map of its task, else a hunting map of its level), waiting for them at each map until they come through (a
   * minute at most; then on alone).
   */
  orderLead(name, place = null) {
    const bot = this.bot;
    const to = place || bot.def.doing?.map || trainingSpots(bot.stats.level || bot.def.level || 1, this.map.id, this.keepAway?.() || [], bot.def.fmFrom)[0]?.id || null;
    this.following = null;
    if (to) this.remember({ kind: 'go', map: to });
    this.switchTo(this.leadTo(name, to));
  }
  *leadTo(name, to) {
    const bot = this.bot, n = String(name).toLowerCase();
    const here = () => [...bot.others.values()].some((o) => String(o.name).toLowerCase() === n);
    this.keepPlan = true;
    try {
      if (!to || to === this.map.id) { bot.setActivity(`showing ${name} around`); yield* this.wait(rand(3, 6)); return; }
      let behind = true;
      for (let hops = 0; hops < 40 && this.map.id !== to && bot.state === 'online'; hops++) {
        const route = routeBetween(this.map.id, to, this.keepAway?.() || [], 40, bot.def.fmFrom);
        if (!route?.length) { yield* this.travel(to); break; }
        bot.setActivity(`leading ${name} to ${mapName(to)}`);
        if (!(yield* this.takePortal(route[0].portal.pn))) { yield* this.wait(2); continue; }
        // (on the next map: a wait for them to come through, a word if they are slow; on alone if they never do)
        if (!behind) continue;
        let w = 0;
        while (!here() && w < 60) { if (w > 15 && w < 16.1) this.speak(pick(['over here', 'this way', 'u coming?', 'through the portal'])); w += yield* this.waitFor(1); }
        if (!here()) { behind = false; bot.log(`${name} did not come after it: going on alone`); }
      }
      if (this.map.id === to && here()) this.speak(pick(['here', 'this is it', 'here we are', 'ok here']));
    } finally {
      this.keepPlan = false;
      if (bot.def.doing?.kind === 'go') this.remember(null);
    }
  }
  async request(from, text, kind) {
    // (they mean to come after it - "i'll follow you", "lead the way" -: off it goes, with them behind)
    if (kind !== 'party' && asks.lead(text) && !this.leader?.() && !this.onJob) {
      this.speak(pick(['ok follow me', 'k follow me', 'this way', 'come on then']), { whisper: kind === 'whisper' ? from : null });
      this.orderLead(from, null);
      return true;
    }
    return super.request(from, text, kind);
  }
  orderParty(name) {
    this.expectInviteFrom = { name, until: Date.now() + 180000 };
    this.bot.whisper(name, ['can i join ur party?', 'inv me pls', 'party?', 'hey can u invite me'][Math.floor(Math.random() * 4)]);
  }

  /** Keeps close to a player on this map, and goes after them when they leave it (their portal, or their map in the party list). */
  *follow(name, opts = {}) {
    const bot = this.bot;
    this.keepPlan = true;
    let lastSeen = null, lostFor = 0, noWay = 0;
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
        // (the party list knowing where they went already: the way there, not a guess at the portal)
        const known = member && member.map > 0 && member.map !== this.map.id;
        if (!known && lastSeen && lastSeen.map === this.map.id && Date.now() - lastSeen.at < 15000 && !pqFor(this.map.id)?.hasWays) {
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
          // (no way there, again and again: a longer while between tries, not one every few seconds)
          if (yield* this.travel(member.map)) noWay = 0; else yield* this.wait(++noWay > 2 ? rand(20, 40) : 3);
          continue;
        }
        bot.setActivity(`waiting for ${name}`);
        if (lostFor > 120 && !opts.leader) { this.following = null; return; }
      }
    } finally { this.keepPlan = false; }
  }
  *waitFor(sec) { let t = 0; while (t < sec) t += yield {}; return t; }
};

export class Townsperson extends Gaming(Orders(Questing(Shopping(Fighting(TownBrain))))) {
  get gearTrips() { return true; }
  *main() {
    // (about town, just taken up or just back in the game, where it can walk to Henesys: there most times, where
    // people hang out)
    const d = this.bot.def;
    if (!this.hangoutLook && this.map && this.map.id !== HANGOUT) {
      this.hangoutLook = true;
      if (chance(0.65) && townsFrom(this.map.id, this.keepAway(), d.fmFrom).some((t) => t.id === HANGOUT)) {
        this.bot.log('off to Henesys, where people hang out');
        this.remember({ kind: 'go', map: HANGOUT });
        yield* this.goTo(HANGOUT);
      }
    }
    yield* super.main();
  }
  /** Its day is the town's loop: it looks there whether to take up another role (brain.mjs lifeCheck). */
  get ownLife() { return true; }
  /**
   * Off to another town now and then, as a player moves on: once it has been in this one a while (each stay its own
   * length), one it can walk to, the nearer the likelier, one with hunting for its level likelier still, and Henesys,
   * where people hang out, the likeliest of all (a ship away, more often than other towns over the sea). False when it
   * stays.
   */
  *roam() {
    const bot = this.bot, d = bot.def;
    if (!this.map.town || Date.now() < (d.townSince || 0) + (d.stayFor || 30) * 60000) return false;
    const keepOut = this.keepAway(), level = bot.stats.level || d.level || 1;
    // (not one whose way there leads through monsters that could take it down in a few touches)
    const safe = (to, from = this.map.id) => (routeBetween(from, to, keepOut, 40, from === this.map.id ? d.fmFrom : null) || []).every((h) => h.portal.tm === to || !this.risky(h.portal.tm));
    let towns = townsFrom(this.map.id, keepOut, d.fmFrom).filter((t) => t.id !== this.map.id && safe(t.id));
    // (now and then, with mesos to spare, one over the sea: a ship (or two) away, counted as a long walk)
    const overSea = (bot.meso || 0) > 40000 && chance(0.3), toHangout = this.map.id !== HANGOUT && !towns.some((t) => t.id === HANGOUT) && (bot.meso || 0) > 10000 && chance(0.6);
    if (overSea || toHangout) {
      const near = new Set(towns.map((t) => t.id));
      for (const t of overSea ? TOWNS : [HANGOUT]) {
        if (t === this.map.id || near.has(t)) continue;
        const plan = voyage(this.map.id, t, { avoid: keepOut, level, meso: (bot.meso || 0) / 3, has: (id) => bot.count(id) > 0, fmExit: d.fmFrom });
        if (plan && safe(t, plan[plan.length - 1].to)) towns.push({ id: t, hops: 12 * plan.length });
      }
    }
    if (!towns.length) return false;
    const weight = towns.map((t) => (t.id === HANGOUT ? 5 : 1) * (trainingMaps(level, t.id, keepOut).length ? 2 : 1) / (1 + t.hops / 8));
    let r = Math.random() * weight.reduce((a, b) => a + b, 0), to = towns[0];
    for (let i = 0; i < towns.length; i++) if ((r -= weight[i]) <= 0) { to = towns[i]; break; }
    bot.log(`off to ${mapName(to.id)} for a change`);
    this.remember({ kind: 'go', map: to.id });
    yield* this.goTo(to.id);
    return true;
  }
}
export class Grinder extends Orders(GrindBrain) {}

/**
 * A hanger-out: Henesys and its market are its day, as players spend one there: standing about where people are,
 * sitting on the benches with them, chatting with whoever is around (with other bots more often than other roles do),
 * playing Omok and Match Cards (its own room with a set, anyone's with a free seat, a person's sooner than a bot's),
 * now and then over to the other of the two. One with the makings of a set takes them to Casey first. It stops for
 * anyone who walks up and talks, unless it sits at a game.
 */
export class Hangout extends Gaming(Orders(Shopping(Fighting(TownBrain)))) {
  get ownLife() { return true; }
  stopsToTalk() { return !this.bot.table && super.stopsToTalk(); }
  *main() {
    const bot = this.bot;
    yield* this.wait(rand(1, 3));
    for (;;) {
      // (a room it is in with nobody playing it: left)
      if (bot.table && !this.tableGen) this.leaveTable();
      if (this.lifeCheck()) return;
      if (HANGOUTS.includes(this.map.id)) { this.farTries = 0; this.farRetry = 0; }
      else if (!this.map.town || isFm(this.map.id) || Date.now() > (this.farRetry || 0)) {
        // off to Henesys (or its market), from the Free Market the way it came in
        const to = isFm(this.map.id) ? bot.def.fmFrom || HANGOUTS[0] : chance(0.75) ? HANGOUTS[0] : HANGOUTS[1];
        bot.setActivity(`off to ${mapName(to)} to hang out`);
        if (yield* this.travel(to)) { this.farTries = 0; continue; }
        // (no way there from here: after a few tries the town it is in will do, for a while before it tries again)
        this.farTries = (this.farTries || 0) + 1;
        if (this.farTries >= 4 && this.map.town) { this.farRetry = Date.now() + rand(8, 15) * 60000; this.farTries = 0; bot.log(`no way to Henesys for now: hanging out in ${this.map.name} instead`); }
        else { yield* this.idle(rand(20, 60)); continue; }
      }
      if (this.needsShopping?.() && chance(0.3)) { yield* this.restock(); continue; }
      if (yield* this.makeSet()) continue;
      // asked to play by someone with no room yet: theirs, once they open one
      const w = this.waitRoomOf;
      if (w && Date.now() < w.until) {
        const o = [...bot.others.values()].find((p) => p.name.toLowerCase() === w.name && p.game && p.game.count < p.game.cap && !p.game.locked);
        if (o) { this.waitRoomOf = null; if (yield* this.joinGame(o, { asked: true })) continue; }
      }
      // someone's room with a free seat: a person's more readily than a bot's
      const rooms = this.openRooms(), people = rooms.filter((o) => !o.bot);
      if (rooms.length && chance(people.length ? 0.6 : 0.35) && (yield* this.joinGame(people.length && chance(0.8) ? pick(people) : pick(rooms)))) continue;
      // its own room now and then (not where a few are waiting for someone already)
      if (Date.now() > (this.nextHost || 0) && chance(0.25) && this.gameSet() && this.openRooms(0).length < 3) {
        this.nextHost = Date.now() + rand(4, 14) * 60000;
        if (yield* this.hostGame()) continue;
      }
      // over to the other of the two now and then
      if (chance(0.03)) {
        const other = HANGOUTS.find((id) => id !== this.map.id);
        if (other && HANGOUTS.includes(this.map.id)) { bot.setActivity(`over to ${mapName(other)}`); yield* this.travel(other); continue; }
      }
      const r = Math.random();
      if (r < 0.4) {
        bot.setActivity('hanging out');
        const s = this.crowdSpot() || this.townSpot();
        if (s) yield* this.walk(s.x, s.y, 12, 40);
        yield* this.idle(rand(10, 45) / this.busy);
      } else if (r < 0.7 && this.map.seats.length) {
        const seat = yield* this.freeSeat();
        if (seat) { bot.setActivity('sitting around'); yield* this.sitAround(seat, rand(30, 150)); } else yield* this.idle(rand(8, 25));
      } else if (r < 0.78) {
        bot.setActivity('afk');
        yield* this.wait(rand(30, 120) / this.busy);
      } else {
        bot.setActivity('chilling');
        yield* this.idle(rand(8, 30) / this.busy);
      }
    }
  }
  /** A spot near someone on the map (a person likelier than a bot), not on top of them; null with nobody about. */
  crowdSpot() {
    const b = this.body, people = [...this.bot.others.values()].filter((o) => Math.abs(o.x - b.x) < 2500 && Math.abs(o.y - b.y) < 1200);
    if (!people.length) return null;
    // the people about, in knots: those standing on about the same level within a few steps of each other
    const knots = [];
    for (const o of [...people].sort((p, q) => p.x - q.x)) {
      const k = knots.find((n) => Math.abs(n.y - o.y) < 60 && o.x - n.right < 180);
      if (k) { k.who.push(o); k.right = o.x; k.x = k.who.reduce((s, p) => s + p.x, 0) / k.who.length; } else knots.push({ who: [o], x: o.x, y: o.y, right: o.x });
    }
    // a small one to join (two to four: a person's likelier), seldom a big one; now and then a new spot of its own
    // away from the big ones, so the town fills in small knots across the map, not one heap
    const w = knots.map((k) => (k.who.length >= 5 ? 0.15 : k.who.length === 4 ? 0.5 : 1) * (k.who.some((o) => !o.bot) ? 2 : 1));
    const big = knots.filter((k) => k.who.length >= 4);
    const fresh = big.length ? 1.2 : 0.4;
    let r = Math.random() * (w.reduce((a, c) => a + c, 0) + fresh);
    for (let i = 0; i < knots.length; i++) if ((r -= w[i]) <= 0) return this.spotNear(knots[i].x + (chance(0.5) ? -1 : 1) * rand(40, 110), knots[i].y, 40);
    for (let tries = 0; tries < 6; tries++) {
      const s = this.townSpot?.(200);
      if (s && !big.some((k) => Math.abs(k.x - s.x) < 350 && Math.abs(k.y - s.y) < 120)) return s;
    }
    return null;
  }
  /** Sitting a while, free to chat with whoever is about meanwhile; up again after. */
  *sitAround(seat, sec) {
    if (!(yield* this.walk(seat.x, seat.y, 3)) || this.seatTaken(seat)) return;
    yield* this.wait(rand(0.3, 1));
    this.bot.ch?.cancelChair(seat.id);
    yield* this.idle(sec);
    if (this.body.seat !== null && this.body.seat !== undefined) { this.bot.ch?.cancelChair(-1); yield* this.wait(0.5); }
  }
}

/**
 * A party-quest helper: hangs around town waiting to be asked; says yes to a party invite from whoever its settings
 * allow (anyone, or the names listed); in a party it sticks with the leader, and in a party quest it does the stage's
 * job (pq/). One going along on a bots' run (a party quest or a boss hunt another bot gets up) goes to where the party
 * meets and takes that leader's invite; on a boss hunt it fights the boss where the leader finds it.
 */
export class Helper extends Orders(BossFighting(Shopping(Fighting(TownBrain)))) {
  acceptsInvite(name) {
    const run = this.bot.def.joinRun;
    if (run && Date.now() < run.until && run.leader.toLowerCase() === String(name).toLowerCase()) return true;
    const allow = this.bot.def.helpWith || 'anyone';
    const named = allow === 'anyone' || String(allow).toLowerCase().split(/[\s,]+/).includes(name.toLowerCase());
    // (calling J> at a party quest's NPC: whoever invites it, a bot getting one up or a person it may help)
    if (this.seeking()) return named || !!this.bot.service?.isBotName?.(name);
    if (this.bot.service?.isBotName?.(name)) return false;
    return named;
  }

  event(name, a) {
    if (name === 'chat') { this.heardChannel(a[0]); this.heardJ(a[0]); }
    super.event(name, a);
  }
  /** Someone at its party quest's NPC calling for a party for it ("J>KPQ@@@@"): who, when, and whether a person. */
  heardJ(m) {
    const bot = this.bot, want = this.seeking(), info = want && pqByKey(want.key)?.info;
    if (!info || !m || m.id === bot.charId || this.map?.id !== info.recruit) return;
    // ("J>KPQ", "J>PQ", "LF KPQ", "kpq?" and the like: chat.mjs pqCall)
    const o = bot.others.get(m.id);
    if (!o || !pqCall(m.text, info.short)) return;
    (this.jHeard ??= new Map()).set(o.id, { name: o.name, person: !o.bot, at: Date.now(), ch: bot.channel });
  }
  /**
   * Waiting at the NPC with others calling for the same party quest, or a person calling for one: it gets the party up
   * itself and leads it, as a player tired of waiting does, the person invited first. One of those waiting does (the
   * first to claim the quest's lobby, any thread's), and not while a party for it is being got up on this channel.
   */
  *takeLead(want, info) {
    const bot = this.bot, svc = bot.service, d = bot.def, now = Date.now();
    if (!svc?.runs || now - (this.leadLook || 0) < 15000) return false;
    this.leadLook = now;
    // (a call counts on the channel it was heard on: one who has gone over with the bots has a leader there already)
    for (const [id, h] of this.jHeard || []) if (now - h.at > 4 * 60000 || !bot.others.has(id) || h.ch !== bot.channel) this.jHeard.delete(id);
    const heard = [...(this.jHeard?.values() || [])], people = heard.filter((h) => h.person);
    // (a crowd of bots only when the bots get runs up among themselves, and room for another run; a person, always)
    const crowd = heard.length >= Math.max(2, info.party[0] - 2) && svc.settings?.runs !== false && svc.runs.runs.size < (Number(svc.settings?.maxRuns) || 3);
    // (only a party quest the bots can take a party through themselves: info.auto)
    if (!info.auto || (!people.length && !crowd)) return false;
    // (taken here - a party inside, or a leader on its way to get one up -: a crowd of bots waits its turn, but a person
    // calling gets one got up on a channel where it is free, told so, as leadPq goes over and says where; a party being
    // got up here already, its leader invites them)
    const busy = svc.runs.active('pq', want.key, bot.channel, bot);
    if (busy && (!people.length || (busy.state === 'gathering' && (busy.joined?.size || 0) < (busy.party?.[1] || info.party[1]) - 1))) return false;
    if (!people.length && !chance(0.35)) return false;   // (not every one of them at the same moment)
    if (people.length) {
      // (one of those waiting answers a person's call, not each of them)
      let mine;
      const key = `pqcall:${want.key}:${bot.channel}:${people.map((h) => h.name).sort().join(',')}`;
      Promise.resolve(svc.claimLine ? svc.claimLine(key, bot.id, 90000) : true).then((v) => { mine = v; }, () => { mine = false; });
      for (let t = 0; mine === undefined && t < 3;) t += yield {};
      if (!mine) return false;
    }
    if (!busy) {
      if (yield* svc.runs.claimAcross(bot, 'pq', want.key)) svc.runs.claim(bot, 'pq', want.key);
      else if (!people.length) return false;
    }
    d.lead = { kind: 'pq', key: want.key, invite: people.map((h) => h.name), here: true };
    this.stopSeeking(null);
    const why = people.length ? `${people.map((h) => h.name).join(', ')} called for ${an(info.short)} party` : `${heard.length} others waiting for ${an(info.short)} party`;
    svc.switchRole(bot, 'leader', 60, `${why}: getting one up itself`);
    return true;
  }
  /**
   * Someone at its party quest's NPC naming another channel for that quest ("kpq busy here, going ch2", "kpq on ch3"):
   * noted, to go over (lookForPq). The last channel the line names that isn't this one is where.
   */
  heardChannel(m) {
    const bot = this.bot, want = this.seeking(), info = want && pqByKey(want.key)?.info;
    if (!info || !m || m.id === bot.charId || this.map?.id !== info.recruit) return;
    const text = String(m.text || '');
    if (!new RegExp(`\\b${info.short}\\b`, 'i').test(text)) return;
    const named = [...text.matchAll(/\b(?:ch|channel|cc)\s*(?:to\s*)?(?:ch\s*)?(\d{1,2})\b/gi)].map((c) => Number(c[1]) - 1);
    const ch = named.reverse().find((c) => c !== bot.channel && c >= 0 && c < (bot.service?.channelCount || 1));
    if (ch === undefined) return;
    this.ccHint = { ch, until: Date.now() + 90000, from: bot.others.get(m.id)?.name || 'someone' };
  }

  /** The party quest it is looking for a party for (d.lookingFor), still wanted and not in a party, or null. */
  seeking() {
    const l = this.bot.def.lookingFor;
    return l && Date.now() < l.until && !this.bot.party && pqByKey(l.key) ? l : null;
  }
  /**
   * Where to wait for a party quest's party: along the floor people wait on there (info.waitAt { x1, x2, y }), or about
   * its NPC; of a few spots tried, the one furthest from everyone else there, so those waiting spread out.
   */
  waitSpot(info, npc) {
    const a = info.waitAt, others = [...this.bot.others.values()];
    let best = null, bestGap = -1;
    for (let i = 0; i < 12; i++) {
      const s = a ? this.reachableNear(rand(a.x1, a.x2), a.y) : this.reachableNear(npc.x + rand(-220, 220), npc.y);
      if (!s || (a && Math.abs(s.y - a.y) > 20)) continue;
      const gap = others.reduce((g, o) => Math.min(g, Math.abs(o.x - s.x) + Math.abs(o.y - s.y) * 2), 9999);
      if (gap > bestGap) { bestGap = gap; best = s; }
    }
    return best || this.spotNear(npc.x, npc.y, 90);
  }
  /** No longer looking (`why` for its log); not again for a while. */
  stopSeeking(why) {
    const d = this.bot.def;
    this.atNpc = null;
    if (!d.lookingFor) return;
    delete d.lookingFor;
    d.lastLook = Date.now();
    if (why) this.bot.log(`stopped looking for a party quest: ${why}`);
    this.bot.service?.store?.save?.();
  }
  /**
   * Looking for a party quest's party, as players do: to its NPC, standing in front of it, "J>KPQ@@@@@@@@" now and then,
   * until someone invites it (the invite is taken, acceptsInvite) or it has waited long enough.
   */
  *lookForPq(want) {
    const bot = this.bot, info = pqByKey(want.key).info;
    // (where to call: the channel of a leader who asked it along, else channel 1, where most look for a party and so
    // most are found; once a seek, as a crowd there or someone's word may send it on from there)
    if (this.chFor !== want.until) {
      this.chFor = want.until;
      const home = Number.isInteger(want.channel) ? want.channel : 0;
      if (bot.channel !== home && home < (bot.service?.channelCount || 1)) {
        yield* this.toChannel(home, Number.isInteger(want.channel) ? `the party it was asked along to is on channel ${home + 1}` : `most look for ${an(info.short)} party on channel 1`);
        this.atNpc = null;
      }
    }
    if (this.map.id !== info.recruit) {
      this.atNpc = null;
      bot.setActivity(`going to ${mapName(info.recruit)} for ${an(info.short)}`);
      // (tried again before it gives up, as the leader does: one miss on the way isn't no way)
      let there = false;
      for (let tries = 0; tries < 3 && !there; tries++) { if (tries) yield* this.wait(rand(2, 4)); there = (yield* this.travel(info.recruit)) || this.map.id === info.recruit; }
      if (!there) { this.stopSeeking(`no way to ${mapName(info.recruit)}`); yield* this.wait(5); return; }
    }
    const npc = [...bot.npcs.values()].find((n) => n.id === info.npc);
    if (npc && this.atNpc !== want.key) {
      // (somewhere about it to wait, apart from the others waiting, as people stand about there)
      const s = this.waitSpot(info, npc);
      if (s) yield* this.walk(s.x, s.y, 15, 60);
      yield* this.face(npc.x);
      this.atNpc = want.key;
      this.lastJCall = 0;
      this.shiftAt = Date.now() + rand(90, 240) * 1000;
    } else if (npc && Date.now() > (this.shiftAt || 0)) {
      // (a few steps to somewhere else along there now and then, as a person waiting does)
      this.shiftAt = Date.now() + rand(90, 240) * 1000;
      const s = this.waitSpot(info, npc);
      if (s && Math.abs(s.x - this.body.x) > 40) { yield* this.walk(s.x, s.y, 15, 30); yield* this.face(npc.x); }
    }
    // (invited while on its way or walking up: no call)
    if (bot.party || !this.seeking()) return;
    // (told where a party is being got up, "going ch2 for kpq": over there, as most of the others waiting go)
    const hint = this.ccHint;
    if (hint) {
      this.ccHint = null;
      if (Date.now() < hint.until && chance(0.75)) {
        if (yield* this.toChannel(hint.ch, `${hint.from} is getting ${an(info.short)} up on channel ${hint.ch + 1}`, chance(0.4) ? pick(['omw', 'ok', 'coming', 'k cc']) : null)) this.lastJCall = 0;
        return;
      }
    }
    // (the quest taken on this channel and a crowd waiting at its NPC: one of them off now and then to a channel where
    // it is free and fewer wait)
    if (Date.now() - (this.crowdLook || 0) > 60000 && npc) {
      this.crowdLook = Date.now();
      const svc = bot.service, near = (o) => Math.abs(o.x - npc.x) < 350 && Math.abs(o.y - npc.y) < 200;
      const here = 1 + [...bot.others.values()].filter(near).length;
      const taken = !!svc?.runs?.active('pq', want.key, bot.channel, bot);
      if (svc?.crowdOn && (taken ? here >= 6 : here >= 12) && chance(0.4) && Date.now() - (this.ccAt || 0) > 3 * 60000) {
        const to = svc.channels().filter((c) => c !== bot.channel && !svc.runs.active('pq', want.key, c, bot)).map((c) => ({ c, n: svc.crowdOn(info.recruit, c) })).sort((a, b) => a.n - b.n)[0];
        const why = `${taken ? `the ${info.name} is taken` : 'too many waiting'} on channel ${bot.channel + 1} (${here} at its NPC)`;
        if (to && to.n < svc.crowdOn(info.recruit, bot.channel) - 3) {
          if (yield* this.toChannel(to.c, why, chance(0.5) ? pick([`${info.short} full here, cc`, `too many ppl for ${info.short.toLowerCase()} here`, `trying ch${to.c + 1} for ${info.short.toLowerCase()}`]) : null)) this.lastJCall = 0;
          return;
        }
      }
    }
    // (enough calling for one here, or a person calling: it gets the party up itself)
    if (yield* this.takeLead(want, info)) return;
    bot.setActivity(`looking for ${an(info.short)} party`);
    if (Date.now() - (this.lastJCall || 0) > rand(30, 70) * 1000) { this.lastJCall = Date.now(); bot.say(`J>PQ${ats(bot, 0, 10)}`); }   // ("J>PQ", bare or with a few @s: at its NPC, the quest there)
    for (let t = 0; t < 6 && !this.leader();) t += yield {};
    if (Date.now() > want.until && !this.leader()) this.stopSeeking('nobody asked it along');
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
  stopsToTalk() { return !this.leader() && !this.bot.def.joinRun && super.stopsToTalk(); }

  leader() {
    const p = this.bot.party;
    if (!p || p.leader === this.bot.charId) return null;
    return p.members?.find((m) => m.id === p.leader) || null;
  }

  /** The bots' run it is going along on, still under way (or null). */
  myRun() {
    const j = this.bot.def.joinRun;
    return j && Date.now() < j.until && this.bot.service?.runs?.get(j.id) ? j : null;
  }

  *main() {
    const bot = this.bot;
    for (;;) {
      const lead = this.leader();
      // (left on a party quest's map with no leader - its bonus or exit after the party broke up - out the way it has)
      const stuck = !lead && pqFor(this.map.id);
      if (stuck) { yield* stuck.run(this, { id: -1, name: '' }); yield* this.wait(2); continue; }
      if (!lead) {
        if (this.lifeCheck()) return;
        // going along on a bots' run: to where the party meets, for the leader's invite
        const run = this.myRun();
        if (run) { yield* this.goToRun(run); continue; }
        // wanting a party quest (asked along, or a helper now, by trade or for a stint, whose level one fits): at its
        // NPC calling for a party
        const d = bot.def, svc = bot.service;
        if (!this.seeking() && d.lookingFor) this.stopSeeking(d.lookingFor.until <= Date.now() ? 'nobody asked it along' : null);
        if (!this.seeking() && svc?.runs && !busyWith(bot) && Date.now() - (d.lastLook || 0) > (this.lookGap ??= rand(8, 20)) * 60000 && Date.now() - (d.lastRun || 0) > 20 * 60000) {
          this.lookGap = null;
          const key = svc.runs.pqToSeek(bot);
          if (key) svc.runs.seek(bot, key, rand(25, 45));
        }
        const want = this.seeking();
        // (stocked up first: there is no store inside a party quest; and room made in its etc tab there, its cheapest
        // goods sold, for the coupons and passes - the one trip to a store, before the quest, not one of its own)
        if (want && Date.now() - (this.pqStockAt || 0) > 10 * 60000 && (this.lowForPq() || bot.freeSlots(4) < 3)) {
          this.pqStockAt = Date.now();
          bot.log(`stocking up before ${an(pqByKey(want.key).info.short)}${bot.freeSlots(4) < 3 ? ', and making room in its bag' : ''}`);
          yield* this.restock({ etcRoom: 3 });
          continue;
        }
        // (and room in its bag: a full etc tab takes no coupon or pass inside, and there is no store there either)
        if (want && bot.freeSlots(4) < 2 && Date.now() - (this.pqRoomAt || 0) > 10 * 60000) {
          this.pqRoomAt = Date.now();
          yield* this.makeRoom?.(4, 2, an(pqByKey(want.key).info.short));
          continue;
        }
        if (want) { yield* this.lookForPq(want); continue; }
        // (out on a map with monsters, as after a boss hunt: back to its town to wait, as it doesn't hunt meanwhile)
        if (this.map.mobSpawns.length && !this.map.town && this.map.returnMap !== this.map.id) {
          bot.setActivity('back to town');
          if (!(yield* this.travel(this.map.returnMap))) yield* this.wait(10);
          continue;
        }
        // (stocked up while waiting: a party quest takes potions)
        if (this.needsShopping()) { yield* this.restock(); continue; }
        bot.setActivity('waiting for a party');
        const town = super.main();
        let t = 0, keys = {};
        while (!this.leader() && !this.myRun() && t < 20) { const dt = yield keys; t += dt; keys = town.next(dt).value || {}; }
        bot.walker?.stop();
        continue;
      }
      // (in a party now: no longer looking)
      if (bot.def.lookingFor) this.stopSeeking(null);
      // (a party whose leader is offline - one left from long ago - left after a minute, as a player would)
      if (this.leaderOffline()) { bot.log(`left ${lead.name}'s party: they are offline`); bot.ch?.partyLeave(); this.offlineSince = 0; yield* this.wait(2); continue; }
      // in a party: a party quest's stage when we are in one, a boss hunt's boss when it is here, else with the leader
      const pq = pqFor(this.map.id);
      if (pq) {
        // (room in its bag for what the stage has it pick up, once a map: a full etc tab takes none of it)
        if (bot.freeSlots(4) < 2 && this.pqRoomMap !== this.map.id) { this.pqRoomMap = this.map.id; yield* this.makeRoom?.(4, 2, `the ${pq.name}`); }
        yield* pq.run(this, lead); continue;
      }
      // (its leader gone over to another channel - a quieter one, or where the boss is up -: over there too)
      const away = () => { const l = this.leader(); return !!l && l.channel >= 0 && l.channel !== bot.channel; };
      if (away() && (yield* this.toChannel(lead.channel, `with ${lead.name}, on channel ${lead.channel + 1}`))) continue;
      const j = this.bot.def.joinRun, hunt = j?.kind === 'boss' ? bossByKey(j.key) : null;
      if (hunt && this.bossHere(hunt)) { yield* this.fightBoss(hunt); continue; }
      const wasAway = away();
      yield* this.follow(lead.name, { leader: true, close: 120, until: () => this.leader()?.name !== lead.name || !!pqFor(this.map.id) || (!!hunt && !!this.bossHere(hunt)) || this.leaderOffline() || (!wasAway && away()) });
    }
  }

  /** Has the party's leader been offline (channel -2 in the party list) a minute or more, outside a party quest? */
  leaderOffline() {
    const lead = this.leader();
    if (!lead || lead.channel !== -2 || pqFor(this.map.id)) { this.offlineSince = 0; return false; }
    this.offlineSince ||= Date.now();
    return Date.now() - this.offlineSince > 60000;
  }

  /** To where the run's party meets, then close to its leader, a word that it is here, and about until the invite. */
  *goToRun(run) {
    const bot = this.bot;
    if (this.map.id !== run.meet) {
      bot.setActivity(`going to join ${run.leader}'s ${run.name}`);
      if (!(yield* this.travel(run.meet))) { bot.service?.runs?.leave(bot, 'no way to where the party meets'); yield* this.wait(5); return; }
    }
    bot.setActivity(`waiting for ${run.leader}'s invite`);
    const o = [...bot.others.values()].find((p) => p.name.toLowerCase() === run.leader.toLowerCase());
    if (o) {
      if (this.saidHere !== run.id) { this.saidHere = run.id; this.speak(pick(['me', 'here', 'im here', `${run.leader} inv`, 'inv pls', 'me pls'])); }
      if (Math.hypot(o.x - this.body.x, o.y - this.body.y) > 160) { const s = this.spotNear(o.x, o.y, 100); if (s) yield* this.walk(s.x, s.y, 20, 30); }
    }
    for (let t = 0; t < 8 && !this.leader();) t += yield {};
  }
}

/**
 * A leader: gets a party quest or a boss hunt up and takes the party through it (leading.mjs), then back to its own
 * role. A bot whose own role this is leads one run after another, training in between when nothing fits.
 */
export class Leader extends Orders(Leading(BossFighting(Shopping(Fighting(TownBrain))))) {}

/**
 * A merchant: lives in the Free Market. Most stand about its Entrance calling out now and then what they sell and what
 * they want ("S>Elixirs 2k ea@@@@@@"); the board matches one with another and they trade there, through the window;
 * now and then one goes into a room to look through the shops. One with a store permit keeps a shop in a room instead
 * (shops can't go up in the Entrance). It stops to talk when someone walks up.
 */
export class Merchant extends Orders(HiredMerchanting(ShopKeeping(Shopping(Fighting(TownBrain))))) {
  stopsToTalk() { return !this.meeting && !this.shopOpen && super.stopsToTalk(); }
  /** A room for a shop, or to look through: where other merchants are, mostly the first few. */
  pickRoom() {
    const count = new Map();
    for (const b of this.bot.service?.bots?.values?.() || []) if (b !== this.bot && b.state === 'online' && b.def.role === 'merchant' && isFm(b.map?.id ?? 0)) count.set(b.map.id, (count.get(b.map.id) || 0) + 1);
    const rooms = FM_ROOMS.slice(0, 6).map((r) => ({ r, w: 1 + (count.get(r) || 0) * 2 }));
    let x = Math.random() * rooms.reduce((s, o) => s + o.w, 0);
    for (const o of rooms) if ((x -= o.w) <= 0) return o.r;
    return rooms[0].r;
  }
  *main() {
    const bot = this.bot;
    yield* this.wait(rand(2, 5));
    if (this.lifeCheck()) return;
    // (the Free Market is busiest on channel 1: there, as players are, when it can change)
    if (bot.channel !== 0) yield* this.toChannel(0, 'the Free Market is busiest on channel 1');
    // a shopkeeper: its shop in a room, for as long as it stays open
    if (this.permit()) {
      if (!isFm(this.map.id) || this.map.id === ENTRANCE) { bot.setActivity('going to the Free Market'); if (!(yield* this.travel(this.pickRoom()))) { yield* this.wait(10); return; } }
      if (yield* this.keepShop()) return;
    }
    // the rest: the Entrance, calling out ads
    if (this.map.id !== ENTRANCE) { bot.setActivity('going to the Free Market'); if (!(yield* this.travel(ENTRANCE))) { yield* this.wait(10); return; } }
    const spot = this.randomSpot();
    if (spot) yield* this.walk(spot.x, spot.y);
    for (;;) {
      if (this.lifeCheck()) return;
      // a hired merchant: Fredrick once it has closed; a new one when its goods are worth it (NX and a permit bought
      // first if it has none), then back here to call out
      if (yield* this.collectFredrick()) continue;
      if (this.wantsMerchant() && chance(0.5) && (yield* this.getPermit()) && (yield* this.openMerchant())) {
        if (this.map.id !== ENTRANCE) yield* this.travel(ENTRANCE);
        continue;
      }
      bot.setActivity('trading at the Free Market Entrance');
      const line = bot.service?.market?.advertise(bot);
      if (line) bot.say(line);
      yield* this.idle(rand(30, 80) / this.busy);
      if (chance(0.06)) yield* this.lookAround();
      else if (chance(0.08)) { const s = this.randomSpot(); if (s) yield* this.walk(s.x, s.y); }
    }
  }
  /** Into a room to look through its shops (and buy what it is after), then back to the Entrance. */
  *lookAround() {
    const bot = this.bot;
    bot.setActivity('looking through the shops');
    if (!(yield* this.travel(this.pickRoom()))) return;
    for (let i = 0, n = 1 + Math.floor(Math.random() * 3); i < n; i++) if (!(yield* this.browseShops())) break;
    yield* this.travel(ENTRANCE);
    const s = this.randomSpot();
    if (s) yield* this.walk(s.x, s.y);
  }
  /** Off to a seller's room for a deal the board made; the seller opens the window there. */
  meetSeller(name, map) { this.switchTo(this.goMeet(name, map)); }
  *goMeet(name, map) {
    const bot = this.bot;
    this.meeting = true;
    try {
      if (this.map.id !== map) { bot.setActivity(`going to ${fmPlace(map)} to buy`); if (!(yield* this.travel(map))) return; }
      const o = [...bot.others.values()].find((p) => p.name === name);
      if (o) { const s = this.spotNear(o.x + (Math.random() < 0.5 ? -70 : 70), o.y, 30); if (s) yield* this.walk(s.x, s.y, 12, 30); yield* this.face(o.x); }
      bot.setActivity(`trading with ${name}`);
      for (let t = 0; t < 120 && (bot.trade.room || bot.trade.dealWith(name)); ) t += yield {};
    } finally { this.meeting = false; }
  }
}

export function brainFor(bot) {
  switch (bot.def.role) {
    case 'helper': return new Helper(bot);
    case 'grinder': return new Grinder(bot);
    case 'merchant': return new Merchant(bot);
    case 'leader': return new Leader(bot);
    case 'hangout': return new Hangout(bot);
    default: return new Townsperson(bot);
  }
}

export { Brain };
