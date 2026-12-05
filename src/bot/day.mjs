/**
 * A bot's day: it doesn't play one role from login to logout. Each role is a stint (an hour of hunting, a while in
 * the Free Market, some time about town) and when one is over it takes up another, as a player moves on: what it
 * needs weighs most (a bag worth selling sends it to the market, few mesos out to hunt), the role it was made with a
 * little ahead of the rest, never the one it just played. Where it is and what it does decide too (brain.mjs
 * lifeCheck): in the Free Market it is a merchant, out hunting a grinder, about town a townsperson.
 */
import { stockValue } from './market.mjs';

/** How long a stint of each role lasts, in minutes (from, to). */
const STINT = { grinder: [40, 100], merchant: [25, 70], townsperson: [15, 45], helper: [30, 80], leader: [60, 90] };

/** A stint's length for a role, in minutes. */
export function stintFor(role) {
  const [a, b] = STINT[role] || STINT.townsperson;
  return a + Math.random() * (b - a);
}

/** Why it takes up a role, for its log. */
export const WHY = {
  grinder: 'out to hunt for a while',
  townsperson: 'time to hang around town for a while',
  merchant: 'off to the Free Market to trade for a while',
  helper: 'about town to help with party quests for a while',
};

/**
 * The role to take up once a stint is over: hunting, town or the market (and helping, for a helper at heart), by
 * what it needs, never the one it was playing. null when nothing else fits.
 */
export function nextRole(bot) {
  const d = bot.def, base = d.baseRole || d.role, value = stockValue(bot), meso = bot.meso || 0;
  const w = {
    grinder: 3 + (meso < 20000 ? 2 : 0),
    townsperson: 2,
    // (the market with something to sell, or mesos to buy with; one with neither would only turn round again)
    merchant: value >= 50000 ? 4 : value >= 15000 ? 1.5 : base === 'merchant' && meso >= 50000 ? 1 : 0,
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
