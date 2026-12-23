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
  ToolPage,
  Warn,
  bytes,
  decode,
  download,
  stem,
} from "./ToolShell";
import {
  CATEGORIES,
  FILTERS,
  applyFilter,
  type Filter,
  type FilterCategory,
} from "../../editor/filters";
import { LutParseError, isLut3d, loadCube, applyLut, type Lut } from "../../editor/lut";
import { renderDoc } from "../../editor/render";
import { FORMATS, encode, formatBytes, type EncodeFormat } from "../../editor/encode";
import { NEUTRAL, newDoc } from "../../editor/types";

/**
 * Twenty-nine looks, shown on the photo you actually brought.
 *
 * Two decisions shape this page:
 *
 *  - The grid previews are rendered from the user's own picture, not from a
 *    stock swatch. A swatch tells you a filter is warm; your own face tells you
 *    whether the filter is right, which is the only question anyone has.
 *  - `applyFilter` interpolates from NEUTRAL, so every look has a strength
 *    rather than an on/off switch. The slider is the point of the page, so it
 *    sits directly under the preview instead of behind a disclosure.
 *
 * Performance comes from downscaling once. The source is resampled to a 260 px
 * thumbnail buffer and an 1100 px preview buffer the moment it loads; the grid
 * is twenty-nine renders of the small buffer, the preview is one render of the
 * medium buffer, and full resolution is touched only on export.
 */

/* Long edge of the buffer the 29 grid tiles are rendered from. Tiles display
   at roughly 130–190 CSS px, so this still has pixels to spare on a 2x screen
   while keeping a grid render in the low tens of milliseconds. */
const THUMB_EDGE = 260;

/* Long edge of the buffer the big preview is rendered from. Large enough to
   judge grain and clarity, small enough that dragging the strength slider
   re-renders inside a frame or two. */
const PREVIEW_EDGE = 1100;

const EXPORT_FORMATS: readonly EncodeFormat[] = ["image/jpeg", "image/png", "image/webp"];

type Shot = {
  file: File;
  /** Kept at full resolution for export, and for nothing else. */
  full: ImageBitmap;
  thumbSrc: HTMLCanvasElement;
  previewSrc: HTMLCanvasElement;
};

/** The source buffers with the uploaded LUT (if any) already baked in. */
type Grade = { thumb: HTMLCanvasElement; preview: HTMLCanvasElement };

type Thumb = { id: string; url: string };

type LutState = { lut: Lut; name: string };

type Timing = { renderMs: number; totalMs: number };

type CategoryChoice = FilterCategory | "all";

function extFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.ext ?? "jpg";
}

function labelFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.label ?? id;
}

function ctxOf(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  return ctx;
}

function blank(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function release(c: HTMLCanvasElement) {
  c.width = 0;
  c.height = 0;
}

/** Resample once, with the good filter, into a canvas the renderer can read. */
function downscale(src: ImageBitmap, edge: number): HTMLCanvasElement {
  const scale = Math.min(1, edge / Math.max(1, Math.max(src.width, src.height)));
  const out = blank(src.width * scale, src.height * scale);
  const ctx = ctxOf(out);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

/**
 * A copy of `src` with the LUT applied. Returns `src` itself when there is
 * nothing to apply, so the no-LUT path allocates nothing.
 */
function graded(src: HTMLCanvasElement, lut: Lut | null, amount: number): HTMLCanvasElement {
  if (!lut || amount <= 0) return src;
  const out = blank(src.width, src.height);
  const ctx = ctxOf(out);
  ctx.drawImage(src, 0, 0);
  const data = ctx.getImageData(0, 0, out.width, out.height);
  applyLut(data, lut, amount / 100);
  ctx.putImageData(data, 0, 0);
  return out;
}

/** Render one look at one strength, from an already-small buffer. */
function renderLook(src: HTMLCanvasElement, filter: Filter, strength: number): HTMLCanvasElement {
  const doc = newDoc(filter.name, src.width, src.height);
  doc.adjust = applyFilter({ ...NEUTRAL }, filter, strength / 100);
  return renderDoc(doc, src, 1);
}

export default function Filters() {
  const [shot, setShot] = useState<Shot | null>(null);
  const [grade, setGrade] = useState<Grade | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  const [timing, setTiming] = useState<Timing | null>(null);

  const [pick, setPick] = useState("vivid");
  const [strength, setStrength] = useState(100);
  const [category, setCategory] = useState<CategoryChoice>("all");
  const [compare, setCompare] = useState(false);

  const [lut, setLut] = useState<LutState | null>(null);
  const [lutAmount, setLutAmount] = useState(100);
  const [lutError, setLutError] = useState<string | null>(null);
  const [lutOver, setLutOver] = useState(false);

  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(92);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const previewRef = useRef<HTMLCanvasElement>(null);
  const lutInput = useRef<HTMLInputElement>(null);
  const urls = useRef<string[]>([]);
  const timer = useRef<number | null>(null);

  const filter = useMemo(() => FILTERS.find((f) => f.id === pick) ?? FILTERS[0], [pick]);

  const shown = useMemo(
    () => (category === "all" ? FILTERS : FILTERS.filter((f) => f.category === category)),
    [category],
  );

  const thumbUrl = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of thumbs) map.set(t.id, t.url);
    return map;
  }, [thumbs]);

  /* ------------------------------------------------------------ the grid -- */

  const dropThumbs = useCallback(() => {
    for (const u of urls.current) URL.revokeObjectURL(u);
    urls.current = [];
  }, []);

  /**
   * Render all 29 looks off the small buffer and hand back blob URLs.
   *
   * They become <img> tiles rather than 29 live canvases: a browser will hold
   * far more decoded images than canvas contexts, and the grid scrolls better.
   */
  const buildGrid = useCallback(
    async (src: HTMLCanvasElement) => {
      const start = performance.now();
      let renderMs = 0;
      const made: Thumb[] = [];
      for (const f of FILTERS) {
        const t0 = performance.now();
        // Tiles always show the look at full strength; the slider belongs to
        // the big preview, where its effect can actually be judged.
        const canvas = renderLook(src, f, 100);
        renderMs += performance.now() - t0;
        const blob = await encode(canvas, "image/jpeg", 0.82);
        release(canvas);
        made.push({ id: f.id, url: URL.createObjectURL(blob) });
      }
      const totalMs = performance.now() - start;
      dropThumbs();
      urls.current = made.map((m) => m.url);
      setThumbs(made);
      setTiming({ renderMs: Math.round(renderMs), totalMs: Math.round(totalMs) });
    },
    [dropThumbs],
  );

  /* ------------------------------------------------------------- loading -- */

  const take = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      setBusy(true);
      setError(null);
      setSaved(null);
      try {
        const full = await decode(file);
        const thumbSrc = downscale(full, THUMB_EDGE);
        const previewSrc = downscale(full, PREVIEW_EDGE);
        setShot({ file, full, thumbSrc, previewSrc });
        // A freshly loaded photo has no LUT on it yet, so the grade is the
        // source itself and the grid is built straight off the thumb buffer.
        setGrade({ thumb: thumbSrc, preview: previewSrc });
        setLut(null);
        setLutError(null);
        await buildGrid(thumbSrc);
      } catch (e) {
        setShot(null);
        setGrade(null);
        setError(e instanceof Error ? e.message : "That photo could not be opened.");
      } finally {
        setBusy(false);
      }
    },
    [buildGrid],
  );

  const reset = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    dropThumbs();
    setThumbs([]);
    setTiming(null);
    if (grade && shot) {
      if (grade.thumb !== shot.thumbSrc) release(grade.thumb);
      if (grade.preview !== shot.previewSrc) release(grade.preview);
    }
    if (shot) {
      release(shot.thumbSrc);
      release(shot.previewSrc);
      shot.full.close();
    }
    setShot(null);
    setGrade(null);
    setLut(null);
    setLutError(null);
    setLutAmount(100);
    setSaved(null);
    setError(null);
    setStrength(100);
  }, [dropThumbs, shot, grade]);

  /* ----------------------------------------------------------------- LUT -- */

  /** Re-grade both buffers and rebuild the grid, debounced for slider drags. */
  const regrade = useCallback(
    (next: LutState | null, amount: number, immediate: boolean) => {
      if (!shot) return;
      const thumb = graded(shot.thumbSrc, next?.lut ?? null, amount);
      const preview = graded(shot.previewSrc, next?.lut ?? null, amount);
      // Dragging the LUT amount makes a new pair every few milliseconds, so the
      // previous pair is freed here — unless it is the source itself, which the
      // no-LUT path hands back untouched and which export still needs.
      if (grade) {
        if (grade.thumb !== shot.thumbSrc && grade.thumb !== thumb) release(grade.thumb);
        if (grade.preview !== shot.previewSrc && grade.preview !== preview) release(grade.preview);
      }
      setGrade({ thumb, preview });
      if (timer.current !== null) window.clearTimeout(timer.current);
      const run = () => {
        timer.current = null;
        void buildGrid(thumb);
      };
      // The preview updates on every drag; the 29-tile grid waits for a pause,
      // because rebuilding it mid-drag is the one thing that would feel slow.
      if (immediate) run();
      else timer.current = window.setTimeout(run, 180);
    },
    [shot, grade, buildGrid],
  );

  const takeLut = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      setLutError(null);
      if (file.type.startsWith("image/")) {
        setLutError(
          `${file.name} looks like an image. This box takes a .cube LUT file — a small text file of colour values.`,
        );
        return;
      }
      try {
        const parsed = await loadCube(file);
        const next = { lut: parsed, name: file.name };
        setLut(next);
        regrade(next, lutAmount, true);
      } catch (e) {
        setLut(null);
        setLutError(
          e instanceof LutParseError
            ? `${file.name} is not a LUT this reader can use. ${e.message}`
            : e instanceof Error
              ? e.message
              : "That file could not be read as a .cube LUT.",
        );
      }
    },
    [lutAmount, regrade],
  );

  const clearLut = useCallback(() => {
    setLut(null);
    setLutError(null);
    regrade(null, 0, true);
  }, [regrade]);

  /* ------------------------------------------------------------- preview -- */

  useEffect(() => {
    const cv = previewRef.current;
    if (!cv || !grade || !shot) return;
    // Comparing means the file as it arrived: no filter, and no LUT either.
    const src = compare ? shot.previewSrc : grade.preview;
    const out = compare ? src : renderLook(src, filter, strength);
    cv.width = out.width;
    cv.height = out.height;
    ctxOf(cv).drawImage(out, 0, 0);
    if (out !== src) release(out);
  }, [grade, shot, filter, strength, compare]);

  useEffect(() => {
    return () => {
      for (const u of urls.current) URL.revokeObjectURL(u);
      urls.current = [];
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  /* -------------------------------------------------------------- export -- */

  const save = useCallback(async () => {
    if (!shot || saving) return;
    setSaving(true);
    setSaved(null);
    setError(null);
    let base: HTMLCanvasElement | null = null;
    let out: HTMLCanvasElement | null = null;
    try {
      // Full resolution is touched here and nowhere else.
      base = blank(shot.full.width, shot.full.height);
      ctxOf(base).drawImage(shot.full, 0, 0);
      if (lut) {
        const g = graded(base, lut.lut, lutAmount);
        if (g !== base) {
          release(base);
          base = g;
        }
      }
      out = renderLook(base, filter, strength);
      const blob = await encode(out, format, quality / 100);
      download(blob, `${stem(shot.file.name)}-${filter.id}.${extFor(format)}`);
      setSaved(
        `${filter.name} at ${strength}% — ${formatBytes(blob.size)}, ${out.width} × ${out.height} px.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Saving the photo failed.");
    } finally {
      if (base) release(base);
      if (out) release(out);
      setSaving(false);
    }
  }, [shot, saving, lut, lutAmount, filter, strength, format, quality]);

  /* ---------------------------------------------------------------- view -- */

  const categoryOptions = useMemo(
    () => [
      { id: "all" as CategoryChoice, label: `All ${FILTERS.length}` },
      ...CATEGORIES.map((c) => ({ id: c.id as CategoryChoice, label: c.label })),
    ],
    [],
  );

  const formatOptions = useMemo(
    () => EXPORT_FORMATS.map((id) => ({ id, label: labelFor(id) })),
    [],
  );

  const lossy = format !== "image/png";

  return (
    <ToolPage
      title="Photo filters, previewed on your own photo"
      lede="Twenty-nine looks — film, mood, portrait, black and white, vintage — each one shown on the picture you brought rather than on a stock swatch, and each one with a strength you can dial instead of an on/off switch. You can drop in your own .cube LUT too. It all runs on your device; the photo is never uploaded."
    >
      {!shot ? (
        <div className="grid gap-5">
          <DropZone onFiles={(f) => void take(f)} />
          {busy && <Note>Opening the photo and rendering the looks…</Note>}
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP and most other formats your browser can open. Every one of the 29
            tiles is rendered from your photo, so the grid takes a moment on first load and
            nothing after that.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:items-start">
          {/* Explicit placement rather than two column wrappers: on a phone the
              order that matters is preview, then the looks, then the rest. */}
          <div className="lg:col-start-1 lg:row-start-1">
            <Panel title={compare ? "Your photo, unfiltered" : filter.name}>
              <div className="overflow-hidden rounded-[12px] bg-slab-2 ring-1 ring-edge">
                <canvas
                  ref={previewRef}
                  aria-label={`${shot.file.name} with the ${filter.name} filter at ${strength} percent`}
                  className="mx-auto block max-h-[440px] w-auto max-w-full"
                />
              </div>
              <p className="mt-3 text-[0.9375rem] leading-[1.6] text-dim">
                {compare ? "The file exactly as it arrived." : filter.blurb}
              </p>

              <div className="mt-5">
                <Row label={`Strength — ${strength}%`}>
                  <Slider value={strength} min={0} max={100} onChange={setStrength} />
                </Row>
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    tone="quiet"
                    onClick={() => setStrength(strength === 100 ? 60 : 100)}
                  >
                    {strength === 100 ? "Half it" : "Full strength"}
                  </Button>
                  <button
                    type="button"
                    onPointerDown={() => setCompare(true)}
                    onPointerUp={() => setCompare(false)}
                    onPointerLeave={() => setCompare(false)}
                    onFocus={() => setCompare(true)}
                    onBlur={() => setCompare(false)}
                    className="rounded-full bg-night px-5 py-2.5 text-[0.9375rem] font-bold text-bright ring-1 ring-edge transition-transform hover:scale-[1.03]"
                  >
                    Hold to compare
                  </button>
                </div>
                <div className="mt-3">
                  <Note>
                    A filter here is a set of adjustment values, and strength blends them
                    from nothing to the full look — so 40% Noir is a real grade, not a
                    half-opacity overlay.
                  </Note>
                </div>
              </div>
            </Panel>
          </div>

          <div className="lg:col-start-2 lg:row-span-3 lg:row-start-1">
            <Panel title="Pick a look">
              <Chips options={categoryOptions} value={category} onChange={setCategory} />
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {shown.map((f) => {
                  const url = thumbUrl.get(f.id);
                  const on = f.id === pick;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={on}
                      title={f.blurb}
                      onClick={() => setPick(f.id)}
                      className={`overflow-hidden rounded-[12px] bg-night text-left transition-transform hover:scale-[1.02] ${
                        on ? "ring-2 ring-coral" : "ring-1 ring-edge"
                      }`}
                    >
                      <span className="block aspect-[4/3] w-full bg-slab-2">
                        {url && (
                          // A blob URL of the user's own photo; next/image has nothing to add.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={url}
                            alt={`${f.name} applied to your photo`}
                            className="block h-full w-full object-cover"
                          />
                        )}
                      </span>
                      <span
                        className={`block truncate px-2.5 py-2 text-[0.8125rem] font-semibold ${
                          on ? "bg-coral-dim text-bright" : "text-dim"
                        }`}
                      >
                        {f.name}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="mt-4">
                {thumbs.length < FILTERS.length ? (
                  <Note>Rendering the looks on your photo…</Note>
                ) : (
                  <Note>
                    All {FILTERS.length} tiles are your photo, rendered at {grade?.thumb.width ?? 0}{" "}
                    × {grade?.thumb.height ?? 0} px
                    {timing ? ` in ${timing.renderMs} ms` : ""}. {bytes(shot.file.size)} came in;
                    nothing went out.
                  </Note>
                )}
              </div>
            </Panel>
          </div>
          <div className="lg:col-start-1 lg:row-start-2">
            <Panel title="Save it">
              <Row label="Format">
                <Chips options={formatOptions} value={format} onChange={setFormat} />
              </Row>
              {lossy && (
                <Row label={`Quality — ${quality} of 100`}>
                  <Slider value={quality} min={40} max={100} onChange={setQuality} />
                </Row>
              )}
              <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={() => void save()} disabled={saving}>
                  {saving ? "Rendering…" : `Download ${labelFor(format)}`}
                </Button>
                <Button tone="quiet" onClick={reset}>
                  Use another photo
                </Button>
              </div>
              <div className="mt-3">
                {saved ? (
                  <Ok>{saved}</Ok>
                ) : (
                  <Note>
                    The grid and the preview are small working copies. The download is
                    rendered from the full {shot.full.width} × {shot.full.height} px original,
                    which stays untouched on your disk.
                  </Note>
                )}
              </div>
              {error && (
                <div className="mt-3">
                  <Warn>{error}</Warn>
                </div>
              )}
            </Panel>
          </div>

          <div className="lg:col-start-1 lg:row-start-3">
            <Panel title="Your own LUT (.cube)">
              <Note>
                A .cube file is a small text file of colour values — a recipe that says which
                colour every colour becomes — and it is how film looks are traded between
                editing apps. Thousands are free to download; drop one here and it is applied
                underneath whichever filter you pick.
              </Note>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setLutOver(true);
                }}
                onDragLeave={() => setLutOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setLutOver(false);
                  void takeLut(Array.from(e.dataTransfer.files));
                }}
                className={`mt-4 rounded-[14px] border-2 border-dashed p-5 text-center transition-colors ${
                  lutOver ? "border-coral bg-coral-dim/40" : "border-edge-dash bg-night"
                }`}
              >
                <input
                  ref={lutInput}
                  type="file"
                  accept=".cube,text/plain"
                  aria-label="Choose a .cube LUT file"
                  className="sr-only"
                  onChange={(e) => {
                    void takeLut(Array.from(e.target.files ?? []));
                    e.target.value = "";
                  }}
                />
                <p className="text-[0.9375rem] font-semibold text-bright">
                  Drop a .cube file here
                </p>
                <button
                  type="button"
                  onClick={() => lutInput.current?.click()}
                  className="mt-3 rounded-full bg-night px-5 py-2.5 text-[0.9375rem] font-bold text-bright ring-1 ring-edge transition-transform hover:scale-[1.03]"
                >
                  Choose a .cube file
                </button>
              </div>

              {lutError && (
                <div className="mt-4">
                  <Warn>{lutError}</Warn>
                </div>
              )}

              {lut && (
                <div className="mt-4">
                  <Ok>
                    {lut.name} loaded — {isLut3d(lut.lut) ? `3D, ${lut.lut.size}³ entries` : `1D, ${lut.lut.size} entries`}
                    {lut.lut.title ? ` · “${lut.lut.title}”` : ""}. Every tile below now shows
                    it.
                  </Ok>
                  <div className="mt-4">
                    <Row label={`LUT amount — ${lutAmount}%`}>
                      <Slider
                        value={lutAmount}
                        min={0}
                        max={100}
                        onChange={(v) => {
                          setLutAmount(v);
                          regrade(lut, v, false);
                        }}
                      />
                    </Row>
                  </div>
                  <Button tone="quiet" onClick={clearLut}>
                    Remove LUT
                  </Button>
                </div>
              )}
            </Panel>
          </div>

        </div>
      )}
    </ToolPage>
  );
}
