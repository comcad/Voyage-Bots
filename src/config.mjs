/**
 * The service's settings: the environment first, then the project's .env file (never committed), then the defaults.
 * Secrets (the bot key, the page's password) are read here and never printed or logged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readEnvFile(file) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const file = readEnvFile(path.join(ROOT, '.env'));
const get = (key, fallback = '') => {
  const v = process.env[key] ?? file[key];
  return v === undefined || v === '' ? fallback : v;
};
const abs = (p) => (path.isAbsolute(p) ? p : path.resolve(ROOT, p));

export const config = {
  /** The key the server's /api/bots routes want (Voyage-Server's VOYAGE_BOT_API_KEY). */
  botKey: get('VOYAGE_BOT_API_KEY'),
  /** The game server: its login port, its admin port (where the bot routes are), the address of both. */
  host: get('VOYAGE_SERVER_HOST', '127.0.0.1'),
  loginPort: Number(get('VOYAGE_LOGIN_PORT', '8484')),
  adminUrl: get('VOYAGE_ADMIN_URL', 'http://127.0.0.1:8585'),
  /** The shared assets folder (read only). */
  assets: abs(get('VOYAGE_ASSETS', '../voyage-assets')),
  /** The game server's data folder (read only): which monsters drop what, for quests that ask for items. */
  serverData: abs(get('VOYAGE_SERVER_DATA', '../Voyage-Server/src/main/resources/db/data')),
  /** The game server's scripts folder (read only): the Holy Stone's questions, for the third job. */
  serverScripts: abs(get('VOYAGE_SERVER_SCRIPTS', '../Voyage-Server/scripts')),
  /** The page: its address, port and password (without one it only answers this machine). */
  webHost: get('VOYAGE_BOTS_HOST', '0.0.0.0'),
  webPort: Number(get('VOYAGE_BOTS_PORT', '3012')),
  password: get('VOYAGE_BOTS_PASSWORD'),
  /** Where the bots and settings are kept. */
  data: abs(get('VOYAGE_BOTS_DATA', 'data')),
  /** The world the bots play in (0 is the first). */
  world: Number(get('VOYAGE_BOTS_WORLD', '0')),
};
