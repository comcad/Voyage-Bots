/**
 * A channel server session for one bot: entering with the character, the server's packets the bots care about turned
 * into calls on a handler (handler[name](...args), all optional), and what a player's game sends, packet by packet.
 */
import { Connection } from './connection.mjs';
import { Writer } from './packet.mjs';
import { C, S } from './opcodes.mjs';
import { readCharacterInfo, readSpawnPlayer, readMovement, writeMovement, readMob, readItem, readPartyStatus, hasSpTable, readCharLook, readGameBox, isRechargeable, fileTimeMs } from './decode.mjs';

/** STAT_CHANGED's bits, smallest first, as the server writes them. */
const STAT_KEYS = { 0x1: 'skin', 0x2: 'face', 0x4: 'hair', 0x10: 'level', 0x20: 'job', 0x40: 'str', 0x80: 'dex', 0x100: 'int', 0x200: 'luk',
  0x400: 'hp', 0x800: 'maxHp', 0x1000: 'mp', 0x2000: 'maxMp', 0x4000: 'ap', 0x8000: 'sp', 0x10000: 'exp', 0x20000: 'fame', 0x40000: 'meso', 0x200000: 'gachaExp' };

export class ChannelSession {
  constructor(port, handler = {}) {
    this.conn = new Connection(port);
    this.h = handler;
    this.mobMoveIds = new Map();
    this.conn.onClose = () => this.h.disconnected?.();
    this.conn.onError = (op, e) => this.h.packetError?.(op, e);
    this.register();
  }
  ready() { return this.conn.ready; }
  close() { this.conn.close(); }
  send(w) { this.conn.send(w); }
  emit(name, ...a) { if (this.buffering) this.buffer.push([name, a]); else this.h[name]?.(...a); }
  /** What arrived between entering and the bot setting its map up, handed on now. */
  flush() { this.buffering = false; const b = this.buffer || []; this.buffer = []; for (const [name, a] of b) this.h[name]?.(...a); }

  /** PLAYER_LOGGEDIN, and the first SET_FIELD with the whole character. */
  async enter(charId) {
    this.charId = charId;
    this.buffering = true; this.buffer = [];
    const p = this.conn.expect(S.SET_FIELD, 20000);
    this.send(new Writer(C.PLAYER_LOGGEDIN).int(charId).zero(2));
    return this.setField(await p, true);
  }

  setField(r, first = false) {
    const channel = r.int();
    r.ubyte();
    const charData = r.ubyte();
    if (charData) {
      r.short(); r.skip(12);
      const info = readCharacterInfo(r);
      this.job = info.stats.job;
      const out = { channel, charData: true, info, mapId: info.stats.mapId, portal: info.stats.spawnPoint, hp: info.stats.hp };
      if (!first) this.emit('setField', out);
      return out;
    }
    r.skip(3);
    const out = { channel, charData: false, mapId: r.int(), portal: r.ubyte(), hp: r.short() };
    if (r.bool()) out.pos = { x: r.int(), y: r.int() };
    this.emit('setField', out);
    return out;
  }

  register() {
    const on = (op, fn) => this.conn.on(op, fn);
    on(S.SET_FIELD, (r) => this.setField(r));
    on(S.CHANGE_CHANNEL, (r) => { r.ubyte(); r.skip(4); this.emit('changeChannel', { port: r.ushort() }); });
    // players
    on(S.SPAWN_PLAYER, (r) => this.emit('spawnPlayer', readSpawnPlayer(r)));
    on(S.REMOVE_PLAYER_FROM_MAP, (r) => this.emit('removePlayer', r.int()));
    on(S.MOVE_PLAYER, (r) => { const id = r.int(); const start = r.pos2(); this.emit('movePlayer', id, readMovement(r), start); });
    on(S.CHATTEXT, (r) => this.emit('chat', { id: r.int(), gm: r.bool(), text: r.string() }));
    on(S.CANCEL_CHAIR, (r) => this.emit('cancelChair', r.ubyte() ? r.short() : -1));
    on(S.SHOW_FOREIGN_EFFECT, (r) => { const id = r.int(); this.emit('foreignEffect', id, r.ubyte()); });
    on(S.FACIAL_EXPRESSION, (r) => { const id = r.int(); this.emit('expression', id, r.int()); });
    // ourselves
    on(S.STAT_CHANGED, (r) => {
      const enable = r.bool(), mask = r.uint(), stats = {};
      for (let bit = 1; bit <= 0x200000; bit *= 2) {
        if (!(mask & bit)) continue;
        if (bit === 0x8 || bit === 0x80000 || bit === 0x100000) continue;   // pets (bots have none)
        if (bit === 0x1) stats.skin = r.ubyte();
        else if (bit <= 0x4) stats[STAT_KEYS[bit]] = r.int();
        else if (bit < 0x20) stats[STAT_KEYS[bit]] = r.ubyte();
        else if (bit === 0x8000) { if (hasSpTable(this.job || 0)) { for (let n = r.ubyte(); n > 0; n--) r.skip(2); stats.sp = 0; } else stats.sp = r.short(); }
        else if (bit < 0xffff) { stats[STAT_KEYS[bit]] = r.short(); if (bit === 0x20) this.job = stats.job; }
        else if (bit === 0x20000) stats.fame = r.short();
        else stats[STAT_KEYS[bit]] = r.int();
      }
      this.emit('stats', stats, enable);
    });
    // a skill's new level (a point put in, a job's skills given): [{ id, level, master }]
    on(S.UPDATE_SKILLS, (r) => {
      r.ubyte();
      const list = [];
      for (let n = r.short(); n > 0; n--) { const id = r.int(), level = r.int(), master = r.int(); r.skip(8); list.push({ id, level, master }); }
      this.emit('skills', list);
    });
    on(S.INVENTORY_OPERATION, (r) => {
      r.bool();
      const ops = [];
      for (let n = r.ubyte(); n > 0; n--) {
        const mode = r.ubyte(), tab = r.ubyte(), pos = r.short();
        if (mode === 0) ops.push({ mode, tab, pos, item: readItem(r, false) });
        else if (mode === 1) ops.push({ mode, tab, pos, qty: r.short() });
        else if (mode === 2) ops.push({ mode, tab, pos, to: r.short() });
        else ops.push({ mode, tab, pos });
      }
      this.emit('inventory', ops);
    });
    // a quest's record (SHOW_STATUS_INFO 1): 1 started (with its progress, three digits a monster), 2 done, 0 dropped
    on(S.SHOW_STATUS_INFO, (r) => {
      if (r.ubyte() !== 1) return;
      const id = r.ushort(), status = r.ubyte();
      const rec = { id, status };
      if (status === 1) rec.progress = r.available >= 2 ? r.string() : '';
      else if (status === 2 && r.available >= 8) rec.at = fileTimeMs(r.long());
      this.emit('questRecord', rec);
    });
    // a quest action's answer: 8 done (then the NPC and the next quest), the rest refusals
    on(S.UPDATE_QUEST_INFO, (r) => {
      const mode = r.ubyte();
      if (mode === 8) { const id = r.ushort(), npc = r.int(); this.emit('questResult', { ok: true, id, npc, next: r.available >= 2 ? r.ushort() : 0 }); }
      else if (mode !== 6 && mode !== 7) this.emit('questResult', { ok: false, mode, id: r.available >= 2 ? r.ushort() : 0 });
    });
    on(S.INVENTORY_GROW, (r) => { const tab = r.ubyte(); this.emit('inventoryGrow', tab, r.ubyte()); });
    // an NPC's shop: its rows in order (a buy names its row): the price, then a star's or bullet's unit price, or the
    // bundle size, and the most at once
    on(S.OPEN_NPC_SHOP, (r) => {
      const npc = r.int(), rows = [];
      for (let n = r.short(), row = 0; row < n; row++) {
        const it = { row, id: r.int(), price: r.int(), pitch: r.int() };
        r.skip(8);   // (its period and level limit)
        if (isRechargeable(it.id)) { it.unitPrice = r.v.getFloat64(r.pos, true); r.skip(8); } else r.short();
        it.max = r.short();
        rows.push(it);
      }
      this.emit('npcShop', { npc, rows });
    });
    // 0 bought, 8 sold or recharged, 2 not enough mesos, 3 bag full, 5 sell failed, 6 refused
    on(S.CONFIRM_SHOP_TRANSACTION, (r) => this.emit('shopResult', r.ubyte()));
    // the trade window and personal shops (by the room's type: 3 a trade, 4 a shop): invited, the room, someone joining,
    // each side's items and mesos (a shop's rows), a confirm or a sale, chat, someone leaving, the end
    const shopRows = (r) => { const rows = []; for (let n = r.ubyte(), i = 0; i < n; i++) rows.push({ row: i, bundles: r.short(), per: r.short(), price: r.int(), item: readItem(r, false) }); return rows; };
    // (a game record: an unused int, then wins, ties, losses and points)
    const gameRecord = (r) => { r.int(); return { wins: r.int(), ties: r.int(), losses: r.int(), points: r.int() }; };
    on(S.PLAYER_INTERACTION, (r) => {
      const op = r.ubyte();
      if (op === 5) {
        const type = r.ubyte();
        if (type === 0) {
          // (the answer to a game room asked for a moment ago, or else to a shop)
          const code = r.ubyte();
          if (Date.now() - (this.gameAsked || 0) < 5000) { this.gameAsked = 0; this.emit('game', { op: 'error', code }); } else this.emit('pshop', { kind: 'error', code });
          return;
        }
        this.roomType = type;
        if (type === 1 || type === 2) {
          // an Omok (1) or Match Cards (2) room: its size byte, this player's seat, who sits where (look, name; to the
          // end mark), their records, the title, the piece set (or the cards' size) and a tournament byte
          this.gameAsked = 0;
          const room = { op: 'room', type, me: (r.ubyte(), r.ubyte()), users: [null, null], records: [null, null] };
          for (let seat = r.byte(); seat >= 0 && r.available > 0; seat = r.byte()) { readCharLook(r); room.users[seat] = r.string(); }
          for (let seat = r.byte(); seat >= 0 && r.available > 0; seat = r.byte()) room.records[seat] = gameRecord(r);
          room.title = r.string(); room.piece = r.ubyte();
          this.emit('game', room);
          return;
        }
        if (type === 5) {
          // a hired merchant: who is in (to the end mark), notes, its owner, the owner's sales so far, then its rows
          r.ubyte(); const slot = r.short(); r.int(); r.string();
          const visitors = [];
          for (let seat = r.ubyte(); seat !== 0xff && r.available > 0; seat = r.ubyte()) { readCharLook(r); visitors.push({ seat, name: r.string() }); }
          for (let n = r.ushort(); n > 0; n--) { r.string(); r.ubyte(); }
          const owner = r.string();
          if (slot === 0) { r.short(); r.short(); r.ubyte(); for (let n = r.ubyte(); n > 0; n--) { r.int(); r.short(); r.int(); r.string(); } r.int(); }
          const title = r.string(); r.ubyte(); const mesos = r.int();
          this.emit('pshop', { kind: 'room', merchant: true, owner, visitor: slot !== 0, visitors, title, mesos, rows: r.available ? shopRows(r) : [] });
          return;
        }
        if (type === 4) {
          r.ubyte(); const me = r.ubyte(); r.ubyte();
          readCharLook(r); const owner = r.string(), visitors = [];
          for (let seat = r.ubyte(); seat !== 0xff && r.available > 0; seat = r.ubyte()) { readCharLook(r); visitors.push({ seat, name: r.string() }); }
          const title = r.string(); r.ubyte();
          this.emit('pshop', { kind: 'room', owner, visitor: me !== 0, visitors, title, rows: shopRows(r) });
          return;
        }
        if (type !== 3) return;
        r.ubyte();
        const me = r.ubyte();
        let partner = null;
        if (me === 1) { r.ubyte(); readCharLook(r); partner = r.string(); }
        this.emit('trade', { kind: 'room', me, partner });
        return;
      }
      if (op === 2) { if (r.ubyte() === 3) { const name = r.string(); this.emit('trade', { kind: 'invite', name, serial: r.available >= 4 ? r.int() : 0 }); } return; }
      if (this.roomType === 1 || this.roomType === 2) {
        // in a game room: someone sitting down, chat (8: a seat and its line; 7: a notice), someone leaving (with a
        // reason: the room is gone for this player), a tie or a take-back asked for and its answer, ready, the start
        // (who goes second; the cards, for Match Cards), the result, a turn passed, a stone, a stone refused, a card
        const e = { op };
        if (op === 4) { e.seat = r.ubyte(); readCharLook(r); e.name = r.string(); e.record = r.available >= 20 ? gameRecord(r) : null; }
        else if (op === 6) { const kind = r.ubyte(); if (kind === 7) { e.notice = r.ubyte(); e.name = r.string(); } else { e.seat = r.ubyte(); e.text = r.string(); } }
        else if (op === 0x0A) { e.seat = r.ubyte(); if (r.available) e.reason = r.ubyte(); }
        else if (op === 0x37) { e.accepted = r.ubyte() !== 0; if (e.accepted) { e.count = r.ubyte(); e.seat = r.ubyte(); } }
        else if (op === 0x3D) { e.seat = r.ubyte(); if (this.roomType === 2) { e.cards = []; for (let n = r.ubyte(); n > 0; n--) e.cards.push(r.int()); } }
        else if (op === 0x3E) { e.type = r.ubyte(); e.winner = r.ubyte(); }   // (0 won, 1 a tie, 2 a forfeit; the winner's seat)
        else if (op === 0x3F) e.seat = r.available ? r.ubyte() : 0;
        else if (op === 0x40) { e.x = r.int(); e.y = r.int(); e.color = r.ubyte(); }
        else if (op === 0x41) e.code = r.ubyte();
        else if (op === 0x44) { e.turn = r.ubyte(); e.index = r.ubyte(); if (e.turn === 0) { e.first = r.ubyte(); e.result = r.ubyte(); } }
        if (op === 0x0A && e.reason !== undefined) this.roomType = 0;
        this.emit('game', e);
        return;
      }
      if (this.roomType === 5) {
        if (op === 0x19) { const mesos = r.int(); this.emit('pshop', { kind: 'rows', mesos, rows: shopRows(r) }); }
        else if (op === 0x0a) { const seat = r.ubyte(), code = r.available ? r.ubyte() : 0; this.emit('pshop', { kind: 'left', seat, code }); if (code === 3 || code === 5 || code === 0x11) this.roomType = 0; }
        return;
      }
      if (this.roomType === 4) {
        if (op === 4) { const seat = r.ubyte(); readCharLook(r); this.emit('pshop', { kind: 'visitor', seat, name: r.string() }); }
        else if (op === 0x19) this.emit('pshop', { kind: 'rows', rows: shopRows(r) });
        else if (op === 0x1a) { const row = r.ubyte(), bundles = r.short(); this.emit('pshop', { kind: 'sold', row, bundles, buyer: r.available >= 2 ? r.string() : '' }); }
        else if (op === 0x0a) { const seat = r.ubyte(), code = r.available ? r.ubyte() : 0; this.emit('pshop', { kind: 'left', seat, code }); if (code === 3 || code === 5) this.roomType = 0; }
        else if (op === 6 && r.ubyte() === 8) { r.ubyte(); this.emit('pshop', { kind: 'chat', text: r.string() }); }
        return;
      }
      if (op === 4) { r.ubyte(); readCharLook(r); this.emit('trade', { kind: 'partner', name: r.string() }); }
      else if (op === 3) { const code = r.ubyte(); this.emit('trade', { kind: 'refused', code, name: r.available >= 2 ? r.string() : '' }); }
      else if (op === 0x0F) { const side = r.ubyte(), slot = r.ubyte(); this.emit('trade', { kind: 'item', side, slot, item: readItem(r, false) }); }
      else if (op === 0x10) { const side = r.ubyte(); this.emit('trade', { kind: 'meso', side, total: r.int() }); }
      else if (op === 0x11) this.emit('trade', { kind: 'confirm' });
      else if (op === 0x0A) { r.ubyte(); this.roomType = 0; this.emit('trade', { kind: 'end', result: r.available ? r.ubyte() : 2 }); }
      else if (op === 6 && r.ubyte() === 8) { r.ubyte(); this.emit('trade', { kind: 'chat', text: r.string() }); }
    });
    // NX: the three wallets
    on(S.QUERY_CASH_RESULT, (r) => this.emit('cash', { credit: r.int(), points: r.int(), prepaid: r.int() }));
    // the Cash Shop: in, its locker, a buy put in the locker, an item taken out of it into the bag
    on(S.SET_CASH_SHOP, () => this.emit('cashShop', { kind: 'entered' }));
    on(S.CASHSHOP_OPERATION, (r) => {
      const op = r.ubyte();
      const cashItem = () => { const it = { cashId: r.long(), account: r.int() }; r.int(); it.id = r.int(); it.sn = r.int(); it.qty = r.short(); r.skip(13 + 8 + 8); return it; };
      if (op === 0x4b) { const items = []; for (let n = r.ushort(); n > 0; n--) items.push(cashItem()); this.emit('cashShop', { kind: 'locker', items }); }
      else if (op === 0x57) this.emit('cashShop', { kind: 'bought', item: cashItem() });
      else if (op === 0x68) { const pos = r.short(); this.emit('cashShop', { kind: 'taken', pos, item: readItem(r, false) }); }
      else this.emit('cashShop', { kind: 'other', op });
    });
    // a hired merchant: may one be opened (7 yes, 9 Fredrick still holds goods), and the merchants on the map
    on(S.ENTRUSTED_SHOP_CHECK_RESULT, (r) => this.emit('hiredCheck', r.ubyte()));
    on(S.SPAWN_HIRED_MERCHANT, (r) => {
      const owner = r.int(), item = r.int(), x = r.short(), y = r.short(); r.short();
      const name = r.string(); r.ubyte(); const oid = r.int();
      this.emit('hiredMerchant', { owner, item, x, y, name, oid, title: r.available >= 2 ? r.string() : '' });
    });
    on(S.DESTROY_HIRED_MERCHANT, (r) => this.emit('hiredMerchantGone', r.int()));
    // Fredrick: what he holds (a store window) and his answer to taking it (0x1e done, 0x22 bag full...)
    on(S.FREDRICK, (r) => this.emit('fredrick', { kind: 'store', mode: r.ubyte() }));
    on(S.FREDRICK_MESSAGE, (r) => this.emit('fredrick', { kind: 'message', code: r.ubyte() }));
    // the box over someone: a personal shop's (4, with its object id and title), a game room's (1 Omok, 2 Match Cards:
    // see gameBox) or none (0)
    on(S.UPDATE_CHAR_BOX, (r) => {
      const owner = r.int(), type = r.ubyte();
      if (type === 4) { const oid = r.int(), title = r.string(); this.emit('shopBox', { owner, oid, title }); }
      else if (type === 1 || type === 2) this.emit('gameBox', { owner, ...readGameBox(r, type) });
      else { this.emit('shopBox', { owner, oid: 0 }); this.emit('gameBox', { owner, oid: 0 }); }
    });
    // fame: its own given (0: whose, up or down, their fame now), a refusal (1 to 4), or fame it was given (5: by whom)
    on(S.FAME_RESPONSE, (r) => {
      const status = r.ubyte();
      if (status === 0) { const name = r.string(), up = r.ubyte() === 1; this.emit('fame', { kind: 'gave', name, up, fame: r.short() }); }
      else if (status === 5) { const from = r.string(); this.emit('fame', { kind: 'got', from, up: r.ubyte() === 1 }); }
      else this.emit('fame', { kind: 'refused', code: status });
    });
    on(S.GIVE_BUFF, () => this.emit('buffGiven'));
    on(S.CANCEL_BUFF, () => this.emit('buffGone'));
    on(S.DAMAGE_PLAYER, (r) => { const id = r.int(), from = r.byte(), damage = r.int(); this.emit('playerDamaged', { id, from, damage }); });
    // social
    on(S.WHISPER, (r) => { const flag = r.ubyte(); if (flag === 0x12) this.emit('whisper', { from: r.string(), channel: r.ubyte(), gm: r.bool(), text: r.string() }); });
    // the buddy list: the whole list (each a 39-byte record: id, name, whether its request still waits, channel,
    // group), or a request from someone (who, then their record)
    const fixed = (r, n) => { const b = r.bytes(n); let s = ''; for (const c of b) { if (!c) break; s += String.fromCharCode(c); } return s; };
    const buddy = (r) => ({ id: r.int(), name: fixed(r, 13), pending: r.ubyte() === 1, channel: r.int(), group: fixed(r, 17) });
    on(S.BUDDYLIST, (r) => {
      const op = r.ubyte();
      if (op === 7 || op === 10 || op === 0x12) { const list = []; for (let n = r.ubyte(); n > 0 && r.available >= 39; n--) list.push(buddy(r)); this.emit('buddies', list); }
      else if (op === 9) { const id = r.int(), name = r.string(); this.emit('buddyRequest', { id, name }); }
    });
    on(S.MULTICHAT, (r) => this.emit('groupChat', { mode: r.ubyte(), name: r.string(), text: r.string() }));
    // guilds (GUILD_OPERATION's sub-ops): Heracle asking the name, a founding's agreement, an invitation, the guild
    // itself, someone joining, leaving or expelled, the guild disbanded, a member's level or job, a member on or off;
    // any other is a bare result code (0x1C the name is taken, 0x24 someone disagreed...)
    const guildMember = (r) => ({ name: r.padded(13), job: r.int(), level: r.int(), rank: r.int(), online: r.int() === 1 });
    on(S.GUILD_OPERATION, (r) => {
      const op = r.ubyte(), e = (kind, d = {}) => this.emit('guild', { kind, ...d });
      if (op === 0x01) e('askName');
      else if (op === 0x03) { r.int(); e('agreement', { master: r.string(), name: r.string() }); }
      else if (op === 0x05) e('invite', { id: r.int(), from: r.string() });
      else if (op === 0x1A) {
        if (!r.ubyte()) { e('info', { guild: null }); return; }
        const g = { id: r.int(), name: r.string(), ranks: [r.string(), r.string(), r.string(), r.string(), r.string()] };
        const ids = Array.from({ length: r.ubyte() }, () => r.int());
        g.members = ids.map((id) => { const m = { id, ...guildMember(r) }; r.int(); r.int(); return m; });
        g.capacity = r.int();
        e('info', { guild: g });
      } else if (op === 0x27) { const gid = r.int(), id = r.int(); e('join', { gid, member: { id, ...guildMember(r) } }); }
      else if (op === 0x2C || op === 0x2F) e(op === 0x2F ? 'expel' : 'leave', { gid: r.int(), id: r.int(), name: r.string() });
      else if (op === 0x32) e('disband', { gid: r.int() });
      else if (op === 0x3C) e('levelJob', { gid: r.int(), id: r.int(), level: r.int(), job: r.int() });
      else if (op === 0x3D) e('online', { gid: r.int(), id: r.int(), online: r.bool() });
      else e('message', { code: op });
    });
    on(S.GUILD_NAME_CHANGED, (r) => this.emit('guildName', { id: r.int(), name: r.string() }));
    on(S.PARTY_OPERATION, (r) => {
      const op = r.ubyte();
      if (op === 8) this.emit('party', { kind: 'created', id: r.int() });
      else if (op === 4) { const id = r.int(); this.emit('partyInvite', { id, name: r.string() }); }
      else if (op === 7) { const id = r.int(); this.emit('party', { kind: 'update', id, ...readPartyStatus(r) }); }
      else if (op === 0x0f) { const id = r.int(), name = r.string(); this.emit('party', { kind: 'join', id, name, ...readPartyStatus(r) }); }
      else if (op === 0x0c) {
        const id = r.int(), target = r.int();
        if (r.ubyte() === 0) this.emit('party', { kind: 'disband', id, target });
        else { const expel = r.ubyte() === 1, name = r.string(); this.emit('party', { kind: expel ? 'expel' : 'leave', id, target, name, ...readPartyStatus(r) }); }
      } else if (op === 0x1b) this.emit('party', { kind: 'leader', leader: r.int() });
      else this.emit('partyMessage', op);
    });
    // monsters
    on(S.SPAWN_MONSTER, (r) => this.emit('spawnMob', readMob(r)));
    on(S.SPAWN_MONSTER_CONTROL, (r) => {
      const mode = r.ubyte();
      if (mode === 0) { this.emit('stopControl', r.int()); return; }
      this.emit('controlMob', readMob(r), mode === 2);
    });
    on(S.MOVE_MONSTER, (r) => { const oid = r.int(); r.skip(1 + 1 + 1 + 1 + 1 + 2); const start = r.pos2(); this.emit('moveMob', oid, start, readMovement(r)); });
    on(S.MOVE_MONSTER_RESPONSE, (r) => { const oid = r.int(); r.short(); const aggro = r.bool(), mp = r.short(); this.emit('mobMoveResponse', oid, { aggro, mp }); });
    on(S.KILL_MONSTER, (r) => this.emit('killMob', r.int(), r.ubyte()));
    on(S.SHOW_MONSTER_HP, (r) => this.emit('mobHp', r.int(), r.ubyte()));
    // another player's attack (a swing, a shot or a spell: the same up to the monsters hit): who, and which monsters.
    // (how many monsters and lines each in one byte; the skill's id only with a skill level; five bytes of how it looks
    // and the projectile; then each monster with its damage lines, Meso Explosion's with their own count)
    const attack = (r) => {
      const id = r.int(), n = r.ubyte();
      r.ubyte();
      const skill = r.ubyte() > 0 ? r.int() : 0;
      r.skip(5 + 4);
      const mobs = [];
      for (let i = n >> 4; i > 0 && r.available >= 5; i--) { mobs.push(r.int()); r.ubyte(); r.skip(4 * (skill === 4211006 ? r.ubyte() : n & 15)); }
      this.emit('playerAttack', id, mobs);
    };
    on(S.CLOSE_RANGE_ATTACK, attack); on(S.RANGED_ATTACK, attack); on(S.MAGIC_ATTACK, attack);
    // drops
    on(S.DROP_ITEM_FROM_MAPOBJECT, (r) => {
      const mod = r.ubyte(), oid = r.int(), meso = r.bool(), id = r.int(), owner = r.int(), type = r.ubyte(), to = r.pos2();
      // who dropped it, and whether a player did (the last byte: 0 for a player's drop)
      const dropper = r.available >= 4 ? r.int() : 0;
      if (mod !== 2 && r.available >= 6) r.skip(6);
      if (!meso && r.available >= 8) r.skip(8);
      const playerDrop = r.available >= 1 ? r.ubyte() === 0 : false;
      this.emit('drop', { oid, meso, id, owner, type, x: to.x, y: to.y, mod, dropper, playerDrop });
    });
    on(S.REMOVE_ITEM_FROM_MAP, (r) => { const anim = r.ubyte(), oid = r.int(); this.emit('removeDrop', oid, anim, anim >= 2 && r.available >= 4 ? r.int() : 0); });
    // reactors (boxes and the like): there, hit into their next state, gone
    on(S.REACTOR_SPAWN, (r) => { const oid = r.int(), id = r.int(), state = r.ubyte(), p = r.pos2(), f = r.ubyte(); this.emit('reactorSpawn', { oid, id, state, x: p.x, y: p.y, f }); });
    on(S.REACTOR_HIT, (r) => { const oid = r.int(), state = r.ubyte(); this.emit('reactorHit', oid, state); });
    on(S.REACTOR_DESTROY, (r) => this.emit('reactorDestroy', r.int()));
    // NPCs
    const npc = (r) => ({ oid: r.int(), id: r.int(), x: r.short(), y: r.short(), facingRight: r.bool(), fh: r.short(), rx0: r.short(), rx1: r.short() });
    on(S.SPAWN_NPC, (r) => this.emit('spawnNpc', npc(r)));
    on(S.REMOVE_NPC, (r) => this.emit('removeNpc', r.int()));
    on(S.SPAWN_NPC_REQUEST_CONTROLLER, (r) => { if (r.ubyte() === 0) { this.emit('controlNpc', false, { oid: r.int() }); return; } this.emit('controlNpc', true, npc(r)); });
    on(S.NPC_TALK, (r) => {
      r.ubyte();
      let id = r.int();
      const type = r.ubyte(), speaker = r.ubyte();
      if (type === 0 && speaker & 4) id = r.int();
      const d = { npc: id, type, speaker, text: r.string() };
      if (type === 0 && r.available >= 2) { d.prev = r.ubyte() === 1; d.next = r.ubyte() === 1; }
      this.emit('npcTalk', d);
    });
    // the field
    on(S.FIELD_EFFECT, (r) => {
      const mode = r.ubyte();
      // (5: a boss's health bar - its object id, health now and at most - not an effect with a name)
      if (mode === 5) { if (r.available >= 12) this.emit('bossHp', r.int(), r.int(), r.int()); return; }
      this.emit('fieldEffect', mode, mode >= 2 && mode <= 6 && r.available >= 2 ? r.string() : '');
    });
    on(S.SERVERMESSAGE, (r) => { const type = r.ubyte(); if (type === 4) r.ubyte(); this.emit('notice', type, r.available >= 2 ? r.string() : ''); });
  }

  // ------------------------------------------------------------------ what a player's game sends
  /** The server ignores portals until the field has finished loading. */
  mapLoaded() { this.send(new Writer(C.PLAYER_MAP_TRANSFER)); }
  move(start, moves) { const w = new Writer(C.MOVE_PLAYER).byte(0).int(0).pos(start); writeMovement(w, moves); this.send(w.byte(0)); }
  enterPortal(name) { this.send(new Writer(C.CHANGE_MAP).byte(0).int(-1).string(name).byte(0).byte(0).byte(0)); }
  scriptPortal(name, pos) { this.send(new Writer(C.CHANGE_MAP_SPECIAL).byte(0).string(name).pos(pos)); }
  innerPortal(name, from, to) { this.send(new Writer(C.USE_INNER_PORTAL).byte(0).string(name).pos(from).pos(to)); }
  /** Back to town after dying (the death notice's OK). */
  respawn() { this.send(new Writer(C.CHANGE_MAP).byte(1).int(0).string('').byte(0).byte(0).byte(0)); }
  changeChannel(ch) { this.send(new Writer(C.CHANGE_CHANNEL).byte(ch).int(Date.now() | 0)); }
  chat(text) { this.send(new Writer(C.GENERAL_CHAT).string(text).byte(0)); }
  whisper(name, text) { this.send(new Writer(C.WHISPER).byte(0x06).string(name).string(text)); }
  /** Party chat (type 1) to the other members. */
  // guilds: an operation (2 create with the name, 5 invite a name, 6 join (guild id, own id), 7 leave (own id, name)),
  // a founding's agreement (yes or no, own id), an invitation turned down (0x37 no, 0x36 busy with another)
  guildOp(op, ...args) { const w = new Writer(C.GUILD_OPERATION).byte(op); for (const a of args) if (typeof a === 'string') w.string(a); else w.int(a); this.send(w); }
  guildAgree(ok, charId) { this.send(new Writer(C.GUILD_OPERATION).byte(0x1E).int(charId).byte(ok ? 1 : 0)); }
  guildDeny(from, me, code = 0x37) { this.send(new Writer(C.DENY_GUILD_REQUEST).byte(code).string(from).string(me)); }
  groupChat(type, text, recipients = []) { const w = new Writer(C.MULTI_CHAT).byte(type).byte(recipients.length); for (const id of recipients) w.int(id); this.send(w.string(text)); }
  partyCreate() { this.send(new Writer(C.PARTY_OPERATION).byte(1)); }
  partyLeave() { this.send(new Writer(C.PARTY_OPERATION).byte(2).byte(0)); }
  partyJoin(partyId) { this.send(new Writer(C.PARTY_OPERATION).byte(3).int(partyId).byte(0)); }
  partyInvite(name) { this.send(new Writer(C.PARTY_OPERATION).byte(4).string(name)); }
  /** A member of the party it leads asked to leave (expelled), by character id. */
  partyExpel(charId) { this.send(new Writer(C.PARTY_OPERATION).byte(5).int(charId)); }
  partyDeny(inviter, me, why) { this.send(new Writer(C.DENY_PARTY_REQUEST).byte(why).string(inviter).string(me)); }
  faceExpression(n) { this.send(new Writer(C.FACE_EXPRESSION).int(n)); }
  /** Someone's fame raised (or lowered), by their character id: they have to be on the map. */
  giveFame(cid, up = true) { this.send(new Writer(C.GIVE_FAME).int(cid).byte(up ? 1 : 0)); }
  /** A scroll from the Use tab (its slot) on an equip (its slot; negative: worn): 1 for no White Scroll, 0 for not through a skill. */
  useScroll(scrollSlot, equipSlot) { this.send(new Writer(C.USE_UPGRADE_SCROLL).int(Date.now() | 0).short(scrollSlot).short(equipSlot).short(1).byte(0)); }
  /** The buddy list: ask someone (by name, into the default group), take a request (by character id), or turn one down / drop a buddy. */
  buddyAdd(name, group = 'Default Group') { this.send(new Writer(C.BUDDYLIST_MODIFY).byte(1).string(name).string(group)); }
  buddyAccept(cid) { this.send(new Writer(C.BUDDYLIST_MODIFY).byte(2).int(cid)); }
  buddyDelete(cid) { this.send(new Writer(C.BUDDYLIST_MODIFY).byte(3).int(cid)); }
  /** A buff or other skill that is no attack, cast: the skill and the level it is at. */
  specialMove(skill, level) { this.send(new Writer(C.SPECIAL_MOVE).int(Date.now() | 0).int(skill).byte(level)); }
  /** A skill for its party (Heal): which members it reaches, a bit each in the party's order, then a short. */
  partyMove(skill, level, mask) { this.send(new Writer(C.SPECIAL_MOVE).int(Date.now() | 0).int(skill).byte(level).byte(mask).short(0)); }
  /** Sit on the map's seat `id`, or -1 to stand up. */
  cancelChair(id) { this.send(new Writer(C.CANCEL_CHAIR).short(id)); }
  useChair(itemId) { this.send(new Writer(C.USE_CHAIR).int(itemId)); }
  /** DISTRIBUTE_AP: one point into a stat (its flag: 0x40 STR, 0x80 DEX, 0x100 INT, 0x200 LUK). */
  distributeAp(flag) { this.send(new Writer(C.DISTRIBUTE_AP).int(Date.now() | 0).int(flag)); }
  /** DISTRIBUTE_SP: one point into a skill. */
  distributeSp(skillId) { this.send(new Writer(C.DISTRIBUTE_SP).int(Date.now() | 0).int(skillId)); }
  useItem(slot, itemId) { this.send(new Writer(C.USE_ITEM).int(Date.now() | 0).short(slot).int(itemId)); }
  /** A return scroll (203xxxx) read: the same body as USE_ITEM, its own request. */
  useReturnScroll(slot, itemId) { this.send(new Writer(C.USE_RETURN_SCROLL).int(Date.now() | 0).short(slot).int(itemId)); }
  /** Moves an item within its tab; to 0 drops it (qty of it). */
  /** Mesos dropped where it stands (10 to 50,000 at a time, as the server takes them). */
  dropMeso(amount) { this.send(new Writer(C.MESO_DROP).int(Date.now() | 0).int(amount)); }
  moveItem(tab, from, to, qty = 1) { this.send(new Writer(C.ITEM_MOVE).int(Date.now() | 0).byte(tab).short(from).short(to).short(qty)); }
  pickup(oid, pos) { this.send(new Writer(C.ITEM_PICKUP).byte(0).int(Date.now() | 0).pos(pos).int(oid).int(0)); }
  healOverTime(hp, mp) { this.send(new Writer(C.HEAL_OVER_TIME).zero(8).short(hp).short(mp).byte(0)); }
  npcTalk(oid, pos) { this.send(new Writer(C.NPC_TALK).int(oid).pos(pos)); }
  // an NPC's shop: buy (its row, the item, how many, the price), sell (bag slot, item, how many), recharge (a star or
  // bullet slot), leave
  // a quest (as the quest window's Accept and Complete send it): 1 start, 2 complete (with the reward picked, -1 none)
  questAction(action, id, npc, pos, choice = -1) {
    const w = new Writer(C.QUEST_ACTION).byte(action).short(id);
    if (action !== 3) { w.int(npc).pos(pos); if (action === 2) w.int(choice); }
    this.send(w);
  }
  shopBuy(row, id, qty, price) { this.send(new Writer(C.NPC_SHOP).byte(0).short(row).int(id).short(qty).int(price)); }
  shopSell(slot, id, qty) { this.send(new Writer(C.NPC_SHOP).byte(1).short(slot).int(id).short(qty)); }
  shopRecharge(slot) { this.send(new Writer(C.NPC_SHOP).byte(2).short(slot)); }
  shopLeave() { this.send(new Writer(C.NPC_SHOP).byte(3)); }
  // the trade window: open one and invite (a character on the map), take or turn down an invite, put in an item
  // (tab, bag slot, how many, window slot 1-9) or mesos (added to what is in), confirm, chat, leave
  tradeStart(charId) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0).byte(3).byte(0)); this.send(new Writer(C.PLAYER_INTERACTION).byte(2).int(charId)); }
  tradeAccept(serial = 0) { this.send(new Writer(C.PLAYER_INTERACTION).byte(4).int(serial).byte(0).byte(0)); }
  tradeDecline(serial = 0, reason = 3) { this.send(new Writer(C.PLAYER_INTERACTION).byte(3).int(serial).byte(reason)); }
  tradeItem(tab, slot, qty, at) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x0F).byte(tab).short(slot).short(qty).byte(at)); }
  tradeMeso(amount) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x10).int(amount)); }
  tradeConfirm() { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x11).byte(0)); }
  tradeChat(text) { this.send(new Writer(C.PLAYER_INTERACTION).byte(6).string(text)); }
  tradeExit() { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x0A)); this.roomType = 0; }
  // a personal shop: create it (title, the permit's cash slot and id), put up items (tab, slot, bundles, how many a
  // bundle, price a bundle) before opening, open it; visit one (its box's object id), buy (row, bundles), leave
  pshopCreate(title, permitSlot, permitId) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0).byte(4).string(title).byte(0).short(permitSlot).int(permitId)); }
  pshopPut(tab, slot, bundles, per, price) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x16).byte(tab).short(slot).short(bundles).short(per).int(price)); }
  pshopOpen() { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x0B).byte(1)); }
  pshopVisit(oid) { this.send(new Writer(C.PLAYER_INTERACTION).byte(4).int(oid).byte(0).byte(0)); }
  pshopBuy(row, bundles) { if (bundles >= 1) this.send(new Writer(C.PLAYER_INTERACTION).byte(0x17).byte(row).short(bundles).int(0)); }
  pshopExit() { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x0A)); this.roomType = 0; }
  // a game room: open one (1 Omok with its stone set, 2 Match Cards with its size; a title, no password), sit down in
  // someone's (its box's object id), and the room's own ops (op, then what `add` writes): chat 6, leave 0x0A, tie
  // 0x32/0x33, give up 0x34, take back 0x36/0x37, leave after the game 0x38/0x39, ready 0x3A/0x3B, expel 0x3C, start
  // 0x3D, pass 0x3F, a stone 0x40 (x, y, colour), a card 0x44 (1 the first of a turn / 0 the second, its place)
  gameCreate(type, title, piece) { this.gameAsked = Date.now(); this.send(new Writer(C.PLAYER_INTERACTION).byte(0).byte(type).string(title).byte(0).byte(piece)); }
  gameVisit(oid) { this.gameAsked = Date.now(); this.send(new Writer(C.PLAYER_INTERACTION).byte(4).int(oid).byte(0).byte(0)); }
  roomOp(op, add = null) { const w = new Writer(C.PLAYER_INTERACTION).byte(op); add?.(w); this.send(w); if (op === 0x0A) this.roomType = 0; }
  // NX and the Cash Shop: the balance; in (it leaves the map); a buy with NX (1) by serial number; an item out of the
  // locker into the bag; out again (answered as a channel change)
  checkCash() { this.send(new Writer(C.CHECK_CASH)); }
  enterCashShop() { this.send(new Writer(C.ENTER_CASHSHOP).int(Date.now() & 0x7fffffff)); }
  cashBuy(sn, wallet = 1) { this.send(new Writer(C.CASHSHOP_OPERATION).byte(3).byte(wallet === 2 ? 1 : 0).int(wallet).int(sn).int(0)); }
  cashTake(cashId, tab = 5) { this.send(new Writer(C.CASHSHOP_OPERATION).byte(0x0d).long(cashId).byte(tab).short(0)); }
  leaveCashShop() { this.send(new Writer(C.CHANGE_MAP)); }
  // a hired merchant: may one open here, make it (title, the permit's id), put up (tab, slot, bundles, how many a
  // bundle, price a bundle), open it (and close its window); visit and buy as with a shop (buy is 0x22); Fredrick
  hiredRequest() { this.send(new Writer(C.HIRED_MERCHANT_REQUEST).byte(0).int(0).int(0)); }
  hiredCreate(title, permitId) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0).byte(5).string(title).byte(0).short(0).int(permitId)); }
  hiredPut(tab, slot, bundles, per, price) { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x21).byte(tab).short(slot).short(bundles).short(per).int(price)); }
  hiredOpen() { this.send(new Writer(C.PLAYER_INTERACTION).byte(0x0B).byte(1)); this.send(new Writer(C.PLAYER_INTERACTION).byte(0x0A)); this.roomType = 0; }
  hiredBuy(row, bundles) { if (bundles >= 1) this.send(new Writer(C.PLAYER_INTERACTION).byte(0x22).byte(row).short(bundles).int(0)); }
  fredrickTake() { this.send(new Writer(C.FREDRICK_ACTION).byte(0x1A)); }
  fredrickClose() { this.send(new Writer(C.FREDRICK_ACTION).byte(0x1C)); }
  /** A reactor hit by an attack that reaches it: the side of it the character is on, the attack's stance, its skill. */
  hitReactor(oid, side, stance, skill = 0) { this.send(new Writer(C.DAMAGE_REACTOR).int(oid).int(side).short(stance).int(0).int(skill)); }
  /** Answering an NPC: its page's type, 1 on / yes / OK (0 back or no, -1 end), a menu's choice. */
  npcReply(lastType, action, selection) {
    const w = new Writer(C.NPC_TALK_MORE).byte(lastType).byte(action);
    if (typeof selection === 'string') w.string(selection); else if (selection !== undefined && selection !== null) w.int(selection);
    this.send(w);
  }
  /** TAKE_DAMAGE: a touch (-1) from a monster: the damage, the monster's id and object id, the way it threw you. */
  takeDamage({ damage, mobId, oid, direction = 0, from = -1 }) {
    this.send(new Writer(C.TAKE_DAMAGE).int(Date.now() | 0).byte(from).byte(0).int(damage).int(mobId).int(oid).byte(direction).byte(0).byte(0).byte(0));
  }
  /** TAKE_DAMAGE from a trap (-3): no element, the damage, its disease (skill << 8 | level), then 0. */
  takeObstacleDamage(damage, disease = 0) {
    this.send(new Writer(C.TAKE_DAMAGE).int(Date.now() | 0).byte(-3).byte(0).int(damage).short(disease).byte(0));
  }
  /**
   * An attack (close range, ranged or magic) with a skill (0: the plain one): the monsters struck with each line's
   * damage, the action and facing, the speed; a close-range one ends with where you stand.
   */
  attack(kind, { targets, lines = 1, display = 0, stance, facingLeft, speed = 4, skill = 0, pos, attackType = 0 }) {
    const op = kind === 'ranged' ? C.RANGED_ATTACK : kind === 'magic' ? C.MAGIC_ATTACK : C.CLOSE_RANGE_ATTACK;
    const w = new Writer(op).byte(0).byte((targets.length << 4) | lines).int(skill);
    w.zero(8).byte(display).short((stance & 0x7fff) | (facingLeft ? 0x8000 : 0));
    if (kind === 'ranged') w.byte(0).byte(speed).byte(0).byte(((stance >> 8) & 0x7f) | (facingLeft ? 0x80 : 0)).zero(7);
    else if (kind === 'melee') w.byte(attackType).byte(speed).int(Date.now() | 0);
    else w.byte(0).byte(speed).zero(4);
    for (const t of targets) {
      w.int(t.oid).zero(4).pos(t).pos(t).short(Math.max(0, Math.min(0x7fff, Math.round(t.delay || 0))));
      for (const d of t.dmg) w.int(d);
      w.int(0);
    }
    if (kind === 'melee' && pos) w.pos(pos);
    this.send(w);
  }
  /**
   * MOVE_LIFE for a monster we control: its own move count, the first-move and aggro bits, activity (-1: just moving),
   * skill, the path and the box round it.
   */
  moveMob(oid, start, moves, { activity = -1, nibbles = 0, flying = false } = {}) {
    const id = ((this.mobMoveIds.get(oid) ?? 0) + 1) & 0x7fff;
    this.mobMoveIds.set(oid, id);
    const w = new Writer(C.MOVE_LIFE).int(oid).short(id).byte(nibbles).byte(activity).byte(0).byte(0).short(0).byte(0)
      .int(flying ? 0 : 1).int(0xffddcc).int(0xffddcc).pos(start);
    writeMovement(w, moves);
    let px = start.x, py = start.y, l = px, t = py, r = px, b = py;
    for (const m of moves) { if (m.x !== undefined) { px = m.x; py = m.y; } l = Math.min(l, px); t = Math.min(t, py); r = Math.max(r, px); b = Math.max(b, py); }
    this.send(w.byte(0).short(l).short(t).short(r).short(b));
  }
  /** NPC_ACTION for an NPC we control: an action (-1: none) and a line (-1: none). */
  npcAction(oid, action, chat) { this.send(new Writer(C.NPC_ACTION).int(oid).byte(action).byte(chat)); }
}
