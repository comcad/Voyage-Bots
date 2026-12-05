/**
 * voyage-bots: the bot service and its page.
 */
import { config } from './config.mjs';
import { BotService } from './service.mjs';
import { startWeb } from './web/server.mjs';
import { warmNav } from './world/nav.mjs';
import { TOWNS } from './world/training.mjs';
import { portalIndex } from './world/route.mjs';

/** The maps within `hops` portals of these. */
function mapsNear(from, hops) {
  const idx = portalIndex(), seen = new Set(from);
  let frontier = [...from];
  for (let d = 0; d < hops && frontier.length; d++) { const next = []; for (const m of frontier) for (const p of idx.get(m) || []) if (!seen.has(p.tm) && idx.has(p.tm)) { seen.add(p.tm); next.push(p.tm); } frontier = next; }
  return [...seen];
}

if (!config.botKey) { console.error("Can't start: no bot key. Set VOYAGE_BOT_API_KEY in .env (the same as Voyage-Server's)."); process.exit(1); }
const service = new BotService();
service.start();
startWeb(service);
service.log(`voyage-bots started with ${service.bots.size} bot${service.bots.size === 1 ? '' : 's'}`);
// (a restart of the service brings back in whoever was in the game when it stopped)
service.comeBack();
// the ways round the towns and the maps near them, found ahead in the background (the first time after a change)
{
  const ahead = warmNav(mapsNear(TOWNS, 5));
  if (ahead) service.log(`finding the ways round ${ahead} maps in the background`);
}
const quit = () => { const ms = service.stop({ comeBack: true }); setTimeout(() => process.exit(0), ms + 1000); };
process.on('SIGTERM', quit);
process.on('SIGINT', quit);
