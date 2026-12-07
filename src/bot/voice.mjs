/**
 * A bot's own way of typing, fixed for it (worked out from its name): how it cases its lines, how much it
 * punctuates, how far it shortens words, whether it slips on a key now and then, what it tacks on the end, how fast
 * it types. What it says in conversation goes through it - the model's lines and the built-in ones alike - so a few
 * hundred bots don't read as one writer. Calls and ads ("S>...", "J>KPQ") and the set phrases other bots go by are
 * left as they are.
 */
import { shout } from './chat.mjs';

const voices = new Map();
function rng(name) {
  let h = 2166136261;
  for (const c of String(name)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => { h |= 0; h = (h + 0x6D2B79F5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const TAILS = ['lol', 'lol', 'xD', ':)', '^^', 'haha', ':P', '~', 'tbh', 'o.o', 'lmao'];
/** A bot's voice: { caps, punct, short, typo, tail, tailRate, stretch, speed }. */
export function voiceOf(bot) {
  const name = bot?.name || bot?.def?.name || '';
  if (!voices.has(name)) {
    const r = rng(name), a = r(), b = r(), c = r(), d = r(), e = r();
    voices.set(name, {
      caps: a < 0.72 ? 'lower' : a < 0.9 ? 'first' : 'keep',           // all lowercase; a capital to start; as it comes
      punct: b < 0.55 ? 'none' : b < 0.9 ? 'keep' : 'loud',             // drops stops and commas; leaves them; doubles ! and ?
      short: c < 0.2 ? 0 : c < 0.7 ? 1 : 2,                             // writes words out; u / r / ur; pls, cuz, tho, gonna too
      typo: d < 0.6 ? 0 : d < 0.9 ? 0.05 : 0.1,                         // a slip in a line, how often
      tail: e < 0.4 ? null : TAILS[Math.floor(r() * TAILS.length)],     // what it likes to end a line with
      tailRate: 0.12 + r() * 0.2,
      stretch: r() < 0.2,                                               // "heyyy", "nooo"
      speed: 0.7 + r() * 0.7,                                           // its typing time, against the usual
    });
  }
  return voices.get(name);
}
const FACE = /^(?:[:;=xX][-']?[DPpOo3)(|/\\]+|[xX]D+|T_T|;_;|\^\^|\^_\^|[oO][._][oO]|<3|o\/)$/;
const LIGHT = [[/\byou'?re\b/gi, 'ur'], [/\byour\b/gi, 'ur'], [/\byou\b/gi, 'u'], [/\bare\b/gi, 'r']];
const HEAVY = [[/\bplease\b/gi, 'pls'], [/\bthanks\b/gi, 'ty'], [/\bthank you\b/gi, 'ty'], [/\bbecause\b/gi, 'cuz'], [/\bthough\b/gi, 'tho'], [/\bgoing to\b/gi, 'gonna'],
  [/\bwant to\b/gi, 'wanna'], [/\bright now\b/gi, 'rn'], [/\bpeople\b/gi, 'ppl'], [/\bokay\b/gi, 'k'], [/\bprobably\b/gi, 'prob'], [/\bsomeone\b/gi, 'some1'], [/\bto be honest\b/gi, 'tbh']];
/** A line as this bot would type it (70 characters at most, as the game takes). */
export function styled(bot, text) {
  let t = String(text || '').trim();
  if (!t || shout(t)) return t;
  const v = voiceOf(bot), r = Math.random;
  if (v.short >= 1) for (const [re, to] of LIGHT) t = t.replace(re, to);
  if (v.short >= 2) for (const [re, to] of HEAVY) t = t.replace(re, to);
  let words = t.split(/\s+/);
  if (v.caps === 'lower') words = words.map((w) => (FACE.test(w) ? w : w.toLowerCase()));
  else if (v.caps === 'first' && /^[a-z]/.test(words[0]) && !FACE.test(words[0])) words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  if (v.punct === 'none') words = words.map((w) => (FACE.test(w) ? w : w.replace(/[.,;]+$/, '').replace(/(\w)'(\w)/g, '$1$2')));
  else if (v.punct === 'loud') words = words.map((w) => (FACE.test(w) ? w : w.replace(/([!?])$/, '$1$1')));
  // a slip on the keys: two letters of a longer word the wrong way round
  if (v.typo && r() < v.typo) {
    const at = words.map((w, i) => (/^[a-z]{5,}$/i.test(w) ? i : -1)).filter((i) => i >= 0);
    if (at.length) { const i = at[Math.floor(r() * at.length)], w = words[i], k = 1 + Math.floor(r() * (w.length - 3)); words[i] = w.slice(0, k) + w[k + 1] + w[k] + w.slice(k + 2); }
  }
  // a drawn-out last word, on a short line
  if (v.stretch && words.length <= 3 && r() < 0.25) {
    const w = words[words.length - 1], m = /^([a-z]*[aeiouy])([a-z]?)$/i.exec(w);
    if (m && w.length >= 2 && w.length <= 5) words[words.length - 1] = m[1] + m[1].slice(-1).repeat(2) + m[2];
  }
  t = words.filter(Boolean).join(' ');
  const last = words[words.length - 1] || '';
  if (v.tail && r() < v.tailRate && t.length < 48 && !FACE.test(last) && !/\b(lol|haha|lmao|xd)\b/i.test(t)) t += (v.tail === '~' ? '' : ' ') + v.tail;
  return fit(t);
}
/** A line held to the 70 characters the game takes, cut after a whole word, not in the middle of one. */
export function fit(t, most = 70) {
  t = String(t || '');
  if (t.length <= most) return t;
  const cut = t.slice(0, most + 1), sp = cut.lastIndexOf(' ');
  return (sp > most * 0.5 ? cut.slice(0, sp) : t.slice(0, most)).replace(/[\s,;:-]+$/, '');
}
const habits = new Map();
/**
 * A bot's ways of moving, fixed for it like its voice: whether it hops along as it walks (and how often, in seconds
 * of walking), and how close to the middle of a portal it bothers to stand. { hop: [from, to] | null, stop }
 */
export function habitsOf(bot) {
  const name = bot?.name || bot?.def?.name || '';
  if (!habits.has(name)) {
    const r = rng(`${name}/moves`), a = r();
    habits.set(name, { hop: a < 0.45 ? null : a < 0.8 ? [4, 10] : [1.5, 4], stop: 4 + Math.floor(r() * 9) });
  }
  return habits.get(name);
}

/** The voice in words, for the model that plays the bot. */
export function voiceWords(bot) {
  const v = voiceOf(bot), out = [];
  out.push(v.caps === 'lower' ? 'You type everything in lowercase' : v.caps === 'first' ? 'You start a line with a capital letter' : 'You type as it comes');
  out.push(v.punct === 'none' ? 'with hardly any punctuation' : v.punct === 'loud' ? 'and like your !! and ??' : 'with ordinary punctuation');
  if (v.short === 0) out.push('and write words out rather than shortening them');
  else out.push(v.short === 1 ? 'and shorten a little (u, r, ur)' : 'and shorten a lot (u, r, ur, pls, cuz, tho, gonna)');
  return `${out.join(', ')}${v.tail ? `; you often end a line with "${v.tail}"` : ''}.`;
}
