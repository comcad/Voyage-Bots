// Makes (once) and runs N townsperson bots in a map for some seconds, without the page.
// node tools/crowd.mjs <n> [seconds] [map] [role] [cls] [level]
import { BotService } from '../src/service.mjs';

const [n = '3', secs = '60', map = '100000000', role = 'townsperson', cls = 'beginner', level = '8'] = process.argv.slice(2);
const service = new BotService();
service.start();
const mine = [...service.bots.values()].filter((b) => b.def.role === role && b.def.startMap === Number(map));
while (mine.length < Number(n)) mine.push(await service.create({ role, cls, level: Number(level), startMap: Number(map), gender: 'random' }));
const go = mine.slice(0, Number(n));
await Promise.all(go.map((b, i) => new Promise((r) => setTimeout(r, i * 1500)).then(() => service.login(b.id, { map: Number(map) }).catch((e) => console.log(b.name, 'failed:', e.message)))));
const t0 = Date.now();
const show = setInterval(() => console.log(Math.round((Date.now() - t0) / 1000) + 's', go.map((b) => `${b.name}:${b.state}:${b.activity}@${b.body ? Math.round(b.body.x) + ',' + Math.round(b.body.y) : '-'}`).join(' | ')), 10000);
await new Promise((r) => setTimeout(r, Number(secs) * 1000));
clearInterval(show);
for (const b of go) for (const l of b.logs.slice(-6)) console.log(b.name, l.level, l.text);
setTimeout(() => process.exit(0), service.stop() + 1500);
