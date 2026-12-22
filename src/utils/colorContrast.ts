/**
 * Lightweight CSS color parser and BT.709 luminance contrast evaluator.
 * Replaces the `color` + `color-convert` + `color-name` + `color-string` dependency chain
 * with zero heap allocations on hex/rgb fast paths while matching `color@4` `isLight()`/`isDark()`.
 */

const NAMED_COLORS_PACKED =
  'aliceblue:f0f8ff|antiquewhite:faebd7|aqua:00ffff|aquamarine:7fffd4|azure:f0ffff|' +
  'beige:f5f5dc|bisque:ffe4c4|black:000000|blanchedalmond:ffebcd|blue:0000ff|' +
  'blueviolet:8a2be2|brown:a52a2a|burlywood:deb887|cadetblue:5f9ea0|chartreuse:7fff00|' +
  'chocolate:d2691e|coral:ff7f50|cornflowerblue:6495ed|cornsilk:fff8dc|crimson:dc143c|' +
  'cyan:00ffff|darkblue:00008b|darkcyan:008b8b|darkgoldenrod:b8860b|darkgray:a9a9a9|' +
  'darkgreen:006400|darkgrey:a9a9a9|darkkhaki:bdb76b|darkmagenta:8b008b|darkolivegreen:556b2f|' +
  'darkorange:ff8c00|darkorchid:9932cc|darkred:8b0000|darksalmon:e9967a|darkseagreen:8fbc8f|' +
  'darkslateblue:483d8b|darkslategray:2f4f4f|darkslategrey:2f4f4f|darkturquoise:00ced1|' +
  'darkviolet:9400d3|deeppink:ff1493|deepskyblue:00bfff|dimgray:696969|dimgrey:696969|' +
  'dodgerblue:1e90ff|firebrick:b22222|floralwhite:fffaf0|forestgreen:228b22|fuchsia:ff00ff|' +
  'gainsboro:dcdcdc|ghostwhite:f8f8ff|gold:ffd700|goldenrod:daa520|gray:808080|' +
  'green:008000|greenyellow:adff2f|grey:808080|honeydew:f0fff0|hotpink:ff69b4|' +
  'indianred:cd5c5c|indigo:4b0082|ivory:fffff0|khaki:f0e68c|lavender:e6e6fa|' +
  'lavenderblush:fff0f5|lawngreen:7cfc00|lemonchiffon:fffacd|lightblue:add8e6|lightcoral:f08080|' +
  'lightcyan:e0ffff|lightgoldenrodyellow:fafad2|lightgray:d3d3d3|lightgreen:90ee90|' +
  'lightgrey:d3d3d3|lightpink:ffb6c1|lightsalmon:ffa07a|lightseagreen:20b2aa|' +
  'lightskyblue:87cefa|lightslategray:778899|lightslategrey:778899|lightsteelblue:b0c4de|' +
  'lightyellow:ffffe0|lime:00ff00|limegreen:32cd32|linen:faf0e6|magenta:ff00ff|' +
  'maroon:800000|mediumaquamarine:66cdaa|mediumblue:0000cd|mediumorchid:ba55d3|' +
  'mediumpurple:9370db|mediumseagreen:3cb371|mediumslateblue:7b68ee|mediumspringgreen:00fa9a|' +
  'mediumturquoise:48d1cc|mediumvioletred:c71585|midnightblue:191970|mintcream:f5fffa|' +
  'mistyrose:ffe4e1|moccasin:ffe4b5|navajowhite:ffdead|navy:000080|oldlace:fdf5e6|' +
  'olive:808000|olivedrab:6b8e23|orange:ffa500|orangered:ff4500|orchid:da70d6|' +
  'palegoldenrod:eee8aa|palegreen:98fb98|paleturquoise:afeeee|palevioletred:db7093|' +
  'papayawhip:ffefd5|peachpuff:ffdab9|peru:cd853f|pink:ffc0cb|plum:dda0dd|' +
  'powderblue:b0e0e6|purple:800080|rebeccapurple:663399|red:ff0000|rosybrown:bc8f8f|' +
  'royalblue:4169e1|saddlebrown:8b4513|salmon:fa8072|sandybrown:f4a460|seagreen:2e8b57|' +
  'seashell:fff5ee|sienna:a0522d|silver:c0c0c0|skyblue:87ceeb|slateblue:6a5acd|' +
  'slategray:708090|slategrey:708090|snow:fffafa|springgreen:00ff7f|steelblue:4682b4|' +
  'tan:d2b48c|teal:008080|thistle:d8bfd8|tomato:ff6347|transparent:000000|' +
  'turquoise:40e0d0|violet:ee82ee|wheat:f5deb3|white:ffffff|whitesmoke:f5f5f5|' +
  'yellow:ffff00|yellowgreen:9acd32';

let namedColorMap: Map<string, number> | null = null;

function getNamedColorMap(): Map<string, number> {
  if (namedColorMap) return namedColorMap;
  const map = new Map<string, number>();
  const entries = NAMED_COLORS_PACKED.split('|');
  for (let i = 0; i < entries.length; i++) {
    const colon = entries[i].indexOf(':');
    map.set(entries[i].slice(0, colon), parseInt(entries[i].slice(colon + 1), 16));
  }
  namedColorMap = map;
  return map;
}

function clamp255(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function clampUnit(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function parseRgbChannel(token: string): number | null {
  const s = token.trim();
  if (!s) return null;
  if (s.endsWith('%')) {
    const pct = Number(s.slice(0, -1));
    if (!Number.isFinite(pct)) return null;
    return clamp255((pct / 100) * 255);
  }
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  return clamp255(num);
}

function parseHueDegrees(token: string): number | null {
  const s = token.trim().toLowerCase();
  if (!s) return null;
  if (s.endsWith('deg')) {
    const v = Number(s.slice(0, -3));
    return Number.isFinite(v) ? v : null;
  }
  if (s.endsWith('rad')) {
    const v = Number(s.slice(0, -3));
    return Number.isFinite(v) ? (v * 180) / Math.PI : null;
  }
  if (s.endsWith('turn')) {
    const v = Number(s.slice(0, -4));
    return Number.isFinite(v) ? v * 360 : null;
  }
  if (s.endsWith('grad')) {
    const v = Number(s.slice(0, -4));
    return Number.isFinite(v) ? v * 0.9 : null;
  }
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

function parsePercent(token: string): number | null {
  const s = token.trim();
  if (!s.endsWith('%')) return null;
  const v = Number(s.slice(0, -1));
  return Number.isFinite(v) ? v : null;
}

function hueToRgb(t1: number, t2: number, hue: number): number {
  let h = hue;
  if (h < 0) h += 1;
  else if (h > 1) h -= 1;
  if (6 * h < 1) return t1 + (t2 - t1) * 6 * h;
  if (2 * h < 1) return t2;
  if (3 * h < 2) return t1 + (t2 - t1) * (2 / 3 - h) * 6;
  return t1;
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const s = clampUnit(sPct / 100);
  const l = clampUnit(lPct / 100);

  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }

  const t2 = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const t1 = 2 * l - t2;

  return [
    hueToRgb(t1, t2, h + 1 / 3) * 255,
    hueToRgb(t1, t2, h) * 255,
    hueToRgb(t1, t2, h - 1 / 3) * 255
  ];
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 70) || // A-F
    (code >= 97 && code <= 102) // a-f
  );
}

function splitFuncArgs(inner: string): string[] | null {
  const slashIdx = inner.indexOf('/');
  const main = (slashIdx >= 0 ? inner.slice(0, slashIdx) : inner).trim();
  if (!main) return null;
  if (main.includes(',')) {
    return main.split(',').map(part => part.trim());
  }
  return main.split(/\s+/);
}

/**
 * Evaluates BT.709 perceived brightness matching `color@4` `isDark()`:
 * `(r * 2126 + g * 7152 + b * 722) / 10000 < 128`.
 */
function isDarkRgb(r: number, g: number, b: number): boolean {
  return (r * 2126 + g * 7152 + b * 722) / 10000 < 128;
}

/**
 * Parses a CSS color string and returns whether it is dark (`true`), light (`false`),
 * or unparseable (`null`).
 */
export function isDarkCssColor(input: string): boolean | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;

  if (s.charCodeAt(0) === 35 /* '#' */) {
    const hex = s.slice(1);
    const len = hex.length;
    if (len !== 3 && len !== 4 && len !== 6 && len !== 8) return null;
    for (let i = 0; i < len; i++) {
      if (!isHexDigit(hex.charCodeAt(i))) return null;
    }
    let r: number;
    let g: number;
    let b: number;
    if (len <= 4) {
      r = parseInt(hex[0], 16) * 17;
      g = parseInt(hex[1], 16) * 17;
      b = parseInt(hex[2], 16) * 17;
    } else {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
    return isDarkRgb(r, g, b);
  }

  if (s.startsWith('rgb(') || s.startsWith('rgba(')) {
    if (!s.endsWith(')')) return null;
    const open = s.indexOf('(');
    const parts = splitFuncArgs(s.slice(open + 1, -1));
    if (!parts || parts.length < 3 || parts.length > 4) return null;
    const r = parseRgbChannel(parts[0]);
    const g = parseRgbChannel(parts[1]);
    const b = parseRgbChannel(parts[2]);
    if (r === null || g === null || b === null) return null;
    if (parts.length === 4) {
      const aStr = parts[3];
      const a = aStr.endsWith('%') ? Number(aStr.slice(0, -1)) : Number(aStr);
      if (!Number.isFinite(a)) return null;
    }
    return isDarkRgb(r, g, b);
  }

  if (s.startsWith('hsl(') || s.startsWith('hsla(')) {
    if (!s.endsWith(')')) return null;
    const open = s.indexOf('(');
    const parts = splitFuncArgs(s.slice(open + 1, -1));
    if (!parts || parts.length < 3 || parts.length > 4) return null;
    const h = parseHueDegrees(parts[0]);
    const sat = parsePercent(parts[1]);
    const light = parsePercent(parts[2]);
    if (h === null || sat === null || light === null) return null;
    if (parts.length === 4) {
      const aStr = parts[3];
      const a = aStr.endsWith('%') ? Number(aStr.slice(0, -1)) : Number(aStr);
      if (!Number.isFinite(a)) return null;
    }
    const [r, g, b] = hslToRgb(h, sat, light);
    return isDarkRgb(r, g, b);
  }

  const packed = getNamedColorMap().get(s);
  if (packed !== undefined) {
    const r = (packed >> 16) & 0xff;
    const g = (packed >> 8) & 0xff;
    const b = packed & 0xff;
    return isDarkRgb(r, g, b);
  }

  return null;
}

/**
 * Parses a CSS color string and returns whether it is light (`true`), dark (`false`),
 * or unparseable (`null`).
 */
export function isLightCssColor(input: string): boolean | null {
  const dark = isDarkCssColor(input);
  return dark === null ? null : !dark;
}
