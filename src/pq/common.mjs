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
export function* collect(brain, itemId, want, most = 600, { near = Infinity, reach = 300, fight = () => true, before = null, roam = false } = {}) {
  const bot = brain.bot, b = brain.body;
  const need = () => (typeof want === 'function' ? want() : want);
  let t = 0;
  while (bot.count(itemId) < need() && t < most) {
    if (before) { const s = yield* before(); if (s) { t += s; continue; } }
    // (room for it first: a full etc tab took no pass at all)
    if (itemId >= 4000000 && bot.count(itemId) === 0 && bot.freeSlots?.(4) < 1 && !brain.collectRoomFor?.has(itemId)) {
      (brain.collectRoomFor ??= new Set()).add(itemId);
      const t0 = b.now; yield* brain.makeRoom?.(4, 1, 'what it collects', [itemId]); t += (b.now - t0) / 1000 + 0.1;
      continue;
    }
    // (one anywhere it can get to, the nearest first; picked up from where it stands as the server has it)
    const d = [...bot.drops.values()].filter((x) => x.id === itemId && Math.abs(x.x - b.x) < near && Math.abs(x.y - b.y) < (near === Infinity ? Infinity : 200) && (x.tried || 0) < 8)
      .sort((x, y) => Math.hypot(x.x - b.x, x.y - b.y) - Math.hypot(y.x - b.x, y.y - b.y))[0];
    if (d) {
      const t0 = b.now, there = yield* brain.walk(d.x, d.y, 6, 30);
      if (!there) d.tried = (d.tried || 0) + 1;
      else { b.flush(); yield* brain.wait(0.3); bot.combat.pickup(d); yield* brain.wait(0.5); }
      t += (b.now - t0) / 1000 + 0.8; continue;
    }
    // what is close by fought, as a leader does; roaming, out after the stage's monsters too (it stood where it came in,
    // with the monsters all up the map)
    const m = brain.pickMob((q) => fight(q) && Math.abs(q.x - b.x) < reach && Math.abs(q.y - b.y) < (reach > 300 ? 200 : 120)) || (roam ? brain.pickMob(fight) : null);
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

/** Inside one of a stage's rectangles, as the stage's script has them ({ x, y, w, h }, a java.awt.Rectangle)? */
const inRect = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/**
 * Who of the party stands on which of a stage's spots, as its NPC counts them, by each one's place as last seen (a
 * person's too): { counts, spotOf: Map(character id -> spot), key (the spots taken, in order), valid (exactly `count`
 * spots taken, one on each) }.
 */
export function occupancy(brain, rects, count, members = membersHere(brain)) {
  const bot = brain.bot, counts = rects.map(() => 0), spotOf = new Map();
  for (const m of members) {
    const p = m.id === bot.charId ? brain.body : bot.others.get(m.id) || [...bot.others.values()].find((o) => o.id === m.id);
    if (!p) continue;
    const i = rects.findIndex((r) => inRect(r, p.x, p.y));
    if (i >= 0) { counts[i]++; spotOf.set(m.id, i); }
  }
  const taken = counts.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  return { counts, spotOf, key: taken.join(','), valid: taken.length === count && counts.every((c) => c <= 1) };
}

/**
 * The leader's side of a stage of spots whose places it can see (the NPC's rectangles): it asks the NPC whenever the
 * party has stood still a moment on a new arrangement of exactly `count` spots - whoever moved, a person as much as a
 * bot, as a leader watching the ropes does - and whenever someone calls for a check; one found wrong is not asked
 * about again. Until `done(text)`, the stage's clear, or `most` seconds. (It asked only when called, or after a minute
 * and a half: a person trying ropes of their own went unchecked.)
 */
export function* watchSpots(brain, npcId, mapId, rects, count, opts = {}) {
  return yield* watchFor(brain, npcId, mapId, () => occupancy(brain, rects, count), { what: 'spots', ...opts });
}

/** How many of the party stand in each of a stage's rectangles (a person too): { counts, key, valid (`total` in all) }. */
export function occupancyCounts(brain, rects, total, members = membersHere(brain)) {
  const o = occupancy(brain, rects, total, members), sum = o.counts.reduce((a, c) => a + c, 0);
  return { counts: o.counts, key: o.counts.join('-'), valid: sum === total };
}

/**
 * The leader's watch on a puzzle stage: `look()` says what the party has made of it now ({ key, valid } - who stands
 * on which spot, how many on each platform, which levers are pushed); whenever that has held a moment as something
 * new and whole, it asks the NPC, as a leader watching does, and also whenever someone calls for a check (a person's
 * "try again" too). An arrangement the NPC turned down is not asked about again. `onAnswer(text)`: its word to the
 * party on each try. Until `done(text)`, the stage's clear, or `most` seconds.
 */
export function* watchFor(brain, npcId, mapId, look, { most = 900, done = () => false, onAnswer = null, what = 'it' } = {}) {
  const bot = brain.bot, since = Date.now(), wrong = new Set();
  let asked = brain.checkAsked || 0, shape = null, shapeAt = Date.now(), lastKey = null, lastTalk = 0;
  while (brain.map.id === mapId && Date.now() - since < most * 1000) {
    if (clearedSince(brain, since)) return true;
    const o = look();
    if (o.key !== shape) { shape = o.key; shapeAt = Date.now(); }
    const called = (brain.checkAsked || 0) > asked;
    const settled = o.valid && Date.now() - shapeAt > 2000 && !wrong.has(o.key) && o.key !== lastKey;
    if ((called || settled) && Date.now() - lastTalk > 3000) {
      asked = brain.checkAsked || 0; lastKey = o.key; lastTalk = Date.now();
      if (!called) bot.log(`asking about ${what} ${o.key}`);
      const wrongs = brain.wrongCount || 0;
      const p = yield* brain.talkTo(npcId, 60), text = (p?.text || '').replace(/#\w/g, '');
      if (p) yield* brain.answer(p, 1);
      if (!p) { lastKey = null; continue; }
      if (done(text)) return true;
      onAnswer?.(text);
      for (let t = 0; t < 2 && (brain.wrongCount || 0) === wrongs && !clearedSince(brain, since); ) t += yield* brain.waitFor(0.25);
      if (clearedSince(brain, since)) return true;
      // (turned down, unless the answer says it didn't count - "there needs to be exactly 3")
      if (o.valid && !/exactly|needs? to be/i.test(text)) wrong.add(o.key);
      continue;
    }
    yield* brain.waitFor(0.5);
  }
  return clearedSince(brain, since);
}

/**
 * A stage of spots where the places are seen (the NPC's rectangles): the first bot among those standing plans each
 * try - a person who has settled on a spot keeps it, the rest go to a combination not yet found wrong - and says it
 * in party chat; the other bots, of any thread, go where that line puts them. A wrong answer, or a person settling on
 * another spot, makes a new plan; the first bot calls for the check once everyone is where the plan has them, and
 * reminds a person once who isn't. (The bots went through the combinations in one fixed order: a person standing on
 * a rope of their own choosing was left out of it.)
 */
function* standByPlan(brain, lead, { mapId, spots, count, word, stand, ask, rects }) {
  const bot = brain.bot, list = combos(spots.length, count), startedAt = Date.now();
  const isBot = (m) => m.id === bot.charId || !!bot.service?.isBotName?.(m.name);
  const say = (text) => brain.speak(text, { party: true, now: true });
  const wrong = new Set(), still = new Map();
  let plan = null, wrongs = brain.wrongCount || 0, nudged = false;
  // (each person's spot and since when: settled after two seconds on it)
  const settledOf = (standers, o) => {
    for (const m of standers) if (!isBot(m)) { const s = o.spotOf.get(m.id), h = still.get(m.id); if (!h || h.spot !== s) still.set(m.id, { spot: s, since: Date.now() }); }
    return new Map([...still].filter(([id, h]) => h.spot !== undefined && Date.now() - h.since > 2000 && standers.some((m) => m.id === id)).map(([id, h]) => [id, h.spot]));
  };
  const moved = (standers, o) => !!plan && [...settledOf(standers, o)].some(([id, s]) => plan.who.get(id) !== s);
  const planLine = (planner) => [...(brain.partySaid || [])].reverse().find((x) => x.name === planner.name && x.at >= startedAt && /^try \w+ [\d ]+\(/.test(x.text));
  yield* brain.wait(rand(1.5, 3));
  while (brain.map.id === mapId) {
    if (clearedSince(brain, startedAt)) { if (chance(0.5)) say(line('pqStage', {}, bot.name)); break; }
    const members = membersHere(brain);
    const standers = members.length > count ? members.slice(1, count + 1) : members.slice(0, count);
    const planner = standers.find((m) => m.id !== lead.id && isBot(m));
    const o = occupancy(brain, rects, count, members);
    const settled = settledOf(standers, o);
    // a wrong answer: what stood there then is not tried again
    if ((brain.wrongCount || 0) !== wrongs) { wrongs = brain.wrongCount || 0; if (o.valid) wrong.add(o.key); if (plan && o.key === plan.key) plan.tried = true; }
    if (planner?.id === bot.charId) {
      // (the first plan once the people have stood a moment where they are: one already on a spot keeps it)
      if (!plan && Date.now() - startedAt < 8000 && standers.some((m) => !isBot(m) && Date.now() - (still.get(m.id)?.since ?? Date.now()) < 2000)) { yield* brain.waitFor(0.5); continue; }
      if (!plan || plan.tried || wrong.has(plan.key) || moved(standers, o)) {
        const keep = [...settled.values()], untried = (c) => !wrong.has(c.join(','));
        const pick = list.find((c) => untried(c) && keep.every((s) => c.includes(s))) || list.find(untried) || list[0];
        const who = new Map([...settled].filter(([, s]) => pick.includes(s)));
        const free = pick.filter((s) => ![...who.values()].includes(s));
        for (const m of standers) if (!who.has(m.id)) who.set(m.id, free.shift());
        const same = !!plan && !plan.tried && plan.key === pick.join(',') && standers.every((m) => plan.who.get(m.id) === who.get(m.id));
        if (!same) {
          plan = { key: pick.join(','), who, at: Date.now() };
          nudged = false;
          say(`try ${word}s ${pick.map((x) => x + 1).join(' ')} (${standers.map((m) => `${m.name}:${who.get(m.id) + 1}`).join(' ')})`);
        }
      }
    } else if (planner) {
      const l = planLine(planner);
      if (l && l.at !== plan?.at) {
        const who = new Map();
        for (const [, n, s] of l.text.matchAll(/([^\s(]+):(\d+)/g)) { const m = standers.find((x) => x.name.toLowerCase() === n.toLowerCase()); if (m) who.set(m.id, Number(s) - 1); }
        plan = { key: [...who.values()].sort((a, b) => a - b).join(','), who, at: l.at };
      }
    }
    const mine = plan?.who.get(bot.charId);
    if (mine === undefined || !spots[mine]) { yield* brain.wait(1); continue; }
    yield* stand(spots[mine]);
    brain.spotReady = { mapId, key: plan.key };
    const planAt = plan.at;
    // the planner: everyone where the plan has them, then the check called (a person reminded once)
    if (planner?.id === bot.charId) {
      let w = 0, there = false;
      while (w < 25 && brain.map.id === mapId && !clearedSince(brain, startedAt)) {
        const now = occupancy(brain, rects, count);
        there = standers.every((m) => now.spotOf.get(m.id) === plan.who.get(m.id));
        if (there || moved(standers, now)) break;
        const late = standers.find((m) => !isBot(m) && now.spotOf.get(m.id) !== plan.who.get(m.id));
        if (late && w > 10 && !nudged) { nudged = true; say(`${late.name} ${word} ${plan.who.get(late.id) + 1} pls`); }
        w += yield* brain.waitFor(0.5);
      }
      if (there) { yield* brain.wait(rand(0.8, 2)); say(chance(0.5) ? ask[0] : ask[1]); }
    }
    // still for the answer, or until the plan changes
    let t = 0;
    const before = brain.effectCount || 0;
    while (t < 45 && (brain.effectCount || 0) === before && brain.map.id === mapId) {
      t += yield {};
      if (planner && planner.id !== bot.charId) { const l = planLine(planner); if (l && l.at !== planAt) break; }
      else if (planner && t > 2 && moved(standers, occupancy(brain, rects, count))) break;
    }
  }
  yield* brain.follow(lead.name, { leader: true, close: 120, until: () => brain.map.id !== mapId });
}

/**
 * A stage of spots: `count` members on the right `count` of the spots. Nobody knows the answer, so the bots work
 * through the combinations in one order they all share, going on to the next each time the stage shows it was
 * wrong, and tell the leader when to check. With more members than spots to fill, the leader stays off them to check;
 * with just enough, the leader takes one too. `stand(spot)` gets a bot onto one.
 */
export function* standOnSpots(brain, lead, { mapId, spots, count, word, stand, ask = ['ok check', `${lead.name} check`], rects = null }) {
  // (where the NPC's rectangles are known: planned from what everyone stands on, a person too)
  if (rects) return yield* standByPlan(brain, lead, { mapId, spots, count, word, stand, ask, rects });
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
