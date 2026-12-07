/**
 * What bots say: short lines in the lowercase, early-2000s chat voice of the game's own players, picked at random
 * (never the same line twice running), and the rules for answering. No language model: a hook (`setChatHook`) lets one
 * take over the answers later, falling back to these lines when it has nothing.
 */

export const LINES = {
  greet: ['hi', 'hey', 'hello', 'yo', 'heya', 'hii', 'sup', 'hey there', 'o/', 'hi :)'],
  greetBack: ['hi {name}', 'hey {name}', 'hello', 'yo', 'heya {name}', 'hii', 'hey :)', 'sup {name}'],
  idle: ['anyone selling pots?', 'so laggy today', 'brb', 'this bgm never gets old', 'need a party for kpq', 'lf kpq', 'so bored', 'what lvl is everyone',
    'anyone wanna party?', 'mesos pls jk', 'i should go train', 'cant decide where to train', 'hmm', 'lol', 'this town is nice', 'gonna afk a bit',
    'anyone know where the slimes are', 'my pots are running low', 'need more mesos', 'nice weather in here', 'lets go', 'zzz', ':)', 'xD'],
  levelUp: ['gz', 'grats', 'gratz!', 'congrats', 'gz {name}', 'nice!', 'grats {name}', 'woo gz', 'congrats :)'],
  selfLevel: ['ding!', 'lvl up :D', 'finally', 'yay', 'ding', 'woo', 'one more lvl'],
  thanks: ['ty', 'thanks', 'thx', 'ty :)', 'thank u'],
  welcome: ['np', 'no prob', 'np :)', 'anytime'],
  whisperReply: ['hi?', 'yes?', 'hey whats up', 'sup', 'hm?', 'hello', 'whats up'],
  whisperBusy: ['busy rn sorry', 'cant talk, training', 'sorry, afk soon', 'later maybe'],
  partyYes: ['sure', 'ok', 'k', 'sure invite me', 'ok lets go', 'yea sure', 'okay :)'],
  partyNo: ['no thanks', 'sorry, soloing', 'maybe later', 'nah im good', 'sorry busy'],
  partyJoined: ['hi all', 'hey', 'joined', 'hi :)', 'lets go', 'ready'],
  follow: ['ok', 'k following', 'right behind u', 'coming', 'omw'],
  pqStart: ['ready', 'lets do this', 'gl all', 'ok go', 'ready!'],
  pqStage: ['nice', 'next', 'go go', 'ez', 'ok next stage', 'gj'],
  pqHave: ['i have {n}', 'got {n}', '{n} here', 'have {n}'],
  pqDone: ['ty for the pq', 'gg', 'gj all', 'that was fast', 'ty all :)', 'gg ty'],
  pqWait: ['wait for me', 'sec', 'one sec', 'coming'],
  bye: ['bye', 'cya', 'gtg', 'bye all', 'later', 'cya later', 'gn'],
  afk: ['brb', 'afk', 'brb food', 'back in a bit'],
  back: ['back', 'bk', 'back :)', 'im back'],
  what: ['?', 'huh', 'what?', 'hm?', 'lol what'],
  lol: ['lol', 'haha', 'xD', 'lmao', ':P', 'hehe'],
  yes: ['yes', 'yea', 'yep', 'ya', 'sure'],
  no: ['no', 'nope', 'nah'],
  dunno: ['idk', 'dunno', 'no idea', 'not sure'],
  fine: ['good, u?', 'not bad', 'pretty good', 'ok i guess', 'tired lol', 'good :)'],
  training: ['just chilling', 'about to train', 'nothing much', 'waiting for a party', 'looking for a pq'],
  where: ['henesys', 'just in town', 'here lol', 'around'],
};

let last = new Map();
/** A random line of a kind, with {name} etc. filled in, not the one this speaker said last of that kind. */
export function line(kind, vars = {}, speaker = '') {
  const pool = LINES[kind] || [];
  if (!pool.length) return '';
  const key = speaker + ':' + kind;
  let pick, guard = 0;
  do { pick = pool[Math.floor(Math.random() * pool.length)]; } while (pool.length > 1 && pick === last.get(key) && guard++ < 5);
  last.set(key, pick);
  return pick.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
}

let hook = null;
/**
 * A language model (or anything else) answering for the bots: (bot, { name, text, private, party, near }) =>
 * Promise<{ line, do, place } | string | null>.
 */
export function setChatHook(fn) { hook = fn; }

/**
 * The bot's answer to someone, and what it agrees to do: { line, do, place } (do: nothing, follow, go, train, party,
 * stay), or null for no answer. From the language model when one is on; else one of the lines, agreeing to nothing.
 */
export async function answer(bot, text, ctx) {
  if (hook) {
    try {
      const out = await hook(bot, { ...ctx, text });
      if (typeof out === 'string' && out) return { line: out, do: 'nothing', place: '' };
      if (out?.line) return out;
    } catch { /* fall back to the lines */ }
  }
  const l = await reply(bot, text, { ...ctx, noHook: true });
  return l ? { line: l, do: 'nothing', place: '' } : null;
}

const has = (t, ...words) => words.some((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, 'i').test(t));

/** Whether a line names someone (as a word of its own, any case). */
export const nameIn = (text, name) => new RegExp(`(^|[^a-z0-9])${String(name).toLowerCase().replace(/[^a-z0-9]/g, '\\$&')}([^a-z0-9]|$)`).test(String(text).toLowerCase());

/** How close counts as talking to someone in a map's chat (px across, px up or down): walked up to them. */
export const TALK_X = 250, TALK_Y = 100;

/**
 * What to answer someone who said `text` to the bot (named in map chat, a whisper or party chat), or null for no answer.
 * `ctx`: { name (who spoke), bot (the bot's name), private, party, near (they walked up to it and spoke in map chat) }.
 */
export async function reply(bot, text, ctx) {
  if (hook && !ctx.noHook) {
    try { const out = await hook(bot, { ...ctx, text }); if (out) return typeof out === 'string' ? out : out.line || null; } catch { /* fall back to the lines */ }
  }
  const t = text.toLowerCase().replace(new RegExp(ctx.bot, 'ig'), ' ').trim();
  const v = { name: ctx.name };
  if (!t || /^[?!. ]*$/.test(t)) return line(ctx.private ? 'whisperReply' : 'what', v, ctx.bot);
  if (has(t, 'hi', 'hey', 'hello', 'yo', 'sup', 'heya', 'hii', 'hiya', 'o/')) return line('greetBack', v, ctx.bot);
  if (has(t, 'ty', 'thx', 'thanks', 'thank')) return line('welcome', v, ctx.bot);
  if (has(t, 'gz', 'grats', 'gratz', 'congrats')) return line('thanks', v, ctx.bot);
  if (has(t, 'bye', 'cya', 'gtg', 'gn')) return line('bye', v, ctx.bot);
  if (has(t, 'how are', 'hows it', 'how r u', 'how are u', 'how u doin')) return line('fine', v, ctx.bot);
  if (has(t, 'what are you doing', 'wyd', 'what u doing', 'doing')) return line('training', v, ctx.bot);
  if (has(t, 'where')) return line('where', v, ctx.bot);
  if (has(t, 'lol', 'haha', 'lmao', 'xd')) return Math.random() < 0.5 ? line('lol', v, ctx.bot) : null;
  if (/\?$/.test(t)) return line(Math.random() < 0.5 ? 'dunno' : 'yes', v, ctx.bot);
  return ctx.private ? line('whisperReply', v, ctx.bot) : Math.random() < 0.4 ? line('lol', v, ctx.bot) : null;
}

/** Whether a line asks the bot to party, follow, wait, or come along. */
export const asks = {
  party: (t) => has(t, 'party', 'pt', 'invite', 'inv', 'join', 'kpq', 'pq', 'help me'),
  follow: (t) => !asks.lead(t) && has(t, 'follow', 'come', 'come here', 'this way'),
  /** They mean to come after the bot: "i'll follow you", "you lead", "lead the way", "show me the way", "take me there". */
  lead: (t) => /\b(i'?ll|i will|i can|let me|ill)\s+follow\s+(you|u|ya)\b|\b(you|u)\s+lead\b|\blead the way\b|\bshow me (the way|where)\b|\btake me( there)?\b/i.test(String(t)),
  stop: (t) => has(t, 'stop', 'stay', 'wait', 'stay here'),
  /** A game of Omok or Match Cards: "omok?", "wanna play match cards", "mini game?". */
  game: (t) => /\b(omok|match ?cards?|mini ?games?|memory game)\b/i.test(String(t)),
  leave: (t) => has(t, 'leave', 'go away', 'leave party'),
  /** A no, or telling it to stop keeping with them ("nah", "no thanks", "stop following me", "leave me alone"). */
  no: (t) => /^\s*(no+(?!\s+way)|nah+|nope|nty|no ty|no thanks?|no thx|im good|i'?m good|not now|maybe later|pass|stop|go away)\b/i.test(String(t))
    || /\b((stop|quit|dont|don'?t|do not) follow(ing)?( me)?|leave me alone|go away|im busy|i'?m busy)\b/i.test(String(t)),
};

/**
 * Whether the bot's own line only asks or suggests something ("wanna hunt together?"): nothing is agreed until they
 * say yes, so nothing is done on it yet.
 */
export const proposes = (line) => /\?\s*(lol|lmao|haha|xd)?\s*$/i.test(String(line))
  && /\b(wanna|want to|u want|you want|shall we|should we|lets|let'?s|down to|come with|join me|how about|hunt together|train together)\b/i.test(String(line));

/** How long a person takes to answer: reading, thinking, typing (ms). */
export function typingDelay(text) { return 1200 + Math.random() * 2500 + String(text).length * (90 + Math.random() * 70); }
