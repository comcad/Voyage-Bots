/**
 * A bot's day: it doesn't play one role from login to logout. Each role is a stint (an hour of hunting, a while in
 * the Free Market, some time about town) and when one is over it takes up another, as a player moves on: what it
 * needs weighs most (a bag worth selling sends it to the market, few mesos out to hunt), the role it was made with a
 * little ahead of the rest, never the one it just played. Where it is and what it does decide too (brain.mjs
 * lifeCheck): in the Free Market it is a merchant, out hunting a grinder, about town a townsperson.
 */
import { stockValue } from './market.mjs';
import { MATCH_CARDS, MONSTER_CARD } from './minigame.mjs';

/** The roles a bot can be made with or given. */
export const ROLES = ['townsperson', 'grinder', 'helper', 'merchant', 'leader', 'hangout'];

/** How long a stint of each role lasts, in minutes (from, to). */
const STINT = { grinder: [40, 100], merchant: [25, 70], townsperson: [15, 45], helper: [30, 80], leader: [60, 90], hangout: [30, 90] };

/** A stint's length for a role, in minutes. */
export function stintFor(role) {
  const [a, b] = STINT[role] || STINT.townsperson;
  return a + Math.random() * (b - a);
}

/**
 * The share of the bots in the game the Free Market fills up to: crowded, but not everyone. Past it, no more take up
 * trading there until some have left (nobody is sent out).
 */
const MARKET_SHARE = 0.45;
/** Whether the Free Market is as full as it gets (as this one's thread sees it: the threads mix alike). */
export function marketFull(bot) {
  const all = [...(bot.service?.bots?.values?.() || [])].filter((b) => b.state === 'online');
  return all.length >= 8 && all.filter((b) => b.def.role === 'merchant').length > all.length * MARKET_SHARE;
}

/**
 * The share of the bots in the game that hang out in Henesys and its market, as a town's regulars do: under it, some
 * of those who could take it up do so without waiting for their stint to end (brain.mjs lifeCheck), so the town is
 * never empty. As this one's thread sees it (the threads mix alike).
 */
const HANGOUT_SHARE = 0.18;
export function hangoutsShort(bot) {
  const all = [...(bot.service?.bots?.values?.() || [])].filter((b) => b.state === 'online');
  return all.length >= 8 && all.filter((b) => b.def.role === 'hangout').length < all.length * HANGOUT_SHARE;
}

/** Why it takes up a role, for its log. */
export const WHY = {
  grinder: 'out to hunt for a while',
  townsperson: 'time to hang around town for a while',
  merchant: 'off to the Free Market to trade for a while',
  helper: 'about town to help with party quests for a while',
  hangout: 'off to Henesys to hang out and play mini games for a while',
};

/**
 * The role to take up once a stint is over: hunting, town, hanging out in Henesys or the market (and helping, for a
 * helper at heart), by what it needs, never the one it was playing. null when nothing else fits.
 */
export function nextRole(bot) {
  const d = bot.def, base = d.baseRole || d.role, value = stockValue(bot), meso = bot.meso || 0;
  const w = {
    grinder: 3 + (meso < 20000 ? 2 : 0),
    townsperson: 2,
    // (hanging out costs nothing, so a broke one takes it up as readily as the next; one with mesos enough to take a
    // break likelier, one with a game set, or the cards for one, likelier still)
    hangout: (meso >= 50000 ? 3.5 : 2.5) + (bot.count?.(MATCH_CARDS) > 0 || bot.count?.(MONSTER_CARD) >= 15 ? 1.5 : 0),
    // (the market with something to sell, or mesos to buy with; one with neither would only turn round again; not
    // while it is as full as it gets)
    merchant: marketFull(bot) ? 0 : value >= 50000 ? 4 : value >= 15000 ? 1.5 : base === 'merchant' && meso >= 50000 ? 1 : 0,
    helper: base === 'helper' ? 2 : 0,
  };
  if (w[base]) w[base] *= 2;
  delete w[d.role];
  const roles = Object.keys(w).filter((r) => w[r] > 0);
  if (!roles.length) return null;
  let r = Math.random() * roles.reduce((s, k) => s + w[k], 0);
  for (const k of roles) if ((r -= w[k]) <= 0) return k;
  return roles[roles.length - 1];
}
