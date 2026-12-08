/**
 * Talking through a language model, when the settings turn it on: the bots' answers to whispers, party chat and lines
 * that name them (and, if wanted, the odd remark of their own) come from a model playing that character, with the
 * canned lines in chat.mjs whenever the model is off, slow, over its limits or says nothing usable.
 *
 * Providers: the Claude API (the official SDK, @anthropic-ai/sdk), Ollama, llama.cpp's server, LM Studio, and any
 * other OpenAI-compatible chat endpoint (vLLM, OpenRouter...). API keys are kept in data/ and never logged or sent to
 * the page.
 */
import { setChatHook } from './bot/chat.mjs';
import { jobName } from './bot/looks.mjs';
import { mapName } from './world/maps.mjs';
import { fit, voiceWords } from './bot/voice.mjs';
import { gameSet } from './bot/minigame.mjs';

export const PROVIDERS = {
  anthropic: { name: 'Claude API', url: '', model: 'claude-opus-5-5', key: true },
  ollama: { name: 'Ollama', url: 'http://127.0.0.1:11434', model: 'llama3.1:8b', key: false },
  llamacpp: { name: 'llama.cpp server', url: 'http://127.0.0.1:8080', model: 'local', key: false },
  lmstudio: { name: 'LM Studio', url: 'http://127.0.0.1:1234', model: 'local-model', key: false },
  openai: { name: 'OpenAI-compatible', url: 'https://openrouter.ai/api', model: '', key: true },
};

export const DEFAULT_LLM = {
  enabled: false, provider: 'anthropic', model: PROVIDERS.anthropic.model, url: '',
  perMinute: 20, perBotPerMinute: 3, timeoutMs: 15000, ambient: false, style: '',
};

const PERSONALITY_WORDS = {
  friendly: 'friendly and easygoing', quiet: 'quiet, answers in very few words', chatty: 'chatty and playful, likes to joke', shy: 'shy and a bit awkward',
};

const ROLE_WORDS = {
  townsperson: 'You spend your time around town: easygoing, happy to chat, and up for tagging along or going to train somewhere if someone asks and it suits your level.',
  helper: 'You are looking for a party to do party quests (Kerning, Ludibrium, Orbis) and gladly join whoever asks you to party.',
  grinder: 'You are busy training to level up; you chat while you train.',
  merchant: 'You hang out in the Free Market buying and selling: you call out what you sell and want (S>item / B>item), haggle a little, and trade through the trade window when the price is right.',
  hangout: 'You are taking it easy in Henesys and Henesys Market: hanging out, sitting around and chatting with whoever is about.',
};

/** A steady series of numbers from a bot's name: its made-up life outside the game stays the same from day to day. */
function seeded(name, salt) {
  let h = 2166136261;
  for (const c of `${salt}:${name}:${salt}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); h ^= h >>> 13; }
  const next = () => { h = (h + 0x6D2B79F5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < 4; i++) next();
  return next;
}
const pickOf = (list, r = Math.random) => list[Math.floor(r() * list.length)];
const LIFE = {
  who: ['a high school student', 'a college student', 'working at a grocery store', 'working night shifts at a warehouse', 'a stay-at-home parent', 'working in an office',
    'between jobs', 'working at a cafe', 'studying to be a nurse', 'working retail', 'a cook at a diner', 'in your last year of high school'],
  hobby: ['play guitar', 'are really into anime', 'play soccer on weekends', 'draw a lot', 'skateboard', 'bake', 'are into k-pop', 'play piano', 'love horror movies',
    'collect trading cards', 'play basketball', 'read a lot of manga', 'go to the gym', 'make music on your pc'],
  pet: [null, null, 'a dog', 'a cat', 'two cats', 'a hamster', 'a lazy old dog', 'a parrot'],
  lately: ['have exams this week', 'just started a new job', 'are getting over a cold', 'are going on a trip soon', 'are saving up for a new pc', 'keep staying up too late',
    'just moved to a new place', 'keep fighting your sibling over the computer', 'are on break from school', 'had a long day', 'have a big test tomorrow you should be studying for',
    'got a new phone', 'are sore from the gym', 'have a family thing this weekend'],
  food: ['ramen', 'pizza', 'tacos', 'fried chicken', 'sushi', 'burgers', 'pho', 'mac and cheese', 'instant noodles', 'curry'],
};
/** A bot's made-up life outside the game, fixed for it: { who, hobby, pet, lately, food }. */
export function lifeOf(bot) {
  const r = seeded(bot.def?.name || bot.name, 'life'), who = pickOf(LIFE.who, r);
  // (exams and school for one at school only)
  const school = /student|school|studying/.test(who), lately = LIFE.lately.filter((l) => school || !/exam|test|school/.test(l));
  return { who, hobby: pickOf(LIFE.hobby, r), pet: pickOf(LIFE.pet, r), lately: pickOf(lately, r), food: pickOf(LIFE.food, r) };
}
function lifeWords(bot) {
  const l = lifeOf(bot);
  return `Outside the game (your own made-up life, the same every time it comes up): you are ${l.who}, you ${l.hobby}${l.pet ? `, you have ${l.pet}` : ''}, lately you ${l.lately}, and you love ${l.food}.`;
}
const GAME_TOPICS = ['a drop you got, or one you keep not getting', 'how leveling is going and where you train', 'the job advancement you are working toward', 'prices in the Free Market lately',
  'a party quest you did or want to do', 'a boss you want to take on', 'a scroll you passed or failed', 'lag or a disconnect earlier', 'a dumb way you died', 'the gear you are saving up for',
  'which class is the most fun', 'a quest that is annoying you', 'how crowded the training spots are', 'what you would buy with a million mesos', 'a funny thing you saw someone do'];
const LIFE_TOPICS = ['what you ate today', 'music you have been listening to', 'a show or movie you are watching', 'your plans for the weekend', 'the weather where you are', 'being tired',
  'how school or work went today', 'another game you play', 'how late it is where you are'];
const GAME_TALK = /omok|match ?cards?|mini ?games?/i;
/**
 * Mini games in a chat: players seldom talk about them, so the model leaves them be unless asked to one, or the thing
 * it could bring up is a game it played; now and then one who came to hang out and carries a set asks someone over to
 * a game when it walks up to them (a chat of two, where a yes is carried out).
 */
function gameWords(bot, ctx, topic) {
  if (bot.table || GAME_TALK.test(topic)) return '';
  const set = gameSet(bot);
  if (set && ctx.opener && !ctx.talkOnly && !ctx.limited && bot.def.role === 'hangout' && Math.random() < 0.15) {
    return `You have ${set === 'omok' ? 'an Omok set' : 'Match Cards'} on you: you could ask them to a game.`;
  }
  return 'Players seldom talk about Omok or Match Cards: don\'t bring them up yourself, only answer if someone asks you to a game.';
}

/**
 * Something a bot could bring up in a chat, so chats wander as players' do: what happened to it in the game lately
 * (its own memory), the game in general, or its life outside the game.
 */
function topicFor(bot) {
  const r = Math.random(), all = bot.memory?.did?.slice(-12) || [];
  // (a game of Omok or Match Cards it played comes up now and then, not every time it has played one)
  const did = Math.random() < 0.2 ? all : all.filter((d) => !GAME_TALK.test(d.text));
  if (r < 0.4 && did.length) return `something that happened to you in the game lately: ${pickOf(did).text}`;
  if (r < 0.7) return pickOf(GAME_TOPICS);
  const l = lifeOf(bot), own = [`that you ${l.lately}`, `that you ${l.hobby}`, l.pet ? `your ${l.pet.replace(/^(a|an|two) /, '')}` : 'what you ate today', `how much you love ${l.food}`];
  return Math.random() < 0.6 ? `your life outside the game: ${pickOf(own)}` : pickOf(LIFE_TOPICS);
}

/**
 * Who the bot is and how it talks, for the model. The server owner's own text (the page's style) goes after it, or,
 * when it has a {CHARACTER_MODULE} slot, around it, with the character put in the slot.
 */
function persona(bot, extra) {
  const s = bot.stats, d = bot.def;
  const lead = bot.party?.members?.find((m) => m.id === bot.party.leader);
  const character = [
    `You are ${d.name}, a ${s.gender === 1 || d.gender === 1 ? 'female' : 'male'} level ${s.level || d.level} ${jobName(s.job ?? d.job)} playing an old-school 2D fantasy MMORPG (MapleStory v83).`,
    `Your personality: ${PERSONALITY_WORDS[d.personality] || PERSONALITY_WORDS.friendly}.`,
    voiceWords(bot),
    lifeWords(bot),
    ROLE_WORDS[d.role] || ROLE_WORDS.townsperson,
    d.role === 'hangout' ? 'You came to town to hang out and chat: you are not going off to train, hunt or sell just now, so if someone asks you along, say maybe later ("do" stays "nothing").' : '',
    bot.guildMind?.guild ? `You are in the guild "${bot.guildMind.guild.name}".` : 'You are not in a guild.',
    `Right now you are on the map "${bot.map?.name || 'unknown'}", ${bot.activity || 'hanging around'}.${lead ? ` You are in a party led by ${lead.name}.` : ''}`,
    // (its own memory, kept between logins: what it is, wears and is after, what it did and said lately)
    bot.memory?.brief() ? `What you remember:\n${bot.memory.brief()}` : '',
  ].filter(Boolean).join('\n');
  const rules = [
    'You are typing in the game\'s chat box. Write ONE short line, like a real player in 2008: usually lowercase, under 50 characters (the chat box cuts long lines off), casual, simple words, game slang is fine (lol, gz, ty, brb, kk, omw). No emoji (":)" and "xD" are fine), no hashtags, no quotes, never your own name as a prefix.',
    'Stay in character as a player. Players talk about what happens to them in the game (drops, levels, deaths, quests, prices, plans) and about their lives outside it (school, work, food, music, shows, pets, the weekend); they tell little stories, have opinions and ask each other things. Your life outside the game is the made-up one above.',
    'Keep it friendly and clean. Never ask for or give identifying details (real names, addresses, phone numbers, social media, which town or school), passwords or account information, and do not take part in anything hateful, sexual or harmful.',
    'If someone sincerely asks whether you are a bot or an AI, do not claim to be human: answer lightly and honestly (for example "lol yeah im a bot").',
  ];
  if (extra && extra.includes('{CHARACTER_MODULE}')) return [extra.replace(/\{CHARACTER_MODULE\}/g, character), '', ...rules].join('\n');
  return [character, ...rules, extra ? `Extra notes from the server owner: ${extra}` : ''].filter(Boolean).join('\n');
}

const ACTIONS = ['nothing', 'follow', 'lead', 'go', 'train', 'party', 'stay', 'trade', 'give', 'game'];

/** The model's answer ({"line", "do", "place"}) as { line, do, place }; a bare line is taken as one, agreeing to nothing. */
export function parseAnswer(text, botName) {
  if (!text) return null;
  const json = String(text).match(/\{[\s\S]*\}/)?.[0];
  if (json) {
    try {
      const o = JSON.parse(json);
      const line = cleanLine(o.line, botName);
      if (!line) return null;
      const what = ACTIONS.includes(String(o.do).toLowerCase()) ? String(o.do).toLowerCase() : 'nothing';
      return { line, do: what, place: String(o.place || '').slice(0, 60), give: String(o.give || '').slice(0, 80), get: String(o.get || '').slice(0, 80), end: o.end === true };
    } catch { /* not JSON after all */ }
  }
  if (/^\s*\{/.test(text)) return null;
  const line = cleanLine(text, botName);
  return line ? { line, do: 'nothing', place: '' } : null;
}

/** One line of chat out of whatever the model wrote: first line, no name prefix or quotes, Latin-1, 70 characters. */
export function cleanLine(text, botName) {
  if (!text) return null;
  let t = String(text).split('\n').map((l) => l.trim()).find((l) => l) || '';
  t = t.replace(new RegExp(`^${botName}\\s*[:>-]\\s*`, 'i'), '').replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ');
  t = t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '');
  t = fit(t.trim());
  return t.length ? t : null;
}

export class Llm {
  constructor(service) {
    this.service = service;
    this.recent = [];          // when each request went out (for the per-minute limit)
    this.perBot = new Map();
    this.lastError = null; this.lastErrorAt = 0;
    this.client = null; this.clientKey = null;
  }

  get cfg() { return { ...DEFAULT_LLM, ...(this.service.settings.llm || {}) }; }
  get key() { return this.service.secrets?.llmKey || ''; }

  /** Turns the bots' chat over to the model (or back to the canned lines). */
  apply() { setChatHook(this.cfg.enabled ? (bot, ctx) => this.reply(bot, ctx) : null); }

  /**
   * Whether a request for this bot fits the limits, and if so counted. `share`: the part of the per-minute limit it may
   * use (bots talking among themselves get half, so answers to players always have room).
   */
  allowed(bot, share = 1) {
    const now = Date.now(), c = this.cfg;
    this.recent = this.recent.filter((t) => now - t < 60000);
    const mine = (this.perBot.get(bot.id) || []).filter((t) => now - t < 60000);
    this.perBot.set(bot.id, mine);
    if (this.recent.length >= c.perMinute * share * (this.threadShare || 1) || mine.length >= c.perBotPerMinute) return false;
    this.recent.push(now); mine.push(now);
    return true;
  }
  /** Whether there is room under the limits (that share of them) for a few more requests. */
  hasRoom(share = 1) {
    const now = Date.now();
    return this.recent.filter((t) => now - t < 60000).length + 4 <= this.cfg.perMinute * share * (this.threadShare || 1);
  }

  /**
   * The bot's answer to someone (ctx: name, text, private, party, near) and what it agrees to do: { line, do, place },
   * or null to use the canned lines. What it agrees to it then really does (roles.mjs, act). Talking with another
   * player face to face (ctx.peer: their level and job; ctx.opener: the bot walked up to them and speaks first) the
   * answer can also say the chat is over ({ end }).
   */
  async reply(bot, ctx) {
    if (!this.allowed(bot, ctx.share || 1)) return null;
    const where = ctx.private ? `${ctx.name} whispers to you` : ctx.party ? `${ctx.name} says in party chat`
      : ctx.peer ? `${ctx.name}, standing next to you, says to you` : ctx.near ? `${ctx.name} walked up to you and says to you` : `${ctx.name} says near you`;
    const side = (s) => (s ? [s.meso ? `${s.meso} mesos` : '', ...(s.items || []).map((i) => `${i.qty} of item ${i.id}`)].filter(Boolean).join(', ') || 'nothing' : 'nothing');
    const said = ctx.invite
      ? `${ctx.name} just sent you a party invite (the window asking you to join their party is open on your screen; "party" takes it).`
      : ctx.tradeInvite
        ? `${ctx.name} just sent you a trade request (the invite is open on your screen; "trade" takes it: say what you'd swap, or leave "give" and "get" empty to just see what they offer).`
        : ctx.inTrade
          ? `You are in the trade window with ${ctx.name}. You have put in: ${side(ctx.inTrade.mine)}. They have put in: ${side(ctx.inTrade.theirs)}. They type: "${ctx.text}"`
          : ctx.opener
            ? ctx.talkOnly
              ? `You have some time on your hands and walk up to ${ctx.name} to chat. Say the first thing: a quick hi with something to talk about in the same line, not just a hello.`
              : `You have some time on your hands and walk up to ${ctx.name} to chat. Say the first thing: a hello, something about the game, asking them along to train somewhere that suits you both, or about something you need or have spare. Nothing is agreed yet, so "do" is "nothing" (a place you suggest goes in "place").`
            : `${where}: "${ctx.text}"`;
    // (in party chat, the party's own talk, its lines too: else it never sees it already said hi to them)
    const lines = ctx.party ? (bot.partyLines || []).filter((l) => Date.now() - l.at < 30 * 60000) : (bot.heardLines || []);
    const history = lines.slice(-10).map((l) => `${l.name}: ${l.text}`).join('\n');
    const level = bot.stats.level || bot.def.level || 1;
    const never = (this.service.settings.keepOut || []).map((id) => mapName(id)).filter(Boolean);
    const peer = [ctx.peer ? `${ctx.name} is a level ${ctx.peer.level} ${ctx.peer.job}.` : '', bot.memory?.about(ctx.name) || '',
      bot.friends?.is(ctx.name) ? `${ctx.name} is a friend of yours: you are glad to see them, and often train together.` : ''].filter(Boolean).join(' ');
    const topic = ctx.peer || ctx.group?.length || ctx.opener ? topicFor(bot) : '';
    const prompt = [
      history ? `${ctx.party ? 'Recent party chat' : 'Recent chat around you'} (yours included):\n${history}\n` : '',
      said,
      peer,
      '',
      `Answer with JSON only: {"line": "your chat reply", "do": "nothing", "place": "", "give": "", "get": ""${ctx.peer ? ', "end": false' : ''}}`,
      `"do" is what your line agrees to, and you will really do it right after: "follow" = go along behind ${ctx.name} wherever they go (they lead); "lead" = you set off and ${ctx.name} comes after you, when they say they will follow you or ask you to lead or show them the way ("place": where you head; empty: where you were going anyway); "go" = head to a place; "train" = go hunt monsters at a place ("place" empty: hunt together with ${ctx.name} wherever they go); "party" = join ${ctx.name}'s party (they invite you); "stay" = stop following and stay here; "trade" = a trade with ${ctx.name} through the trade window: "give" what you hand over ("20 red potion", "500 mesos"), "get" what you want for it ("1000 mesos", "nothing" for a gift); "give" = a gift dropped at ${ctx.name}'s feet, "give" what you hand over ("5 red potion", "2000 mesos"); "game" = play Omok or Match Cards with ${ctx.name} (you open a room if you have a set, or sit down in theirs); "nothing" = anything else. Only pick one when ${ctx.name} asked for it (or said yes to what you asked) and your line says yes; when your line asks them or suggests something, nothing is agreed yet: "nothing".`,
      ctx.with ? `You are going along with ${ctx.name} right now (keeping with them). If they say no, don't want to, or tell you to stop following them or leave them alone, "do" is "stay".` : '',
      `You carry: ${bot.trade?.carrying?.() || 'not much'}. Only offer what you carry, at about what it goes for (a bit more when selling, less when buying); never give away much for nothing, and never promise mesos you don't have.`,
      '"place": the map named for "go" or "train", as they called it ("ellinia", "ant tunnel"), else "".',
      `You are level ${level}: turn down hunting spots far too strong or too weak for you.${level < 10 ? ' Under level 10 you cannot be in a party yet (the game won\'t let you), so say so if asked.' : ''}${never.length ? ` You never go to ${never.join(', ')}, nor anywhere you can only get to through it.` : ''}`,
      ctx.limited ? 'You can agree to train or party together ("train" or "party"). For anything else they ask (a trade, a game, going somewhere else) say maybe later and keep "do" as "nothing".' : '',
      ctx.group?.length ? `You are standing in a knot of players with ${ctx.group.join(' and ')}, all chatting together: say one short line to the group, answering what was just said or bringing up something of your own; you don't have to answer every line.` : '',
      // (chats between players wander: something to bring up, and no greeting or saying the same again)
      topic ? `Something you could bring up if the chat needs something new: ${topic}.` : '',
      gameWords(bot, ctx, topic),
      'Don\'t greet again once you have (no "hey" or "lol hey" after the first line), don\'t repeat words or phrases from the chat above or from your own lines (like "just chillin"), and don\'t only agree: add something new (a little story, an opinion, news, or a question). Changing the subject is fine.',
      ctx.talkOnly ? 'You are chatting where you stand (not setting off anywhere, trading or playing a game just now, so "do" stays "nothing"; if they ask you along, to a game or to trade, say maybe later). Talk about anything, not about chilling.' : '',
      ctx.peer ? '"end": true when the chat is over (you said bye, or there is nothing more to say); a chat between players is a few lines, not long. Say yes or no to what they ask as you really would: you may be busy, or not feel like it.' : '',
    ].filter((l, i) => l || i === 3).join('\n');
    try {
      return parseAnswer(await this.complete(persona(bot, this.cfg.style), prompt, this.cfg), bot.name);
    } catch (e) {
      this.noteError(e);
      return null;
    }
  }

  /** A remark of the bot's own (an idle line), or null. */
  async remark(bot) {
    if (!this.cfg.enabled || !this.cfg.ambient || !this.allowed(bot)) return null;
    const line = await this.ask(bot, `Say one short, natural thing a player might type in chat right now (about what you are doing, the map, or the game). Don't offer to sell or buy anything and don't write S>/B> ads (you carry: ${bot.trade?.carrying?.() || 'not much'}). Your line:`);
    // (an ad or an offer of something it may not have: not said)
    return line && !/\b[SB]\s*>|\bselling\b|\bbuying\b|\bwts\b|\bwtb\b/i.test(line) ? line : null;
  }

  async ask(bot, prompt) {
    const c = this.cfg;
    try {
      const text = await this.complete(persona(bot, c.style), prompt, c);
      return cleanLine(text, bot.name);
    } catch (e) {
      this.noteError(e);
      return null;
    }
  }

  noteError(e) {
    this.lastError = e.message || String(e); this.lastErrorAt = Date.now();
    // (once a minute in the service log at most; never with a key in it)
    if (Date.now() - (this.loggedAt || 0) > 60000) { this.loggedAt = Date.now(); this.service.log(`language model: ${this.lastError}`, 'warn'); }
  }

  /** One completion from the provider set: the system text, the user's, and the settings. */
  async complete(system, user, c = this.cfg) {
    const p = PROVIDERS[c.provider] ? c.provider : 'anthropic';
    if (p === 'anthropic') return this.claude(system, user, c);
    if (p === 'ollama') return this.ollama(system, user, c);
    return this.openaiCompatible(system, user, c);
  }

  async claude(system, user, c) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk').catch(() => { throw new Error('the Claude provider needs the @anthropic-ai/sdk package (npm install in voyage-bots)'); });
    if (!this.client || this.clientKey !== this.key) {
      // a key set on the page, else the SDK's own (ANTHROPIC_API_KEY or a stored login)
      this.client = this.key ? new Anthropic({ apiKey: this.key, timeout: c.timeoutMs, maxRetries: 1 }) : new Anthropic({ timeout: c.timeoutMs, maxRetries: 1 });
      this.clientKey = this.key;
    }
    const model = c.model || PROVIDERS.anthropic.model;
    // a refusal is retried server-side on another model where the model supports it (the Opus, Sonnet 5.5 and
    // Fable lines); chat lines need little thought, so the effort is low
    const fallback = /^claude-(opus-5|fable-5|sonnet-5-5)/.test(model);
    const req = { model, max_tokens: 2000, system, messages: [{ role: 'user', content: user }] };
    // (effort is taken by the current families; older models refuse it)
    if (/^claude-(opus-(4-[6-8]|5)|sonnet-(4-6|5)|haiku-5|fable|mythos)/.test(model)) req.output_config = { effort: 'low' };
    let response;
    try {
      response = fallback
        ? await this.client.beta.messages.create({ ...req, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await this.client.messages.create(req);
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new Error('the Claude API key was refused');
      if (e instanceof Anthropic.RateLimitError) throw new Error('the Claude API is rate limiting');
      if (e instanceof Anthropic.BadRequestError) throw new Error(`the Claude API refused the request: ${e.message}`);
      if (e instanceof Anthropic.APIError) throw new Error(`the Claude API answered ${e.status}`);
      throw e;
    }
    if (response.stop_reason === 'refusal') return null;
    return response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  }

  async ollama(system, user, c) {
    const res = await fetch(`${(c.url || PROVIDERS.ollama.url).replace(/\/$/, '')}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(c.timeoutMs),
      body: JSON.stringify({ model: c.model || PROVIDERS.ollama.model, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], options: { temperature: 0.9, num_predict: 160 } }),
    });
    if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
    return (await res.json())?.message?.content || '';
  }

  /** llama.cpp's server, LM Studio, vLLM, OpenRouter and the like: /v1/chat/completions. */
  async openaiCompatible(system, user, c) {
    const base = (c.url || PROVIDERS[c.provider]?.url || '').replace(/\/$/, '').replace(/\/v1$/, '');
    if (!base) throw new Error('no address set for the language model');
    const headers = { 'Content-Type': 'application/json' };
    if (this.key) headers.Authorization = `Bearer ${this.key}`;
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers, signal: AbortSignal.timeout(c.timeoutMs),
      body: JSON.stringify({ model: c.model || 'local', messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: 160, temperature: 0.9 }),
    });
    if (!res.ok) throw new Error(`${PROVIDERS[c.provider]?.name || 'the model'} answered ${res.status}`);
    return (await res.json())?.choices?.[0]?.message?.content || '';
  }

  /** For the page's Test button: one reply as a sample bot would give it. */
  async test(text = 'hey, wanna do kpq with me?') {
    const c = this.cfg;
    const sample = { id: -1, name: 'Testbot', def: { name: 'Testbot', gender: 0, level: 25, job: 100, personality: 'friendly' }, stats: { level: 25, job: 100, gender: 0 }, map: { name: 'Kerning City' }, activity: 'hanging around', heardLines: [] };
    const t0 = Date.now();
    const raw = await this.complete(persona(sample, c.style), `Someone says near you: "${text}"\nYour reply (one short chat line):`, c);
    return { reply: cleanLine(raw, 'Testbot'), ms: Date.now() - t0 };
  }

  status() { return { lastError: this.lastError, lastErrorAt: this.lastErrorAt, keySet: !!this.key, requestsLastMinute: this.recent.filter((t) => Date.now() - t < 60000).length }; }
}
