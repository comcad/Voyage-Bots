/**
 * What the party quests share, from a helper's side: who of the party is here, handing items to the leader, and the
 * stages where members stand on the right few of a row of spots (ropes, platforms, barrels, boxes) while the leader
 * asks whether it is right.
 */
import { rand, chance } from '../bot/brain.mjs';
import { line } from '../bot/chat.mjs';

/** Every way to put k members on n spots, in one order (so all bots agree which comes next). */
export function combos(n, k) {
  const out = [], pick = [];
  const go = (from) => {
    if (pick.length === k) { out.push([...pick]); return; }
    for (let i = from; i <= n - (k - pick.length); i++) { pick.push(i); go(i + 1); pick.pop(); }
  };
  go(0);
  return out;
}

/**
 * The party members on this map, the leader first, then by name (every bot works this out the same way): those seen
 * here, and those the party list puts on this map (one whose arrival was missed still counts).
 */
export function membersHere(brain) {
  const bot = brain.bot, p = bot.party;
  if (!p) return [];
  const here = p.members.filter((m) => m.id === bot.charId || m.map === brain.map?.id || [...bot.others.values()].some((o) => o.id === m.id));
  return here.sort((a, b) => (a.id === p.leader ? -1 : b.id === p.leader ? 1 : a.name.localeCompare(b.name)));
}

/** The party's bots on this map other than the leader, by name: who does which share of a stage. */
export function helpersHere(brain, lead) { return membersHere(brain).filter((m) => m.id !== lead.id); }

/** Has a stage's clear come since `since` (only the stage it was asked on: the last one's is still in the list)? */
export const clearedSince = (brain, since) => (brain.effects || []).some((e) => e.at >= since && /clear/i.test(e.name));

/** The service's bot playing a character (by id), or null (a person, or a character this service doesn't run). */
export function botOf(brain, charId) {
  for (const b of brain.bot.service?.bots?.values?.() || []) if (b.charId === charId) return b;
  return null;
}

/**
 * The leader's side of a stage that brings it items: it picks up what the others leave for it (or what lies about)
 * until it has `want` (a number, or a function for one that changes) or `most` seconds have gone; meanwhile it fights
 * close by, as a leader does. `near`: how far off a drop it goes for; `fight(m)`: which monsters it takes on;
 * `before()`: a step of the stage's own taken first each time (returning the seconds it took, or 0).
 */
export function* collect(brain, itemId, want, most = 600, { near = Infinity, reach = 300, fight = () => true, before = null } = {}) {
  const bot = brain.bot, b = brain.body;
  const need = () => (typeof want === 'function' ? want() : want);
  let t = 0;
  while (bot.count(itemId) < need() && t < most) {
    if (before) { const s = yield* before(); if (s) { t += s; continue; } }
    const d = [...bot.drops.values()].find((x) => x.id === itemId && Math.abs(x.x - b.x) < near && Math.abs(x.y - b.y) < (near === Infinity ? Infinity : 200) && (x.tried || 0) < 8);
    if (d) { const t0 = b.now; yield* brain.walk(d.x, d.y, 6, 10); yield* brain.wait(0.3); bot.combat.pickup(d); yield* brain.wait(0.5); t += (b.now - t0) / 1000 + 0.8; continue; }
    const m = brain.pickMob((q) => fight(q) && Math.abs(q.x - b.x) < reach && Math.abs(q.y - b.y) < (reach > 300 ? 200 : 120));
    if (m) { const t0 = b.now; yield* brain.fight(m, 8); t += (b.now - t0) / 1000 + 0.1; }
    else t += yield* brain.waitFor(1);
  }
  return bot.count(itemId) >= need();
}

/**
 * The leader asks the stage's NPC each time the others call for a check (in party chat), until `done(text)` says the
 * answer is right, the stage's clear shows, or `most` seconds go by. With nobody asking for a minute and a half it
 * asks anyway, unless `onlyAsked`. `onAnswer(text)`: what it says of each try.
 */
export function* checks(brain, npcId, mapId, { most = 1200, onlyAsked = false, done = () => false, onAnswer = null } = {}) {
  const since = Date.now();
  // (only what is asked here: a "check" said for an earlier stage is done with)
  let asked = brain.checkAsked || 0;
  while (brain.map.id === mapId && Date.now() - since < most * 1000) {
    let w = 0;
    while ((brain.checkAsked || 0) <= asked && (onlyAsked || w < 90) && !clearedSince(brain, since) && brain.map.id === mapId && Date.now() - since < most * 1000) w += yield* brain.waitFor(1);
    if (clearedSince(brain, since)) return true;
    if (brain.map.id !== mapId || (brain.checkAsked || 0) <= asked && onlyAsked) break;
    asked = brain.checkAsked || 0;
    yield* brain.waitFor(rand(1, 2.5));
    const p = yield* brain.talkTo(npcId, 60), text = (p?.text || '').replace(/#\w/g, '');
    if (p) yield* brain.answer(p, 1);
    if (done(text)) return true;
    onAnswer?.(text);
  }
  return clearedSince(brain, since);
}

const plural = (word, n) => (n === 1 ? word : word.endsWith('s') ? `${word}es` : `${word}s`);

/**
 * Hands an item to the leader: next to them, dropped at their feet (marked as theirs, so the other bots leave it), with
 * a word in party chat. `word`: what it is called there.
 */
export function* giveItems(brain, lead, itemId, word = 'pass') {
  const bot = brain.bot, tab = Math.floor(itemId / 1000000);
  for (let tries = 0; tries < 6 && bot.count(itemId) > 0; tries++) {
    const o = [...bot.others.values()].find((p) => p.id === lead.id);
    if (!o) { yield* brain.wait(2); continue; }
    const spot = brain.spotNear(o.x, o.y, 30) || { x: o.x, y: o.y };
    const there = yield* brain.walk(spot.x, spot.y, 15, 30);
    // (a leader it can't get to, below a drop it can't climb back from, is given them later)
    if (Math.abs(brain.body.x - o.x) > 80 || Math.abs(brain.body.y - o.y) > 60) { if (!there) { yield* brain.wait(rand(1, 2)); return; } continue; }
    const it = bot.combat.find(tab, (id) => id === itemId);
    if (!it) break;
    const n = it.qty || 1, what = `${n} ${plural(word, n)}`;
    // (from where it stands now, as the server hears it: an item falls from the player's last known place)
    brain.body.flush();
    yield* brain.wait(0.3);
    bot.ch?.moveItem(tab, it.slot, 0, n);
    brain.leftFor = { x: brain.body.x, y: brain.body.y, until: Date.now() + 60000, to: lead.id };
    bot.log(`dropped ${what} for ${lead.name}`);
    brain.speak(chance(0.5) ? `here ${lead.name}` : line('pqHave', { n: what }, bot.name), { party: true });
    yield* brain.wait(rand(1, 2));
  }
}

/**
 * A stage of spots: `count` members on the right `count` of the spots. Nobody knows the answer, so the bots work
 * through the combinations in one order they all share, going on to the next each time the stage shows it was
 * wrong, and tell the leader when to check. With more members than spots to fill, the leader stays off them to check;
 * with just enough, the leader takes one too. `stand(spot)` gets a bot onto one.
 */
export function* standOnSpots(brain, lead, { mapId, spots, count, word, stand, ask = ['ok check', `${lead.name} check`] }) {
  const bot = brain.bot, list = combos(spots.length, count);
  const startedAt = Date.now(), wrongsBefore = brain.wrongCount || 0;
  let tried = -1;
  yield* brain.wait(rand(1.5, 3));
  while (brain.map.id === mapId) {
    if (clearedSince(brain, startedAt)) { if (chance(0.5)) brain.speak(line('pqStage', {}, bot.name), { party: true, now: true }); break; }
    const k = ((brain.wrongCount || 0) - wrongsBefore) % list.length;
    const members = membersHere(brain);
    const standers = members.length > count ? members.slice(1, count + 1) : members.slice(0, count);
    const me = standers.findIndex((m) => m.id === bot.charId);
    const combo = list[k], firstBot = standers.find((m) => m.id !== lead.id);
    if (k !== tried) {
      tried = k;
      if (firstBot?.id === bot.charId) {
        const names = combo.map((spot, i) => `${standers[i]?.name || '?'}:${spot + 1}`).join(' ');
        brain.speak(`try ${word}s ${combo.map((x) => x + 1).join(' ')} (${names})`, { party: true, now: true });
      }
    }
    if (me < 0) { yield* brain.wait(1); continue; }
    yield* stand(spots[combo[me]]);
    brain.spotReady = { mapId, k, wrongs: brain.wrongCount || 0 };
    // in place: the first bot tells the leader to check once the others (the bots among them) are in place too
    if (firstBot?.id === bot.charId) {
      const ready = () => standers.every((m) => {
        if (m.id === lead.id) return true;
        const o = [...(bot.service?.bots?.values?.() || [])].find((x) => x.charId === m.id);
        return !o || (o.brain?.spotReady?.mapId === mapId && o.brain.spotReady.k === k);
      });
      let w = 0;
      while (!ready() && w < 30 && brain.map.id === mapId) w += yield {};
      yield* brain.wait(rand(1, 2.5));
      brain.speak(chance(0.5) ? ask[0] : ask[1], { party: true, now: true });
    }
    // the stage's answer (a clear or a wrong); standing still meanwhile
    let t = 0;
    const before = brain.effectCount || 0;
    while (t < 60 && (brain.effectCount || 0) === before && brain.map.id === mapId) t += yield {};
  }
  yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== mapId });
}
