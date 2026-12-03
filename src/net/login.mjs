/**
 * The login server, as the game walks it: the account and password (for a bot, its one-use token), the world list,
 * the world's state, the character list, a free name and a new character, then the chosen one's channel address.
 */
import { Connection } from './connection.mjs';
import { Writer } from './packet.mjs';
import { C, S } from './opcodes.mjs';
import { readCharEntry } from './decode.mjs';
import { config } from '../config.mjs';

export const LOGIN_ERRORS = {
  2: 'this account is banned', 3: 'this ID is deleted or blocked', 4: 'wrong password (or token)', 5: 'no such account', 6: 'system error',
  7: 'this account is already logged in', 10: 'too many connections', 13: 'unable to log on at this address', 14: 'wrong gateway',
  17: 'wrong gateway', 23: 'the license agreement is not accepted',
};

export class LoginSession {
  /** ids: the machine id this bot's "computer" sends ({ hwid, macs, host }). */
  constructor(ids) {
    this.ids = ids;
    this.conn = new Connection(config.loginPort);
  }
  ready() { return this.conn.ready; }
  close() { this.conn.close(); }

  async login(user, password) {
    const p = this.conn.expect(S.LOGIN_STATUS);
    const hw = this.ids.hwid.match(/../g).map((h) => parseInt(h, 16));
    this.conn.send(new Writer(C.LOGIN_PASSWORD).string(user).string(password).zero(6).bytes(hw).zero(4));
    const r = await p;
    const reason = r.ubyte();
    r.ubyte();
    if (reason !== 0) return { ok: false, reason, message: LOGIN_ERRORS[reason] || `login failed (${reason})` };
    r.skip(4);
    const account = { id: r.int(), gender: r.ubyte(), gm: r.bool() };
    r.ubyte(); r.ubyte(); account.name = r.string(); r.ubyte(); r.ubyte(); r.skip(16); r.int();
    account.pinMode = r.ubyte(); account.picMode = r.ubyte();
    return { ok: true, account };
  }

  /** The world list, as the game asks for it on the world screen. */
  async worlds() {
    const out = [];
    this.conn.send(new Writer(C.SERVERLIST_REQUEST));
    for (;;) {
      const r = await this.conn.expect(S.SERVERLIST);
      const id = r.ubyte();
      if (id === 0xff) break;
      const w = { id, name: r.string(), channels: [] };
      r.ubyte(); r.string(); r.skip(5);
      for (let n = r.ubyte(); n > 0; n--) { const name = r.string(), load = r.int(); r.ubyte(); const ch = r.ubyte(); r.ubyte(); w.channels.push({ name, load, id: ch }); }
      out.push(w);
    }
    return out;
  }

  /** The world's state (0 normal, 1 busy, 2 full), as the game asks when you pick a world. */
  async serverStatus(world) {
    const p = this.conn.expect(S.SERVERSTATUS);
    this.conn.send(new Writer(C.SERVERSTATUS_REQUEST).short(world));
    return (await p).ubyte();
  }

  /** The character list for a world's channel (0-based). */
  async chars(world, channel) {
    const p = this.conn.expect([S.CHARLIST, S.SERVERSTATUS]);
    this.conn.send(new Writer(C.CHARLIST_REQUEST).byte(2).byte(world).byte(channel).int(0));
    const r = await p;
    if (r.op === S.SERVERSTATUS) return { full: true };
    const status = r.ubyte();
    if (status !== 0) return { status };
    const chars = [];
    for (let n = r.ubyte(); n > 0; n--) chars.push(readCharEntry(r));
    this.picFlag = r.ubyte();
    return { chars, picFlag: this.picFlag, slots: r.int() };
  }

  /** 0 free, 1 taken. */
  async checkName(name) {
    const p = this.conn.expect(S.CHAR_NAME_RESPONSE);
    this.conn.send(new Writer(C.CHECK_CHAR_NAME).string(name));
    const r = await p; r.string();
    return r.ubyte();
  }

  /** job: 1 an Explorer. The new character's entry, or null when refused. */
  async createChar({ name, job = 1, face, hair, hairColor = 0, skin = 0, top, bottom, shoes, weapon, gender }) {
    const p = this.conn.expect(S.ADD_NEW_CHAR_ENTRY);
    this.conn.send(new Writer(C.CREATE_CHAR).string(name).int(job).int(face).int(hair).int(hairColor).int(skin)
      .int(top).int(bottom).int(shoes).int(weapon).byte(gender));
    const r = await p;
    if (r.ubyte() !== 0) return null;
    return readCharEntry(r);
  }

  /** Chooses a character: { port } of its channel, or { code } when refused. */
  async selectChar(charId) {
    const { macs, host } = this.ids;
    if (this.picFlag !== 2) return { code: 'pic' };   // a PIC to register or give: bots have none
    const p = this.conn.expect(S.SERVER_IP);
    this.conn.send(new Writer(C.CHAR_SELECT).int(charId).string(macs).string(host));
    const r = await p;
    const result = r.ubyte(); r.ubyte();
    if (result !== 0) return { code: result };
    r.skip(4);
    return { port: r.ushort() };
  }
}
