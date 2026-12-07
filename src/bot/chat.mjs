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

/**
 * Whether a line is an ad or a call to the whole room, as players shout them: "S>...", "B>...", "T>...", "J>KPQ",
 * "L>...", "WTS ...", "LF2M ...", "selling ...", or one padded with @@@@ to stand out. Nobody in particular is being
 * spoken to.
 */
export const shout = (text) => /^\s*(?:[sbtjlr]|lf|lfg|lfp|lfm|wts|wtb|wtt)\s*>|^\s*(?:wts|wtb|wtt|lf\d?[gmp]|selling|buying)\b|@{3,}/i.test(String(text));

/** How close counts as talking to someone in a map's chat (px across, px up or down): walked up to them. */
export const TALK_X = 250, TALK_Y = 100;

/** A short hello to whoever is there ("hi", "hey guys", "hello :)"). */
export const greets = (t) => /^\W*(?:h+i+|he+y+|hello+|helo|yo+|sup|heya+|hiya+|hai+|o\/)(?:\s+\w+){0,2}\W*$/i.test(String(t));

/**
 * The bot a line calls by a short form of its name, as players shorten each other's ("cozyf", "yuyuy" for Yuyuy16):
 * the line's first or last word (or the one after a hello), most of the name's letters from its start, and only one
 * bot there answering to it. Or null.
 */
function shortNamed(text, bots) {
  const words = String(text).toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length || words.length > 8) return null;
  const at = new Set([words[0], words[words.length - 1], greets(words[0]) ? words[1] : null]);
  let hit = null;
  for (const b of bots) {
    const n = String(b.name).toLowerCase().replace(/[^a-z]/g, '');
    if (n.length < 4) continue;
    let is = false;
    for (const w of at) if (w && w.length >= 4 && n.startsWith(w) && w.length >= n.length * 0.6) is = true;
    if (!is) continue;
    if (hit) return null;
    hit = b;
  }
  return hit;
}

/**
 * Which bot a person's line in a map's chat is for, as someone standing there would take it; null when it is for
 * none of them. `at`: where the speaker stands; `bots`: the bots on the map ({ id, name, x, y }); `people`: the other
 * people on it ({ name, x, y, chatting: spoke there in the last while, withBot: talking with a bot of their own });
 * `talking`: the bot the speaker has been talking with.
 *  - The one it names, in full or by a short form.
 *  - The one they are talking with, while it stays close.
 *  - Else the nearest one they have walked up to - unless the line names another person, or the speaker has company:
 *    people talking among themselves near them, or (for anything but a hello) someone standing with them about as near
 *    as the bot is. Then it is taken as theirs.
 */
export function listenerOf({ text, at, bots, people = [], talking = null }) {
  const named = bots.find((b) => nameIn(text, b.name)) || shortNamed(text, bots);
  if (named) return named;
  if (!at) return null;
  const near = (o, r = 1) => Math.abs(o.x - at.x) <= TALK_X * r && Math.abs(o.y - at.y) <= TALK_Y * r;
  const dist = (o) => Math.hypot(o.x - at.x, (o.y - at.y) * 2);
  if (talking !== null && talking !== undefined) { const b = bots.find((x) => x.id === talking); if (b && near(b, 2)) return b; }
  if (people.some((o) => o.name && nameIn(text, o.name))) return null;
  let best = null, bd = Infinity;
  for (const b of bots) if (near(b)) { const d = dist(b); if (d < bd) { bd = d; best = b; } }
  if (!best) return null;
  const hello = greets(text);
  for (const o of people) {
    if (o.withBot) continue;
    const d = dist(o);
    if (o.chatting && (hello ? near(o) && d < bd : near(o, 3))) return null;
    if (!hello && near(o) && d < bd * 2) return null;
  }
  return best;
}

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
  /**
   * Telling someone hunting on the map to move on: "cc", "cc pls", "can u cc", "ks", "stop ksing", "map taken", "my
   * map", "find another map", "i was here first". (Not "cc?" or "cc 3", which are plans between friends.)
   */
  moveOn: (t) => { const s = String(t); return MOVE_ON.some((re) => re.test(s)); },
  /** A no, or telling it to stop keeping with them ("nah", "no thanks", "stop following me", "leave me alone"). */
  no: (t) => /^\s*(no+(?!\s+way)|nah+|nope|nty|no ty|no thanks?|no thx|im good|i'?m good|not now|maybe later|pass|stop|go away)\b/i.test(String(t))
    || /\b((stop|quit|dont|don'?t|do not) follow(ing)?( me)?|leave me alone|go away|im busy|i'?m busy)\b/i.test(String(t)),
};

const MOVE_ON = [
  /^\W*(?:(?:pl[sz]+|please)\s+)?c\.?c\.?(?:\s+(?:pl[sz]+|please|plox|now|ty|thx|thanks|man|dude|bro|k))*[\s!.]*$/i,
  /^\W*(?:(?:can|could|will|would)\s+)?(?:u|you|ya)\s+(?:pl[sz]+\s+|please\s+)?c\.?c\.?(?!\s*(?:to\b|\d))/i,
  /\b(?:ks|ksing|ksin|kser|ks'?er|ks'?ing|kill ?steal(?:ing|er|s)?)\b/i,
  /\b(?:map|spot|place)(?:'?s| is)? (?:taken|mine|ours|full)\b|\b(?:my|our) (?:map|spot)\b|^\W*(?:taken|occupied)\W*$/i,
  /\b(?:find|get|go to) (?:another|a different|ur own|your own|some other) (?:map|spot|channel|ch)\b|\bi was here first\b|\bget out\b/i,
];

/**
 * Whether the bot's own line only asks or suggests something ("wanna hunt together?"): nothing is agreed until they
 * say yes, so nothing is done on it yet.
 */
export const proposes = (line) => /\?\s*(lol|lmao|haha|xd)?\s*$/i.test(String(line))
  && /\b(wanna|want to|u want|you want|shall we|should we|lets|let'?s|down to|come with|join me|how about|hunt together|train together)\b/i.test(String(line));

/** How long a person takes to answer: reading, thinking, typing (ms). */
export function typingDelay(text) { return 1200 + Math.random() * 2500 + String(text).length * (90 + Math.random() * 70); }

/**
 * Whether a line is someone calling to join a party quest's party, as players type them at its NPC: "J>KPQ@@@@",
 * "J>PQ" (at its NPC the quest there), "LF KPQ", "lfg pq", "kpq?", "kpq pls", "anyone kpq", "inv kpq". Not a leader
 * calling for more ("LFM KPQ need 2", "kpq 2 spots"): that one is getting a party up, not after one.
 */
export function pqCall(text, short) {
  const t = String(text || '').toLowerCase().replace(/@+/g, ' ').trim(), q = `(?:${String(short).toLowerCase()}|pq)`;
  if (/\blfm\b|\bneed\s*\d|\d\s*(?:more|spots?|left)\b/.test(t)) return false;
  return new RegExp(`^j\\s*>\\s*${q}\\b|\\b(?:lf|lfg|lfp|looking for|anyone|any1|inv|invite|join)\\s*(?:a\\s*)?${q}\\b|^${q}\\s*(?:\\?|pls|plz|please|anyone|any1|party)`).test(t);
}
