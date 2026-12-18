import zlib from 'zlib';
import { decodeBase91, encodeBase91, inflateBase91Json } from './inflateRaw';

describe('Base91 + inflateBase91Json', () => {
  it('round-trips arbitrary byte lengths 0..256', () => {
    for (let len = 0; len <= 256; len++) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = (i * 73 + len * 19) & 0xff;
      }
      const encoded = encodeBase91(bytes);
      const decoded = decodeBase91(encoded);
      expect(Array.from(decoded)).toEqual(Array.from(bytes));
    }
  });

  it('inflates compressed JSON with Unicode characters', () => {
    const payload = {
      greeting: 'Hello 🌍 — café, naïve, 日本語',
      items: Array.from({ length: 50 }, (_, i) => ({ id: i, flag: i % 2 === 0 }))
    };
    const deflated = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8'), {
      level: 9
    });
    const encoded = encodeBase91(deflated);
    expect(inflateBase91Json(encoded)).toEqual(payload);
  });
});
