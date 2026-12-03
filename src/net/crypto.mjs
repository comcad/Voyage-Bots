/**
 * The game's transport encryption, as the server's net/encryption has it: AES-256 used as a key stream (the 4-byte IV
 * repeated to a block, encrypted again for each 16 bytes, in 1456-byte chunks then 1460), a new IV after every
 * packet, and the game's own byte cipher under it. Node's AES does the block work.
 */
import crypto from 'node:crypto';

export const VERSION = 83;
const KEY = Buffer.from([0x13, 0, 0, 0, 0x08, 0, 0, 0, 0x06, 0, 0, 0, 0xb4, 0, 0, 0, 0x1b, 0, 0, 0, 0x0f, 0, 0, 0, 0x33, 0, 0, 0, 0x52, 0, 0, 0]);

const SHUFFLE = Buffer.from(
  'ec3f77a445d071bfb79820fc4be9b3e15c22f70c441b81bd638dd4c3f21019e0fba16e66eaaed6ce06184eeb7895dbbab6427a2a830b54676de865e72f07f3aa' +
  '277b85b026fd8ba9fabea8d7cbcc92daf993602dddd2a29b395f82214c69f83187ee8ead8c6abcb56b5913f10400f65a3579488f15cd975712' +
  '3e37ff9d4f51f5a370bb1475c2b872c0ed7d68c92e0d624617114d6cc47e53c125c79a1c88582c89dc0264' +
  '40015d38a5e2af55d5ef1a7ca75ba66f869f73e60ade2b994a479cdf09769e300ee4b294a03b341d280f36e3' +
  '23b403d890c83cfe5e3224501f3a438a964174ac5233f0d92980b116d3ab91b9847f611ecfc5d1563dcaf405c6e50849', 'hex');

const aes = () => { const c = crypto.createCipheriv('aes-256-ecb', KEY, null); c.setAutoPadding(false); return c; };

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
    this.aes = aes();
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
    const seed = Buffer.alloc(16);
    while (remaining > 0) {
      for (let i = 0; i < 16; i++) seed[i] = this.iv[i % 4];
      let block = seed;
      if (remaining < chunk) chunk = remaining;
      for (let x = start; x < start + chunk; x++) {
        if ((x - start) % 16 === 0) block = this.aes.update(block);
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
