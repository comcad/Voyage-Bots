/**
 * Getting a bot into the game the way a player's game does it: the login server (the account and a one-use token in
 * the password field), the world and its state, the character list (making the character the first time), choosing
 * it, then the channel server. Changing channel is a new channel connection, as in the game.
 */
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { serverApi } from '../serverapi.mjs';
import { LoginSession } from './login.mjs';
import { ChannelSession } from './channel.mjs';

/** A machine id of the form the game sends, kept per bot so each always logs in from "its own" computer. */
export function machineIds(seed) {
  const id = crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 20).toUpperCase();
  const mac = id.slice(0, 12), hwid = id.slice(12, 20);
  return { mac, hwid, macs: mac.match(/../g).join('-'), host: `${mac}_${hwid}` };
}

export class LoginError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/** Logs a bot account in and walks the login screens to the world. `pause(ms)`: a person's time between screens. */
export async function openLogin(bot, pause = async () => {}) {
  const { token } = await serverApi.token(bot.accountId);
  const ls = new LoginSession(machineIds(bot.accountName));
  try {
    await ls.ready();
    const res = await ls.login(bot.accountName, token);
    if (!res.ok) throw new LoginError(res.message, res.reason);
    if (res.account.pinMode === 0) throw new LoginError('the server asks for a PIN, which bots do not have', 'pin');
    await pause(400);
    const worlds = await ls.worlds();
    const world = worlds.find((w) => w.id === config.world) || worlds[0];
    if (!world) throw new LoginError('the server lists no world', 'world');
    await pause(600);
    await ls.serverStatus(world.id);
    return { ls, world };
  } catch (e) {
    ls.close();
    throw e;
  }
}

/** The character list of a world's channel (0-based). */
export async function characterList(ls, worldId, channelIndex) {
  const list = await ls.chars(worldId, channelIndex);
  if (list.full) throw new LoginError('that channel is full', 'full');
  if (!list.chars) throw new LoginError(`the character list was refused (${list.status})`, 'chars');
  return list;
}

/** Makes a new Explorer the way character creation does: a free name, then the look picked. */
export async function createCharacter(ls, look) {
  const free = await ls.checkName(look.name);
  if (free !== 0) throw new LoginError(`the name ${look.name} is taken or not allowed`, 'name');
  const made = await ls.createChar({ job: 1, ...look });
  if (!made) throw new LoginError('the server refused the new character', 'create');
  return made;
}

/** Chooses a character and enters its channel: the channel session and what the first SET_FIELD said. */
export async function enterGame(ls, charId, handler) {
  const sel = await ls.selectChar(charId);
  ls.close();
  if (!sel.port) throw new LoginError(sel.code === 'pic' ? 'the server asks for a PIC, which bots do not have' : `the server would not let the character in (${sel.code})`, 'select');
  return enterChannel(sel.port, charId, handler);
}

/** A channel server connection for a character: PLAYER_LOGGEDIN, the first SET_FIELD, then the events flow. */
export async function enterChannel(port, charId, handler) {
  const ch = new ChannelSession(port, handler);
  await ch.ready();
  const entered = await ch.enter(charId);
  return { ch, entered };
}
