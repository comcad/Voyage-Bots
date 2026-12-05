/**
 * One encrypted game connection over TCP: the server's plaintext hello (version and both IVs), then every packet a
 * 4-byte header and its encrypted body. Packets are handed to handlers by opcode; expect() waits for a reply.
 */
import net from 'node:net';
import { Cipher, encryptBytes, decryptBytes, VERSION } from './crypto.mjs';
import { Reader, Writer } from './packet.mjs';
import { S, C } from './opcodes.mjs';
import { config } from '../config.mjs';

const NOTHING = new Uint8Array(0);

export class Connection {
  constructor(port, host = config.host) {
    this.buf = NOTHING;
    this.handlers = new Map();
    this.waiters = [];
    this.backlog = [];
    this.closed = false;
    this.ready = new Promise((res, rej) => { this.readyOk = res; this.readyFail = rej; });
    this.ready.catch(() => {});
    const sock = this.sock = net.connect(port, host);
    sock.setNoDelay(true);
    sock.on('data', (d) => this.data(new Uint8Array(d)));
    const end = () => {
      if (this.closed) return;
      this.closed = true;
      const err = new Error('connection closed');
      this.readyFail(err);
      for (const w of this.waiters.splice(0)) { clearTimeout(w.timer); w.rej(err); }
      this.onClose?.();
    };
    sock.on('close', end);
    sock.on('error', end);
    // the server checks the connection is alive
    this.on(S.PING, () => this.send(new Writer(C.PONG)));
  }

  on(op, fn) { this.handlers.set(op, fn); return this; }

  /** The next packet with any of these opcodes (one-shot, before on()). */
  expect(ops, ms = 10000) {
    ops = [].concat(ops);
    const i = this.backlog.findIndex((b) => ops.includes(b.op));
    if (i >= 0) { const b = this.backlog.splice(i, 1)[0]; return Promise.resolve(Object.assign(b.r, { op: b.op })); }
    if (this.closed) return Promise.reject(new Error('connection closed'));
    return new Promise((res, rej) => {
      const w = { ops, rej, res: (r, op) => { clearTimeout(w.timer); res(Object.assign(r, { op })); } };
      w.timer = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); rej(new Error('the server did not answer')); }, ms);
      this.waiters.push(w);
    });
  }

  data(chunk) {
    let buf = chunk, at = 0;
    if (this.buf.length) { buf = new Uint8Array(this.buf.length + chunk.length); buf.set(this.buf); buf.set(chunk, this.buf.length); }
    try {
      for (;;) {
        const left = buf.length - at;
        if (!this.recv) {
          if (left < 2) break;
          const len = buf[at] | (buf[at + 1] << 8);
          if (left < 2 + len) break;
          const r = new Reader(buf.slice(at + 2, at + 2 + len));
          at += 2 + len;
          const version = r.short(); r.string();
          const sendIv = r.bytes(4), recvIv = r.bytes(4);
          this.hello = { version, locale: r.ubyte() };
          this.out = new Cipher(sendIv, VERSION);
          this.recv = new Cipher(recvIv, 0xffff - VERSION);
          this.readyOk(this.hello);
          continue;
        }
        if (left < 4) break;
        if (!this.recv.ownsHeader(buf.subarray(at, at + 4))) { at = buf.length; this.close(); break; }
        const len = Cipher.length(buf.subarray(at, at + 4));
        if (left < 4 + len) break;
        const body = buf.slice(at + 4, at + 4 + len);
        at += 4 + len;
        decryptBytes(this.recv.crypt(body));
        this.dispatch(body);
      }
    } finally {
      this.buf = at < buf.length ? buf.slice(at) : NOTHING;
    }
  }

  dispatch(body) {
    const r = new Reader(body), op = r.ushort();
    const wi = this.waiters.findIndex((w) => w.ops.includes(op));
    if (wi >= 0) { this.waiters.splice(wi, 1)[0].res(r, op); return; }
    const fn = this.handlers.get(op);
    if (fn) { try { fn(r, op); } catch (e) { this.onError?.(op, e); } return; }
    this.backlog.push({ op, r });
    if (this.backlog.length > 32) this.backlog.shift();
  }

  send(w) {
    if (this.closed || !this.out) return;
    const data = w instanceof Writer ? w.toBytes() : w;
    const header = this.out.header(data.length);
    const body = this.out.crypt(encryptBytes(Uint8Array.from(data)));
    const packet = new Uint8Array(4 + body.length);
    packet.set(header); packet.set(body, 4);
    // (sent with the rest of this moment's in one write: each write is a call into the system, and a bot controlling a
    // map's monsters sends many at once)
    (this.queue ??= []).push(packet);
    if (!this.flushing) { this.flushing = true; setImmediate(() => this.flush()); }
  }
  flush() {
    this.flushing = false;
    const q = this.queue;
    this.queue = [];
    if (this.closed || !q?.length) return;
    this.sock.write(q.length === 1 ? q[0] : Buffer.concat(q));
  }

  close() { this.flush(); this.sock.destroy(); }
}
