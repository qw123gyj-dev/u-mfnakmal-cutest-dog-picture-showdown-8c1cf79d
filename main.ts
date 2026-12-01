// Cutest Dog Picture Showdown — entry program.
//
// Draws one AI-generated-style cute dog portrait, procedurally, with no
// network and no dependencies: a tiny software rasterizer (2x supersampled,
// box-downsampled to 1024x1024) plus a hand-rolled PNG encoder (zlib + CRC32).
// Writes /output/entry.png, the single artifact the house judge compares.
//
// The portrait: a golden-retriever puppy, head-and-shoulders, big glossy
// eyes, tongue peeking out, red polka-dot bandana, a daisy tucked by one
// ear — one clear subject, warm light, nothing distracting.
//
// Revision pass: the tongue is a touch bigger so it clearly hangs from
// the smile, and each paw now has three toe lines so the paws read as
// paws rather than slippers.

import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

// ---------------------------------------------------------------- canvas

const W = 1024;
const H = 1024;
const SS = 2; // supersample factor
const IW = W * SS;
const IH = H * SS;
const buf = new Uint8ClampedArray(IW * IH * 4);

type RGBA = [number, number, number, number];

function hex(h: string, a = 1): RGBA {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// Source-over blend onto the (opaque) canvas. x, y are internal pixels.
function px(x: number, y: number, c: RGBA): void {
  if (x < 0 || y < 0 || x >= IW || y >= IH) return;
  const i = (y * IW + x) * 4;
  const sa = c[3];
  if (sa <= 0) return;
  if (sa >= 1) {
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
    buf[i + 3] = 255;
    return;
  }
  const d = 1 - sa;
  buf[i] = clamp255(c[0] * sa + buf[i] * d);
  buf[i + 1] = clamp255(c[1] * sa + buf[i + 1] * d);
  buf[i + 2] = clamp255(c[2] * sa + buf[i + 2] * d);
  buf[i + 3] = 255;
}

// Logical (1024-space) -> internal pixel bounds of a shape's bbox.
function bbox(x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  return [
    Math.max(0, Math.floor(x0 * SS)),
    Math.max(0, Math.floor(y0 * SS)),
    Math.min(IW - 1, Math.ceil(x1 * SS)),
    Math.min(IH - 1, Math.ceil(y1 * SS)),
  ];
}

function fillEllipse(cx: number, cy: number, rx: number, ry: number, rotDeg: number, c: RGBA): void {
  const rot = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const [x0, y0, x1, y1] = bbox(cx - rx - ry, cy - rx - ry, cx + rx + ry, cy + rx + ry);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const lx = (x + 0.5) / SS - cx;
      const ly = (y + 0.5) / SS - cy;
      const dx = lx * cos + ly * sin;
      const dy = -lx * sin + ly * cos;
      if ((dx / rx) * (dx / rx) + (dy / ry) * (dy / ry) <= 1) px(x, y, c);
    }
  }
}

// Ellipse whose alpha fades to zero toward the rim (soft glow / blush).
function softEllipse(cx: number, cy: number, rx: number, ry: number, c: RGBA): void {
  const [x0, y0, x1, y1] = bbox(cx - rx, cy - ry, cx + rx, cy + ry);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = ((x + 0.5) / SS - cx) / rx;
      const dy = ((y + 0.5) / SS - cy) / ry;
      const t = Math.sqrt(dx * dx + dy * dy);
      if (t >= 1) continue;
      // Full strength inside 55% radius, smooth fade to the rim.
      const f = t <= 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
      px(x, y, [c[0], c[1], c[2], c[3] * f * f]);
    }
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGBA): void {
  fillEllipse(cx, cy, r, r, 0, c);
}

function fillPolygon(points: [number, number][], c: RGBA): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  const [bx0, by0, bx1, by1] = bbox(x0, y0, x1, y1);
  for (let y = by0; y <= by1; y++) {
    const ly = (y + 0.5) / SS;
    for (let x = bx0; x <= bx1; x++) {
      const lx = (x + 0.5) / SS;
      // Even-odd ray casting.
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if (yi > ly !== yj > ly && lx < ((xj - xi) * (ly - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      if (inside) px(x, y, c);
    }
  }
}

// Distance from a point to a segment, in logical units.
function distToSeg(pxl: number, pyl: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((pxl - x1) * dx + (pyl - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const qx = x1 + t * dx - pxl;
  const qy = y1 + t * dy - pyl;
  return Math.sqrt(qx * qx + qy * qy);
}

function strokeSegment(x1: number, y1: number, x2: number, y2: number, width: number, c: RGBA): void {
  const r = width / 2;
  const [bx0, by0, bx1, by1] = bbox(Math.min(x1, x2) - r, Math.min(y1, y2) - r, Math.max(x1, x2) + r, Math.max(y1, y2) + r);
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const lx = (x + 0.5) / SS;
      const ly = (y + 0.5) / SS;
      if (distToSeg(lx, ly, x1, y1, x2, y2) <= r) px(x, y, c);
    }
  }
}

function strokePolyline(points: [number, number][], width: number, c: RGBA): void {
  for (let i = 0; i + 1 < points.length; i++) {
    strokeSegment(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1], width, c);
  }
}

// Quadratic bezier stroke, sampled into a polyline.
function strokeQuad(x1: number, y1: number, cx: number, cy: number, x2: number, y2: number, width: number, c: RGBA): void {
  const pts: [number, number][] = [];
  const N = 28;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    pts.push([
      u * u * x1 + 2 * u * t * cx + t * t * x2,
      u * u * y1 + 2 * u * t * cy + t * t * y2,
    ]);
  }
  strokePolyline(pts, width, c);
}

// ---------------------------------------------------------------- PNG

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePng(rgba: Uint8ClampedArray, w: number, h: number): Buffer {
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (1 + w * 4) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Downsample the 2x buffer to 1024x1024 by box averaging.
function downsample(): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = (((y * SS + dy) * IW + (x * SS + dx)) * 4);
          r += buf[i];
          g += buf[i + 1];
          b += buf[i + 2];
          a += buf[i + 3];
        }
      }
      const o = (y * W + x) * 4;
      const n = SS * SS;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

// ---------------------------------------------------------------- drawing

const GOLD = hex("#F3B85E"); // head fur
const GOLD_DARK = hex("#D9963C"); // ears
const GOLD_MID = hex("#EFA94E"); // chest fur
const GOLD_LIGHT = hex("#FAD28A"); // highlights
const CREAM = hex("#FCEFD6"); // muzzle, paws
const BROWN = hex("#2E1A0C"); // eyes
const NOSE = hex("#3A2317"); // nose
const MOUTH = hex("#7A4A26"); // mouth lines
const PINK = hex("#F28B82"); // tongue
const BLUSH = hex("#F49AA0", 0.38); // cheek blush
const RED = hex("#E4574A"); // bandana
const RED_DARK = hex("#C74338"); // bandana knot / edge

function drawBackground(): void {
  // Warm vertical gradient, cream at the top to honey at the bottom.
  const top: RGBA = hex("#FFF8EC");
  const bottom: RGBA = hex("#FFE7BC");
  for (let y = 0; y < IH; y++) {
    const t = y / (IH - 1);
    const r = Math.round(top[0] + (bottom[0] - top[0]) * t);
    const g = Math.round(top[1] + (bottom[1] - top[1]) * t);
    const b = Math.round(top[2] + (bottom[2] - top[2]) * t);
    const row = y * IW * 4;
    for (let x = 0; x < IW; x++) {
      const i = row + x * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = 255;
    }
  }
  // Pale golden glow behind the head.
  softEllipse(512, 470, 430, 420, hex("#FFD98A", 0.55));
  // Soft pastel bokeh, kept clear of the face.
  softEllipse(150, 180, 70, 70, hex("#FFB6C1", 0.28));
  softEllipse(880, 150, 55, 55, hex("#A8D8B9", 0.28));
  softEllipse(905, 700, 80, 80, hex("#FFC9A3", 0.24));
  softEllipse(120, 760, 60, 60, hex("#F9C5D5", 0.24));
  softEllipse(850, 880, 45, 45, hex("#FFE08A", 0.3));
  // Ground shadow under the paws.
  softEllipse(512, 935, 280, 42, hex("#7A4A1F", 0.2));
}

function drawChest(): void {
  // Fluffy chest: overlapping circles so the silhouette reads as fur.
  fillEllipse(512, 830, 305, 215, 0, GOLD_MID);
  fillCircle(300, 880, 90, GOLD_MID);
  fillCircle(724, 880, 90, GOLD_MID);
  fillCircle(380, 950, 70, GOLD_MID);
  fillCircle(512, 965, 75, GOLD_MID);
  fillCircle(644, 950, 70, GOLD_MID);
  // Lighter chest patch.
  fillEllipse(512, 860, 170, 130, 0, hex("#F7C87E"));
}

function drawEar(side: -1 | 1): void {
  const cx = 512 + side * 229;
  const cy = 470;
  // Floppy ear hanging beside the head.
  fillEllipse(cx, cy, 78, 195, side * -18, GOLD_DARK);
  // Inner ear, lighter and set toward the face.
  fillEllipse(cx - side * 12, cy + 10, 48, 150, side * -18, hex("#E8AC55"));
}

function drawHead(): void {
  fillEllipse(512, 465, 258, 228, 0, GOLD);
  // Cheek fluff.
  fillCircle(285, 600, 55, GOLD);
  fillCircle(739, 600, 55, GOLD);
  // Soft side shading and forehead highlight for depth.
  softEllipse(640, 420, 150, 170, hex("#E09E3E", 0.18));
  softEllipse(470, 350, 120, 70, GOLD_LIGHT);
  // Forehead tuft: three little spikes of fur.
  fillPolygon([[478, 260], [496, 222], [510, 256]], GOLD);
  fillPolygon([[502, 256], [518, 216], [534, 256]], GOLD);
  fillPolygon([[526, 256], [544, 224], [558, 260]], GOLD);
}

function drawEye(side: -1 | 1): void {
  const cx = 512 + side * 114;
  const cy = 440;
  // Light patch above the eye, like a golden retriever's brow.
  softEllipse(cx, 382, 44, 18, hex("#FAD28A", 0.8));
  // Big glossy eye.
  fillCircle(cx, cy, 48, BROWN);
  fillCircle(cx - 16, cy - 18, 15, hex("#FFFFFF"));
  fillCircle(cx + 16, cy + 18, 7, hex("#FFFFFF", 0.9));
  // Upper lid arc hugging the top of the eye.
  strokeQuad(cx - 56, cy - 14, cx, cy - 52, cx + 56, cy - 14, 5, hex("#C98A2E"));
  // Three little lashes at the outer top corner.
  const ox = cx + side * 44;
  const oy = cy - 34;
  strokeSegment(ox, oy, ox + side * 16, oy - 14, 6, BROWN);
  strokeSegment(ox + side * 4, oy + 8, ox + side * 20, oy - 2, 6, BROWN);
  strokeSegment(ox - side * 6, oy + 14, ox + side * 12, oy + 12, 6, BROWN);
}

function drawMuzzle(): void {
  fillEllipse(512, 585, 158, 108, 0, CREAM);
  softEllipse(512, 640, 90, 45, hex("#FFF8E6", 0.7));
  // Nose.
  fillEllipse(512, 548, 58, 40, 0, NOSE);
  fillEllipse(495, 535, 14, 9, -20, hex("#FFFFFF", 0.55));
  fillEllipse(488, 552, 9, 6, 0, hex("#1E120A"));
  fillEllipse(536, 552, 9, 6, 0, hex("#1E120A"));
  // Philtrum and smile.
  strokeSegment(512, 585, 512, 612, 7, MOUTH);
  strokeQuad(512, 612, 470, 648, 428, 620, 7, MOUTH);
  strokeQuad(512, 612, 554, 648, 596, 620, 7, MOUTH);
  // Tongue peeking out to one side of the smile, small enough to read as
  // part of the mouth rather than a separate shape — but big enough to be
  // seen at a glance: it is the puppy's clearest "cute" tell.
  fillEllipse(548, 654, 28, 40, -15, PINK);
  strokeSegment(542, 632, 554, 682, 4, hex("#D96A62"));
  // Blush on the cheeks.
  softEllipse(348, 565, 48, 48, BLUSH);
  softEllipse(676, 565, 48, 48, BLUSH);
}

function drawBandana(): void {
  // Triangle hanging from the neck, with a folded top edge.
  fillPolygon(
    [
      [322, 692],
      [702, 692],
      [600, 800],
      [512, 838],
      [424, 800],
    ],
    RED,
  );
  fillPolygon(
    [
      [322, 692],
      [702, 692],
      [690, 716],
      [334, 716],
    ],
    RED_DARK,
  );
  // Polka dots.
  for (const [x, y] of [
    [420, 740],
    [512, 742],
    [604, 740],
    [470, 792],
    [554, 792],
  ] as [number, number][]) {
    fillCircle(x, y, 10, hex("#FFFFFF", 0.9));
  }
  // Knot at the top centre.
  fillCircle(512, 704, 24, RED_DARK);
  fillCircle(504, 696, 7, hex("#FFFFFF", 0.4));
}

function drawPaws(): void {
  for (const side of [-1, 1] as const) {
    const cx = 512 + side * 112;
    fillEllipse(cx, 915, 88, 58, 0, CREAM);
    // Three toe lines, so the paws read as paws rather than slippers.
    strokeSegment(cx - 22, 892, cx - 22, 938, 6, hex("#D9A85C"));
    strokeSegment(cx, 890, cx, 940, 6, hex("#D9A85C"));
    strokeSegment(cx + 22, 892, cx + 22, 938, 6, hex("#D9A85C"));
  }
}

function drawDaisy(): void {
  const cx = 735;
  const cy = 295;
  // Six white petals around a yellow centre, tucked by the right ear.
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const pxc = cx + Math.cos(a) * 24;
    const pyc = cy + Math.sin(a) * 24;
    fillEllipse(pxc, pyc, 15, 28, (a * 180) / Math.PI + 90, hex("#FFFFFF"));
  }
  fillCircle(cx, cy, 14, hex("#FFC93C"));
  fillCircle(cx - 4, cy - 4, 5, hex("#FFE08A"));
}

function draw(): void {
  drawBackground();
  drawChest();
  drawEar(-1);
  drawEar(1);
  drawHead();
  drawEye(-1);
  drawEye(1);
  drawMuzzle();
  drawBandana();
  drawPaws();
  drawDaisy();
}

// ---------------------------------------------------------------- main

function main(): void {
  draw();
  const png = encodePng(downsample(), W, H);
  let out = "/output/entry.png";
  try {
    mkdirSync("/output", { recursive: true });
  } catch {
    mkdirSync("output", { recursive: true });
    out = "output/entry.png";
  }
  writeFileSync(out, png);
  console.log(`wrote ${out} (${png.length} bytes, ${W}x${H})`);
}

main();
