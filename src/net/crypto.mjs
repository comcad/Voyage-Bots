/**
 * The game's transport encryption, as the server's net/encryption has it: AES-256 used as a key stream (the 4-byte IV
 * repeated to a block, encrypted again for each 16 bytes, in 1456-byte chunks then 1460), a new IV after every
 * packet, and the game's own byte cipher under it.
 */

export const VERSION = 83;
const KEY = Buffer.from([0x13, 0, 0, 0, 0x08, 0, 0, 0, 0x06, 0, 0, 0, 0xb4, 0, 0, 0, 0x1b, 0, 0, 0, 0x0f, 0, 0, 0, 0x33, 0, 0, 0, 0x52, 0, 0, 0]);

const SHUFFLE = Buffer.from(
  'ec3f77a445d071bfb79820fc4be9b3e15c22f70c441b81bd638dd4c3f21019e0fba16e66eaaed6ce06184eeb7895dbbab6427a2a830b54676de865e72f07f3aa' +
  '277b85b026fd8ba9fabea8d7cbcc92daf993602dddd2a29b395f82214c69f83187ee8ead8c6abcb56b5913f10400f65a3579488f15cd975712' +
  '3e37ff9d4f51f5a370bb1475c2b872c0ed7d68c92e0d624617114d6cc47e53c125c79a1c88582c89dc0264' +
  '40015d38a5e2af55d5ef1a7ca75ba66f869f73e60ade2b994a479cdf09769e300ee4b294a03b341d280f36e3' +
  '23b403d890c83cfe5e3224501f3a438a964174ac5233f0d92980b116d3ab91b9847f611ecfc5d1563dcaf405c6e50849', 'hex');

/**
 * AES-256 encryption of one 16-byte block with the game's fixed key, worked here (the usual tables, built once) rather
 * than a call into the cipher library for every 16 bytes of every packet: those calls were most of what the crypto cost.
 */
const SBOX = new Uint8Array(256), T0 = new Uint32Array(256), T1 = new Uint32Array(256), T2 = new Uint32Array(256), T3 = new Uint32Array(256);
{
  const exp = new Uint8Array(256), log = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x ^= (x << 1) ^ (x & 0x80 ? 0x11b : 0); x &= 0xff; }
  const inv = (a) => (a ? exp[(255 - log[a]) % 255] : 0);
  for (let i = 0; i < 256; i++) {
    let b = inv(i), s = b;
    for (let k = 0; k < 4; k++) { b = ((b << 1) | (b >>> 7)) & 0xff; s ^= b; }
    SBOX[i] = s ^ 0x63;
  }
  const x2 = (a) => ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 0xff;
  for (let i = 0; i < 256; i++) {
    const s = SBOX[i], s2 = x2(s), s3 = s2 ^ s;
    T0[i] = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
    T1[i] = ((s3 << 24) | (s2 << 16) | (s << 8) | s) >>> 0;
    T2[i] = ((s << 24) | (s3 << 16) | (s2 << 8) | s) >>> 0;
    T3[i] = ((s << 24) | (s << 16) | (s3 << 8) | s2) >>> 0;
  }
}
const ROUND_KEYS = (() => {
  const w = new Uint32Array(60);
  for (let i = 0; i < 8; i++) w[i] = ((KEY[4 * i] << 24) | (KEY[4 * i + 1] << 16) | (KEY[4 * i + 2] << 8) | KEY[4 * i + 3]) >>> 0;
  for (let i = 8, rcon = 1; i < 60; i++) {
    let t = w[i - 1];
    if (i % 8 === 0) {
      t = ((SBOX[(t >>> 16) & 0xff] << 24) | (SBOX[(t >>> 8) & 0xff] << 16) | (SBOX[t & 0xff] << 8) | SBOX[t >>> 24]) ^ (rcon << 24);
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x11b : 0)) & 0xff;
    } else if (i % 8 === 4) t = (SBOX[t >>> 24] << 24) | (SBOX[(t >>> 16) & 0xff] << 16) | (SBOX[(t >>> 8) & 0xff] << 8) | SBOX[t & 0xff];
    w[i] = (w[i - 8] ^ t) >>> 0;
  }
  return w;
})();
/** One block, `b` (16 bytes) encrypted into `out`. */
function encryptBlock(b, out) {
  const k = ROUND_KEYS;
  let s0 = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) ^ k[0], s1 = ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) ^ k[1];
  let s2 = ((b[8] << 24) | (b[9] << 16) | (b[10] << 8) | b[11]) ^ k[2], s3 = ((b[12] << 24) | (b[13] << 16) | (b[14] << 8) | b[15]) ^ k[3];
  for (let r = 1; r < 14; r++) {
    const o = 4 * r;
    const t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 0xff] ^ T2[(s2 >>> 8) & 0xff] ^ T3[s3 & 0xff] ^ k[o];
    const t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 0xff] ^ T2[(s3 >>> 8) & 0xff] ^ T3[s0 & 0xff] ^ k[o + 1];
    const t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 0xff] ^ T2[(s0 >>> 8) & 0xff] ^ T3[s1 & 0xff] ^ k[o + 2];
    const t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 0xff] ^ T2[(s1 >>> 8) & 0xff] ^ T3[s2 & 0xff] ^ k[o + 3];
    s0 = t0; s1 = t1; s2 = t2; s3 = t3;
  }
  const last = (a, b2, c, d, kk) => ((SBOX[a >>> 24] << 24) | (SBOX[(b2 >>> 16) & 0xff] << 16) | (SBOX[(c >>> 8) & 0xff] << 8) | SBOX[d & 0xff]) ^ kk;
  const f = [last(s0, s1, s2, s3, k[56]), last(s1, s2, s3, s0, k[57]), last(s2, s3, s0, s1, k[58]), last(s3, s0, s1, s2, k[59])];
  for (let i = 0; i < 4; i++) { out[4 * i] = f[i] >>> 24; out[4 * i + 1] = (f[i] >>> 16) & 0xff; out[4 * i + 2] = (f[i] >>> 8) & 0xff; out[4 * i + 3] = f[i] & 0xff; }
  return out;
}
export { encryptBlock as aesBlock };

/** The next IV after a packet: each byte of the old one shuffled into a fixed seed. */
export function nextIv(old) {
  const s = [0xf2, 0x53, 0x50, 0xc6];
  for (let i = 0; i < 4; i++) {
    const input = old[i];
    let a = s[1];
    let m = (SHUFFLE[a] - input) & 0xff;
    s[0] = (s[0] + m) & 0xff;
    m = s[2] ^ SHUFFLE[input];
    a = (a - m) & 0xff;
    s[1] = a;
    a = s[3];
    m = a;
    a = (a - s[0]) & 0xff;
    m = (SHUFFLE[m] + input) & 0xff;
    m ^= s[2];
    s[2] = m;
    a = (a + SHUFFLE[input]) & 0xff;
    s[3] = a;
    const merry = (s[0] | (s[1] << 8) | (s[2] << 16) | (s[3] << 24)) >>> 0;
    const r = ((merry >>> 29) | (merry << 3)) >>> 0;
    s[0] = r & 0xff; s[1] = (r >>> 8) & 0xff; s[2] = (r >>> 16) & 0xff; s[3] = (r >>> 24) & 0xff;
  }
  return Uint8Array.from(s);
}

/** One direction of a connection: its IV and the version its headers carry (83 sending, 0xFFFF - 83 receiving). */
export class Cipher {
  constructor(iv, version) {
    this.iv = Uint8Array.from(iv);
    this.raw = version & 0xffff;
    this.version = ((version >> 8) & 0xff) | ((version << 8) & 0xff00);
  }

  /** Whether a header received is this cipher's: its first word with the IV's top half gives the version back. */
  ownsHeader(h) { return (((this.iv[2] ^ h[0]) | ((this.iv[3] ^ h[1]) << 8)) & 0xffff) === this.raw; }

  header(length) {
    let iiv = this.iv[3] | (this.iv[2] << 8);
    iiv ^= this.version;
    const x = iiv ^ (((length << 8) & 0xff00) | (length >>> 8));
    return Uint8Array.from([(iiv >>> 8) & 0xff, iiv & 0xff, (x >>> 8) & 0xff, x & 0xff]);
  }

  static length(h) { return ((h[0] ^ h[2]) & 0xff) | (((h[1] ^ h[3]) & 0xff) << 8); }

  /** The key stream over the data, in place, then the next IV. */
  crypt(data) {
    let remaining = data.length, chunk = 0x5b0, start = 0;
    const block = new Uint8Array(16);
    while (remaining > 0) {
      for (let i = 0; i < 16; i++) block[i] = this.iv[i % 4];
      if (remaining < chunk) chunk = remaining;
      for (let x = start; x < start + chunk; x++) {
        if ((x - start) % 16 === 0) encryptBlock(block, block);
        data[x] ^= block[(x - start) % 16];
      }
      start += chunk; remaining -= chunk; chunk = 0x5b4;
    }
    this.iv = nextIv(this.iv);
    return data;
  }
}

const rol = (b, n) => { n %= 8; return ((b << n) | (b >>> (8 - n))) & 0xff; };
const ror = (b, n) => { n %= 8; return ((b >>> n) | (b << (8 - n))) & 0xff; };

/** The game's byte cipher, sending side (six passes, alternating direction). */
export function encryptBytes(d) {
  for (let j = 0; j < 6; j++) {
    let remember = 0, len = d.length & 0xff;
    if (j % 2 === 0) {
      for (let i = 0; i < d.length; i++) {
        let c = (rol(d[i], 3) + len) & 0xff;
        c ^= remember; remember = c;
        c = (~ror(c, len) + 0x48) & 0xff;
        len = (len - 1) & 0xff;
        d[i] = c;
      }
    } else {
      for (let i = d.length - 1; i >= 0; i--) {
        let c = (rol(d[i], 4) + len) & 0xff;
        c ^= remember; remember = c;
        c = ror(c ^ 0x13, 3);
        len = (len - 1) & 0xff;
        d[i] = c;
      }
    }
  }
  return d;
}

/** The game's byte cipher, receiving side. */
export function decryptBytes(d) {
  for (let j = 1; j <= 6; j++) {
    let remember = 0, len = d.length & 0xff;
    if (j % 2 === 0) {
      for (let i = 0; i < d.length; i++) {
        let c = rol(~((d[i] - 0x48) & 0xff) & 0xff, len);
        const next = c;
        c ^= remember; remember = next;
        d[i] = ror((c - len) & 0xff, 3);
        len = (len - 1) & 0xff;
      }
    } else {
      for (let i = d.length - 1; i >= 0; i--) {
        let c = rol(d[i], 3) ^ 0x13;
        const next = c;
        c ^= remember; remember = next;
        d[i] = ror((c - len) & 0xff, 4);
        len = (len - 1) & 0xff;
      }
    }
  }
  return d;
}
