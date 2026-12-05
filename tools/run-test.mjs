// A bots' run inside the service, start to finish: logs in the bots named (sent in by hand, so daily life leaves them
// be), then tells the first to lead a party quest or a boss hunt ("pq:kpq", "boss:mano") and lets the run board find
// the rest among the bots online. Stop the container first (it shares data/bots.json); stop this with SIGTERM.
// The page can do the same in the live service (a bot's "Lead" order); this is for a run with only the bots named about.
// node tools/run-test.mjs <minutes> <what> <leader> [others...] [--map=<id>] [--anyone]
//   --auto: the other bots may get runs up by themselves too
//   --map: where they all start (set while they are logged out); --anyone: helpers take any leader's invite
// (a test run: the bots named have no wait left from earlier runs)
import { BotService } from '../src/service.mjs';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const [minutes, what, leaderName, ...others] = args;
if (!what || !leaderName) { console.log('node tools/run-test.mjs <minutes> <pq:kpq|boss:mano> <leader> [others...] [--map=<id>] [--anyone]'); process.exit(1); }
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const service = new BotService();
// (for this process only, the settings untouched as they are saved with the bots: no daily life logging bots in and
// out, and no other bot getting a run up by itself unless --auto)
service.dailyLife = () => {};
if (!flags.auto) service.runs.pickLead = (bot, opts = {}) => (opts.any ? Object.getPrototypeOf(service.runs).pickLead.call(service.runs, bot, opts) : null);
service.start();
const names = [leaderName, ...others].map((n) => n.toLowerCase());
const mine = [...service.bots.values()].filter((b) => names.includes(b.name.toLowerCase()));
const leader = mine.find((b) => b.name.toLowerCase() === leaderName.toLowerCase());
if (!leader) { say(`no bot called ${leaderName}`); process.exit(1); }
// (what the run's bots do and say, the board's word, and anything that went wrong)
service.onBotLog = (b, l) => { if (mine.includes(b) || l.level !== 'info' || /run|party|invite|lead|boss|pass|Cloto|Eak|stage|prize|notice|down/i.test(l.text)) say(`[${b.name}] ${l.text}`); };
const log0 = service.log.bind(service);
service.log = (text, level) => { say(`[service] ${text}`); log0(text, level); };
for (const b of mine) { b.def.manual = true; b.def.lastRun = 0; b.def.joinRun = null; if (flags.anyone) b.def.helpWith = 'anyone'; }

let ending = false;
function end() {
  if (ending) return;
  ending = true;
  for (const b of mine) say(`[end] ${b.name} ${b.def.role} lv ${b.stats.level} meso ${b.meso} map ${b.map?.id} party ${b.party?.members?.map((m) => m.name).join(',') || '-'}`);
  say('[end] runs', JSON.stringify(service.runs.summary().history.slice(0, 3)));
  const ms = service.stop();
  setTimeout(() => process.exit(0), ms + 2000);
}
process.on('SIGTERM', end);
process.on('SIGINT', end);

for (const [i, b] of mine.entries()) {
  if (i) await new Promise((r) => setTimeout(r, 1200 + Math.random() * 800));
  const map = flags.map ? Number(flags.map) : undefined;
  await service.login(b.id, { map }).catch((e) => say(`${b.name} could not log in: ${e.message}`));
}
await new Promise((r) => setTimeout(r, 8000));
say(`[test] ${leader.name} (lv ${leader.stats.level}) told to lead ${what}`);
try { service.command(leader.id, { do: 'lead', what }); } catch (e) { say(`[test] refused: ${e.message}`); end(); }
const status = setInterval(() => say('status:', mine.filter((b) => b.state === 'online').map((b) => `${b.name}@${b.map?.id}:${b.def.role}:${b.activity} (${b.body ? Math.round(b.body.x) + ',' + Math.round(b.body.y) : '-'} hp ${b.stats.hp}/${b.stats.maxHp})`).join(' | ')), 30000);
// (over when the time is up, or a while after the run is done)
const startedAt = Date.now();
const watch = setInterval(() => {
  const run = service.runs.history.find((h) => h.leader === leader.name && h.ended > startedAt);
  if (run && Date.now() - run.ended > 20000) { clearInterval(watch); clearInterval(status); end(); }
}, 5000);
setTimeout(() => { clearInterval(status); end(); }, Number(minutes || 20) * 60000);
