/**
 * The page that runs the bots, and its JSON routes: make bots, send them in and out, give them orders, watch them live
 * (server-sent events), and change the settings. Behind its own password (VOYAGE_BOTS_PASSWORD); without one it only
 * answers this machine. It also serves the assets read-only for the look preview, as the game's own client does.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ROOT } from '../config.mjs';
import { starterOptions, CLASSES, jobName, PERSONALITIES, makeName, jobFor } from '../bot/looks.mjs';
import { readAsset } from '../world/maps.mjs';
/** The names of the faces, hairs and items the look lists offer (String/Eqp), id -> name. */
function lookNames(opts) {
  const eqp = readAsset('String/Eqp.img.json')?.Eqp || {}, out = {};
  const want = new Set(opts.flatMap((o) => [...o.faces, ...o.hairs, ...o.tops, ...o.bottoms, ...o.shoes, ...o.weapons]));
  for (const group of Object.values(eqp)) if (group && typeof group === 'object') for (const [id, v] of Object.entries(group)) if (want.has(Number(id)) && v?.name) out[id] = v.name;
  return out;
}
import { assetPath, mapName, getMap } from '../world/maps.mjs';
import { PROVIDERS, DEFAULT_LLM } from '../llm.mjs';
import { START_MAPS } from '../world/training.mjs';

const PUBLIC = path.join(ROOT, 'public');
const SESSION_MS = 12 * 60 * 60 * 1000, LOCK_MS = 60000, TRIES = 5;
const sessions = new Map(), fails = new Map();
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const local = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const cookieOf = (req) => /(?:^|;\s*)voyage_bots=([0-9a-f]{64})/.exec(req.headers.cookie || '')?.[1];
const signedIn = (req) => (config.password ? (sessions.get(cookieOf(req)) || 0) > Date.now() : local(req));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  });
  res.end(data);
}

async function body(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > 1 << 20) throw new Error('that is too much to send'); chunks.push(c); }
  if (!n) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function startWeb(service) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (!config.password && !local(req)) { send(res, 403, 'The bot page has no password set (VOYAGE_BOTS_PASSWORD), so it only answers the machine it runs on.\n', 'text/plain'); return; }
      if (url.pathname.startsWith('/api/')) { await api(service, req, res, url); return; }
      if (url.pathname.startsWith('/assets/')) { asset(req, res, url); return; }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!/^[a-z0-9-]+\.(html|js|css|png)$/.test(name)) { send(res, 404, 'Not here.', 'text/plain'); return; }
      const file = path.join(PUBLIC, name);
      if (!fs.existsSync(file)) { send(res, 404, 'Not here.', 'text/plain'); return; }
      send(res, 200, fs.readFileSync(file), TYPES[path.extname(name)] + '; charset=utf-8');
    } catch (e) {
      send(res, 500, { error: e.message });
    }
  });
  server.listen(config.webPort, config.webHost, () => service.log(`the page is on http://${config.webHost}:${config.webPort}/${config.password ? '' : ' (no password: this machine only)'}`));
  return server;
}

/** The assets for the look preview: JSON and pictures, read only, the customs folder first. Signed in only. */
function asset(req, res, url) {
  if (!signedIn(req)) { send(res, 401, { error: 'sign in' }); return; }
  const rel = decodeURIComponent(url.pathname.slice('/assets/'.length));
  if (rel.includes('..') || !/^(Character|Base)\/[\w./-]+\.(json|png)$/.test(rel)) { send(res, 404, 'Not here.', 'text/plain'); return; }
  const file = assetPath(rel);
  if (!fs.existsSync(file)) { send(res, 404, 'Not here.', 'text/plain'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(rel)], 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
}

async function api(service, req, res, url) {
  const route = url.pathname.slice(4), method = req.method;
  if (route === '/session') { send(res, 200, { in: signedIn(req), password: !!config.password }); return; }
  // anything that changes something must come from the page itself: a header no other site's form can send
  if (method !== 'GET' && req.headers['x-voyage-bots'] !== '1') { send(res, 403, { error: 'not from the bot page' }); return; }
  if (route === '/login' && method === 'POST') {
    const ip = req.socket.remoteAddress, now = Date.now(), f = fails.get(ip);
    if (f && f[0] >= TRIES && now - f[1] < LOCK_MS) { send(res, 429, { error: 'Too many tries. Wait a minute.' }); return; }
    const given = (await body(req)).password;
    if (!config.password || !crypto.timingSafeEqual(digest(given || ''), digest(config.password))) {
      fails.set(ip, [(f && now - f[1] < LOCK_MS ? f[0] : 0) + 1, now]);
      service.log(`the page: a wrong password from ${ip}`, 'warn');
      send(res, 401, { error: 'Wrong password.' });
      return;
    }
    fails.delete(ip);
    const id = crypto.randomBytes(32).toString('hex');
    sessions.set(id, now + SESSION_MS);
    for (const [k, v] of sessions) if (v < now) sessions.delete(k);
    res.setHeader('Set-Cookie', `voyage_bots=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
    send(res, 200, { in: true });
    return;
  }
  if (route === '/logout' && method === 'POST') {
    sessions.delete(cookieOf(req));
    res.setHeader('Set-Cookie', 'voyage_bots=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    send(res, 200, { in: false });
    return;
  }
  if (!signedIn(req)) { send(res, 401, { error: 'Sign in.' }); return; }

  const m = /^\/bots\/(\d+)(\/\w+)?$/.exec(route);
  try {
    if (route === '/events' && method === 'GET') { events(service, req, res); return; }
    if (route === '/options' && method === 'GET') {
      send(res, 200, {
        classes: Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, { first: c.job, branches: c.branches.map((b) => ({ job: b.job, name: jobName(b.job), third: b.job ? b.job + 1 : 0, thirdName: b.job ? jobName(b.job + 1) : '' })) }])),
        jobs: Object.fromEntries([0, 100, 110, 111, 120, 121, 130, 131, 200, 210, 211, 220, 221, 230, 231, 300, 310, 311, 320, 321, 400, 410, 411, 420, 421, 500, 510, 511, 520, 521].map((j) => [j, jobName(j)])),
        wants: ['random', 'warrior', 'magician', 'bowman', 'thief', 'pirate', 'none'],
        personalities: Object.keys(PERSONALITIES), roles: ['townsperson', 'grinder', 'helper', 'merchant', 'leader'],
        runs: service.runs.choices(),
        looks: { 0: starterOptions(0), 1: starterOptions(1) },
        lookNames: lookNames([starterOptions(0), starterOptions(1)]),
        towns: START_MAPS.filter((id) => getMap(id)).map((id) => ({ id, name: id === 10000 ? `${mapName(id)} (Maple Island: its quests, then the ship to Victoria)` : mapName(id) })),
      });
      return;
    }
    if (route === '/name' && method === 'GET') { send(res, 200, { name: makeName() }); return; }
    if (route === '/job' && method === 'GET') { send(res, 200, { job: jobFor(url.searchParams.get('cls') || 'beginner', Number(url.searchParams.get('level')) || 1, Number(url.searchParams.get('branch')) || null) }); return; }
    if (route === '/mapname' && method === 'GET') { const id = Number(url.searchParams.get('id')); send(res, 200, { id, name: getMap(id) ? mapName(id) : null }); return; }
    if (route === '/bots' && method === 'GET') {
      send(res, 200, { bots: [...service.bots.values()].map((b) => ({ ...b.summary(), def: publicDef(b.def) })), online: service.online().length, settings: service.settings });
      return;
    }
    if (route === '/bots' && method === 'POST') {
      const b = await body(req);
      const n = Math.max(1, Math.min(50, Number(b.count) || 1));
      if (n === 1) { const bot = await service.create(b.spec || {}); send(res, 200, { made: [bot.summary()] }); return; }
      const out = await service.createMany(b.spec || {}, n);
      send(res, 200, { made: out.made.map((x) => x.summary()), errors: out.errors });
      return;
    }
    if (route === '/group' && method === 'POST') {
      const b = await body(req), ids = (b.ids || []).map(Number), errors = [];
      // (in: into the line, a few at a time; answered at once)
      if (b.action === 'login') { const queued = service.queueLogin(ids, { channel: b.channel, map: b.map }); send(res, 200, { ok: true, errors, queued, waiting: service.loginsWaiting() }); return; }
      for (const id of ids) {
        try {
          if (b.action === 'logout') { const bot = service.bots.get(id); if (bot) { bot.def.manual = false; bot.def.nextSession = Date.now() + 30 * 60000; } service.logout(id); }
          else if (b.action === 'remove') await service.remove(id);
          else if (b.action === 'command') service.command(id, b.order || {});
          else throw new Error('what should they do?');
        } catch (e) { errors.push(`${service.bots.get(id)?.name || id}: ${e.message}`); }
      }
      send(res, 200, { ok: true, errors });
      return;
    }
    if (m) {
      const id = Number(m[1]), sub = m[2] || '', bot = service.bots.get(id);
      if (!bot) { send(res, 404, { error: 'no such bot' }); return; }
      if (sub === '' && method === 'DELETE') { await service.remove(id); send(res, 200, { ok: true }); return; }
      if (sub === '/log' && method === 'GET') { send(res, 200, { log: bot.logs }); return; }
      if (sub === '/memory' && method === 'GET') { send(res, 200, bot.memory.view()); return; }
      if (sub === '/login' && method === 'POST') { const b = await body(req); bot.def.manual = true; await service.login(id, b); send(res, 200, { bot: bot.summary() }); return; }
      if (sub === '/logout' && method === 'POST') { bot.def.manual = false; bot.def.nextSession = Date.now() + 30 * 60000; service.logout(id); send(res, 200, { bot: bot.summary() }); return; }
      if (sub === '/command' && method === 'POST') { service.command(id, await body(req)); send(res, 200, { bot: bot.summary() }); return; }
      if (sub === '/edit' && method === 'POST') {
        const b = await body(req);
        for (const k of ['personality', 'role', 'helpWith', 'channel']) if (b[k] !== undefined) bot.def[k] = k === 'channel' ? Number(b[k]) : b[k];
        service.store.save();
        if (b.role && bot.state === 'online') service.command(id, { role: b.role });
        send(res, 200, { bot: bot.summary() });
        return;
      }
    }
    if (route === '/log' && method === 'GET') { send(res, 200, { log: service.logs }); return; }
    // party quests and boss hunts: under way, the last ones done, and what the bots know of the bosses
    if (route === '/runs' && method === 'GET') { send(res, 200, { ...service.runs.summary(), bosses: service.bosses.summary() }); return; }
    // the language model: its settings (never the key), changing them, and a test reply
    if (route === '/llm' && method === 'GET') { send(res, 200, { settings: service.settings.llm, providers: PROVIDERS, status: service.llm.status() }); return; }
    if (route === '/llm' && method === 'PUT') {
      const b = await body(req), s = service.settings.llm;
      if (b.enabled !== undefined) s.enabled = !!b.enabled;
      if (b.provider !== undefined) { if (!PROVIDERS[b.provider]) throw new Error('no such provider'); s.provider = b.provider; }
      if (b.model !== undefined) s.model = String(b.model).trim().slice(0, 120);
      if (b.url !== undefined) { const u = String(b.url).trim(); if (u && !/^https?:\/\/[^\s]+$/.test(u)) throw new Error('the address is an http(s) URL'); s.url = u; }
      if (b.perMinute !== undefined) s.perMinute = Math.max(1, Math.min(600, Math.round(Number(b.perMinute) || DEFAULT_LLM.perMinute)));
      if (b.perBotPerMinute !== undefined) s.perBotPerMinute = Math.max(1, Math.min(30, Math.round(Number(b.perBotPerMinute) || DEFAULT_LLM.perBotPerMinute)));
      if (b.ambient !== undefined) s.ambient = !!b.ambient;
      if (b.style !== undefined) s.style = String(b.style).slice(0, 500);
      if (typeof b.apiKey === 'string' && b.apiKey.trim()) { service.secrets.llmKey = b.apiKey.trim(); service.store.saveSecrets(); }
      if (b.clearKey) { delete service.secrets.llmKey; service.store.saveSecrets(); }
      service.store.save();
      service.llm.apply();
      service.log(`language model settings changed (${s.enabled ? `on, ${PROVIDERS[s.provider].name}` : 'off'})`);
      send(res, 200, { settings: s, status: service.llm.status() });
      return;
    }
    if (route === '/llm/test' && method === 'POST') {
      try { send(res, 200, await service.llm.test((await body(req)).text || undefined)); } catch (e) { send(res, 200, { error: e.message }); }
      return;
    }
    if (route === '/settings' && method === 'GET') { send(res, 200, service.settings); return; }
    if (route === '/settings' && method === 'PUT') {
      const b = await body(req), s = service.settings;
      if (b.maxOnline !== undefined) s.maxOnline = Math.max(0, Math.min(500, Math.round(Number(b.maxOnline) || 0)));
      if (b.busy !== undefined) s.busy = Math.max(0.2, Math.min(2, Number(b.busy) || 1));
      if (b.dailyLife !== undefined) s.dailyLife = !!b.dailyLife;
      if (b.runs !== undefined) s.runs = !!b.runs;
      if (b.social !== undefined) s.social = !!b.social;
      if (Array.isArray(b.keepOut)) s.keepOut = [...new Set(b.keepOut.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
      if (b.quietHours) s.quietHours ={ on: !!b.quietHours.on, from: Math.max(0, Math.min(23, Math.round(Number(b.quietHours.from) || 0))), to: Math.max(0, Math.min(23, Math.round(Number(b.quietHours.to) || 0))) };
      service.store.save();
      service.log('settings changed');
      send(res, 200, s);
      return;
    }
    send(res, 404, { error: 'No such thing.' });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
}

/** What the page may see of a bot's definition (no account details). */
function publicDef(d) {
  return { name: d.name, gender: d.gender, cls: d.cls, job: d.job, level: d.level, personality: d.personality, role: d.role, startMap: d.startMap, town: d.town, channel: d.channel, helpWith: d.helpWith, starter: d.starter, wants: d.wantJob ? jobName(d.wantJob.branch) : null, look: d.setup?.face ? { face: d.setup.face, hair: d.setup.hair, skin: d.setup.skin } : null, equipped: d.setup?.equipped || [], manual: !!d.manual, made: !!d.charId };
}

/** Live changes for the page: bots' state, every bot's log lines, the service's. */
function events(service, req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
  res.write('retry: 3000\n\n');
  const fn = (kind, data) => res.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`);
  service.listeners.add(fn);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); service.listeners.delete(fn); });
}
