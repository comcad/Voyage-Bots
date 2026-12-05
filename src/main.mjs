/**
 * voyage-bots: the bot service and its page.
 */
import { config } from './config.mjs';
import { BotService } from './service.mjs';
import { startWeb } from './web/server.mjs';

if (!config.botKey) { console.error("Can't start: no bot key. Set VOYAGE_BOT_API_KEY in .env (the same as Voyage-Server's)."); process.exit(1); }
const service = new BotService();
service.start();
startWeb(service);
service.log(`voyage-bots started with ${service.bots.size} bot${service.bots.size === 1 ? '' : 's'}`);
// (a restart of the service brings back in whoever was in the game when it stopped)
service.comeBack();
const quit = () => { const ms = service.stop({ comeBack: true }); setTimeout(() => process.exit(0), ms + 1000); };
process.on('SIGTERM', quit);
process.on('SIGINT', quit);
