/**
 * @file inflateRaw.ts
 * @brief Compact synchronous RFC 1951 raw-deflate decoder for embedded static JSON assets.
 *
 * @license See LICENSE.md
 */

const FIXED_LIT = new Uint8Array(288);
for (let i = 0; i < 144; i++) FIXED_LIT[i] = 8;
for (let i = 144; i < 256; i++) FIXED_LIT[i] = 9;
for (let i = 256; i < 280; i++) FIXED_LIT[i] = 7;
for (let i = 280; i < 288; i++) FIXED_LIT[i] = 8;
const FIXED_DIST = new Uint8Array(32).fill(5);
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
];

interface HuffmanTree {
  table: Int32Array;
  mask: number;
  maxBits: number;
}

function buildTree(lengths: Uint8Array): HuffmanTree {
  const counts = new Uint16Array(16);
  const nextCode = new Uint16Array(16);
  let maxBits = 0;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i];
    if (len) {
      counts[len]++;
      if (len > maxBits) maxBits = len;
    }
  }
  const effectiveBits = maxBits || 1;
  let code = 0;
  for (let b = 1; b <= 15; b++) {
    code = (code + counts[b - 1]) << 1;
    nextCode[b] = code;
  }
  const table = new Int32Array(1 << effectiveBits).fill(-1);
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym];
    if (!len) continue;
    let c = nextCode[len]++;
    let rev = 0;
    for (let i = 0; i < len; i++) {
      rev = (rev << 1) | (c & 1);
      c >>>= 1;
    }
    const step = 1 << len;
    const packed = (len << 16) | sym;
    for (let idx = rev; idx < table.length; idx += step) {
      table[idx] = packed;
    }
  }
  return { table, mask: (1 << effectiveBits) - 1, maxBits: effectiveBits };
}

const FIXED_LIT_TREE = buildTree(FIXED_LIT);
const FIXED_DIST_TREE = buildTree(FIXED_DIST);

export function inflateRaw(buf: Uint8Array): Uint8Array {
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;

  const bits = (n: number): number => {
    while (bitCnt < n) {
      bitBuf |= buf[pos++] << bitCnt;
      bitCnt += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return val;
  };

  const decode = (tree: HuffmanTree): number => {
    while (bitCnt < tree.maxBits && pos < buf.length) {
      bitBuf |= buf[pos++] << bitCnt;
      bitCnt += 8;
    }
    const entry = tree.table[bitBuf & tree.mask];
    const len = entry >>> 16;
    bitBuf >>>= len;
    bitCnt -= len;
    return entry & 0xffff;
  };

  let out = new Uint8Array(buf.length * 4);
  let outPos = 0;
  const ensure = (needed: number): void => {
    if (outPos + needed > out.length) {
      const next = new Uint8Array(Math.max(out.length * 2, outPos + needed));
      next.set(out);
      out = next;
    }
  };

  let bfinal = 0;
  while (!bfinal) {
    bfinal = bits(1);
    const btype = bits(2);
    if (btype === 0) {
      bitBuf = 0;
      bitCnt = 0;
      const len = buf[pos++] | (buf[pos++] << 8);
      pos += 2;
      ensure(len);
      out.set(buf.subarray(pos, pos + len), outPos);
      pos += len;
      outPos += len;
    } else {
      let litTree = FIXED_LIT_TREE;
      let distTree = FIXED_DIST_TREE;
      if (btype === 2) {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        const clen = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clen[CLEN_ORDER[i]] = bits(3);
        const cTree = buildTree(clen);
        const lens = new Uint8Array(hlit + hdist);
        for (let i = 0; i < lens.length;) {
          const sym = decode(cTree);
          if (sym < 16) {
            lens[i++] = sym;
          } else if (sym === 16) {
            const prev = lens[i - 1];
            for (let r = bits(2) + 3; r-- > 0;) lens[i++] = prev;
          } else if (sym === 17) {
            for (let r = bits(3) + 3; r-- > 0;) lens[i++] = 0;
          } else {
            for (let r = bits(7) + 11; r-- > 0;) lens[i++] = 0;
          }
        }
        litTree = buildTree(lens.subarray(0, hlit));
        distTree = buildTree(lens.subarray(hlit));
      }
      for (;;) {
        const sym = decode(litTree);
        if (sym === 256) break;
        if (sym < 256) {
          ensure(1);
          out[outPos++] = sym;
        } else {
          const li = sym - 257;
          const length = LEN_BASE[li] + (LEN_EXTRA[li] ? bits(LEN_EXTRA[li]) : 0);
          const di = decode(distTree);
          const dist = DIST_BASE[di] + (DIST_EXTRA[di] ? bits(DIST_EXTRA[di]) : 0);
          ensure(length);
          let src = outPos - dist;
          for (let i = 0; i < length; i++) out[outPos++] = out[src++];
        }
      }
    }
  }
  return out.subarray(0, outPos);
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i++];
    if (c < 0x80) {
      out += String.fromCharCode(c);
    } else if (c < 0xe0) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
    } else if (c < 0xf0) {
      out += String.fromCharCode(
        ((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)
      );
    } else {
      const cp =
        (((c & 0x07) << 18) |
          ((bytes[i++] & 0x3f) << 12) |
          ((bytes[i++] & 0x3f) << 6) |
          (bytes[i++] & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

export const B91_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~';

export function encodeBase91(bytes: Uint8Array): string {
  let b = 0;
  let n = 0;
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    b |= bytes[i] << n;
    n += 8;
    if (n > 13) {
      let v = b & 8191;
      if (v > 88) {
        b >>= 13;
        n -= 13;
      } else {
        v = b & 16383;
        b >>= 14;
        n -= 14;
      }
      out += B91_ALPHABET[v % 91] + B91_ALPHABET[(v / 91) | 0];
    }
  }
  if (n > 0) {
    out += B91_ALPHABET[b % 91];
    if (n > 7 || b > 90) {
      out += B91_ALPHABET[(b / 91) | 0];
    }
  }
  return out;
}

let b91Table: Int8Array | null = null;

function getB91Table(): Int8Array {
  if (b91Table) return b91Table;
  const table = new Int8Array(128);
  table.fill(-1);
  for (let i = 0; i < B91_ALPHABET.length; i++) {
    table[B91_ALPHABET.charCodeAt(i)] = i;
  }
  b91Table = table;
  return table;
}

export function decodeBase91(encoded: string): Uint8Array {
  const table = getB91Table();
  const out = new Uint8Array(encoded.length);
  let outLen = 0;
  let b = 0;
  let n = 0;
  let v = -1;

  for (let i = 0; i < encoded.length; i++) {
    const code = encoded.charCodeAt(i);
    if (code >= 128) continue;
    const d = table[code];
    if (d === -1) continue;
    if (v < 0) {
      v = d;
    } else {
      v += d * 91;
      b |= v << n;
      n += (v & 8191) > 88 ? 13 : 14;
      do {
        out[outLen++] = b & 0xff;
        b >>= 8;
        n -= 8;
      } while (n > 7);
      v = -1;
    }
  }

  if (v !== -1) {
    out[outLen++] = (b | (v << n)) & 0xff;
  }

  return out.subarray(0, outLen);
}

export function inflateBase91Json<T = unknown>(encoded: string): T {
  return JSON.parse(decodeUtf8(inflateRaw(decodeBase91(encoded)))) as T;
}
