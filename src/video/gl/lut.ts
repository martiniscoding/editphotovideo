/**
 * 3D colour lookup tables: reading `.cube` files, and a shelf of film-style
 * looks built in code.
 *
 * The looks are generated rather than shipped as data for one reason — size.
 * A dozen 33-cube `.cube` files is about 4 MB of text; the same dozen as
 * functions evaluated into 17-cubes at first use is a few kilobytes of source
 * and about 60 KB of Float32Array that only exists once a user clicks the
 * thumbnail. On a static site with no server, every byte is a byte the user
 * waits for.
 *
 * 17 is the right cube size for a *smooth* look: a LUT is trilinearly
 * interpolated, so the only thing a bigger cube buys is accuracy in the
 * corners where the curve bends hardest, and these curves do not bend hard.
 * A LUT a user uploads can be any size and is kept exactly as written.
 *
 * ORDER, stated plainly because getting it backwards looks plausible on a
 * grey ramp and wrong on skin: red varies fastest, then green, then blue.
 *
 *   data[((r + size * (g + size * b)) * 3) + channel]
 *
 * That is the order `.cube` writes its rows in and the order `texImage3D`
 * wants, so parsing is a straight copy and uploading is too.
 */

export type LutData = { size: number; data: Float32Array };

/* ---------------------------------------------------------------------------
   .cube parsing
--------------------------------------------------------------------------- */

/**
 * Parse an Adobe/IRIDAS `.cube` file.
 *
 * Returns null rather than throwing, for anything malformed: this is reached
 * from a file drop, and the caller's job is to show "that file didn't look
 * like a LUT", not to catch an exception out of a React event handler.
 *
 * A 1D table is expanded into a 3D one so that everything downstream — the
 * sampler, the strength mix, the persistence layer — only ever deals with one
 * shape. A 1D LUT is a per-channel curve, which is exactly a separable 3D
 * table, so nothing is lost by the expansion beyond memory we can spare.
 */
export function parseCubeLut(text: string): LutData | null {
  let size3 = 0;
  let size1 = 0;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  const values: number[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;

    const upper = line.toUpperCase();
    if (upper.startsWith("TITLE")) continue;
    if (upper.startsWith("LUT_3D_SIZE")) {
      size3 = Number.parseInt(line.slice(11).trim(), 10);
      continue;
    }
    if (upper.startsWith("LUT_1D_SIZE")) {
      size1 = Number.parseInt(line.slice(11).trim(), 10);
      continue;
    }
    if (upper.startsWith("DOMAIN_MIN")) {
      const n = numbers(line.slice(10));
      if (n.length >= 3) domainMin = [n[0], n[1], n[2]];
      continue;
    }
    if (upper.startsWith("DOMAIN_MAX")) {
      const n = numbers(line.slice(10));
      if (n.length >= 3) domainMax = [n[0], n[1], n[2]];
      continue;
    }
    if (upper.startsWith("LUT_3D_INPUT_RANGE") || upper.startsWith("LUT_1D_INPUT_RANGE")) {
      const n = numbers(line.slice(18));
      if (n.length >= 2) {
        domainMin = [n[0], n[0], n[0]];
        domainMax = [n[1], n[1], n[1]];
      }
      continue;
    }

    const n = numbers(line);
    if (n.length < 3) return null; // a data line is three floats, or it is junk
    values.push(n[0], n[1], n[2]);
  }

  if (size3 > 1) {
    if (!Number.isFinite(size3) || size3 > 128) return null;
    if (values.length !== size3 * size3 * size3 * 3) return null;
    return remapDomain({ size: size3, data: Float32Array.from(values) }, domainMin, domainMax);
  }

  if (size1 > 1) {
    if (!Number.isFinite(size1) || size1 > 65536) return null;
    if (values.length !== size1 * 3) return null;
    return remapDomain(expand1dTo3d(size1, values), domainMin, domainMax);
  }

  return null;
}

function numbers(s: string): number[] {
  const out: number[] = [];
  for (const part of s.trim().split(/\s+/)) {
    if (part === "") continue;
    const v = Number(part);
    if (!Number.isFinite(v)) return [];
    out.push(v);
  }
  return out;
}

/** A per-channel curve is a separable 3D table; sample it on a 33-cube. */
function expand1dTo3d(size1: number, curve: number[]): LutData {
  const size = 33;
  const data = new Float32Array(size * size * size * 3);
  const sample = (channel: number, t: number) => {
    const x = Math.min(size1 - 1, Math.max(0, t * (size1 - 1)));
    const i = Math.floor(x);
    const j = Math.min(size1 - 1, i + 1);
    const f = x - i;
    return curve[i * 3 + channel] * (1 - f) + curve[j * 3 + channel] * f;
  };
  let o = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        data[o++] = sample(0, r / (size - 1));
        data[o++] = sample(1, g / (size - 1));
        data[o++] = sample(2, b / (size - 1));
      }
    }
  }
  return { size, data };
}

/**
 * The shader always feeds the cube a 0..1 input. A file that declares another
 * domain is resampled onto 0..1 here, once, rather than carrying the domain
 * through to a pair of extra uniforms that every other LUT would ignore.
 */
function remapDomain(lut: LutData, min: number[], max: number[]): LutData | null {
  const unit =
    min[0] === 0 && min[1] === 0 && min[2] === 0 && max[0] === 1 && max[1] === 1 && max[2] === 1;
  if (unit) return lut;
  if (max[0] <= min[0] || max[1] <= min[1] || max[2] <= min[2]) return null;

  const { size } = lut;
  const out = new Float32Array(size * size * size * 3);
  let o = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const u = (r / (size - 1) - min[0]) / (max[0] - min[0]);
        const v = (g / (size - 1) - min[1]) / (max[1] - min[1]);
        const w = (b / (size - 1) - min[2]) / (max[2] - min[2]);
        const c = sampleTrilinear(lut, u, v, w);
        out[o++] = c[0];
        out[o++] = c[1];
        out[o++] = c[2];
      }
    }
  }
  return { size, data: out };
}

/** Trilinear fetch, matching what the GPU will do, for CPU-side rebuilds. */
export function sampleTrilinear(lut: LutData, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size;
  const cl = (x: number) => Math.min(n - 1, Math.max(0, x * (n - 1)));
  const x = cl(r), y = cl(g), z = cl(b);
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
  const x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1), z1 = Math.min(n - 1, z0 + 1);
  const fx = x - x0, fy = y - y0, fz = z - z0;
  const at = (xi: number, yi: number, zi: number, c: number) =>
    lut.data[(xi + n * (yi + n * zi)) * 3 + c];
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c00 = at(x0, y0, z0, c) * (1 - fx) + at(x1, y0, z0, c) * fx;
    const c10 = at(x0, y1, z0, c) * (1 - fx) + at(x1, y1, z0, c) * fx;
    const c01 = at(x0, y0, z1, c) * (1 - fx) + at(x1, y0, z1, c) * fx;
    const c11 = at(x0, y1, z1, c) * (1 - fx) + at(x1, y1, z1, c) * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    out[c] = c0 * (1 - fz) + c1 * fz;
  }
  return out;
}

/** The do-nothing cube. Useful as a base and as the "no look" entry. */
export function identityLut(size: number): LutData {
  const n = Math.max(2, Math.min(128, Math.round(size)));
  const data = new Float32Array(n * n * n * 3);
  let o = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        data[o++] = r / (n - 1);
        data[o++] = g / (n - 1);
        data[o++] = b / (n - 1);
      }
    }
  }
  return { size: n, data };
}

/* ---------------------------------------------------------------------------
   Built-in looks

   Each is a function from a display-referred RGB triple to another one, the
   same space the shader samples the cube in. Written as small composable
   grading primitives rather than magic numbers so they can be read and
   adjusted by eye.
--------------------------------------------------------------------------- */

type Rgb = [number, number, number];

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const LUMA: Rgb = [0.2126, 0.7152, 0.0722];
const luma = (c: Rgb) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

/** A contrast S-curve that keeps both ends put. `k` 0 = none, 1 = strong. */
function sCurve(x: number, k: number): number {
  if (k === 0) return x;
  // A smoothstep blended with the identity: monotonic for any k in 0..1, so
  // it can never fold the curve back on itself and posterise.
  const s = x * x * (3 - 2 * x);
  return x * (1 - k) + s * k;
}

/** Lift / gamma / gain, the colourist's three knobs, per channel. */
function lgg(c: Rgb, lift: Rgb, gamma: Rgb, gain: Rgb): Rgb {
  const f = (v: number, i: number) => {
    const x = clamp01(v * gain[i] + lift[i] * (1 - v));
    return clamp01(Math.pow(x, gamma[i]));
  };
  return [f(c[0], 0), f(c[1], 1), f(c[2], 2)];
}

function saturate(c: Rgb, k: number): Rgb {
  const l = luma(c);
  return [clamp01(l + (c[0] - l) * k), clamp01(l + (c[1] - l) * k), clamp01(l + (c[2] - l) * k)];
}

/** Push shadows one way and highlights another — the heart of most looks. */
function splitTone(c: Rgb, shadow: Rgb, highlight: Rgb, amount: number): Rgb {
  const l = luma(c);
  const hi = l * l;
  const lo = (1 - l) * (1 - l);
  return [
    clamp01(c[0] + (shadow[0] * lo + highlight[0] * hi) * amount),
    clamp01(c[1] + (shadow[1] * lo + highlight[1] * hi) * amount),
    clamp01(c[2] + (shadow[2] * lo + highlight[2] * hi) * amount),
  ];
}

/** Raise the floor and drop the ceiling: a print that has lost its punch. */
function matte(c: Rgb, floor: number, ceil: number): Rgb {
  const f = (v: number) => clamp01(floor + v * (ceil - floor));
  return [f(c[0]), f(c[1]), f(c[2])];
}

function buildFrom(size: number, fn: (c: Rgb) => Rgb): LutData {
  const n = Math.max(2, Math.round(size));
  const data = new Float32Array(n * n * n * 3);
  let o = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const out = fn([r / (n - 1), g / (n - 1), b / (n - 1)]);
        data[o++] = clamp01(out[0]);
        data[o++] = clamp01(out[1]);
        data[o++] = clamp01(out[2]);
      }
    }
  }
  return { size: n, data };
}

export type BuiltinLook = {
  id: string;
  name: string;
  hint: string;
  /** Built on first call and kept; the cube is a few tens of kilobytes. */
  build(): LutData;
};

function look(id: string, name: string, hint: string, fn: (c: Rgb) => Rgb, size = 17): BuiltinLook {
  let cached: LutData | null = null;
  return {
    id,
    name,
    hint,
    build() {
      if (!cached) cached = buildFrom(size, fn);
      return cached;
    },
  };
}

export const BUILTIN_LOOKS: BuiltinLook[] = [
  look("none", "None", "The source, untouched", (c) => c),

  look("contrast", "Contrast", "A gentle film S-curve, nothing else", (c) => {
    const k = 0.45;
    return [sCurve(c[0], k), sCurve(c[1], k), sCurve(c[2], k)];
  }),

  look("tealorange", "Teal & Orange", "Warm skin against cool shadows", (c) => {
    let x: Rgb = [sCurve(c[0], 0.3), sCurve(c[1], 0.3), sCurve(c[2], 0.3)];
    x = splitTone(x, [-0.03, 0.015, 0.075], [0.07, 0.02, -0.055], 1);
    return saturate(x, 1.12);
  }),

  look("bleach", "Bleach Bypass", "Silver retained: harsh, desaturated, contrasty", (c) => {
    const l = luma(c);
    const grey: Rgb = [l, l, l];
    const over: Rgb = [
      clamp01(1 - 2 * (1 - grey[0]) * (1 - c[0])),
      clamp01(1 - 2 * (1 - grey[1]) * (1 - c[1])),
      clamp01(1 - 2 * (1 - grey[2]) * (1 - c[2])),
    ];
    const mixed: Rgb = [
      c[0] * 0.35 + over[0] * 0.65,
      c[1] * 0.35 + over[1] * 0.65,
      c[2] * 0.35 + over[2] * 0.65,
    ];
    return saturate([sCurve(mixed[0], 0.35), sCurve(mixed[1], 0.35), sCurve(mixed[2], 0.35)], 0.6);
  }),

  look("warmstock", "Warm Stock", "Daylight negative: creamy highlights, warm mids", (c) => {
    const x = lgg(c, [0.012, 0.008, 0.0], [0.96, 1.0, 1.06], [1.04, 1.0, 0.95]);
    return saturate([sCurve(x[0], 0.22), sCurve(x[1], 0.22), sCurve(x[2], 0.22)], 1.06);
  }),

  look("coolstock", "Cool Stock", "Tungsten-balanced: clean whites, blue shadows", (c) => {
    const x = lgg(c, [0.0, 0.004, 0.02], [1.04, 1.0, 0.95], [0.96, 1.0, 1.05]);
    return saturate([sCurve(x[0], 0.25), sCurve(x[1], 0.25), sCurve(x[2], 0.25)], 1.02);
  }),

  look("log", "Log Shadows", "Green-lifted shadows and a flat roll-off, for grading on", (c) => {
    // Compress towards the middle the way a log encoding does, then put a
    // little green in the toe — the classic "it came off a cine camera" tell.
    const f = (v: number) => clamp01(0.08 + 0.80 * Math.pow(v, 0.78));
    const x: Rgb = [f(c[0]), f(c[1]), f(c[2])];
    return splitTone(x, [-0.012, 0.028, -0.004], [0.0, 0.0, 0.012], 1);
  }),

  look("mono", "Hard Mono", "High-contrast black and white, red filtered", (c) => {
    // Weighted towards red the way a red filter on panchromatic stock is:
    // skies go dark, skin goes bright.
    const l = clamp01(c[0] * 0.42 + c[1] * 0.46 + c[2] * 0.12);
    const v = sCurve(sCurve(l, 0.5), 0.3);
    return [v, v, v];
  }),

  look("faded", "Faded Matte", "Lifted blacks, soft ceiling, washed colour", (c) => {
    const x = matte(c, 0.085, 0.94);
    return saturate(splitTone(x, [0.01, 0.0, 0.028], [0.02, 0.008, -0.01], 1), 0.82);
  }),

  look("night", "Cold Night", "Moonlit blue with the warmth pulled out of the mids", (c) => {
    const x = lgg(c, [0.0, 0.01, 0.045], [1.12, 1.04, 0.9], [0.88, 0.94, 1.06]);
    const l = luma(x);
    // Keep practical lights warm so a window or a lamp still reads as one.
    const warmGuard = Math.max(0, l - 0.78) * 2.5;
    return [
      clamp01(x[0] + warmGuard * 0.12),
      clamp01(x[1] + warmGuard * 0.05),
      clamp01(x[2] - warmGuard * 0.04),
    ];
  }),

  look("golden", "Golden Hour", "Low sun: amber highlights, open shadows", (c) => {
    const x = matte(c, 0.03, 1.0);
    return saturate(splitTone(x, [0.01, 0.0, 0.012], [0.085, 0.035, -0.045], 1), 1.1);
  }),

  look("vintage", "Vintage Print", "Faded dye couplers: cyan shadows, yellow highlights", (c) => {
    const x = matte(c, 0.06, 0.96);
    const y = splitTone(x, [-0.02, 0.01, 0.04], [0.05, 0.035, -0.06], 1);
    return saturate([sCurve(y[0], 0.2), sCurve(y[1], 0.2), sCurve(y[2], 0.2)], 0.9);
  }),

  look("pastel", "Pastel", "Soft, low-contrast colour for lifestyle footage", (c) => {
    const x = matte(c, 0.05, 0.97);
    const y = saturate(x, 0.88);
    return splitTone([Math.pow(y[0], 0.94), Math.pow(y[1], 0.95), Math.pow(y[2], 0.93)],
      [0.015, 0.012, 0.02], [0.02, 0.012, 0.0], 1);
  }),
];

/** Look up a built-in by id. Returns null for "none" and for anything unknown. */
export function builtinLook(id: string | null): LutData | null {
  if (!id || id === "none") return null;
  const found = BUILTIN_LOOKS.find((l) => l.id === id);
  return found && found.id !== "none" ? found.build() : null;
}

/* ---------------------------------------------------------------------------
   Resolving a clip's look
--------------------------------------------------------------------------- */

/**
 * The LUT a `clip.lutId` names, whether it is one the user loaded or one of
 * the built-ins above.
 *
 * Both painters used to look only in `project.luts`, and the Looks panel
 * writes a built-in's id without adding anything there — so every one of the
 * twelve shipped looks was a chip that highlighted and changed no pixels, on
 * screen and in the exported file alike. One resolver, called by both, is the
 * only arrangement in which that cannot come back.
 */
export function lutForClip(
  project: { luts: readonly (LutData & { id: string })[] },
  lutId: string | null,
): LutData | null {
  if (!lutId) return null;
  for (const l of project.luts) if (l.id === lutId) return { size: l.size, data: l.data };
  return builtinLook(lutId);
}
