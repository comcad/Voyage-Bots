/** Little-endian packet reading and writing, as the server's InPacket / OutPacket: strings are a u16 length then latin1. */

export class Reader {
  constructor(bytes) {
    this.b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength);
    this.pos = 0;
  }
  get available() { return this.b.length - this.pos; }
  byte() { return this.v.getInt8(this.pos++); }
  ubyte() { return this.b[this.pos++]; }
  bool() { return this.b[this.pos++] !== 0; }
  short() { const x = this.v.getInt16(this.pos, true); this.pos += 2; return x; }
  ushort() { const x = this.v.getUint16(this.pos, true); this.pos += 2; return x; }
  int() { const x = this.v.getInt32(this.pos, true); this.pos += 4; return x; }
  uint() { const x = this.v.getUint32(this.pos, true); this.pos += 4; return x; }
  long() { const x = this.v.getBigInt64(this.pos, true); this.pos += 8; return x; }
  pos2() { return { x: this.short(), y: this.short() }; }
  bytes(n) { const x = this.b.slice(this.pos, this.pos + n); this.pos += n; return x; }
  skip(n) { this.pos += n; return this; }
  string() { return this.fixed(this.ushort()); }
  fixed(n) { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.b[this.pos + i]); this.pos += n; return s; }
  /** A NUL-padded name of n bytes. */
  padded(n) { return this.fixed(n).replace(/\0.*$/s, ''); }
}

export class Writer {
  constructor(op) { this.buf = new Uint8Array(64); this.len = 0; if (op !== undefined) this.short(op); }
  grow(n) { if (this.len + n <= this.buf.length) return; const nb = new Uint8Array(Math.max(this.buf.length * 2, this.len + n)); nb.set(this.buf); this.buf = nb; }
  dv(n) { this.grow(n); const dv = new DataView(this.buf.buffer, this.len, n); this.len += n; return dv; }
  byte(x) { this.grow(1); this.buf[this.len++] = x & 0xff; return this; }
  short(x) { this.dv(2).setInt16(0, x, true); return this; }
  int(x) { this.dv(4).setInt32(0, x | 0, true); return this; }
  long(x) { this.dv(8).setBigInt64(0, BigInt(x), true); return this; }
  pos(p) { return this.short(Math.round(p.x)).short(Math.round(p.y)); }
  bytes(a) { this.grow(a.length); this.buf.set(a, this.len); this.len += a.length; return this; }
  zero(n) { this.grow(n); this.len += n; return this; }
  string(s) { this.short(s.length); for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); return this; }
  toBytes() { return this.buf.slice(0, this.len); }
}
