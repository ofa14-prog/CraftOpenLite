'use strict';
/**
 * Draws the CraftOpenLite icon (an original design: a blue glass tile with a
 * white "C" ring and a small spark) and writes PNGs for every size Linux,
 * Windows and macOS packages need. Pure Node: no image libraries.
 *
 *   node scripts/make-icons.js
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'build');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function png(size, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a + (b - a) * t;

/** Coverage of shapes in unit coordinates (0..1), with smooth edges. */
function sample(x, y, px) {
  const aa = 1.2 * px;
  // rounded square (superellipse-ish) tile
  const m = 0.06;
  const r = 0.22;
  const qx = Math.max(Math.abs(x - 0.5) - (0.5 - m - r), 0);
  const qy = Math.max(Math.abs(y - 0.5) - (0.5 - m - r), 0);
  const dTile = Math.hypot(qx, qy) - r;
  const tile = clamp(0.5 - dTile / aa);
  // background gradient: light blue top-left to deep indigo bottom-right
  const t = clamp((x + y) / 2);
  let R = mix(96, 34, t);
  let G = mix(160, 58, t);
  let B = mix(255, 176, t);
  // glass highlight at the top
  const hl = clamp(1 - (y - 0.06) / 0.42) * 0.22;
  R = mix(R, 255, hl);
  G = mix(G, 255, hl);
  B = mix(B, 255, hl);
  // "C" ring
  const cx = 0.45;
  const cy = 0.53;
  const dist = Math.hypot(x - cx, y - cy);
  const ring = clamp(0.5 - (Math.abs(dist - 0.2) - 0.065) / aa);
  const ang = Math.atan2(y - cy, x - cx);
  const gap = clamp((Math.abs(ang) - 0.62) / 0.06); // opening on the right
  const cShape = ring * gap;
  // spark (four-point star) top-right
  const sx = (x - 0.73) / 0.13;
  const sy = (y - 0.3) / 0.13;
  const star = Math.sqrt(Math.abs(sx)) + Math.sqrt(Math.abs(sy));
  const spark = clamp((1 - star) / (aa / 0.13) + 0.5);
  const white = Math.max(cShape, spark);
  R = mix(R, 255, white);
  G = mix(G, 255, white);
  B = mix(B, 255, white);
  // soft inner shadow under the ring
  return [R, G, B, tile];
}

function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = size <= 64 ? 4 : 2;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const [R, G, B, A] = sample((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size, 1 / size);
          r += R * A;
          g += G * A;
          b += B * A;
          a += A;
        }
      }
      const i = (py * size + px) * 4;
      const n = ss * ss;
      buf[i] = a ? Math.round(r / a) : 0;
      buf[i + 1] = a ? Math.round(g / a) : 0;
      buf[i + 2] = a ? Math.round(b / a) : 0;
      buf[i + 3] = Math.round((a / n) * 255);
    }
  }
  return png(size, buf);
}

fs.mkdirSync(path.join(OUT, 'icons'), { recursive: true });
for (const s of SIZES) {
  fs.writeFileSync(path.join(OUT, 'icons', `${s}x${s}.png`), draw(s));
}
fs.copyFileSync(path.join(OUT, 'icons', '1024x1024.png'), path.join(OUT, 'icon.png'));
// The UI and the craft:// pages show the same mark.
fs.copyFileSync(path.join(OUT, 'icons', '128x128.png'), path.join(__dirname, '..', 'src', 'renderer', 'icon.png'));
fs.copyFileSync(path.join(OUT, 'icons', '256x256.png'), path.join(__dirname, '..', 'src', 'pages', 'icon.png'));
console.log(`icons written to ${OUT}`);
