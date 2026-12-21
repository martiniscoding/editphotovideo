/**
 * ID photos, exam-form photos and print sheets.
 *
 * Two jobs bring people to a free photo tool and neither is really about
 * "editing": a passport or visa photo at an exact physical size, and a
 * photo-plus-signature pair that squeezes under an online exam form's byte
 * limits. This module owns the *specifications* and the *geometry* for both.
 * It encodes nothing (`fit.ts` owns byte budgets) and renders no UI — it hands
 * back plain numbers that a canvas or an overlay can draw.
 *
 * It takes a `FaceBox` rather than detecting a face. Face detection is a large,
 * slow, model-shaped problem that belongs in its own module and wants its own
 * fallbacks; the maths here — "which rectangle satisfies this spec" — is small,
 * exact and worth testing on its own. Keeping them apart means the geometry can
 * be unit-tested with made-up numbers, and a user can drag the head box by hand
 * when detection fails or is not loaded.
 *
 * ---------------------------------------------------------------------------
 * !! THE SPEC TABLES BELOW NEED A HUMAN REVIEW BEFORE LAUNCH !!
 *
 * Official requirements change, and the secondary sources that quote them
 * contradict each other constantly. Every entry carries a `source` URL and a
 * `verified` flag. `verified: true` means the number was read off the issuing
 * authority's own page. `verified: false` means it is the most commonly stated
 * value and nothing more — the `caution` field says what is in doubt. At the
 * time of writing only the Canadian entry is verified; treat the rest as
 * drafts. A wrong number here gets somebody's form rejected, so when in doubt
 * leave the flag false and let the UI say "please check against the official
 * notification".
 * ---------------------------------------------------------------------------
 */

import type { Crop } from "./types";
import { clamp } from "./types";

export type PhysicalSize = { wMm: number; hMm: number };

export type PhotoSpec = {
  id: string;
  name: string;
  region: string;
  size: PhysicalSize;
  dpi: number;
  /** Required backdrop, hex. */
  background: string;
  /** Fraction of frame height the head should occupy, [min, max]. */
  headHeight?: [number, number];
  /** Where the eye line sits from the top, as a fraction of height. */
  eyeLine?: [number, number];
  maxBytes?: number;
  minBytes?: number;
  source?: string;
  verified: boolean;
  caution?: string;
};

const KB = 1024;

/* ---------------------------------------------------------------------------
   Photo specs — one line per field so a human can correct a single number.
--------------------------------------------------------------------------- */

export const PHOTO_SPECS: PhotoSpec[] = [
  {
    id: "in-passport",
    name: "India passport",
    region: "India",
    size: { wMm: 35, hMm: 45 },
    dpi: 300,
    background: "#ffffff",
    headHeight: [0.7, 0.8],
    eyeLine: [0.3, 0.38],
    minBytes: 10 * KB,
    maxBytes: 250 * KB,
    source: "https://www.passportindia.gov.in/",
    verified: false,
    caution:
      "Passport Seva's own photo guideline PDF could not be fetched. 35x45 mm is the commonly stated size for applications filed in India, but Indian missions abroad (e.g. cgisf.gov.in) ask for 2x2 inch or 35x35 mm instead. The 10-250 KB upload window is from third-party sources only.",
  },
  {
    id: "in-aadhaar",
    name: "Aadhaar",
    region: "India",
    size: { wMm: 35, hMm: 45 },
    dpi: 300,
    background: "#ffffff",
    source: "https://uidai.gov.in/",
    verified: false,
    caution:
      "UIDAI captures the photograph live at the enrolment centre and publishes no citizen-facing photo size. 35x45 mm is convention, not a requirement. Offer this only as a convenient default.",
  },
  {
    id: "in-pan",
    name: "PAN card",
    region: "India",
    size: { wMm: 25, hMm: 35 },
    dpi: 300,
    background: "#ffffff",
    source: "https://www.protean-tinpan.com/",
    verified: false,
    caution:
      "Form 49A asks for two colour photographs of 3.5 cm x 2.5 cm; sources disagree on which dimension is which. Treated here as 25 mm wide x 35 mm tall (portrait). Not read off the official form.",
  },
  {
    id: "us-visa",
    name: "US visa",
    region: "United States",
    size: { wMm: 51, hMm: 51 },
    dpi: 300,
    background: "#ffffff",
    headHeight: [0.5, 0.69],
    eyeLine: [0.3125, 0.4375],
    maxBytes: 240 * KB,
    source: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/photos.html",
    verified: false,
    caution:
      "travel.state.gov returns 403 to automated fetches, so nothing here was read off the issuing authority. Widely stated: 2x2 in, head 1 to 1-3/8 in (50-69% of height), eyes 1-1/8 to 1-3/8 in from the bottom (hence 31-44% from the top), 240 KB cap for online upload.",
  },
  {
    id: "us-passport",
    name: "US passport",
    region: "United States",
    size: { wMm: 51, hMm: 51 },
    dpi: 300,
    background: "#ffffff",
    headHeight: [0.5, 0.69],
    eyeLine: [0.3125, 0.4375],
    maxBytes: 10 * 1024 * KB,
    source: "https://travel.state.gov/content/travel/en/passports/how-apply/photos.html",
    verified: false,
    caution: "Same source problem as the US visa entry. Geometry assumed identical to the visa photo.",
  },
  {
    id: "schengen",
    name: "Schengen visa",
    region: "Europe",
    size: { wMm: 35, hMm: 45 },
    dpi: 300,
    background: "#f2f2f2",
    headHeight: [0.71, 0.8],
    eyeLine: [0.3, 0.4],
    source: "https://mzv.gov.cz/jnp/en/information_for_aliens/supporting_documents_overview/photo.html",
    verified: false,
    caution:
      "35x45 mm is confirmed by a member-state foreign ministry (Czech MFA), which also requires at least 13 mm from eyes to chin. The 70-80% head rule comes from commercial photo services, not the Visa Code. Individual consulates add stricter local rules.",
  },
  {
    id: "uk-passport",
    name: "UK passport",
    region: "United Kingdom",
    size: { wMm: 35, hMm: 45 },
    dpi: 300,
    background: "#f0f0f0",
    headHeight: [0.644, 0.756],
    eyeLine: [0.3, 0.4],
    minBytes: 50 * KB,
    maxBytes: 10 * 1024 * KB,
    source: "https://www.gov.uk/photos-for-passports",
    verified: false,
    caution:
      "Read off gov.uk and therefore trustworthy: digital photos must be 50 KB to 10 MB and at least 600x750 px on a plain light-coloured background. NOT confirmed: the 35x45 mm print size and the 29-34 mm chin-to-crown range, which live in a separate printed-photo guide that was not read.",
  },
  {
    id: "ca-passport",
    name: "Canada passport",
    region: "Canada",
    size: { wMm: 50, hMm: 70 },
    dpi: 300,
    background: "#ffffff",
    headHeight: [0.443, 0.514],
    source: "https://www.canada.ca/en/immigration-refugees-citizenship/services/canadian-passports/photos.html",
    verified: true,
    caution:
      "Verified for printed photos: 50x70 mm, chin-to-crown 31-36 mm (hence 44.3-51.4% of height), plain white or light background. Online renewals use a different rule — 3:2 aspect, chin-to-crown 45-50% of height — which this entry does not model.",
  },
  {
    id: "cn-visa",
    name: "China visa",
    region: "China",
    size: { wMm: 33, hMm: 48 },
    dpi: 300,
    background: "#ffffff",
    headHeight: [0.583, 0.688],
    minBytes: 40 * KB,
    maxBytes: 120 * KB,
    source: "http://cs.mfa.gov.cn/",
    verified: false,
    caution:
      "Not read off the issuing authority. Commonly stated: 33x48 mm, head 28-33 mm tall and 15-22 mm wide, white background, digital 354x472 to 420x560 px at 40-120 KB.",
  },
  {
    id: "custom",
    name: "Custom size",
    region: "Any",
    size: { wMm: 35, hMm: 45 },
    dpi: 300,
    background: "#ffffff",
    verified: true,
    caution: "No authority to verify — the user supplies the numbers. Defaults to 35x45 mm at 300 DPI.",
  },
];

export function getSpec(id: string): PhotoSpec | undefined {
  return PHOTO_SPECS.find((s) => s.id === id);
}

/* ---------------------------------------------------------------------------
   Exam-form specs — photo and signature, each with its own byte budget.
--------------------------------------------------------------------------- */

/** Exam-form specs: a photo and a signature with their own byte budgets. */
export type FormSpec = {
  id: string;
  name: string;
  photo: { size?: PhysicalSize; pixels?: { w: number; h: number }; minBytes?: number; maxBytes?: number };
  signature: {
    size?: PhysicalSize;
    pixels?: { w: number; h: number };
    minBytes?: number;
    maxBytes?: number;
    note?: string;
  };
  source?: string;
  verified: boolean;
  caution?: string;
};

export const FORM_SPECS: FormSpec[] = [
  {
    id: "upsc",
    name: "UPSC",
    photo: { pixels: { w: 350, h: 350 }, minBytes: 20 * KB, maxBytes: 200 * KB },
    signature: {
      pixels: { w: 350, h: 350 },
      minBytes: 20 * KB,
      maxBytes: 100 * KB,
      note: "Sign three times on one sheet of white paper in black ink and scan all three as a single image.",
    },
    source: "https://upsconline.nic.in/",
    verified: false,
    caution:
      "The official notification PDF was not read. Coaching sites agree on 20-200 KB photo and 20-100 KB signature for the 2026 cycle, but 2025-cycle pages say 20-300 KB for both. Accepted pixel dimensions are quoted as anything from 350x350 to 1000x1000.",
  },
  {
    id: "ssc",
    name: "SSC",
    photo: { size: { wMm: 35, hMm: 45 }, minBytes: 20 * KB, maxBytes: 50 * KB },
    signature: {
      size: { wMm: 40, hMm: 20 },
      minBytes: 10 * KB,
      maxBytes: 20 * KB,
      note: "Black ink on white paper.",
    },
    source: "https://ssc.gov.in/",
    verified: false,
    caution:
      "Not read off an SSC notice. Sources split on the signature strip: 4.0 x 2.0 cm vs 6.0 x 2.0 cm; the smaller is used here. Recent cycles capture the photograph live inside the application module rather than accepting an upload, which would make the photo half of this entry moot.",
  },
  {
    id: "ibps",
    name: "IBPS",
    photo: { pixels: { w: 200, h: 230 }, minBytes: 20 * KB, maxBytes: 50 * KB },
    signature: {
      pixels: { w: 140, h: 60 },
      minBytes: 10 * KB,
      maxBytes: 20 * KB,
      note: "Signed on white paper with a black ink pen.",
    },
    source: "https://www.ibps.in/",
    verified: false,
    caution:
      "Not read off an IBPS notification, but the figures are unusually consistent across sources and appear verbatim in bank recruitment PDFs: photo 200x230 px at 20-50 KB, signature 140x60 px at 10-20 KB, both JPEG.",
  },
  {
    id: "neet",
    name: "NEET",
    photo: { size: { wMm: 35, hMm: 45 }, minBytes: 10 * KB, maxBytes: 200 * KB },
    signature: {
      minBytes: 4 * KB,
      maxBytes: 30 * KB,
      note: "Black ink on white paper. NTA also asks separately for a postcard-size (4x6 in) photo at 10-200 KB.",
    },
    source: "https://neet.nta.nic.in/",
    verified: false,
    caution:
      "The NTA information bulletin was not read. Photo 10-200 KB is consistent across sources. The signature budget is contested: 4-30 KB (2025 pages) vs 10-100 KB (2026 pages); the tighter range is used here because it is the safer one to encode to.",
  },
];

/* ---------------------------------------------------------------------------
   Geometry
--------------------------------------------------------------------------- */

const MM_PER_INCH = 25.4;

/** Where the eye line falls within a chin-to-crown head, measured from the crown. */
const EYE_IN_HEAD = 0.45;

/** A head is roughly this much wider than it is... well, three-quarters as wide as tall. */
const HEAD_ASPECT = 0.75;

/** Used only when a spec states no head rule of its own. Deliberately loose. */
const DEFAULT_HEAD: [number, number] = [0.6, 0.75];

/** How far off-centre the face may sit before `checkSpec` complains. */
const CENTRE_TOLERANCE = 0.06;

export function mmToPx(mm: number, dpi: number): number {
  return Math.round((mm / MM_PER_INCH) * dpi);
}

export function pixelsFor(spec: PhotoSpec): { w: number; h: number } {
  return { w: mmToPx(spec.size.wMm, spec.dpi), h: mmToPx(spec.size.hMm, spec.dpi) };
}

export type FaceBox = { x: number; y: number; w: number; h: number };

function headRange(spec: PhotoSpec): [number, number] {
  return spec.headHeight ?? DEFAULT_HEAD;
}

/**
 * The eye-line band, as a fraction of frame height from the top.
 *
 * Several authorities state a head size but no eye line (Canada, China). Rather
 * than inventing a fixed default that would fight the head rule, derive one:
 * put the head slightly above the vertical centre, the way every ID portrait
 * does, and read the eyes off it.
 */
function eyeRange(spec: PhotoSpec): [number, number] {
  if (spec.eyeLine) return spec.eyeLine;
  const [lo, hi] = headRange(spec);
  const mid = (lo + hi) / 2;
  const headTop = (1 - mid) * 0.42; // more headroom above than chin-room below
  const eye = headTop + mid * EYE_IN_HEAD;
  return [eye - 0.03, eye + 0.03];
}

/** The guide overlay the UI draws: outer frame, head band, eye line. */
export function guidesFor(spec: PhotoSpec): {
  headTop: number;
  headBottom: number;
  eyeLine: number;
  faceWidth: number;
} {
  const [hLo, hHi] = headRange(spec);
  const [eLo, eHi] = eyeRange(spec);
  const head = (hLo + hHi) / 2;
  const eye = (eLo + eHi) / 2;
  const headTop = eye - head * EYE_IN_HEAD;
  // faceWidth is a fraction of the frame WIDTH, so the frame's own aspect ratio
  // has to come into it — a 51x51 US frame and a 35x45 Schengen frame with the
  // same head fraction want very different width fractions.
  const faceWidth = (head * HEAD_ASPECT * spec.size.hMm) / spec.size.wMm;
  return {
    headTop: clamp(headTop, 0, 1),
    headBottom: clamp(headTop + head, 0, 1),
    eyeLine: clamp(eye, 0, 1),
    faceWidth: clamp(faceWidth, 0, 1),
  };
}

/**
 * The crop that satisfies a spec's head-size and eye-line rules, given where
 * the face is.
 *
 * `face` is the chin-to-crown head box in source-image pixels. The result is
 * always inside the image: if the ideal crop would hang off an edge — the usual
 * cause is a photo shot too close — it is shrunk to fit and then slid inside,
 * and `checkSpec` is left to explain what that cost. Silently returning a
 * non-compliant crop is better than returning nothing, as long as something
 * says so.
 */
export function cropForSpec(imageW: number, imageH: number, face: FaceBox, spec: PhotoSpec): Crop {
  const guides = guidesFor(spec);
  const headFrac = guides.headBottom - guides.headTop;
  const ar = spec.size.wMm / spec.size.hMm;

  // Ideal frame: tall enough that the head fills its share of it.
  let h = headFrac > 0 ? face.h / headFrac : imageH;
  let w = h * ar;

  // Shrink to fit the image, keeping the aspect ratio exact.
  const fit = Math.min(1, imageW / w, imageH / h);
  w *= fit;
  h *= fit;

  const eyeY = face.y + face.h * EYE_IN_HEAD;
  let x = face.x + face.w / 2 - w / 2;
  let y = eyeY - guides.eyeLine * h;

  x = clamp(x, 0, Math.max(0, imageW - w));
  y = clamp(y, 0, Math.max(0, imageH - h));

  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/**
 * Does this crop actually meet the spec?
 *
 * `face` is in crop-relative coordinates: (0,0) is the crop's top-left corner.
 * Returns plain-language problems, because the person reading them is holding a
 * phone and wondering why the form bounced their photo, not debugging an app.
 */
export function checkSpec(cropW: number, cropH: number, face: FaceBox, spec: PhotoSpec): string[] {
  const problems: string[] = [];
  if (cropW <= 0 || cropH <= 0) return ["The crop is empty."];

  const [hLo, hHi] = headRange(spec);
  const [eLo, eHi] = eyeRange(spec);

  const headFrac = face.h / cropH;
  if (headFrac < hLo) {
    problems.push(
      `Your head is too small in the frame — it fills ${Math.round(headFrac * 100)}% of the height, and ${spec.name} wants ${Math.round(hLo * 100)}-${Math.round(hHi * 100)}%. Move closer to the camera.`,
    );
  } else if (headFrac > hHi) {
    problems.push(
      `Your head is too large in the frame — it fills ${Math.round(headFrac * 100)}% of the height, and ${spec.name} wants ${Math.round(hLo * 100)}-${Math.round(hHi * 100)}%. Stand further back.`,
    );
  }

  const eyeFrac = (face.y + face.h * EYE_IN_HEAD) / cropH;
  if (eyeFrac < eLo) {
    problems.push("Your eyes sit too high in the frame. Leave a little more space above your head.");
  } else if (eyeFrac > eHi) {
    problems.push("Your eyes sit too low in the frame. Move the crop up a little.");
  }

  const centre = (face.x + face.w / 2) / cropW;
  if (Math.abs(centre - 0.5) > CENTRE_TOLERANCE) {
    problems.push(centre < 0.5 ? "Your face is off to the left — centre it." : "Your face is off to the right — centre it.");
  }

  if (face.y < 0 || face.y + face.h > cropH || face.x < 0 || face.x + face.w > cropW) {
    problems.push("Part of your head is cut off. The whole head, chin to crown, has to be inside the frame.");
  }

  // Aspect ratio: a 1% drift is rounding, more than that is a wrong frame.
  const want = spec.size.wMm / spec.size.hMm;
  const got = cropW / cropH;
  if (Math.abs(got - want) / want > 0.01) {
    problems.push(
      `The frame is the wrong shape for a ${spec.size.wMm}x${spec.size.hMm} mm photo. It needs to be ${want.toFixed(3)} wide for every 1 tall.`,
    );
  }

  const need = pixelsFor(spec);
  if (cropW < need.w || cropH < need.h) {
    problems.push(
      `Too few pixels to print at ${spec.dpi} DPI — this crop is ${Math.round(cropW)}x${Math.round(cropH)} and needs to be at least ${need.w}x${need.h}. It will still work on screen.`,
    );
  }

  return problems;
}

/* ---------------------------------------------------------------------------
   Print sheets
--------------------------------------------------------------------------- */

/** Tile copies onto a print sheet (4x6, A4, 5x7) with cut guides. */
export type SheetOptions = { sheet: "4x6" | "5x7" | "a4"; dpi?: number; gapMm?: number; marginMm?: number };

const SHEETS: Record<SheetOptions["sheet"], PhysicalSize> = {
  "4x6": { wMm: 101.6, hMm: 152.4 },
  "5x7": { wMm: 127, hMm: 177.8 },
  a4: { wMm: 210, hMm: 297 },
};

type Grid = { cols: number; rows: number; wMm: number; hMm: number };

function bestGrid(sheet: PhysicalSize, cell: PhysicalSize, gap: number, margin: number): Grid {
  // Try the sheet both ways up. 35x45 photos fit 6 to a portrait 4x6 but 8 to a
  // landscape one, and nobody wants to pay for the two they lost.
  const options: Grid[] = [
    { ...fitGrid(sheet.wMm, sheet.hMm, cell, gap, margin), wMm: sheet.wMm, hMm: sheet.hMm },
    { ...fitGrid(sheet.hMm, sheet.wMm, cell, gap, margin), wMm: sheet.hMm, hMm: sheet.wMm },
  ];
  return options[0].cols * options[0].rows >= options[1].cols * options[1].rows ? options[0] : options[1];
}

function fitGrid(sheetW: number, sheetH: number, cell: PhysicalSize, gap: number, margin: number) {
  const usableW = sheetW - 2 * margin;
  const usableH = sheetH - 2 * margin;
  const cols = Math.floor((usableW + gap) / (cell.wMm + gap));
  const rows = Math.floor((usableH + gap) / (cell.hMm + gap));
  return { cols: Math.max(0, cols), rows: Math.max(0, rows) };
}

export function layoutSheet(
  spec: PhotoSpec,
  opts: SheetOptions,
): { wPx: number; hPx: number; cells: Array<{ x: number; y: number; w: number; h: number }>; count: number } {
  const dpi = opts.dpi ?? spec.dpi;
  const gap = opts.gapMm ?? 2;
  const margin = opts.marginMm ?? 3;
  const grid = bestGrid(SHEETS[opts.sheet], spec.size, gap, margin);

  const wPx = mmToPx(grid.wMm, dpi);
  const hPx = mmToPx(grid.hMm, dpi);
  const cellW = mmToPx(spec.size.wMm, dpi);
  const cellH = mmToPx(spec.size.hMm, dpi);
  const gapPx = mmToPx(gap, dpi);

  const cells: Array<{ x: number; y: number; w: number; h: number }> = [];
  if (grid.cols < 1 || grid.rows < 1) return { wPx, hPx, cells, count: 0 };

  // Centre the whole grid rather than honouring the margin exactly: the margin
  // only decides how many fit, and a centred sheet cuts more forgivingly.
  const gridW = grid.cols * cellW + (grid.cols - 1) * gapPx;
  const gridH = grid.rows * cellH + (grid.rows - 1) * gapPx;
  const originX = Math.round((wPx - gridW) / 2);
  const originY = Math.round((hPx - gridH) / 2);

  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      cells.push({
        x: originX + c * (cellW + gapPx),
        y: originY + r * (cellH + gapPx),
        w: cellW,
        h: cellH,
      });
    }
  }
  return { wPx, hPx, cells, count: cells.length };
}

/**
 * Stack several signature scans vertically on white, as UPSC asks for.
 *
 * The form wants one image holding three separate signatures; people scan them
 * one at a time and then have nowhere to put them.
 */
export function stackSignatures(
  count: number,
  cellW: number,
  cellH: number,
  gapPx = 12,
): { wPx: number; hPx: number; cells: Array<{ x: number; y: number; w: number; h: number }> } {
  const n = Math.max(0, Math.floor(count));
  if (n === 0 || cellW <= 0 || cellH <= 0) return { wPx: Math.max(0, cellW), hPx: 0, cells: [] };

  const cells: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (let i = 0; i < n; i++) {
    cells.push({ x: 0, y: i * (cellH + gapPx), w: cellW, h: cellH });
  }
  return { wPx: cellW, hPx: n * cellH + (n - 1) * gapPx, cells };
}
