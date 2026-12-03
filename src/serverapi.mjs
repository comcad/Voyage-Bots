/**
 * The game server's bot routes (/api/bots on its admin port), with the bot key in X-Voyage-Bot-Key. They make bot
 * accounts, list them, give a bot character its level and gear, remove them, and hand out the one-use login tokens.
 */
import { config } from './config.mjs';

async function call(method, route, body) {
  if (!config.botKey) throw new Error('No bot key: set VOYAGE_BOT_API_KEY in voyage-bots/.env');
  const res = await fetch(config.adminUrl + '/api/bots' + route, {
    method,
    headers: { 'X-Voyage-Bot-Key': config.botKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let out = null;
  try { out = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw new Error(out?.error || `the server answered ${res.status}`);
  return out;
}

export const serverApi = {
  list: () => call('GET', ''),
  newAccount: (name, gender) => call('POST', '/accounts', { name, gender }),
  deleteAccount: (account) => call('DELETE', '/accounts', { account }),
  token: (account) => call('POST', '/token', { account }),
  setup: (character, what) => call('POST', '/setup', { character, ...what }),
};
