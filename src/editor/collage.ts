/**
 * Collage geometry.
 *
 * A collage is a rectangle cut into smaller rectangles. That is the whole of
 * it, and it is worth keeping separate from the drawing: the hard part is not
 * `drawImage`, it is deciding where nine photos go on a 4:5 canvas so the
 * result looks arranged rather than stamped out. That decision is pure
 * arithmetic, so it lives here — no canvas, no DOM, no React — and the
 * component in src/components/tools/Collage.tsx does nothing but paint what
 * this module returns.
 *
 * Four layout families, because one is never enough:
 *
 *  - `grid`     an even grid. The column count is chosen so the cells come out
 *               as close to the canvas's own proportions as possible, and a
 *               short last row is stretched to fill rather than left ragged.
 *  - `feature`  one large cell with the rest banked beside or beneath it. This
 *               is the layout for "one good photo and five supporting ones".
 *  - `mosaic`   justified rows, where every photo keeps its own aspect ratio.
 *               This is what makes a collage look designed; see below for the
 *               compromise it rests on.
 *  - `strip`    a single row or column. Before/after pairs and story panels.
 *
 * Three invariants hold for every family, every count, every canvas, and are
 * what the tests check:
 *
 *  1. No two cells overlap.
 *  2. Every cell lies inside the canvas, no closer to an edge than `padding`.
 *  3. Every gap between two adjacent cells is exactly `spacing`.
 *
 * Holding (3) exactly is why nothing here is rounded to whole pixels. Rounding
 * each cell independently makes gaps drift by a pixel either way, which is
 * visible as uneven gutters on a 1000 px canvas. Canvas2D draws happily at
 * fractional coordinates, so the floats go straight through to `drawImage`.
 *
 * Counts are small (a collage of forty photos is a contact sheet, not a
 * collage), so the search loops here are allowed to be plain and obvious
 * rather than clever.
 */

export type Rect = { x: number; y: number; w: number; h: number };

export type LayoutFamily = "grid" | "feature" | "mosaic" | "strip";

/** Where the large cell sits in a `feature` layout. */
export type FeatureSide = "left" | "right" | "top" | "bottom" | "auto";

/** Which way a `strip` runs. */
export type StripDirection = "horizontal" | "vertical" | "auto";

export type CollageOptions = {
  /** How many cells to produce. Values below 1 give an empty layout. */
  count: number;
  /** Canvas size in pixels. */
  width: number;
  height: number;
  /** Gutter between two neighbouring cells, in pixels. */
  spacing: number;
  /** Margin between the cells and the canvas edge, in pixels. */
  padding: number;
  family: LayoutFamily;
  /**
   * Each photo's own aspect ratio (width / height), in the same order as the
   * cells. Only `mosaic` reads these; the others produce the same cells
   * whatever the photos are. Missing or non-finite entries count as square.
   */
  ratios?: readonly number[];
  /** `feature` only: which cell is the big one. Clamped into range. */
  featureIndex?: number;
  /** `feature` only: which edge the big cell hugs. `auto` follows the canvas. */
  featureSide?: FeatureSide;
  /** `strip` only. `auto` runs along the canvas's longer edge. */
  direction?: StripDirection;
};

export type CollageLayout = {
  width: number;
  height: number;
  family: LayoutFamily;
  cells: Rect[];
  /** Columns and rows, when the family has a meaningful answer. */
  cols?: number;
  rows?: number;
  /**
   * Mosaic only: the single height every row shares. Reported so a caller can
   * say what it did, and so a test can check the rows really are equal.
   */
  rowHeight?: number;
};

/* ---------------------------------------------------------------------------
   Output shapes
--------------------------------------------------------------------------- */

export type AspectPreset = {
  id: string;
  label: string;
  /** width / height. */
  ratio: number;
  hint: string;
};

/** The shapes people actually post. A4 is here for the ones who print. */
export const ASPECT_PRESETS: readonly AspectPreset[] = [
  { id: "1-1", label: "Square", ratio: 1, hint: "Instagram post, profile grid" },
  { id: "4-5", label: "4:5", ratio: 4 / 5, hint: "The tallest Instagram allows in feed" },
  { id: "9-16", label: "9:16", ratio: 9 / 16, hint: "Stories, Reels, TikTok" },
  { id: "16-9", label: "16:9", ratio: 16 / 9, hint: "YouTube thumbnail, slide" },
  { id: "3-2", label: "3:2", ratio: 3 / 2, hint: "A photo print, landscape" },
  { id: "a4-portrait", label: "A4", ratio: 210 / 297, hint: "210 × 297 mm, portrait" },
];

/**
 * Canvas pixel size for a ratio and a longest edge.
 *
 * Both dimensions are rounded to whole pixels — a canvas cannot be 1414.2 px
 * wide — so the delivered ratio can be off by a fraction of a percent. That
 * rounding happens once, here, and never again inside the layout.
 */
export function canvasFor(ratio: number, longEdge: number): { width: number; height: number } {
  const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  const edge = Math.max(16, Math.round(Number.isFinite(longEdge) ? longEdge : 1080));
  return r >= 1
    ? { width: edge, height: Math.max(1, Math.round(edge / r)) }
    : { width: Math.max(1, Math.round(edge * r)), height: edge };
}

/* ---------------------------------------------------------------------------
   Shared helpers
--------------------------------------------------------------------------- */

const EMPTY = (width: number, height: number, family: LayoutFamily): CollageLayout => ({
  width,
  height,
  family,
  cells: [],
});

function innerRect(o: CollageOptions): Rect {
  const pad = Math.max(0, o.padding);
  return {
    x: pad,
    y: pad,
    w: Math.max(0, o.width - pad * 2),
    h: Math.max(0, o.height - pad * 2),
  };
}

function ratioAt(ratios: readonly number[] | undefined, i: number): number {
  const r = ratios?.[i];
  return Number.isFinite(r) && (r as number) > 0 ? (r as number) : 1;
}

/**
 * An even grid inside an arbitrary rectangle.
 *
 * Split out from the `grid` family because `feature` wants exactly this for
 * its band of small cells, and a layout that reuses a proven splitter cannot
 * invent a new way to overlap.
 *
 * A short final row is stretched across the full width instead of being left
 * ragged or centred: a hole in the corner of a collage reads as a mistake,
 * and the stretched cells are still the same height as their neighbours.
 */
function gridIn(
  area: Rect,
  count: number,
  spacing: number,
  cols: number,
): { cells: Rect[]; cols: number; rows: number } {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return { cells: [], cols: 0, rows: 0 };

  const c = Math.min(Math.max(1, Math.floor(cols)), n);
  const rows = Math.ceil(n / c);
  const s = Math.max(0, spacing);
  const cellH = (area.h - (rows - 1) * s) / rows;

  const cells: Rect[] = [];
  for (let r = 0; r < rows; r++) {
    const first = r * c;
    const inRow = Math.min(c, n - first);
    // The last row may be short; it gets wider cells, not a gap.
    const cellW = (area.w - (inRow - 1) * s) / inRow;
    const y = area.y + r * (cellH + s);
    for (let i = 0; i < inRow; i++) {
      cells.push({ x: area.x + i * (cellW + s), y, w: cellW, h: cellH });
    }
  }
  return { cells, cols: c, rows };
}

/**
 * Pick a column count whose cells sit closest to the canvas's own proportions.
 *
 * Squarish cells on a squarish canvas, tall cells on a tall one. The tiebreak
 * is a small penalty for a ragged last row, so eight photos go 4×2 rather than
 * 3×3-minus-one when both score alike.
 */
function bestCols(area: Rect, count: number, spacing: number): number {
  const n = Math.max(1, Math.floor(count));
  if (area.w <= 0 || area.h <= 0) return Math.ceil(Math.sqrt(n));

  let best = 1;
  let bestScore = Infinity;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const cellW = (area.w - (c - 1) * spacing) / c;
    const cellH = (area.h - (rows - 1) * spacing) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    // Compare shapes in log space so 2:1 and 1:2 are equally wrong.
    const shape = Math.abs(Math.log(cellW / cellH) - Math.log(area.w / area.h));
    const ragged = (c * rows - n) / n;
    const score = shape + ragged * 0.35;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/* ---------------------------------------------------------------------------
   Family: grid
--------------------------------------------------------------------------- */

function layoutGrid(o: CollageOptions): CollageLayout {
  const area = innerRect(o);
  const n = Math.max(0, Math.floor(o.count));
  if (n === 0 || area.w <= 0 || area.h <= 0) return EMPTY(o.width, o.height, "grid");
  const s = Math.max(0, o.spacing);
  const g = gridIn(area, n, s, bestCols(area, n, s));
  return { width: o.width, height: o.height, family: "grid", cells: g.cells, cols: g.cols, rows: g.rows };
}

/* ---------------------------------------------------------------------------
   Family: feature
--------------------------------------------------------------------------- */

/**
 * Where the big cell goes, and how much of the canvas it takes.
 *
 * The split is 0.62 — near enough the golden ratio that the large cell reads
 * as deliberate rather than as "slightly bigger than the others", which is the
 * failure mode of a 50/50 split. With many small cells the band needs more
 * room, so the feature gives some back.
 */
function featureFraction(rest: number): number {
  if (rest <= 1) return 0.62;
  if (rest <= 3) return 0.62;
  if (rest <= 5) return 0.56;
  return 0.5;
}

function layoutFeature(o: CollageOptions): CollageLayout {
  const area = innerRect(o);
  const n = Math.max(0, Math.floor(o.count));
  if (n === 0 || area.w <= 0 || area.h <= 0) return EMPTY(o.width, o.height, "feature");
  const s = Math.max(0, o.spacing);

  if (n === 1) {
    return { width: o.width, height: o.height, family: "feature", cells: [area], cols: 1, rows: 1 };
  }

  const rest = n - 1;
  const f = featureFraction(rest);
  const side: FeatureSide =
    o.featureSide && o.featureSide !== "auto"
      ? o.featureSide
      : // Put the band along the canvas's longer axis: a tall canvas gets a
        // feature on top with a row beneath, a wide one a feature on the left.
        area.w >= area.h
        ? "left"
        : "top";

  const horizontal = side === "left" || side === "right";
  let big: Rect;
  let band: Rect;

  if (horizontal) {
    const bigW = (area.w - s) * f;
    const bandW = area.w - s - bigW;
    if (side === "left") {
      big = { x: area.x, y: area.y, w: bigW, h: area.h };
      band = { x: area.x + bigW + s, y: area.y, w: bandW, h: area.h };
    } else {
      band = { x: area.x, y: area.y, w: bandW, h: area.h };
      big = { x: area.x + bandW + s, y: area.y, w: bigW, h: area.h };
    }
  } else {
    const bigH = (area.h - s) * f;
    const bandH = area.h - s - bigH;
    if (side === "top") {
      big = { x: area.x, y: area.y, w: area.w, h: bigH };
      band = { x: area.x, y: area.y + bigH + s, w: area.w, h: bandH };
    } else {
      band = { x: area.x, y: area.y, w: area.w, h: bandH };
      big = { x: area.x, y: area.y + bandH + s, w: area.w, h: bigH };
    }
  }

  // The band runs across its short axis in one line until that gets silly,
  // then wraps. `bestCols` on the band's own rectangle makes that call.
  const bandCols = horizontal ? bestColsForBand(band, rest, s, "column") : bestColsForBand(band, rest, s, "row");
  const small = gridIn(band, rest, s, bandCols).cells;

  // Place the feature at the requested index without disturbing the order of
  // the rest: photo 0 stays before photo 1 whichever one is enlarged.
  const at = Math.min(Math.max(0, Math.floor(o.featureIndex ?? 0)), n - 1);
  const cells: Rect[] = [];
  let k = 0;
  for (let i = 0; i < n; i++) cells.push(i === at ? big : small[k++]);

  return { width: o.width, height: o.height, family: "feature", cells };
}

/** A band beside a feature is narrow: one line of cells unless that line gets too thin. */
function bestColsForBand(band: Rect, count: number, spacing: number, run: "row" | "column"): number {
  if (count <= 0) return 1;
  if (run === "column") {
    // Vertical band: one column, unless the cells would be absurdly squat.
    const h = (band.h - (count - 1) * spacing) / count;
    return h >= band.w * 0.45 ? 1 : bestCols(band, count, spacing);
  }
  const w = (band.w - (count - 1) * spacing) / count;
  return w >= band.h * 0.45 ? count : bestCols(band, count, spacing);
}

/* ---------------------------------------------------------------------------
   Family: mosaic

   Justified rows, in the manner of a photo-stream gallery: a run of photos is
   laid side by side at one shared height, so each keeps its own shape and the
   row ends flush.

   The compromise. Three things are wanted at once — every row the same
   height, every photo its true aspect ratio, every row exactly as wide as the
   canvas — and all three together are impossible unless the rows happen to
   share the same total aspect. Something has to give, and the one that may not
   is the aspect ratio: a stretched face is a bug, a short row is a layout.

   So: rows are split to make their aspect sums as even as possible, the shared
   height is the largest that no row overflows at, and a row with room to spare
   is centred. In practice at least one row is flush and the others are within
   a few per cent of it, which is the justified look without the distortion.
--------------------------------------------------------------------------- */

/**
 * Split `ratios` into `rows` consecutive runs, minimising the largest run sum.
 *
 * Consecutive because the person chose the order; a partition that reorders
 * photos to balance better is solving the wrong problem. Classic binary search
 * on the answer plus a greedy feasibility check — n is tiny, but this is also
 * the clearest way to say it.
 */
function balancedRuns(ratios: number[], rows: number): number[][] {
  const n = ratios.length;
  const r = Math.min(Math.max(1, rows), n);
  if (r === 1) return [ratios.slice()];

  const fits = (cap: number): number[] | null => {
    const counts: number[] = [];
    let used = 0;
    let sum = 0;
    let taken = 0;
    for (let i = 0; i < n; i++) {
      const remainingRows = r - used;
      const remainingItems = n - i;
      // Close the row early if staying open would starve the rows after it.
      const mustClose = remainingItems < remainingRows;
      if (taken > 0 && (sum + ratios[i] > cap + 1e-9 || mustClose)) {
        counts.push(taken);
        used++;
        sum = 0;
        taken = 0;
        if (used === r) return null; // ran out of rows
      }
      sum += ratios[i];
      taken++;
    }
    counts.push(taken);
    return counts.length === r ? counts : null;
  };

  let lo = Math.max(...ratios);
  let hi = ratios.reduce((a, b) => a + b, 0);
  let best = fits(hi) ?? Array.from({ length: r }, (_, i) => (i === 0 ? n : 0));
  for (let pass = 0; pass < 60 && hi - lo > 1e-6; pass++) {
    const mid = (lo + hi) / 2;
    const got = fits(mid);
    if (got) {
      best = got;
      hi = mid;
    } else {
      lo = mid;
    }
  }

  const out: number[][] = [];
  let at = 0;
  for (const c of best) {
    out.push(ratios.slice(at, at + c));
    at += c;
  }
  // A degenerate feasibility answer can leave empty runs; drop them so no row
  // is ever drawn with zero cells.
  return out.filter((run) => run.length > 0);
}

function layoutMosaic(o: CollageOptions): CollageLayout {
  const area = innerRect(o);
  const n = Math.max(0, Math.floor(o.count));
  if (n === 0 || area.w <= 0 || area.h <= 0) return EMPTY(o.width, o.height, "mosaic");
  const s = Math.max(0, o.spacing);

  const ratios: number[] = [];
  for (let i = 0; i < n; i++) ratios.push(ratioAt(o.ratios, i));

  // Try every plausible row count and keep the one that covers the most of the
  // canvas. Coverage is the right objective: it is exactly "big photos, little
  // dead space", which is what a person means by a good collage.
  let bestRuns: number[][] = [ratios];
  let bestH = 0;
  let bestArea = -1;

  for (let rows = 1; rows <= n; rows++) {
    const runs = balancedRuns(ratios, rows);
    if (runs.length !== rows) continue;

    // Height at which each row would be exactly flush, and the height at which
    // all the rows together exactly fill the canvas. The smallest wins: any
    // larger and something spills out.
    let h = (area.h - (rows - 1) * s) / rows;
    if (h <= 0) continue;
    for (const run of runs) {
      const sum = run.reduce((a, b) => a + b, 0);
      h = Math.min(h, (area.w - (run.length - 1) * s) / sum);
    }
    if (h <= 0) continue;

    const covered = ratios.reduce((acc, r) => acc + r * h * h, 0);
    if (covered > bestArea) {
      bestArea = covered;
      bestRuns = runs;
      bestH = h;
    }
  }

  if (bestH <= 0) return EMPTY(o.width, o.height, "mosaic");

  const rows = bestRuns.length;
  const totalH = rows * bestH + (rows - 1) * s;
  let y = area.y + (area.h - totalH) / 2;

  const cells: Rect[] = [];
  for (const run of bestRuns) {
    const rowW = run.reduce((a, r) => a + r * bestH, 0) + (run.length - 1) * s;
    let x = area.x + (area.w - rowW) / 2;
    for (const r of run) {
      const w = r * bestH;
      cells.push({ x, y, w, h: bestH });
      x += w + s;
    }
    y += bestH + s;
  }

  return {
    width: o.width,
    height: o.height,
    family: "mosaic",
    cells,
    rows,
    rowHeight: bestH,
  };
}

/* ---------------------------------------------------------------------------
   Family: strip
--------------------------------------------------------------------------- */

function layoutStrip(o: CollageOptions): CollageLayout {
  const area = innerRect(o);
  const n = Math.max(0, Math.floor(o.count));
  if (n === 0 || area.w <= 0 || area.h <= 0) return EMPTY(o.width, o.height, "strip");
  const s = Math.max(0, o.spacing);

  const dir: StripDirection =
    o.direction && o.direction !== "auto" ? o.direction : area.w >= area.h ? "horizontal" : "vertical";

  const cells: Rect[] = [];
  if (dir === "horizontal") {
    const w = (area.w - (n - 1) * s) / n;
    for (let i = 0; i < n; i++) cells.push({ x: area.x + i * (w + s), y: area.y, w, h: area.h });
    return { width: o.width, height: o.height, family: "strip", cells, cols: n, rows: 1 };
  }
  const h = (area.h - (n - 1) * s) / n;
  for (let i = 0; i < n; i++) cells.push({ x: area.x, y: area.y + i * (h + s), w: area.w, h });
  return { width: o.width, height: o.height, family: "strip", cells, cols: 1, rows: n };
}

/* ---------------------------------------------------------------------------
   The entry point
--------------------------------------------------------------------------- */

/**
 * Lay out `count` cells on a `width` × `height` canvas.
 *
 * Returns cells in photo order — cells[3] is where photo 3 goes, whichever
 * family is in play and whichever cell happens to be the large one. Callers
 * rely on that: it is what makes reordering photos a one-line array move.
 *
 * Degenerate input (no cells, a canvas smaller than its own padding, spacing
 * wider than the canvas) returns an empty cell list rather than negative
 * rectangles. Nothing here throws.
 */
export function layout(o: CollageOptions): CollageLayout {
  const safe: CollageOptions = {
    ...o,
    width: Math.max(0, Math.floor(o.width)),
    height: Math.max(0, Math.floor(o.height)),
    spacing: Math.max(0, o.spacing),
    padding: Math.max(0, o.padding),
  };

  const area = innerRect(safe);
  const n = Math.max(0, Math.floor(safe.count));
  if (n === 0 || area.w <= 0 || area.h <= 0) return EMPTY(safe.width, safe.height, safe.family);

  // A spacing bigger than the canvas would produce negative cells. Rather than
  // emit nonsense, fall back to as much spacing as actually fits.
  const maxSpan = Math.min(area.w, area.h);
  if (safe.spacing * (n - 1) >= maxSpan) {
    safe.spacing = n > 1 ? Math.max(0, (maxSpan * 0.5) / (n - 1)) : 0;
  }

  switch (safe.family) {
    case "feature":
      return layoutFeature(safe);
    case "mosaic":
      return layoutMosaic(safe);
    case "strip":
      return layoutStrip(safe);
    case "grid":
    default:
      return layoutGrid(safe);
  }
}

/* ---------------------------------------------------------------------------
   Fitting a photo into its cell
--------------------------------------------------------------------------- */

export type FitMode = "cover" | "contain";

/** Focal point, 0..1 in each axis. 0.5/0.5 is the centre of the photo. */
export type Focal = { x: number; y: number };

export const CENTRE: Focal = { x: 0.5, y: 0.5 };

export type Placement = {
  /** Source rectangle in the photo's own pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Destination rectangle on the canvas. */
  dx: number;
  dy: number;
  dw: number;
  dh: number;
};

/**
 * Work out the `drawImage` arguments for one photo in one cell.
 *
 * `cover` fills the cell and crops the overflow; `contain` fits the whole
 * photo and leaves the background showing. Neither ever distorts.
 *
 * The focal point only matters to `cover`, and it is the reason it exists as a
 * control: a centre crop is right most of the time and beheads somebody the
 * rest of the time. 0..1 is read as "which part of the overflowing axis to
 * keep", so 0 holds the top or left edge and 1 the bottom or right, and a
 * focal point can never push the crop outside the photo.
 */
export function placement(
  imgW: number,
  imgH: number,
  cell: Rect,
  fit: FitMode = "cover",
  focal: Focal = CENTRE,
): Placement {
  const iw = Math.max(1, imgW);
  const ih = Math.max(1, imgH);
  const cw = Math.max(0, cell.w);
  const ch = Math.max(0, cell.h);

  if (fit === "contain") {
    const scale = Math.min(cw / iw, ch / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    return {
      sx: 0,
      sy: 0,
      sw: iw,
      sh: ih,
      dx: cell.x + (cw - dw) / 2,
      dy: cell.y + (ch - dh) / 2,
      dw,
      dh,
    };
  }

  // cover: take the largest sub-rectangle of the photo with the cell's shape.
  const scale = Math.max(cw / iw, ch / ih);
  const sw = Math.min(iw, cw / scale);
  const sh = Math.min(ih, ch / scale);
  const fx = Math.min(1, Math.max(0, Number.isFinite(focal.x) ? focal.x : 0.5));
  const fy = Math.min(1, Math.max(0, Number.isFinite(focal.y) ? focal.y : 0.5));
  return {
    sx: (iw - sw) * fx,
    sy: (ih - sh) * fy,
    sw,
    sh,
    dx: cell.x,
    dy: cell.y,
    dw: cw,
    dh: ch,
  };
}

/** How much of a photo `cover` will throw away, 0..1. For an honest UI note. */
export function cropLoss(imgW: number, imgH: number, cell: Rect): number {
  const p = placement(imgW, imgH, cell, "cover");
  const kept = (p.sw * p.sh) / (Math.max(1, imgW) * Math.max(1, imgH));
  return Math.min(1, Math.max(0, 1 - kept));
}
