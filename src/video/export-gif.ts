/**
 * A GIF encoder, written out by hand.
 *
 * "Make a GIF" is the most asked-for thing in any browser video tool and
 * there is no browser API for it and no dependency we are allowed to take, so
 * this file is the whole format: median-cut colour quantisation, Floyd-
 * Steinberg dithering, LZW compression and the GIF89a byte layout.
 *
 * The non-obvious decision is a *local* palette per frame rather than one
 * global palette for the whole animation. A global palette is smaller and is
 * what most encoders do, but it needs a pass over every frame before the
 * first byte can be written, which for a video export means decoding
 * everything twice. Per-frame palettes cost a kilobyte a frame and let the
 * encoder stream, and they look better on footage where the colours change.
 */

/* ---------------------------------------------------------------------------
   Bytes
--------------------------------------------------------------------------- */

class ByteWriter {
  private buf: Uint8Array<ArrayBuffer>;
  private len = 0;

  constructor(initial = 1 << 16) {
    this.buf = new Uint8Array(initial);
  }

  private grow(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(v: number): void {
    this.grow(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16(v: number): void {
    this.grow(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >> 8) & 0xff;
  }

  bytes(src: Uint8Array): void {
    this.grow(src.length);
    this.buf.set(src, this.len);
    this.len += src.length;
  }

  ascii(s: string): void {
    this.grow(s.length);
    for (let i = 0; i < s.length; i++) this.buf[this.len++] = s.charCodeAt(i) & 0xff;
  }

  take(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.len);
  }
}

/* ---------------------------------------------------------------------------
   Median-cut quantisation

   Pixels are histogrammed into a 32x32x32 cube first. Working on at most
   32768 bins instead of two million pixels is what makes this fast enough to
   run per frame; the 8-bit sums kept alongside each bin mean the palette
   entries are still true averages of the original colours, not of the
   5-bit bin centres.
--------------------------------------------------------------------------- */

const BINS = 32768; // 32^3

type Bin = { id: number; count: number; r: number; g: number; b: number };

function histogram(rgba: Uint8ClampedArray): Bin[] {
  const count = new Uint32Array(BINS);
  const sr = new Float64Array(BINS);
  const sg = new Float64Array(BINS);
  const sb = new Float64Array(BINS);

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const id = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    count[id]++;
    sr[id] += r;
    sg[id] += g;
    sb[id] += b;
  }

  const bins: Bin[] = [];
  for (let id = 0; id < BINS; id++) {
    const n = count[id];
    if (n === 0) continue;
    bins.push({ id, count: n, r: sr[id] / n, g: sg[id] / n, b: sb[id] / n });
  }
  return bins;
}

type Box = { lo: number; hi: number };

function boxStats(bins: Bin[], box: Box) {
  let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0, total = 0;
  for (let i = box.lo; i < box.hi; i++) {
    const p = bins[i];
    if (p.r < rmin) rmin = p.r;
    if (p.r > rmax) rmax = p.r;
    if (p.g < gmin) gmin = p.g;
    if (p.g > gmax) gmax = p.g;
    if (p.b < bmin) bmin = p.b;
    if (p.b > bmax) bmax = p.b;
    total += p.count;
  }
  // Green is weighted because the eye resolves it best; splitting on raw
  // ranges alone gives too many near-identical blues.
  const dr = (rmax - rmin) * 0.30;
  const dg = (gmax - gmin) * 0.59;
  const db = (bmax - bmin) * 0.11;
  const axis = dr >= dg && dr >= db ? 0 : dg >= db ? 1 : 2;
  return { axis, spread: Math.max(dr, dg, db), total };
}

/** Returns a packed RGB palette, 3 bytes per entry, 1..maxColors entries. */
export function medianCutPalette(rgba: Uint8ClampedArray, maxColors: number): Uint8Array {
  const bins = histogram(rgba);
  if (bins.length === 0) return new Uint8Array([0, 0, 0]);

  const boxes: Box[] = [{ lo: 0, hi: bins.length }];
  while (boxes.length < maxColors) {
    // Split the box with the widest perceptual spread that still holds more
    // than one bin; stop when every box is a single colour.
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.hi - b.lo < 2) continue;
      const s = boxStats(bins, b);
      const score = s.spread * Math.cbrt(s.total);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) break;

    const box = boxes[best];
    const { axis, total } = boxStats(bins, box);
    const slice = bins.slice(box.lo, box.hi);
    slice.sort((p, q) => (axis === 0 ? p.r - q.r : axis === 1 ? p.g - q.g : p.b - q.b));
    for (let i = 0; i < slice.length; i++) bins[box.lo + i] = slice[i];

    // Cut at the weighted median so both halves carry a similar number of
    // pixels, not a similar number of distinct colours.
    let acc = 0;
    let cut = box.lo + 1;
    for (let i = box.lo; i < box.hi - 1; i++) {
      acc += bins[i].count;
      if (acc * 2 >= total) {
        cut = i + 1;
        break;
      }
      cut = i + 1;
    }
    const hi = box.hi;
    box.hi = cut;
    boxes.push({ lo: cut, hi });
  }

  const palette = new Uint8Array(boxes.length * 3);
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    let n = 0, r = 0, g = 0, b = 0;
    for (let j = box.lo; j < box.hi; j++) {
      const p = bins[j];
      n += p.count;
      r += p.r * p.count;
      g += p.g * p.count;
      b += p.b * p.count;
    }
    const k = n > 0 ? n : 1;
    palette[i * 3] = Math.round(r / k);
    palette[i * 3 + 1] = Math.round(g / k);
    palette[i * 3 + 2] = Math.round(b / k);
  }
  return palette;
}

/* ---------------------------------------------------------------------------
   Dithering
--------------------------------------------------------------------------- */

function nearestIndex(
  palette: Uint8Array,
  cache: Int16Array,
  r: number,
  g: number,
  b: number,
): number {
  const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  const hit = cache[key];
  if (hit >= 0) return hit;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < palette.length; i += 3) {
    const dr = r - palette[i];
    const dg = g - palette[i + 1];
    const db = b - palette[i + 2];
    // Same luminance weighting as the box split, for the same reason.
    const d = dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11;
    if (d < bestD) {
      bestD = d;
      best = i / 3;
    }
  }
  cache[key] = best;
  return best;
}

/**
 * Map RGBA to palette indices with Floyd-Steinberg error diffusion.
 *
 * Error is kept in float buffers for two rows only, and the serpentine scan
 * direction is deliberately *not* used: GIF's LZW compresses runs, and
 * alternating the scan direction breaks the horizontal runs that make a
 * dithered GIF compress at all.
 */
export function ditherToIndices(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: Uint8Array,
  strength: number,
): Uint8Array {
  const out = new Uint8Array(width * height);
  const cache = new Int16Array(BINS).fill(-1);
  const cur = new Float32Array(width * 3 + 6);
  const next = new Float32Array(width * 3 + 6);
  const k = Math.max(0, Math.min(1, strength));

  for (let y = 0; y < height; y++) {
    next.fill(0);
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const ci = x * 3;
      const r = Math.max(0, Math.min(255, rgba[si] + cur[ci]));
      const g = Math.max(0, Math.min(255, rgba[si + 1] + cur[ci + 1]));
      const b = Math.max(0, Math.min(255, rgba[si + 2] + cur[ci + 2]));
      const idx = nearestIndex(palette, cache, Math.round(r), Math.round(g), Math.round(b));
      out[y * width + x] = idx;

      const er = (r - palette[idx * 3]) * k;
      const eg = (g - palette[idx * 3 + 1]) * k;
      const eb = (b - palette[idx * 3 + 2]) * k;

      if (x + 1 < width) {
        cur[ci + 3] += er * 7 / 16;
        cur[ci + 4] += eg * 7 / 16;
        cur[ci + 5] += eb * 7 / 16;
      }
      if (x > 0) {
        next[ci - 3] += er * 3 / 16;
        next[ci - 2] += eg * 3 / 16;
        next[ci - 1] += eb * 3 / 16;
      }
      next[ci] += er * 5 / 16;
      next[ci + 1] += eg * 5 / 16;
      next[ci + 2] += eb * 5 / 16;
      if (x + 1 < width) {
        next[ci + 3] += er / 16;
        next[ci + 4] += eg / 16;
        next[ci + 5] += eb / 16;
      }
    }
    cur.set(next);
  }
  return out;
}

/** No dithering: straight nearest-colour. Cheaper and better for flat graphics. */
export function mapToIndices(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(width * height);
  const cache = new Int16Array(BINS).fill(-1);
  for (let i = 0, p = 0; p < out.length; i += 4, p++) {
    out[p] = nearestIndex(palette, cache, rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   LZW

   Codes are packed least-significant-bit first and flushed into 255-byte
   sub-blocks. The code size grows one bit at a time up to 12; when the table
   fills at 4096 entries the encoder emits a Clear and starts over, which is
   what every decoder expects and what keeps a long animation from degrading.
--------------------------------------------------------------------------- */

const lzwTable = new Int32Array(4096 * 256);

function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array<ArrayBuffer> {
  const out = new ByteWriter(indices.length >> 1 || 256);
  const block = new Uint8Array(255);
  let blockLen = 0;

  const flushBlock = (): void => {
    if (blockLen === 0) return;
    out.u8(blockLen);
    out.bytes(block.subarray(0, blockLen));
    blockLen = 0;
  };
  const pushByte = (b: number): void => {
    block[blockLen++] = b;
    if (blockLen === 255) flushBlock();
  };

  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = clearCode + 2;

  let acc = 0;
  let accBits = 0;
  const emit = (code: number): void => {
    acc |= code << accBits;
    accBits += codeSize;
    while (accBits >= 8) {
      pushByte(acc & 0xff);
      acc >>= 8;
      accBits -= 8;
    }
  };

  // key = prefix * 256 + symbol, which fits comfortably in a JS number and
  // keeps the table a single flat Int32Array rather than a Map. It is 4 MB,
  // so it is allocated once for the module and cleared per frame instead of
  // handing the collector a fresh one several hundred times.
  const table = lzwTable;
  table.fill(-1);

  emit(clearCode);
  if (indices.length === 0) {
    emit(eoiCode);
    while (accBits > 0) {
      pushByte(acc & 0xff);
      acc >>= 8;
      accBits -= 8;
    }
    flushBlock();
    out.u8(0);
    return out.take();
  }

  let code = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = code * 256 + k;
    const found = table[key];
    if (found >= 0) {
      code = found;
      continue;
    }
    emit(code);
    if (nextCode === 4096) {
      emit(clearCode);
      table.fill(-1);
      nextCode = clearCode + 2;
      codeSize = minCodeSize + 1;
    } else {
      if (nextCode >= 1 << codeSize && codeSize < 12) codeSize++;
      table[key] = nextCode++;
    }
    code = k;
  }
  emit(code);
  emit(eoiCode);
  while (accBits > 0) {
    pushByte(acc & 0xff);
    acc >>= 8;
    accBits -= 8;
  }
  flushBlock();
  out.u8(0); // block terminator
  return out.take();
}

/* ---------------------------------------------------------------------------
   The file
--------------------------------------------------------------------------- */

export type GifOptions = {
  width: number;
  height: number;
  /** 0 means loop forever, which is what everyone expects from a GIF. */
  loop?: number;
  /** Palette entries per frame, 2..256. Fewer is smaller and blockier. */
  colors?: number;
  /** 0 = no dithering, 1 = full Floyd-Steinberg. */
  dither?: number;
};

export class GifEncoder {
  readonly width: number;
  readonly height: number;

  private out = new ByteWriter();
  private colors: number;
  private dither: number;
  private finished = false;

  constructor(opts: GifOptions) {
    this.width = Math.max(1, Math.round(opts.width));
    this.height = Math.max(1, Math.round(opts.height));
    this.colors = Math.max(2, Math.min(256, Math.round(opts.colors ?? 256)));
    this.dither = opts.dither ?? 1;

    this.out.ascii("GIF89a");
    this.out.u16(this.width);
    this.out.u16(this.height);
    // No global colour table; 8-bit colour resolution.
    this.out.u8(0x70);
    this.out.u8(0); // background colour index
    this.out.u8(0); // pixel aspect ratio: square

    const loop = opts.loop ?? 0;
    this.out.u8(0x21);
    this.out.u8(0xff);
    this.out.u8(11);
    this.out.ascii("NETSCAPE2.0");
    this.out.u8(3);
    this.out.u8(1);
    this.out.u16(loop);
    this.out.u8(0);
  }

  /** `delayCs` is hundredths of a second, the only unit GIF has. */
  addFrame(rgba: Uint8ClampedArray, delayCs: number): void {
    if (this.finished) throw new Error("This GIF has already been finished.");
    const { width, height } = this;

    const palette = medianCutPalette(rgba, this.colors);
    const entries = palette.length / 3;
    let bits = 1;
    while (1 << bits < entries) bits++;
    if (bits > 8) bits = 8;
    const tableSize = 1 << bits;

    const indices =
      this.dither > 0
        ? ditherToIndices(rgba, width, height, palette, this.dither)
        : mapToIndices(rgba, width, height, palette);

    // Graphic control extension: disposal 1 ("leave in place"), no transparency.
    this.out.u8(0x21);
    this.out.u8(0xf9);
    this.out.u8(4);
    this.out.u8(0x04);
    // Browsers treat a delay of 0 or 1 as "as fast as possible", which is not
    // the same as the frame rate asked for, so 2 cs is the floor.
    this.out.u16(Math.max(2, Math.round(delayCs)));
    this.out.u8(0); // transparent colour index, unused
    this.out.u8(0);

    // Image descriptor, full frame, with a local colour table.
    this.out.u8(0x2c);
    this.out.u16(0);
    this.out.u16(0);
    this.out.u16(width);
    this.out.u16(height);
    this.out.u8(0x80 | (bits - 1));

    const table = new Uint8Array(tableSize * 3);
    table.set(palette.subarray(0, Math.min(palette.length, table.length)));
    this.out.bytes(table);

    const minCodeSize = Math.max(2, bits);
    this.out.u8(minCodeSize);
    this.out.bytes(lzwEncode(indices, minCodeSize));
  }

  finish(): Blob {
    if (!this.finished) {
      this.out.u8(0x3b); // trailer
      this.finished = true;
    }
    return new Blob([this.out.take()], { type: "image/gif" });
  }
}
