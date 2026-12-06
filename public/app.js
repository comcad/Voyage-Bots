/**
 * The bot page: sign in, make bots (with a look preview), the live list with group actions, one bot's orders and log,
 * the service log and the settings. Live changes come from /api/events.
 */
import { drawAvatar } from './avatar.js';

const $ = (id) => document.getElementById(id);
const api = async (path, opts = {}) => {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.method && opts.method !== 'GET' ? { 'X-Voyage-Bots': '1' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') { showSignin(); throw new Error('Sign in.'); }
  if (!res.ok) throw new Error(out.error || `failed (${res.status})`);
  return out;
};
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v === null || v === undefined || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v); }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
};
let toastTimer;
const toast = (text, bad = false) => { const t = $('toast'); t.textContent = text; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000); };
const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

let options = null;
const bots = new Map();
const selected = new Set();
let current = null;

// ---------------------------------------------------------------- signing in
function showSignin() { $('app').hidden = true; $('signin').hidden = false; $('password').focus(); }
$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/login', { method: 'POST', body: { password: $('password').value } }); $('password').value = ''; start(); } catch (err) { $('signin-error').textContent = err.message; }
});
$('signout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); showSignin(); });

// ---------------------------------------------------------------- making bots
const fillSelect = (sel, list, label = (x) => x, value = (x) => x) => { sel.replaceChildren(...list.map((x) => el('option', { value: value(x) }, label(x)))); };
function lookOptions() {
  const g = $('c-gender').value === '1' ? 1 : 0, o = options.looks[g];
  const keep = (sel) => sel.value;
  const set = (id, list, label = (x) => String(x)) => { const v = keep($(id)); fillSelect($(id), list, label); if (list.map(String).includes(v)) $(id).value = v; };
  const named = (id) => options.lookNames?.[id] || String(id);
  set('c-face', o.faces, named); set('c-hair', o.hairs, named); set('c-haircolor', o.hairColors, (c) => ['black', 'red', 'orange', 'blonde', 'green', 'blue', 'purple', 'brown'][c] || c);
  set('c-skin', o.skins, (s) => ['light', 'tanned', 'dark', 'pale', 'blue', 'green', '', '', '', 'white', 'pink', 'brown'][s] || s);
  set('c-top', o.tops, named); set('c-bottom', o.bottoms, named); set('c-shoes', o.shoes, named); set('c-weapon', o.weapons, named);
}
function randomLook() { for (const id of ['c-face', 'c-hair', 'c-haircolor', 'c-skin', 'c-top', 'c-bottom', 'c-shoes', 'c-weapon']) { const s = $(id); s.selectedIndex = Math.floor(Math.random() * s.options.length); } preview(); }
function lookNow() {
  return { face: Number($('c-face').value), hair: Number($('c-hair').value), hairColor: Number($('c-haircolor').value), skin: Number($('c-skin').value), top: Number($('c-top').value), bottom: Number($('c-bottom').value), shoes: Number($('c-shoes').value), weapon: Number($('c-weapon').value) };
}
function preview() {
  const l = lookNow();
  drawAvatar($('c-preview'), { skin: l.skin, face: l.face, hair: l.hair + l.hairColor, items: [l.top, l.bottom, l.shoes, l.weapon] });
}
async function jobOptions() {
  const cls = $('c-cls').value, c = options.classes[cls], level = Number($('c-level').value) || 1;
  const list = [{ v: '', t: 'fits the level' }];
  if (cls !== 'beginner') {
    list.push({ v: String(c.first), t: options.jobs[c.first] });
    for (const b of c.branches) { list.push({ v: String(b.job), t: b.name }); if (b.third) list.push({ v: String(b.third), t: b.thirdName }); }
  }
  const v = $('c-job').value;
  fillSelect($('c-job'), list, (x) => x.t, (x) => x.v);
  if (list.some((x) => x.v === v)) $('c-job').value = v;
}
function spec() {
  return {
    name: $('c-name').value.trim(), gender: $('c-gender').value, cls: $('c-cls').value, level: Number($('c-level').value) || 1,
    job: $('c-job').value === '' ? undefined : Number($('c-job').value), role: $('c-role').value, personality: $('c-personality').value, wantJob: $('c-want').value,
    startMap: Number($('c-start').value), helpWith: $('c-helpwith').value.trim() || 'anyone', look: lookNow(),
  };
}
$('create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('create-status').textContent = 'Making...';
  try {
    const out = await api('/bots', { method: 'POST', body: { spec: spec(), count: 1 } });
    $('create-status').textContent = `Made ${out.made[0].name}.`;
    $('c-name').value = '';
    await refresh();
  } catch (err) { $('create-status').textContent = ''; toast(err.message, true); }
});
$('c-make-many').addEventListener('click', async () => {
  const n = Math.max(2, Math.min(50, Number($('c-count').value) || 10));
  $('create-status').textContent = `Making ${n}...`;
  try {
    const out = await api('/bots', { method: 'POST', body: { spec: { ...spec(), name: '' }, count: n } });
    $('create-status').textContent = `Made ${out.made.length}.` + (out.errors?.length ? ` ${out.errors.length} failed: ${out.errors[0]}` : '');
    await refresh();
  } catch (err) { $('create-status').textContent = ''; toast(err.message, true); }
});
$('c-name-roll').addEventListener('click', async () => { $('c-name').value = (await api('/name')).name; });
$('c-look-roll').addEventListener('click', randomLook);
for (const id of ['c-face', 'c-hair', 'c-haircolor', 'c-skin', 'c-top', 'c-bottom', 'c-shoes', 'c-weapon']) $(id).addEventListener('change', preview);
$('c-gender').addEventListener('change', () => { lookOptions(); preview(); });
$('c-cls').addEventListener('change', jobOptions);
$('c-level').addEventListener('change', jobOptions);

// ---------------------------------------------------------------- the list
const jobName = (j) => options?.jobs[j] || `Job ${j}`;
function row(b) {
  const tr = el('tr', { class: b.id === current ? 'current' : null, onclick: (e) => { if (e.target.type !== 'checkbox') openDetail(b.id); } },
    el('td', {}, el('input', { type: 'checkbox', checked: selected.has(b.id), onchange: (e) => { if (e.target.checked) selected.add(b.id); else selected.delete(b.id); counts(); } })),
    el('td', {}, el('strong', {}, b.name)),
    el('td', {}, el('span', { class: 'chip ' + b.state }, b.state)),
    el('td', { class: 'num' }, b.level), el('td', {}, jobName(b.job)), el('td', {}, b.role),
    el('td', {}, b.mapName || b.map || ''), el('td', { class: 'num' }, b.channel || ''),
    el('td', {}, b.state === 'online' ? `${b.hp}/${b.maxHp} · ${b.mp}/${b.maxMp}` : ''),
    el('td', { class: 'muted' }, b.activity),
    el('td', { class: 'muted' }, b.party ? b.party.members?.join(', ') : ''));
  return tr;
}
function render() {
  const f = $('filter').value.trim().toLowerCase();
  const list = [...bots.values()].filter((b) => !f || `${b.name} ${b.mapName} ${b.role} ${b.state}`.toLowerCase().includes(f)).sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'online' ? -1 : 1));
  $('bots').replaceChildren(...list.map(row));
  $('empty').hidden = bots.size > 0;
  counts();
}
function counts() {
  const on = [...bots.values()].filter((b) => b.state === 'online').length;
  $('counts').textContent = `${bots.size} bots, ${on} in the game`;
  $('selected-count').textContent = `${selected.size} selected`;
}
async function refresh() {
  const out = await api('/bots');
  bots.clear();
  for (const b of out.bots) bots.set(b.id, b);
  for (const id of [...selected]) if (!bots.has(id)) selected.delete(id);
  render();
  if (current) showDetail();
}
$('filter').addEventListener('input', render);
$('select-all').addEventListener('change', (e) => { selected.clear(); if (e.target.checked) for (const tr of $('bots').children) { const name = tr.children[1].textContent; const b = [...bots.values()].find((x) => x.name === name); if (b) selected.add(b.id); } render(); });
document.querySelectorAll('[data-group]').forEach((btn) => btn.addEventListener('click', async () => {
  const action = btn.dataset.group, ids = [...selected];
  if (!ids.length) { toast('Select some bots first.', true); return; }
  if (action === 'remove' && !confirm(`Remove ${ids.length} bot${ids.length === 1 ? '' : 's'}? Their accounts and characters are deleted from the server.`)) return;
  toast(`${action === 'login' ? 'Sending in' : action === 'logout' ? 'Logging out' : 'Removing'} ${ids.length}...`);
  try {
    const out = await api('/group', { method: 'POST', body: { action, ids, channel: $('g-channel').value || undefined, map: Number($('g-map').value) || undefined } });
    if (out.errors.length) toast(out.errors.slice(0, 3).join(' · '), true);
    else if (action === 'login') toast(`${out.queued} on their way in, a few at a time (${out.waiting} waiting in all)`);
    else toast('Done.');
    if (action === 'remove') selected.clear();
    await refresh();
  } catch (err) { toast(err.message, true); }
}));

// ---------------------------------------------------------------- one bot
async function openDetail(id) { current = id; $('detail').hidden = false; showDetail(); const out = await api(`/bots/${id}/log`).catch(() => ({ log: [] })); $('d-log').replaceChildren(...out.log.map(logLine)); $('d-log').scrollTop = 1e9; render(); $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); loadMemory(id); }

/** What the bot remembers (kept between logins): where it stands, what it wears and is after, what it did and said, who it knows. */
async function loadMemory(id) {
  const m = await api(`/bots/${id}/memory`).catch(() => null);
  if (!m || current !== id) return;
  const ago = (t) => { const s = Math.round((Date.now() - t) / 60000); return s < 60 ? `${s} min ago` : s < 2880 ? `${Math.round(s / 60)} h ago` : `${Math.round(s / 1440)} d ago`; };
  const row = (label, text) => { const p = document.createElement('p'); const b = document.createElement('b'); b.textContent = `${label}: `; p.append(b, text); return p; };
  const s = m.self || {}, out = [];
  if (s.level) out.push(row('Now', `level ${s.level}${s.jobName ? ` ${s.jobName}` : ''} · fame ${s.fame ?? 0} · ${(s.meso ?? 0).toLocaleString()} mesos${s.map ? ` · last on ${s.map}` : ''}`));
  if (s.worn?.length) out.push(row('Wears', s.worn.map((w) => `${w.name} (${w.slot})`).join(', ')));
  if (s.bag?.length) out.push(row('Carries', s.bag.slice(0, 10).map((i) => `${i.n} ${i.name}`).join(', ')));
  const goal = (m.goals || []).find((g) => !g.got), got = (m.goals || []).filter((g) => g.got > 0).slice(-3);
  if (goal) out.push(row('Working toward', `${goal.name} (${goal.why}${goal.store ? `, ${goal.store.price.toLocaleString()} mesos at a store` : ', from drops or other players'})`));
  if (got.length) out.push(row('Got', got.map((g) => g.name).join(', ')));
  if (m.people?.length) out.push(row('Knows', m.people.slice(0, 8).map((p) => `${p.name} (${Object.keys(p.what).join(', ')})`).join(', ')));
  if (m.did?.length) out.push(row('Lately', m.did.slice(-8).reverse().map((d) => `${d.text} (${ago(d.at)})`).join(' · ')));
  if (m.said?.length) out.push(row('Said', m.said.slice(-5).reverse().map((d) => `"${d.text}"`).join(' · ')));
  $('d-memory').replaceChildren(...(out.length ? out : [row('Nothing yet', 'it remembers once it has been in the game')]));
}
function showDetail() {
  const b = bots.get(current);
  if (!b) { $('detail').hidden = true; current = null; return; }
  $('d-name').textContent = b.name;
  $('d-facts').textContent = `${b.state} · level ${b.level} ${jobName(b.job)}${b.def.wants && b.def.wants !== jobName(b.job) ? ` (wants to be ${b.def.wants})` : ''} · ${b.role} · ${b.def.personality}` + (b.state === 'online' ? ` · ${b.mapName} ch ${b.channel} (${b.x}, ${b.y}) · ${b.activity}` : '');
  if (document.activeElement?.closest('#detail') == null) {
    $('d-role').value = b.def.role; $('d-personality').value = b.def.personality; $('d-helpwith').value = b.def.helpWith || 'anyone';
  }
  const d = b.def;
  // (the look its setup gave it, else the one it was made with)
  drawAvatar($('d-preview'), { skin: d.look?.skin ?? d.starter?.skin, face: d.look?.face ?? d.starter?.face, hair: d.look?.hair ?? ((d.starter?.hair || 0) + (d.starter?.hairColor || 0)), items: d.equipped?.length ? d.equipped : [d.starter?.top, d.starter?.bottom, d.starter?.shoes, d.starter?.weapon] });
}
const logLine = (l) => el('div', { class: 'line ' + l.level }, el('span', { class: 'muted' }, time(l.t) + ' '), l.text);
const order = async (body) => { try { await api(`/bots/${current}/command`, { method: 'POST', body }); toast('Told it.'); } catch (err) { toast(err.message, true); } };
$('d-close').addEventListener('click', () => { current = null; $('detail').hidden = true; render(); });
$('d-login').addEventListener('click', async () => { try { toast('Sending in...'); await api(`/bots/${current}/login`, { method: 'POST', body: {} }); await refresh(); } catch (err) { toast(err.message, true); } });
$('d-logout').addEventListener('click', async () => { try { await api(`/bots/${current}/logout`, { method: 'POST' }); await refresh(); } catch (err) { toast(err.message, true); } });
$('d-save').addEventListener('click', async () => { try { await api(`/bots/${current}/edit`, { method: 'POST', body: { role: $('d-role').value, personality: $('d-personality').value, helpWith: $('d-helpwith').value.trim() || 'anyone' } }); toast('Saved.'); await refresh(); } catch (err) { toast(err.message, true); } });
$('d-go').addEventListener('click', () => order({ do: 'go', map: Number($('d-map').value) }));
$('d-follow').addEventListener('click', () => order({ do: 'follow', player: $('d-player').value.trim() }));
$('d-party').addEventListener('click', () => order({ do: 'party', player: $('d-player').value.trim() }));
$('d-cc').addEventListener('click', () => order({ do: 'channel', channel: Number($('d-channel').value) }));
$('d-stop').addEventListener('click', () => order({ do: 'stop' }));
$('d-lead-btn').addEventListener('click', () => order({ do: 'lead', what: $('d-lead').value }));
const sayNow = () => { const t = $('d-say').value.trim(); if (t) { order({ do: 'say', text: t }); $('d-say').value = ''; } };
$('d-say-btn').addEventListener('click', sayNow);
$('d-say').addEventListener('keydown', (e) => { if (e.key === 'Enter') sayNow(); });

// ---------------------------------------------------------------- settings
let llmInfo = null;
async function loadLlm() {
  llmInfo = await api('/llm');
  const s = llmInfo.settings, P = llmInfo.providers;
  fillSelect($('l-provider'), Object.keys(P), (k) => P[k].name);
  $('l-on').checked = s.enabled; $('l-provider').value = s.provider; $('l-model').value = s.model; $('l-url').value = s.url;
  $('l-key').value = ''; $('l-key-state').textContent = llmInfo.status.keySet ? '(a key is set)' : P[s.provider].key ? '(none set: for Claude, ANTHROPIC_API_KEY in voyage-bots/.env is used if it is there)' : '';
  $('l-pm').value = s.perMinute; $('l-pb').value = s.perBotPerMinute; $('l-style').value = s.style || '';
  $('l-url').placeholder = P[s.provider].url || "(the provider's usual one)";
  $('l-status').textContent = llmInfo.status.lastError ? `Last problem (${time(llmInfo.status.lastErrorAt)}): ${llmInfo.status.lastError}` : '';
  $('l-test-out').textContent = '';
}
$('l-provider').addEventListener('change', () => {
  const p = llmInfo.providers[$('l-provider').value];
  $('l-model').value = p.model; $('l-url').value = ''; $('l-url').placeholder = p.url || "(the provider's usual one)";
});
const llmBody = () => ({ enabled: $('l-on').checked, provider: $('l-provider').value, model: $('l-model').value, url: $('l-url').value, apiKey: $('l-key').value, perMinute: Number($('l-pm').value), perBotPerMinute: Number($('l-pb').value), style: $('l-style').value });
$('l-test').addEventListener('click', async () => {
  $('l-test-out').textContent = 'Asking...';
  try {
    await api('/llm', { method: 'PUT', body: llmBody() }); $('l-key').value = '';
    const out = await api('/llm/test', { method: 'POST', body: {} });
    $('l-test-out').textContent = out.error ? `Failed: ${out.error}` : `"${out.reply ?? '(nothing usable)'}" in ${out.ms} ms`;
  } catch (err) { $('l-test-out').textContent = `Failed: ${err.message}`; }
});
$('open-settings').addEventListener('click', async () => {
  await loadLlm().catch(() => {});
  const s = await api('/settings');
  $('s-max').value = s.maxOnline; $('s-threads').value = s.threads || 1; $('s-busy').value = s.busy; $('s-busy-v').textContent = s.busy; $('s-daily').checked = s.dailyLife;
  $('s-quiet').checked = s.quietHours.on; $('s-from').value = s.quietHours.from; $('s-to').value = s.quietHours.to;
  $('s-keepout').value = (s.keepOut || []).join(', ');
  $('s-runs').checked = s.runs !== false;
  $('s-social').checked = s.social !== false;
  $('settings').showModal();
});
$('s-busy').addEventListener('input', () => { $('s-busy-v').textContent = $('s-busy').value; });
$('settings').addEventListener('close', async () => {
  if ($('settings').returnValue !== 'save') return;
  try {
    await api('/settings', { method: 'PUT', body: { maxOnline: Number($('s-max').value), threads: Number($('s-threads').value) || 1, busy: Number($('s-busy').value), dailyLife: $('s-daily').checked, runs: $('s-runs').checked, social: $('s-social').checked, quietHours: { on: $('s-quiet').checked, from: Number($('s-from').value), to: Number($('s-to').value) }, keepOut: $('s-keepout').value.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => n > 0) } });
    await api('/llm', { method: 'PUT', body: llmBody() });
    toast('Settings saved.');
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------- live
function live() {
  const es = new EventSource('/api/events');
  es.addEventListener('bots', (e) => { for (const s of JSON.parse(e.data)) { const old = bots.get(s.id); bots.set(s.id, { ...(old || {}), ...s, def: old?.def || s.def || {} }); if (!old) refresh(); } render(); if (current) showDetail(); });
  es.addEventListener('removed', (e) => { bots.delete(JSON.parse(e.data).id); render(); });
  es.addEventListener('botLog', (e) => { const l = JSON.parse(e.data); if (l.id === current) { const box = $('d-log'); const end = box.scrollTop + box.clientHeight >= box.scrollHeight - 20; box.append(logLine(l)); while (box.children.length > 300) box.firstChild.remove(); if (end) box.scrollTop = 1e9; } });
  es.addEventListener('runs', () => loadRuns());
  es.addEventListener('log', (e) => { const box = $('service-log'); box.append(logLine(JSON.parse(e.data))); while (box.children.length > 300) box.firstChild.remove(); box.scrollTop = 1e9; });
}

async function start() {
  $('signin').hidden = true; $('app').hidden = false;
  options = await api('/options');
  fillSelect($('c-cls'), Object.keys(options.classes), (c) => c[0].toUpperCase() + c.slice(1));
  $('c-cls').value = 'warrior';
  fillSelect($('c-role'), options.roles, (r) => ({ townsperson: 'Townsperson', grinder: 'Grinder', helper: 'Party quest helper', merchant: 'Free Market merchant', leader: 'Party leader (quests, bosses)' }[r] || r));
  fillSelect($('d-role'), options.roles, (r) => ({ townsperson: 'Townsperson', grinder: 'Grinder', helper: 'Party quest helper', merchant: 'Free Market merchant', leader: 'Party leader (quests, bosses)' }[r] || r));
  fillSelect($('c-personality'), options.personalities); fillSelect($('d-personality'), options.personalities);
  fillSelect($('c-want'), options.wants || ['random'], (w) => ({ random: 'a job of its own choosing', none: 'stays a beginner' }[w] || w[0].toUpperCase() + w.slice(1)));
  fillSelect($('d-lead'), options.runs || [], (r) => `${r.name} (${r.levels[0]}-${r.levels[1]})${r.auto ? '' : ' - not by itself yet'}`, (r) => `${r.kind}:${r.key}`);
  fillSelect($('c-start'), options.towns, (t) => t.name, (t) => t.id);
  lookOptions(); randomLook(); await jobOptions();
  $('c-name').value = (await api('/name')).name;
  await refresh();
  const log = await api('/log');
  $('service-log').replaceChildren(...log.log.slice(-200).map(logLine)); $('service-log').scrollTop = 1e9;
  live();
  loadRuns(); setInterval(loadRuns, 30000);
  loadTrouble(); setInterval(loadTrouble, 60000);
}

// ---------------------------------------------------------------- where bots could not get through
async function loadTrouble() {
  let r;
  try { r = await api('/trouble'); } catch { return; }
  const box = $('trouble'), out = [];
  const row = (s) => el('li', {}, `${s.name} (${s.map})${s.portal ? `, portal ${s.portal}` : ''}: ${s.what}${s.x !== undefined ? `, last at ${s.x}, ${s.y}` : ''}. `
    + `${s.n} time${s.n === 1 ? '' : 's'}, ${s.bots.length} bot${s.bots.length === 1 ? '' : 's'} (${s.bots.slice(0, 4).join(', ')}${s.bots.length > 4 ? '...' : ''}), last ${Date.now() - s.last < 60000 ? 'just now' : `${mins(Date.now() - s.last)} ago`}.`);
  // (no way at all is the map's doing; a walk that failed where there is a way is mostly monsters, and worth a look
  // only where it keeps happening)
  const shut = r.spots.filter((s) => s.kind !== 'walk'), hard = r.spots.filter((s) => s.kind === 'walk' && s.n >= 5 && s.bots.length >= 2);
  if (!shut.length && !hard.length) out.push(el('p', { class: 'muted' }, 'Nothing in the last day: the bots got everywhere they set out for.'));
  if (shut.length) {
    out.push(el('h3', {}, 'No way through'));
    out.push(el('p', { class: 'muted' }, 'On a map you edited, look at the floors, ladders and ropes that lead there. A portal the server lets nobody through usually means the game server has not been restarted since the map was published.'));
    out.push(el('ul', {}, ...shut.slice(0, 30).map(row)));
  }
  if (hard.length) {
    out.push(el('h3', {}, 'Hard going'));
    out.push(el('p', { class: 'muted' }, 'There is a way, but bots keep failing to walk it: monsters on the way, mostly.'));
    out.push(el('ul', {}, ...hard.slice(0, 15).map(row)));
  }
  box.replaceChildren(...out);
}

// ---------------------------------------------------------------- party quests and boss hunts
const mins = (ms) => (ms < 60000 ? 'now' : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`);
async function loadRuns() {
  let r;
  try { r = await api('/runs'); } catch { return; }
  const box = $('runs'), out = [];
  out.push(el('p', { class: 'muted' }, r.on ? 'Bots get these up by themselves.' : 'Bots only lead when told to (Settings).'));
  if (r.running.length) out.push(el('h3', {}, 'Under way'), el('ul', {}, ...r.running.map((x) => el('li', {}, `${x.name}, channel ${x.channel}: ${x.leader} leading (${x.state})${x.members.length ? `, with ${x.members.join(', ')}` : ''}`))));
  if (r.history.length) {
    out.push(el('h3', {}, 'Lately'));
    out.push(el('ul', {}, ...r.history.slice(0, 10).map((h) => el('li', {}, `${new Date(h.ended).toLocaleTimeString()} ${h.name}, channel ${h.channel}, led by ${h.leader}: ${h.ok ? 'done' : 'not done'}${h.why ? ` (${h.why})` : ''}. `
      + h.members.filter((m) => m.gained).map((m) => `${m.name} ${m.gained.meso >= 0 ? '+' : ''}${m.gained.meso} mesos${m.gained.items.length ? `, ${m.gained.items.slice(0, 4).map((i) => `${i.qty} ${i.name}`).join(', ')}${m.gained.items.length > 4 ? '...' : ''}` : ''}`).join('; ')))));
  }
  out.push(el('h3', {}, 'Bosses (next up, channels 1-3)'));
  out.push(el('ul', {}, ...r.bosses.map((b) => el('li', {}, `${b.name} (${b.levels[0]}-${b.levels[1]}): ${b.channels.map((c) => `ch ${c.channel} ${mins(c.up)}`).join(', ')}`))));
  box.replaceChildren(...out);
}

api('/session').then((s) => (s.in ? start() : showSignin())).catch((e) => { console.error(e); showSignin(); });
