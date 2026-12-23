"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Chips,
  DropZone,
  Note,
  Ok,
  Panel,
  Row,
  Slider,
  TextInput,
  ToolPage,
  Warn,
  bytes,
  decode,
  download,
  stem,
} from "./ToolShell";
import {
  FORM_SPECS,
  PHOTO_SPECS,
  checkSpec,
  cropForSpec,
  getSpec,
  guidesFor,
  layoutSheet,
  mmToPx,
  pixelsFor,
  stackSignatures,
  type FaceBox,
  type FormSpec,
  type PhotoSpec,
} from "../../editor/idphoto";
import { fitToSize } from "../../editor/fit";
import { encode } from "../../editor/encode";
import type { Crop } from "../../editor/types";

/**
 * Passport, visa and exam-form photos.
 *
 * The geometry lives in src/editor/idphoto.ts; this file is the hands and the
 * conscience. Two things shape nearly every decision here:
 *
 *  1. The module takes a chin-to-crown head box rather than detecting a face,
 *     so the person draws it. That is deliberate — a detector's rectangle is
 *     not chin-to-crown, and quietly feeding it one would silently shift every
 *     measurement. The label on the box says "chin to crown" for the same
 *     reason.
 *  2. Thirteen of the fourteen specs in that module are UNVERIFIED. A wrong
 *     number here is somebody's rejected visa or missed exam deadline, so the
 *     page never says "this meets the requirement". It says what the commonly
 *     used numbers are and where to confirm them, and it puts the module's own
 *     `caution` text in front of the person before they start.
 */

const MM_PER_INCH = 25.4;

/** Fallback when the chosen spec went missing; never expected to be hit. */
const FIRST_PHOTO_SPEC: PhotoSpec = PHOTO_SPECS[0];

/**
 * Cautions worth a one-line headline of their own.
 *
 * The module's `caution` strings are thorough but long, and these three say
 * something that changes what the person should *do*, not just how much to
 * trust a number. Burying those inside a paragraph is how they get skipped.
 */
const HEADLINES: Record<string, string> = {
  "in-passport":
    "The size depends on where you are applying. 35x45 mm is the figure for applications filed inside India; several Indian missions abroad ask for 2x2 in or 35x35 mm instead. Check the page of the office you are filing with.",
  "in-aadhaar":
    "UIDAI photographs you at the enrolment centre. It publishes no citizen-facing photo size at all, so nothing below is a requirement — it is a convenient default and no more.",
  "form-ssc":
    "Recent SSC cycles capture the photograph live inside the application module and may not accept an upload at all. Check the notice before you rely on this.",
};

/* ----------------------------------------------------------------- specs ---- */

/**
 * An exam form's photo half, expressed as a PhotoSpec so the same geometry,
 * guides and checks apply. Forms that state pixels rather than millimetres get
 * millimetres back-calculated at 300 DPI, which round-trips exactly through
 * `mmToPx`, so `pixelsFor` returns the form's own numbers.
 */
function specFromForm(form: FormSpec): PhotoSpec {
  const dpi = 300;
  const p = form.photo;
  const size = p.size ?? {
    wMm: ((p.pixels?.w ?? 350) / dpi) * MM_PER_INCH,
    hMm: ((p.pixels?.h ?? 350) / dpi) * MM_PER_INCH,
  };
  return {
    id: `form-${form.id}`,
    name: form.name,
    region: "Exam form",
    size,
    dpi,
    background: "#ffffff",
    minBytes: p.minBytes,
    maxBytes: p.maxBytes,
    source: form.source,
    verified: form.verified,
    caution: form.caution,
  };
}

function customSpec(wMm: number, hMm: number, dpi: number): PhotoSpec {
  const base = getSpec("custom");
  return {
    id: "custom",
    name: "your custom size",
    region: "Any",
    size: { wMm, hMm },
    dpi,
    background: "#ffffff",
    // No `verified: false` warning here: there is no authority to be wrong
    // about. The numbers are the person's own.
    verified: true,
    caution: base?.caution,
  };
}

function num(text: string, fallback: number, lo: number, hi: number): number {
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

/* ------------------------------------------------------------- rendering ---- */

function newCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { canvas, ctx };
}

/** The final photo, at exactly `pixelsFor(spec)`. */
function renderPhoto(img: ImageBitmap, crop: Crop, spec: PhotoSpec): HTMLCanvasElement {
  const px = pixelsFor(spec);
  const { canvas, ctx } = newCanvas(px.w, px.h);
  // Fill first: a crop clamped against an image edge can leave bare canvas,
  // and bare canvas encodes to black in JPEG.
  ctx.fillStyle = spec.background;
  ctx.fillRect(0, 0, px.w, px.h);
  ctx.drawImage(img, crop.x, crop.y, crop.w, crop.h, 0, 0, px.w, px.h);
  return canvas;
}

/** Centre crop to a target aspect ratio, used for signature scans. */
function coverCrop(iw: number, ih: number, aw: number, ah: number): Crop {
  const ar = aw / ah;
  let w = iw;
  let h = iw / ar;
  if (h > ih) {
    h = ih;
    w = ih * ar;
  }
  return { x: Math.round((iw - w) / 2), y: Math.round((ih - h) / 2), w: Math.round(w), h: Math.round(h) };
}

const STACK_GAP = 12;

/**
 * The signature image: one scan, or `stack` copies laid out by
 * `stackSignatures` and centred inside the spec's own pixel box so the result
 * is still the size the form asked for.
 */
function renderSignature(img: ImageBitmap, target: { w: number; h: number }, stack: number): HTMLCanvasElement {
  const { canvas, ctx } = newCanvas(target.w, target.h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (stack > 1) {
    const cellH = Math.max(1, Math.floor((target.h - STACK_GAP * (stack - 1)) / stack));
    const layout = stackSignatures(stack, target.w, cellH, STACK_GAP);
    const offsetY = Math.round((target.h - layout.hPx) / 2);
    const c = coverCrop(img.width, img.height, target.w, cellH);
    for (const cell of layout.cells) {
      ctx.drawImage(img, c.x, c.y, c.w, c.h, cell.x, cell.y + offsetY, cell.w, cell.h);
    }
    return canvas;
  }

  const c = coverCrop(img.width, img.height, target.w, target.h);
  ctx.drawImage(img, c.x, c.y, c.w, c.h, 0, 0, target.w, target.h);
  return canvas;
}

/* ----------------------------------------------------------- byte budgets ---- */

type Made = {
  url: string;
  w: number;
  h: number;
  size: number;
  /** null when the spec sets no ceiling. */
  metBudget: boolean | null;
  underMin: boolean;
  name: string;
};

/**
 * Encode to JPEG, meeting a byte ceiling if there is one.
 *
 * `minWidth`/`minHeight` are pinned to the canvas's own size on purpose:
 * `fitToSize` would happily throw pixels away to hit the budget, and for an ID
 * photo the pixel dimensions ARE the deliverable. So only quality may move.
 */
async function toBlob(
  canvas: HTMLCanvasElement,
  maxBytes: number | undefined,
): Promise<{ blob: Blob; metBudget: boolean | null }> {
  if (!maxBytes) return { blob: await encode(canvas, "image/jpeg", 0.92), metBudget: null };
  const r = await fitToSize(canvas, "image/jpeg", maxBytes, {
    strategy: "quality-first",
    minWidth: canvas.width,
    minHeight: canvas.height,
    minQuality: 15,
  });
  return { blob: r.blob, metBudget: r.hitTarget };
}

/* ------------------------------------------------------------ drag logic ---- */

type Handle = "move" | "nw" | "ne" | "sw" | "se";

const MIN_BOX = 24;

function applyDrag(b: FaceBox, mode: Handle, dx: number, dy: number): FaceBox {
  if (mode === "move") return { ...b, x: b.x + dx, y: b.y + dy };
  let { x, y, w, h } = b;
  if (mode === "nw") {
    x += dx;
    y += dy;
    w -= dx;
    h -= dy;
  } else if (mode === "ne") {
    y += dy;
    w += dx;
    h -= dy;
  } else if (mode === "sw") {
    x += dx;
    w -= dx;
    h += dy;
  } else {
    w += dx;
    h += dy;
  }
  // Hold the far edge still when the box bottoms out, so a fast drag does not
  // flip the box inside out.
  if (w < MIN_BOX) {
    if (mode === "nw" || mode === "sw") x = b.x + b.w - MIN_BOX;
    w = MIN_BOX;
  }
  if (h < MIN_BOX) {
    if (mode === "nw" || mode === "ne") y = b.y + b.h - MIN_BOX;
    h = MIN_BOX;
  }
  return { x, y, w, h };
}

/* ------------------------------------------------------------------ page ---- */

type Kind = "photo" | "form" | "custom";
type Sheet = "4x6" | "5x7" | "a4";

const KINDS: ReadonlyArray<{ id: Kind; label: string }> = [
  { id: "photo", label: "Passport / visa" },
  { id: "form", label: "Exam form" },
  { id: "custom", label: "Custom size" },
];

const SHEETS: ReadonlyArray<{ id: Sheet; label: string }> = [
  { id: "4x6", label: "4x6 in" },
  { id: "5x7", label: "5x7 in" },
  { id: "a4", label: "A4" },
];

const PHOTO_CHOICES = PHOTO_SPECS.filter((s) => s.id !== "custom").map((s) => ({
  id: s.id,
  label: s.name,
  title: s.region,
}));

const FORM_CHOICES = FORM_SPECS.map((f) => ({ id: f.id, label: f.name }));

export default function IdPhoto() {
  const [kind, setKind] = useState<Kind>("photo");
  const [photoId, setPhotoId] = useState<string>(PHOTO_SPECS[0].id);
  const [formId, setFormId] = useState<string>(FORM_SPECS[0].id);
  const [wMm, setWMm] = useState("35");
  const [hMm, setHMm] = useState("45");
  const [dpiText, setDpiText] = useState("300");

  const [img, setImg] = useState<ImageBitmap | null>(null);
  const [fileName, setFileName] = useState("photo");
  const [face, setFace] = useState<FaceBox>({ x: 0, y: 0, w: 1, h: 1 });
  const [error, setError] = useState<string | null>(null);

  const [sheetId, setSheetId] = useState<Sheet>("4x6");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const [sheetMade, setSheetMade] = useState<(Made & { count: number }) | null>(null);

  const [sigImg, setSigImg] = useState<ImageBitmap | null>(null);
  const [sigStack, setSigStack] = useState(true);
  const [sigMade, setSigMade] = useState<Made | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  // Measured, not guessed from a breakpoint: the panel's own content width.
  const [avail, setAvail] = useState(560);
  const dragRef = useRef<{ mode: Handle; px: number; py: number; box: FaceBox } | null>(null);
  const blobUrls = useRef<string[]>([]);

  /* ------------------------------------------------------------- spec ---- */

  const formSpec = useMemo(
    () => (kind === "form" ? (FORM_SPECS.find((f) => f.id === formId) ?? null) : null),
    [kind, formId],
  );

  const spec: PhotoSpec = useMemo(() => {
    if (kind === "form") return specFromForm(formSpec ?? FORM_SPECS[0]);
    if (kind === "custom") {
      return customSpec(num(wMm, 35, 5, 500), num(hMm, 45, 5, 500), Math.round(num(dpiText, 300, 72, 1200)));
    }
    return getSpec(photoId) ?? FIRST_PHOTO_SPEC;
  }, [kind, formSpec, photoId, wMm, hMm, dpiText]);

  const px = useMemo(() => pixelsFor(spec), [spec]);
  const guides = useMemo(() => guidesFor(spec), [spec]);

  const crop = useMemo(
    () => (img ? cropForSpec(img.width, img.height, face, spec) : null),
    [img, face, spec],
  );

  // `checkSpec` wants the head box in crop-relative coordinates.
  const problems = useMemo(() => {
    if (!crop) return [];
    return checkSpec(crop.w, crop.h, { x: face.x - crop.x, y: face.y - crop.y, w: face.w, h: face.h }, spec);
  }, [crop, face, spec]);

  /* ------------------------------------------------------------ intake ---- */

  const track = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    blobUrls.current.push(url);
    return url;
  }, []);

  useEffect(() => {
    const urls = blobUrls.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const clearOutputs = useCallback(() => {
    setMade(null);
    setSheetMade(null);
  }, []);

  const takePhoto = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      setError(null);
      try {
        const bitmap = await decode(file);
        setImg(bitmap);
        setFileName(stem(file.name));
        // A first guess, not a detection: head a little above centre, about
        // 45% of the frame tall. The person drags it onto their own head.
        const h = bitmap.height * 0.45;
        setFace({ x: bitmap.width / 2 - (h * 0.75) / 2, y: bitmap.height * 0.12, w: h * 0.75, h });
        clearOutputs();
      } catch (e) {
        setError(e instanceof Error ? e.message : "That photo could not be opened.");
      }
    },
    [clearOutputs],
  );

  const takeSignature = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    try {
      setSigImg(await decode(file));
      setSigMade(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That signature could not be opened.");
    }
  }, []);

  /* ------------------------------------------------------------ canvas ---- */

  // Fit the preview into the column without ever enlarging: an upscaled preview
  // would flatter a photo that has too few pixels to print.
  //
  // The cap has to come from the column we are actually in, not a constant. A
  // fixed 560 is a desktop column width, and `scale` is not only the preview's
  // size -- the crop box and every pointer coordinate are divided by it. So a
  // canvas wider than the phone could not simply be clamped in CSS: it widened
  // the layout viewport to 620px, which pushed the whole page sideways and
  // shrank the type on every panel.
  const cap = Math.min(560, avail);
  const scale = img ? Math.min(1, cap / img.width, 520 / img.height) : 1;
  const dispW = img ? Math.round(img.width * scale) : 0;
  const dispH = img ? Math.round(img.height * scale) : 0;

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    // ResizeObserver rather than a window listener: the column can change width
    // without the window doing so, and the callback is async, so this never
    // sets state during the effect body.
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setAvail((prev) => (prev === w ? prev : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [img]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || !img || !crop) return;
    el.width = dispW;
    el.height = dispH;
    const ctx = el.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, dispW, dispH);
    ctx.drawImage(img, 0, 0, dispW, dispH);

    const cx = crop.x * scale;
    const cy = crop.y * scale;
    const cw = crop.w * scale;
    const ch = crop.h * scale;

    // Dim everything the crop throws away, so the frame reads at a glance.
    ctx.fillStyle = "rgba(8,8,11,0.68)";
    ctx.fillRect(0, 0, dispW, cy);
    ctx.fillRect(0, cy + ch, dispW, dispH - (cy + ch));
    ctx.fillRect(0, cy, cx, ch);
    ctx.fillRect(cx + cw, cy, dispW - (cx + cw), ch);

    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.strokeRect(cx + 1, cy + 1, Math.max(0, cw - 2), Math.max(0, ch - 2));

    // Head band — where chin and crown are meant to land inside the crop.
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(94,234,187,0.95)";
    ctx.setLineDash([6, 5]);
    for (const f of [guides.headTop, guides.headBottom]) {
      const y = cy + f * ch;
      ctx.beginPath();
      ctx.moveTo(cx, y);
      ctx.lineTo(cx + cw, y);
      ctx.stroke();
    }
    const half = (guides.faceWidth * cw) / 2;
    for (const x of [cx + cw / 2 - half, cx + cw / 2 + half]) {
      ctx.beginPath();
      ctx.moveTo(x, cy + guides.headTop * ch);
      ctx.lineTo(x, cy + guides.headBottom * ch);
      ctx.stroke();
    }

    // Eye line.
    ctx.strokeStyle = "rgba(255,138,110,0.95)";
    ctx.setLineDash([3, 4]);
    const ey = cy + guides.eyeLine * ch;
    ctx.beginPath();
    ctx.moveTo(cx, ey);
    ctx.lineTo(cx + cw, ey);
    ctx.stroke();
    ctx.setLineDash([]);
  }, [img, crop, guides, scale, dispW, dispH]);

  /* ---------------------------------------------------------- dragging ---- */

  // One handler for the box and all four corners, with the role carried on a
  // data attribute. A curried `startDrag(mode)` would read nicer, but calling
  // it from JSX runs it during render, which the refs lint rule rejects.
  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const mode = (e.currentTarget.dataset.handle ?? "move") as Handle;
    dragRef.current = { mode, px: e.clientX, py: e.clientY, box: face };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onDragMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    setFace(applyDrag(d.box, d.mode, (e.clientX - d.px) / scale, (e.clientY - d.py) / scale));
    clearOutputs();
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  /* ------------------------------------------------------------ making ---- */

  const makePhoto = useCallback(async () => {
    if (!img || !crop) return;
    setBusy(true);
    setError(null);
    try {
      const canvas = renderPhoto(img, crop, spec);
      const { blob, metBudget } = await toBlob(canvas, spec.maxBytes);
      setMade({
        url: track(blob),
        w: canvas.width,
        h: canvas.height,
        size: blob.size,
        metBudget,
        underMin: spec.minBytes !== undefined && blob.size < spec.minBytes,
        name: `${fileName}-${spec.id}.jpg`,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The photo could not be rendered.");
    } finally {
      setBusy(false);
    }
  }, [img, crop, spec, fileName, track]);

  const makeSheet = useCallback(async () => {
    if (!img || !crop) return;
    setBusy(true);
    setError(null);
    try {
      const photo = renderPhoto(img, crop, spec);
      const layout = layoutSheet(spec, { sheet: sheetId });
      const { canvas, ctx } = newCanvas(layout.wPx, layout.hPx);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Cut guides go down first and run the full width and height; the photos
      // then cover the parts that cross them, leaving marks a guillotine can
      // line up on in the margins and gaps.
      ctx.strokeStyle = "#b9b9b9";
      ctx.lineWidth = 1;
      const xs = new Set<number>();
      const ys = new Set<number>();
      for (const c of layout.cells) {
        xs.add(c.x);
        xs.add(c.x + c.w);
        ys.add(c.y);
        ys.add(c.y + c.h);
      }
      for (const x of xs) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, canvas.height);
        ctx.stroke();
      }
      for (const y of ys) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(canvas.width, y + 0.5);
        ctx.stroke();
      }
      for (const c of layout.cells) ctx.drawImage(photo, c.x, c.y, c.w, c.h);

      const blob = await encode(canvas, "image/jpeg", 0.94);
      setSheetMade({
        url: track(blob),
        w: canvas.width,
        h: canvas.height,
        size: blob.size,
        metBudget: null,
        underMin: false,
        count: layout.count,
        name: `${fileName}-sheet-${sheetId}.jpg`,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The print sheet could not be rendered.");
    } finally {
      setBusy(false);
    }
  }, [img, crop, spec, sheetId, fileName, track]);

  /* --------------------------------------------------------- signature ---- */

  const sigTarget = useMemo(() => {
    if (!formSpec) return null;
    const s = formSpec.signature;
    if (s.pixels) return s.pixels;
    if (s.size) return { w: mmToPx(s.size.wMm, 300), h: mmToPx(s.size.hMm, 300) };
    return null; // NEET states a byte budget and no dimensions at all.
  }, [formSpec]);

  const wantsThree = !!formSpec?.signature.note && /three|thrice/i.test(formSpec.signature.note);

  const makeSignature = useCallback(async () => {
    if (!sigImg || !formSpec) return;
    setBusy(true);
    setError(null);
    try {
      const target = sigTarget ?? { w: sigImg.width, h: sigImg.height };
      const canvas = renderSignature(sigImg, target, wantsThree && sigStack ? 3 : 1);
      const { blob, metBudget } = await toBlob(canvas, formSpec.signature.maxBytes);
      setSigMade({
        url: track(blob),
        w: canvas.width,
        h: canvas.height,
        size: blob.size,
        metBudget,
        underMin: formSpec.signature.minBytes !== undefined && blob.size < formSpec.signature.minBytes,
        name: `${fileName}-signature-${formSpec.id}.jpg`,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The signature could not be rendered.");
    } finally {
      setBusy(false);
    }
  }, [sigImg, formSpec, sigTarget, wantsThree, sigStack, fileName, track]);

  /* -------------------------------------------------------------- view ---- */

  const headline = HEADLINES[spec.id];
  const budgetLine = (() => {
    const lo = spec.minBytes ? bytes(spec.minBytes) : null;
    const hi = spec.maxBytes ? bytes(spec.maxBytes) : null;
    if (lo && hi) return `${lo} to ${hi}`;
    if (hi) return `up to ${hi}`;
    if (lo) return `at least ${lo}`;
    return "no stated file-size limit";
  })();

  return (
    <ToolPage
      title="Passport, visa and exam form photos"
      lede="Crop a photo to a passport, visa or exam-form size, check it against the usual rules, meet the upload size limit and lay out a sheet to print. Everything happens on your device — the photo is never uploaded."
    >
      <div className="grid gap-6">
        {/* ------------------------------------------------- spec picker -- */}
        <Panel title="1. What is the photo for?">
          <Row label="Type">
            <Chips options={KINDS} value={kind} onChange={setKind} />
          </Row>

          {kind === "photo" && (
            <Row label="Document">
              <Chips options={PHOTO_CHOICES} value={photoId} onChange={setPhotoId} />
            </Row>
          )}

          {kind === "form" && (
            <Row label="Exam">
              <Chips options={FORM_CHOICES} value={formId} onChange={setFormId} />
            </Row>
          )}

          {kind === "custom" && (
            <div className="grid grid-cols-3 gap-3">
              <Row label="Width (mm)">
                <TextInput type="number" min={5} max={500} value={wMm} onChange={(e) => setWMm(e.target.value)} />
              </Row>
              <Row label="Height (mm)">
                <TextInput type="number" min={5} max={500} value={hMm} onChange={(e) => setHMm(e.target.value)} />
              </Row>
              <Row label="DPI">
                <TextInput
                  type="number"
                  min={72}
                  max={1200}
                  value={dpiText}
                  onChange={(e) => setDpiText(e.target.value)}
                />
              </Row>
            </div>
          )}

          <div className="mt-2 grid gap-3">
            <Note>
              {spec.size.wMm.toFixed(spec.size.wMm % 1 === 0 ? 0 : 1)} x{" "}
              {spec.size.hMm.toFixed(spec.size.hMm % 1 === 0 ? 0 : 1)} mm at {spec.dpi} DPI — {px.w} x {px.h} pixels,{" "}
              {budgetLine}.
            </Note>
          </div>
        </Panel>

        {/* ------------------------------------------- accuracy, up front -- */}
        <Panel title="2. Before you rely on these numbers">
          <div className="grid gap-3">
            {headline && <Warn>{headline}</Warn>}

            {!spec.verified && (
              <Warn>
                <strong>These measurements have not been checked against the issuing authority.</strong>{" "}
                {spec.caution}
              </Warn>
            )}

            {spec.verified && spec.id !== "custom" && (
              <Ok>
                Read off the issuing authority&rsquo;s own page. {spec.caution} Requirements still change, so confirm
                before you submit.
              </Ok>
            )}

            {spec.id === "custom" && <Note>{spec.caution}</Note>}

            <Note>
              These are the numbers commonly used for {spec.name}, not an official guarantee. Of the fourteen
              specifications behind this page, only the Canadian passport entry was read off the issuing
              authority&rsquo;s own page; the rest come from secondary sources that disagree with each other. Check the
              current official notification for your own application before you submit anything.
            </Note>

            {spec.source && (
              <Note>
                Official source to check:{" "}
                <a
                  href={spec.source}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="font-semibold text-coral underline underline-offset-2"
                >
                  {spec.source}
                </a>
              </Note>
            )}
          </div>
        </Panel>

        {error && <Warn>{error}</Warn>}

        {/* -------------------------------------------------------- photo -- */}
        {!img ? (
          <Panel title="3. Your photo">
            <DropZone
              onFiles={takePhoto}
              label="Drop your photo here"
              hint="or click to choose — it never leaves your device"
            />
          </Panel>
        ) : (
          <Panel title="3. Put the box on your head, chin to crown">
            <div
              ref={stageRef}
              // An implicit `auto` track sizes to its item's min-content, and the
              // preview carries an inline pixel width, so on a phone the single
              // column became 560px wide and took the layout viewport with it.
              className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[auto_minmax(0,1fr)]"
            >
              {/*
                max-w-full is the circuit breaker, not decoration. The observer
                above measures the grid, and the canvas is inside the grid, so
                without a clamp the canvas sets the width it is measured from
                and 560 stays 560 forever. Clamped, the first frame cannot push
                the layout out, the observer reports the real column, and the
                second frame is correctly sized.
              */}
              <div
                className="relative max-w-full shrink-0 select-none"
                style={{ width: dispW, height: dispH }}
              >
                <canvas
                  ref={canvasRef}
                  className="block max-w-full rounded-[12px]"
                  style={{ width: dispW, height: dispH }}
                />
                <div
                  data-handle="move"
                  onPointerDown={startDrag}
                  onPointerMove={onDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  className="absolute cursor-move rounded-[4px] border-2 border-violet"
                  style={{
                    left: face.x * scale,
                    top: face.y * scale,
                    width: face.w * scale,
                    height: face.h * scale,
                    touchAction: "none",
                  }}
                >
                  <span className="pointer-events-none absolute -top-6 left-0 whitespace-nowrap rounded bg-violet px-1.5 py-0.5 text-[0.6875rem] font-bold text-on-violet">
                    crown
                  </span>
                  <span className="pointer-events-none absolute -bottom-6 left-0 whitespace-nowrap rounded bg-violet px-1.5 py-0.5 text-[0.6875rem] font-bold text-on-violet">
                    chin
                  </span>
                  {(["nw", "ne", "sw", "se"] as const).map((h) => (
                    <span
                      key={h}
                      data-handle={h}
                      onPointerDown={startDrag}
                      onPointerMove={onDragMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      className="absolute h-3.5 w-3.5 rounded-full bg-violet"
                      style={{
                        left: h.includes("w") ? -7 : undefined,
                        right: h.includes("e") ? -7 : undefined,
                        top: h.startsWith("n") ? -7 : undefined,
                        bottom: h.startsWith("s") ? -7 : undefined,
                        cursor: h === "nw" || h === "se" ? "nwse-resize" : "nesw-resize",
                        touchAction: "none",
                      }}
                    />
                  ))}
                </div>
              </div>

              <div className="grid content-start gap-4">
                <Note>
                  Drag the violet box so its top edge sits on the <strong>crown of your head</strong> — the top of your
                  hair as it lies flat — and its bottom edge on the <strong>bottom of your chin</strong>. This is not a
                  face rectangle: it is taller than one, and the whole crop is measured from it.
                </Note>
                <Row label={`Chin-to-crown height: ${Math.round(face.h)} px of ${img.height}`}>
                  <Slider
                    value={Math.round((face.h / img.height) * 100)}
                    min={10}
                    max={95}
                    onChange={(v) => {
                      const h = (v / 100) * img.height;
                      const w = face.w * (h / face.h);
                      // Grow about the centre so the head does not walk off.
                      setFace({
                        x: face.x + (face.w - w) / 2,
                        y: face.y + (face.h - h) / 2,
                        w,
                        h,
                      });
                      clearOutputs();
                    }}
                  />
                </Row>
                <Note>
                  Green dashes: where the head has to start and stop. Orange dashes: the eye line. White frame: the crop
                  you will get.
                </Note>

                <div className="grid gap-2">
                  {problems.length === 0 ? (
                    <Ok>
                      Nothing to flag against the figures this page holds for {spec.name}. That is not the same as the
                      office accepting it — check the official notification.
                    </Ok>
                  ) : (
                    problems.map((p) => <Warn key={p}>{p}</Warn>)
                  )}
                </div>

                <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                  <Button onClick={makePhoto} disabled={busy}>
                    {busy ? "Working…" : `Make the ${px.w} x ${px.h} photo`}
                  </Button>
                  <Button
                    tone="quiet"
                    onClick={() => {
                      setImg(null);
                      setMade(null);
                      setSheetMade(null);
                    }}
                  >
                    Use a different photo
                  </Button>
                </div>
              </div>
            </div>
          </Panel>
        )}

        {/* ------------------------------------------------------- output -- */}
        {made && (
          <Panel title="4. Your photo">
            <div className="flex flex-wrap items-start gap-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={made.url}
                alt={`Your photo cropped to ${spec.name} size`}
                className="max-h-[260px] rounded-[12px] ring-1 ring-edge"
              />
              <div className="grid content-start gap-3">
                <Note>
                  {made.w} x {made.h} pixels — {bytes(made.size)} JPEG.
                </Note>
                {made.metBudget === true && spec.maxBytes && (
                  <Ok>
                    Under the {bytes(spec.maxBytes)} upload limit this page holds for {spec.name}, at the stated pixel
                    size.
                  </Ok>
                )}
                {made.metBudget === false && spec.maxBytes && (
                  <Warn>
                    Could not get under {bytes(spec.maxBytes)} without dropping below {px.w} x {px.h} pixels. This is
                    the smallest we managed at that size: {bytes(made.size)}.
                  </Warn>
                )}
                {made.underMin && spec.minBytes && (
                  <Warn>
                    Smaller than the {bytes(spec.minBytes)} floor some portals enforce. Re-shoot at a higher resolution,
                    or expect the upload to be rejected as too small.
                  </Warn>
                )}
                <Button onClick={() => fetch(made.url).then((r) => r.blob()).then((b) => download(b, made.name))}>
                  Download the photo
                </Button>
              </div>
            </div>
          </Panel>
        )}

        {/* -------------------------------------------------------- sheet -- */}
        {made && (
          <Panel title="5. A sheet to print">
            <Row label="Paper">
              <Chips options={SHEETS} value={sheetId} onChange={setSheetId} />
            </Row>
            <div className="mb-4">
              <Note>
                Copies are tiled with thin cut guides so a print shop can trim them. The layout is tried both ways up
                and the orientation that fits more photos wins, so the sheet may come out landscape.
              </Note>
            </div>
            <Button onClick={makeSheet} disabled={busy}>
              {busy ? "Working…" : "Make the sheet"}
            </Button>
            {sheetMade && (
              <div className="mt-5 flex flex-wrap items-start gap-6">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={sheetMade.url}
                  alt="Print sheet of your photo"
                  className="max-h-[300px] rounded-[12px] bg-white ring-1 ring-edge"
                />
                <div className="grid content-start gap-3">
                  <Note>
                    {sheetMade.count} photos on a {sheetMade.w} x {sheetMade.h} pixel sheet (
                    {((sheetMade.w / spec.dpi) * MM_PER_INCH).toFixed(0)} x{" "}
                    {((sheetMade.h / spec.dpi) * MM_PER_INCH).toFixed(0)} mm at {spec.dpi} DPI) — {bytes(sheetMade.size)}.
                  </Note>
                  <Note>Print at 100% / &ldquo;actual size&rdquo;. Any scaling to fit changes the photo size.</Note>
                  <Button
                    onClick={() =>
                      fetch(sheetMade.url)
                        .then((r) => r.blob())
                        .then((b) => download(b, sheetMade.name))
                    }
                  >
                    Download the sheet
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        )}

        {/* ---------------------------------------------------- signature -- */}
        {formSpec && (
          <Panel title="6. Your signature">
            <div className="mb-4 grid gap-3">
              <Note>
                {formSpec.name} asks for a signature image as well, with its own size limit
                {formSpec.signature.maxBytes ? ` (${bytes(formSpec.signature.minBytes ?? 0)} to ${bytes(formSpec.signature.maxBytes)})` : ""}
                . {formSpec.signature.note}
              </Note>
              {sigTarget ? (
                <Note>
                  It will be produced at {sigTarget.w} x {sigTarget.h} pixels.
                </Note>
              ) : (
                <Note>
                  {formSpec.name} states a file-size limit but no pixel size here, so your scan keeps its own
                  dimensions and only the file size is adjusted.
                </Note>
              )}
            </div>

            {!sigImg ? (
              <DropZone
                onFiles={takeSignature}
                label="Drop your scanned signature"
                hint="black ink on white paper, scanned or photographed"
              />
            ) : (
              <div className="grid gap-4">
                {wantsThree && (
                  <Row label="Layout">
                    <Chips
                      options={[
                        { id: "stack", label: "Stack three signatures" },
                        { id: "single", label: "Just the one scan" },
                      ]}
                      value={sigStack ? "stack" : "single"}
                      onChange={(v) => {
                        setSigStack(v === "stack");
                        setSigMade(null);
                      }}
                    />
                  </Row>
                )}
                <div className="flex flex-wrap gap-3">
                  <Button onClick={makeSignature} disabled={busy}>
                    {busy ? "Working…" : "Make the signature image"}
                  </Button>
                  <Button
                    tone="quiet"
                    onClick={() => {
                      setSigImg(null);
                      setSigMade(null);
                    }}
                  >
                    Use a different scan
                  </Button>
                </div>
                {sigMade && (
                  <div className="flex flex-wrap items-start gap-6">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={sigMade.url}
                      alt="Your signature, cropped and sized"
                      className="max-h-[220px] rounded-[12px] bg-white ring-1 ring-edge"
                    />
                    <div className="grid content-start gap-3">
                      <Note>
                        {sigMade.w} x {sigMade.h} pixels — {bytes(sigMade.size)} JPEG.
                      </Note>
                      {sigMade.metBudget === true && formSpec.signature.maxBytes && (
                        <Ok>Under the {bytes(formSpec.signature.maxBytes)} limit this page holds for {formSpec.name}.</Ok>
                      )}
                      {sigMade.metBudget === false && formSpec.signature.maxBytes && (
                        <Warn>
                          Could not get under {bytes(formSpec.signature.maxBytes)} at this pixel size. Smallest managed:{" "}
                          {bytes(sigMade.size)}.
                        </Warn>
                      )}
                      {sigMade.underMin && formSpec.signature.minBytes && (
                        <Warn>
                          Below the {bytes(formSpec.signature.minBytes)} floor. Scan at a higher resolution if the
                          portal rejects it.
                        </Warn>
                      )}
                      <Button
                        onClick={() =>
                          fetch(sigMade.url)
                            .then((r) => r.blob())
                            .then((b) => download(b, sigMade.name))
                        }
                      >
                        Download the signature
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Panel>
        )}
      </div>
    </ToolPage>
  );
}
