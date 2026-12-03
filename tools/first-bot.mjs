// One bot, by hand: makes (once) a bot account and character, puts it in Henesys and keeps it there for a while.
// node tools/first-bot.mjs <account> <character> [seconds]
import { serverApi } from '../src/serverapi.mjs';
import { openLogin, characterList, createCharacter, enterGame } from '../src/net/session.mjs';

const [account = 'vbtest0001', name = 'Voybot01', secs = '60'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = await serverApi.list();
let acc = list.accounts.find((a) => a.name === account);
if (!acc) acc = await serverApi.newAccount(account, 0);
console.log('account', acc.id, acc.name);
const bot = { accountId: acc.id, accountName: account };

let { ls, world } = await openLogin(bot);
let chars = (await characterList(ls, world.id, 0)).chars;
let me = chars.find((c) => c.stats.name === name);
if (!me) {
  me = await createCharacter(ls, { name, gender: 0, face: 20000, hair: 30030, hairColor: 0, skin: 0, top: 1040002, bottom: 1060002, shoes: 1072001, weapon: 1302000 });
  console.log('made', me.stats.id, me.stats.name, 'on map', me.stats.mapId);
}
ls.close();
const charId = me.stats.id;
if (me.stats.mapId !== 100000000) {
  for (let i = 0; i < 10; i++) {
    try { await serverApi.setup(charId, { map: 100000000 }); console.log('moved to Henesys'); break; } catch (e) { console.log('setup:', e.message); await sleep(1000); }
  }
}
await sleep(1000);
({ ls, world } = await openLogin(bot));
await characterList(ls, world.id, 0);
const seen = {};
const handler = new Proxy({}, { get: (_, ev) => (...a) => { seen[ev] = (seen[ev] || 0) + 1; if (ev === 'chat' || ev === 'spawnPlayer' || ev === 'packetError') console.log(ev, JSON.stringify(a).slice(0, 300)); } });
const { ch, entered } = await enterGame(ls, charId, handler);
console.log('in the game: channel', entered.channel, 'map', entered.mapId, 'portal', entered.portal, 'hp', entered.hp);
ch.mapLoaded();
console.log('stats', JSON.stringify(entered.info.stats), 'meso', entered.info.meso, 'worn', JSON.stringify(Object.fromEntries(Object.entries(entered.info.inventory.equipped).map(([k, v]) => [k, v.id]))), 'use', JSON.stringify(Object.values(entered.info.inventory[2]).map((i) => [i.id, i.qty])), 'skills', JSON.stringify(entered.info.skills));
await sleep(Number(secs) * 1000);
console.log('events', JSON.stringify(seen));
ch.close();
await sleep(500);
process.exit(0);
