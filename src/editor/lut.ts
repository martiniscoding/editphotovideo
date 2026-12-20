/**
 * .cube colour lookup tables.
 *
 * The filter section ships a fixed set of presets, but colourists trade LUTs
 * as `.cube` files, so "upload a LUT" has to work with whatever a stranger
 * downloaded off the internet. That means two jobs:
 *
 *  - parse the Adobe/IRIDAS `.cube` text form strictly, and fail with a
 *    sentence a person can read rather than crashing or, worse, quietly
 *    producing a wrong picture;
 *  - apply the table fast enough to feel live. `applyLut` works straight on
 *    the `Uint8ClampedArray` behind an ImageData, allocates nothing per pixel
 *    and hoists every term it can, the same way the tone pass in `pixel.ts`
 *    does its CPU fallback.
 *
 * `lutToAtlas` exists so the GPU path can come later without touching the
 * parser: it flattens a 3D table into the 2D tile sheet a WebGL texture wants.
 */

/**
 * A 3D table. `data` holds `size^3` RGB triples of floats.
 *
 * ORDER: red varies fastest, then green, then blue — the order the `.cube`
 * spec writes its rows in, kept as-is so parsing is a straight copy:
 *
 *   data[((r + size * (g + size * b)) * 3) + channel]
 *
 * Getting this backwards swaps the red and blue axes, which looks plausible
 * on a grey ramp and wildly wrong on skin, so it is worth stating twice.
 */
export type Lut3d = {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  data: Float32Array;
};

/**
 * A 1D table: `size` RGB triples, one per input level, each channel looked up
 * independently.
 *
 * A 1D LUT has a single input axis, so the pairs here are
 * `[input, output]` rather than per-channel: `domainMin = [inMin, outMin]`
 * and `domainMax = [inMax, outMax]`. The output half is `0..1` unless a file
 * says otherwise (no current writer does), so it is an identity in practice
 * and is kept only so a future `.cube` dialect has somewhere to land.
 */
export type Lut1d = {
  title: string;
  size: number;
  domainMin: [number, number];
  domainMax: [number, number];
  data: Float32Array;
};

export type Lut = Lut3d | Lut1d;

/** Thrown for every rejected file. The message is shown to the user as-is. */
export class LutParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LutParseError";
  }
}

export function isLut3d(lut: Lut): lut is Lut3d {
  return lut.domainMin.length === 3;
}

/* ---------------------------------------------------------------------------
   Parsing
--------------------------------------------------------------------------- */

/** Sane bounds. Real 3D LUTs are 17, 25, 33 or 64; 1D ones up to 65536. */
const MIN_SIZE = 2;
const MAX_SIZE_3D = 256;
const MAX_SIZE_1D = 65536;

/** Reject a text blob far too large to be a LUT before reading it. */
const MAX_BYTES = 128 * 1024 * 1024;

function num(token: string, line: number, what: string): number {
  // `Number("")` is 0 and `Number("0x10")` is 16, so screen the shape first.
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(token)) {
    throw new LutParseError(
      `Line ${line}: ${what} should be a number, found "${token.slice(0, 24)}".`,
    );
  }
  const v = Number(token);
  if (!Number.isFinite(v)) {
    throw new LutParseError(`Line ${line}: ${what} is not a finite number.`);
  }
  return v;
}

function triple(parts: string[], line: number, what: string): [number, number, number] {
  if (parts.length !== 3) {
    throw new LutParseError(`Line ${line}: ${what} needs exactly 3 numbers, found ${parts.length}.`);
  }
  return [num(parts[0], line, what), num(parts[1], line, what), num(parts[2], line, what)];
}

function parseTitle(rest: string, line: number): string {
  const m = /^"([^"]*)"\s*$/.exec(rest.trim());
  if (m) return m[1];
  // Some writers omit the quotes. Take the rest of the line rather than
  // rejecting a file over cosmetics.
  const bare = rest.trim();
  if (!bare) throw new LutParseError(`Line ${line}: TITLE is empty.`);
  return bare;
}

/**
 * Parse `.cube` text. Throws {@link LutParseError} with a human-readable
 * message on anything malformed.
 */
export function parseCube(text: string): Lut {
  if (typeof text !== "string" || text.length === 0) {
    throw new LutParseError("The file is empty.");
  }
  // A binary file dropped in by mistake: bail before spraying nonsense at the
  // user in an error message.
  if (text.indexOf("\u0000") !== -1) {
    throw new LutParseError("This does not look like a .cube text file (it contains binary data).");
  }

  const lines = text.split(/\r\n|\r|\n/);

  let title = "";
  let size3d = -1;
  let size1d = -1;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  let sawDomainMin = false;
  let sawDomainMax = false;
  let inputRange: [number, number] | null = null;

  let data: Float32Array | null = null;
  let expected = 0; // number of rows the declared size demands
  let rows = 0;
  let write = 0;

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const lineNo = li + 1;
    // `#` only starts a comment; some files append one after a keyword, so
    // cut at the first one.
    const hash = raw.indexOf("#");
    const line = (hash === -1 ? raw : raw.slice(0, hash)).trim();
    if (!line) continue;

    const sp = line.search(/\s/);
    const head = (sp === -1 ? line : line.slice(0, sp)).toUpperCase();
    const rest = sp === -1 ? "" : line.slice(sp + 1);
    const parts = rest.trim() ? rest.trim().split(/\s+/) : [];

    switch (head) {
      case "TITLE":
        title = parseTitle(rest, lineNo);
        continue;

      case "LUT_3D_SIZE":
      case "LUT_1D_SIZE": {
        const is3d = head === "LUT_3D_SIZE";
        if (size3d >= 0 || size1d >= 0) {
          throw new LutParseError(
            `Line ${lineNo}: the file declares more than one LUT size. A .cube file is either 1D or 3D, not both.`,
          );
        }
        if (parts.length !== 1) {
          throw new LutParseError(`Line ${lineNo}: ${head} needs exactly one number.`);
        }
        const n = num(parts[0], lineNo, head);
        if (!Number.isInteger(n)) {
          throw new LutParseError(`Line ${lineNo}: ${head} must be a whole number, found ${n}.`);
        }
        const max = is3d ? MAX_SIZE_3D : MAX_SIZE_1D;
        if (n < MIN_SIZE || n > max) {
          throw new LutParseError(
            `Line ${lineNo}: ${head} is ${n}, outside the supported range ${MIN_SIZE}–${max}.`,
          );
        }
        if (is3d) size3d = n;
        else size1d = n;
        expected = is3d ? n * n * n : n;
        // Allocate once, up front: the rows stream straight into it, so a
        // corrupt file with a billion rows cannot balloon memory.
        data = new Float32Array(expected * 3);
        continue;
      }

      case "DOMAIN_MIN":
        domainMin = triple(parts, lineNo, "DOMAIN_MIN");
        sawDomainMin = true;
        continue;

      case "DOMAIN_MAX":
        domainMax = triple(parts, lineNo, "DOMAIN_MAX");
        sawDomainMax = true;
        continue;

      case "LUT_1D_INPUT_RANGE":
      case "LUT_3D_INPUT_RANGE": {
        // A Resolve extension; two numbers, same meaning as DOMAIN_MIN/MAX.
        if (parts.length !== 2) {
          throw new LutParseError(`Line ${lineNo}: ${head} needs exactly 2 numbers.`);
        }
        inputRange = [num(parts[0], lineNo, head), num(parts[1], lineNo, head)];
        continue;
      }

      default:
        break;
    }

    // Anything else must be a data row. A leading letter here means a keyword
    // we do not know, which is likelier a broken file than a new dialect.
    if (/^[A-Za-z_]/.test(line)) {
      throw new LutParseError(`Line ${lineNo}: unrecognised keyword "${head.slice(0, 24)}".`);
    }
    if (!data) {
      throw new LutParseError(
        `Line ${lineNo}: table values appear before LUT_1D_SIZE or LUT_3D_SIZE.`,
      );
    }
    const vals = line.split(/\s+/);
    if (vals.length !== 3) {
      throw new LutParseError(
        `Line ${lineNo}: each table row needs 3 numbers, found ${vals.length}.`,
      );
    }
    if (rows >= expected) {
      throw new LutParseError(
        `The table has more rows than its declared size allows (expected ${expected}).`,
      );
    }
    data[write] = num(vals[0], lineNo, "a table value");
    data[write + 1] = num(vals[1], lineNo, "a table value");
    data[write + 2] = num(vals[2], lineNo, "a table value");
    write += 3;
    rows++;
  }

  if (!data) {
    throw new LutParseError(
      "No LUT_3D_SIZE or LUT_1D_SIZE line found — this is not a .cube lookup table.",
    );
  }
  if (rows !== expected) {
    throw new LutParseError(
      `The table is incomplete: expected ${expected} rows, found ${rows}.`,
    );
  }

  if (inputRange) {
    // An explicit input range wins unless DOMAIN_* was spelled out too.
    if (!sawDomainMin) domainMin = [inputRange[0], inputRange[0], inputRange[0]];
    if (!sawDomainMax) domainMax = [inputRange[1], inputRange[1], inputRange[1]];
  }
  for (let c = 0; c < 3; c++) {
    if (!(domainMax[c] > domainMin[c])) {
      throw new LutParseError(
        `DOMAIN_MAX must be greater than DOMAIN_MIN on every channel (channel ${c}: ${domainMin[c]} → ${domainMax[c]}).`,
      );
    }
  }

  if (size3d >= 0) {
    return { title, size: size3d, domainMin, domainMax, data };
  }
  return {
    title,
    size: size1d,
    domainMin: [domainMin[0], 0],
    domainMax: [domainMax[0], 1],
    data,
  };
}

/** Read a dropped file and parse it. */
export async function loadCube(file: Blob): Promise<Lut> {
  if (file.size > MAX_BYTES) {
    throw new LutParseError(
      `That file is ${Math.round(file.size / 1048576)} MB — too large to be a .cube LUT.`,
    );
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new LutParseError("The file could not be read.");
  }
  return parseCube(text);
}

/* ---------------------------------------------------------------------------
   Applying
--------------------------------------------------------------------------- */

/**
 * Apply `lut` to `data` in place. `amount` (0..1, default 1) blends against
 * the original pixel, which is what the intensity slider drives. Alpha is
 * left exactly as it was.
 */
export function applyLut(data: ImageData, lut: Lut, amount = 1): void {
  const k = amount < 0 ? 0 : amount > 1 ? 1 : amount;
  if (k === 0) return;
  if (isLut3d(lut)) apply3d(data.data, lut, k);
  else apply1d(data.data, lut, k);
}

function apply3d(d: Uint8ClampedArray, lut: Lut3d, k: number): void {
  const L = lut.data;
  const N = lut.size;
  const last = N - 1;
  const sy = N * 3; // one step along green
  const sz = N * N * 3; // one step along blue
  const [dnR, dnG, dnB] = lut.domainMin;
  const [dxR, dxG, dxB] = lut.domainMax;
  // Byte -> lattice coordinate, folded into a single multiply per channel.
  const mR = last / ((dxR - dnR) * 255);
  const mG = last / ((dxG - dnG) * 255);
  const mB = last / ((dxB - dnB) * 255);
  const oR = (-dnR * last) / (dxR - dnR);
  const oG = (-dnG * last) / (dxG - dnG);
  const oB = (-dnB * last) / (dxB - dnB);

  // Flat regions and repeated colours are extremely common in real photos
  // (and in anything with a sky), so remembering the previous pixel skips a
  // lot of eight-tap interpolation for one integer compare.
  let pr = -1;
  let pg = -1;
  let pb = -1;
  let qr = 0;
  let qg = 0;
  let qb = 0;

  for (let i = 0; i < d.length; i += 4) {
    const br = d[i];
    const bg = d[i + 1];
    const bb = d[i + 2];
    if (br === pr && bg === pg && bb === pb) {
      d[i] = qr;
      d[i + 1] = qg;
      d[i + 2] = qb;
      continue;
    }
    pr = br;
    pg = bg;
    pb = bb;

    let x = br * mR + oR;
    let y = bg * mG + oG;
    let z = bb * mB + oB;
    // Out-of-domain inputs clamp to the edge of the table rather than reading
    // past it; that is what every grading app does with an under-ranged LUT.
    x = x < 0 ? 0 : x > last ? last : x;
    y = y < 0 ? 0 : y > last ? last : y;
    z = z < 0 ? 0 : z > last ? last : z;

    const x0 = x | 0;
    const y0 = y | 0;
    const z0 = z | 0;
    const fx = x - x0;
    const fy = y - y0;
    const fz = z - z0;
    const dx = x0 < last ? 3 : 0;
    const dy = y0 < last ? sy : 0;
    const dz = z0 < last ? sz : 0;

    // R fastest, then G, then B — see the note on Lut3d.
    const p000 = (x0 + N * (y0 + N * z0)) * 3;
    const p100 = p000 + dx;
    const p010 = p000 + dy;
    const p110 = p010 + dx;
    const p001 = p000 + dz;
    const p101 = p001 + dx;
    const p011 = p001 + dy;
    const p111 = p011 + dx;

    // Trilinear. Nearest-neighbour banded visibly on skin tones, so all eight
    // corners get read; unrolled per channel to keep the inner loop flat.
    let a = L[p000] + (L[p100] - L[p000]) * fx;
    let b = L[p010] + (L[p110] - L[p010]) * fx;
    const c0r = a + (b - a) * fy;
    a = L[p001] + (L[p101] - L[p001]) * fx;
    b = L[p011] + (L[p111] - L[p011]) * fx;
    const outR = c0r + (a + (b - a) * fy - c0r) * fz;

    a = L[p000 + 1] + (L[p100 + 1] - L[p000 + 1]) * fx;
    b = L[p010 + 1] + (L[p110 + 1] - L[p010 + 1]) * fx;
    const c0g = a + (b - a) * fy;
    a = L[p001 + 1] + (L[p101 + 1] - L[p001 + 1]) * fx;
    b = L[p011 + 1] + (L[p111 + 1] - L[p011 + 1]) * fx;
    const outG = c0g + (a + (b - a) * fy - c0g) * fz;

    a = L[p000 + 2] + (L[p100 + 2] - L[p000 + 2]) * fx;
    b = L[p010 + 2] + (L[p110 + 2] - L[p010 + 2]) * fx;
    const c0b = a + (b - a) * fy;
    a = L[p001 + 2] + (L[p101 + 2] - L[p001 + 2]) * fx;
    b = L[p011 + 2] + (L[p111 + 2] - L[p011 + 2]) * fx;
    const outB = c0b + (a + (b - a) * fy - c0b) * fz;

    // Blend in bytes so the identity LUT at any amount is a no-op.
    qr = br + (outR * 255 - br) * k;
    qg = bg + (outG * 255 - bg) * k;
    qb = bb + (outB * 255 - bb) * k;
    qr = qr < 0 ? 0 : qr > 255 ? 255 : qr + 0.5;
    qg = qg < 0 ? 0 : qg > 255 ? 255 : qg + 0.5;
    qb = qb < 0 ? 0 : qb > 255 ? 255 : qb + 0.5;
    qr |= 0;
    qg |= 0;
    qb |= 0;
    d[i] = qr;
    d[i + 1] = qg;
    d[i + 2] = qb;
  }
}

function apply1d(d: Uint8ClampedArray, lut: Lut1d, k: number): void {
  const L = lut.data;
  const N = lut.size;
  const last = N - 1;
  const lo = lut.domainMin[0];
  const hi = lut.domainMax[0];
  const m = last / ((hi - lo) * 255);
  const o = (-lo * last) / (hi - lo);

  // A 1D LUT is three independent 256-entry curves once the domain is fixed,
  // so bake them and the blend into tables: one lookup per channel per pixel.
  const tr = new Uint8ClampedArray(256);
  const tg = new Uint8ClampedArray(256);
  const tb = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let t = v * m + o;
    t = t < 0 ? 0 : t > last ? last : t;
    const i0 = t | 0;
    const f = t - i0;
    const i1 = i0 < last ? i0 + 1 : i0;
    const a0 = i0 * 3;
    const a1 = i1 * 3;
    // Uint8ClampedArray clamps and rounds on assignment, so no extra maths.
    tr[v] = v + ((L[a0] + (L[a1] - L[a0]) * f) * 255 - v) * k;
    tg[v] = v + ((L[a0 + 1] + (L[a1 + 1] - L[a0 + 1]) * f) * 255 - v) * k;
    tb[v] = v + ((L[a0 + 2] + (L[a1 + 2] - L[a0 + 2]) * f) * 255 - v) * k;
  }
  for (let i = 0; i < d.length; i += 4) {
    d[i] = tr[d[i]];
    d[i + 1] = tg[d[i + 1]];
    d[i + 2] = tb[d[i + 2]];
  }
}

/* ---------------------------------------------------------------------------
   GPU-ready atlas
--------------------------------------------------------------------------- */

/**
 * Flatten a 3D LUT into a 2D tile sheet, the shape a WebGL2 texture wants
 * when `TEXTURE_3D` is not worth the plumbing.
 *
 * One tile per blue slice, laid out left-to-right then top-to-bottom; inside
 * a tile, x is red and y is green. A shader reads two neighbouring tiles and
 * mixes them to get the blue axis, with the hardware's bilinear filtering
 * covering red and green.
 */
export function lutToAtlas(lut: Lut3d): {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  tilesPerRow: number;
} {
  const N = lut.size;
  const tilesPerRow = Math.ceil(Math.sqrt(N));
  const tileRows = Math.ceil(N / tilesPerRow);
  const width = tilesPerRow * N;
  const height = tileRows * N;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const L = lut.data;

  for (let b = 0; b < N; b++) {
    const tx = (b % tilesPerRow) * N;
    const ty = ((b / tilesPerRow) | 0) * N;
    for (let g = 0; g < N; g++) {
      let src = (N * (g + N * b)) * 3;
      let dst = ((ty + g) * width + tx) * 4;
      for (let r = 0; r < N; r++) {
        pixels[dst] = L[src] * 255;
        pixels[dst + 1] = L[src + 1] * 255;
        pixels[dst + 2] = L[src + 2] * 255;
        pixels[dst + 3] = 255;
        src += 3;
        dst += 4;
      }
    }
  }
  // Tiles past the last blue slice stay transparent black; a shader never
  // samples them, and leaving them cheap beats padding the texture.
  return { width, height, pixels, tilesPerRow };
}

/* ---------------------------------------------------------------------------
   Preview
--------------------------------------------------------------------------- */

/**
 * A swatch strip: a neutral black-to-white ramp with the LUT applied, which
 * is enough to show at a glance whether a file warms, cools, crushes or fades
 * the picture. Cheap enough to render for every LUT in a list.
 */
export function lutPreviewStrip(lut: Lut, width = 256, height = 24): ImageData {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const img = new ImageData(w, h);
  const d = img.data;
  const denom = w > 1 ? w - 1 : 1;
  // Build one row, apply the LUT to it, then copy it down: the LUT maths runs
  // `w` times instead of `w * h` times.
  for (let x = 0; x < w; x++) {
    const v = (x / denom) * 255;
    const i = x * 4;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }
  const row = new ImageData(d.slice(0, w * 4), w, 1);
  applyLut(row, lut, 1);
  for (let y = 0; y < h; y++) {
    d.set(row.data, y * w * 4);
  }
  return img;
}
