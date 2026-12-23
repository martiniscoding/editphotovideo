"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  analyse,
  autoEnhance,
  autoLevels,
  autoWhiteBalance,
  explain,
  type Analysis,
  type AutoStrength,
} from "../../editor/autofix";
import {
  clearBaseCache,
  makeBaseCache,
  renderDoc,
  type BaseCache,
} from "../../editor/render";
import { encode, formatInfo, type EncodeFormat } from "../../editor/encode";
import { NEUTRAL, newDoc, type Adjustments } from "../../editor/types";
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
  imageData,
  stem,
} from "./ToolShell";

/**
 * Auto-enhance, with the reasoning left in.
 *
 * Every other site has a button that says "Enhanced!" and leaves you guessing.
 * The engine in src/editor/autofix.ts does not touch pixels: it measures the
 * photo and returns slider values. So this page can say exactly what it did —
 * "opened up the dark areas, shadows +18" — show the measurements it decided
 * from, and hand every one of those sliders back so you can disagree with it.
 *
 * The comparison is a single image with a draggable split, not two thumbnails:
 * at thumbnail size a tone correction is invisible, which is the whole reason
 * people distrust auto-enhance in the first place.
 */

/* The preview is capped on the long edge. Analysis is statistically identical
   at this size and a tone pass stays interactive while a slider is dragged;
   the export re-runs the same pass on the full-resolution original. */
const PREVIEW_EDGE = 1100;

type Mode = "enhance" | "balance" | "levels";

const MODES: ReadonlyArray<{ id: Mode; label: string; blurb: string }> = [
  {
    id: "enhance",
    label: "Full enhance",
    blurb:
      "Tone, colour cast and softness together. Each part is decided separately, and anything that is already right is left alone.",
  },
  {
    id: "balance",
    label: "White balance only",
    blurb:
      "Finds the near-neutral surfaces — wall, pavement, cloud, skin — and corrects the cast off those, leaving brightness and contrast exactly as shot.",
  },
  {
    id: "levels",
    label: "Levels only",
    blurb:
      "Black point, white point, contrast and midtones. The fix for a flat, washed-out photo, with no colour touched at all.",
  },
];

const STRENGTHS: ReadonlyArray<{ id: AutoStrength; label: string }> = [
  { id: "gentle", label: "Gentle" },
  { id: "normal", label: "Normal" },
  { id: "strong", label: "Strong" },
];

type Key = keyof Adjustments;

const CONTROLS: ReadonlyArray<{ key: Key; label: string; min: number; max: number }> = [
  { key: "exposure", label: "Exposure", min: -100, max: 100 },
  { key: "contrast", label: "Contrast", min: -100, max: 100 },
  { key: "highlights", label: "Highlights", min: -100, max: 100 },
  { key: "shadows", label: "Shadows", min: -100, max: 100 },
  { key: "whites", label: "Whites", min: -100, max: 100 },
  { key: "blacks", label: "Blacks", min: -100, max: 100 },
  { key: "warmth", label: "Warmth", min: -100, max: 100 },
  { key: "tint", label: "Tint", min: -100, max: 100 },
  { key: "vibrance", label: "Vibrance", min: -100, max: 100 },
  { key: "saturation", label: "Saturation", min: -100, max: 100 },
  { key: "clarity", label: "Clarity", min: -100, max: 100 },
  { key: "sharpen", label: "Sharpen", min: 0, max: 100 },
];

const OFFERED: readonly EncodeFormat[] = ["image/jpeg", "image/png", "image/webp"];

/** Ask the engine for the one sentence that belongs to a single slider. */
function sentenceFor(key: Key, value: number): string {
  return explain({ [key]: value } as Partial<Adjustments>)[0] ?? "";
}

function signed(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

/*
   Warmth is a slider, not a colour temperature, and the renderer does not work
   in Kelvin. But "cooled by about 240 K" is the sentence a photographer can
   actually picture, so the slider move is reported in that currency at a
   deliberately round ~30 K per unit — described as approximate, because it is.
*/
function kelvinNote(v: number): string {
  const k = Math.round((Math.abs(v) * 30) / 10) * 10;
  if (k === 0) return "";
  return v > 0 ? `roughly ${k} K warmer` : `roughly ${k} K cooler`;
}

function autoFor(base: ImageData, mode: Mode, strength: AutoStrength): Partial<Adjustments> {
  if (mode === "balance") return autoWhiteBalance(base);
  if (mode === "levels") return autoLevels(base, { strength });
  return autoEnhance(base, { strength });
}

function merge(auto: Partial<Adjustments>): Adjustments {
  return { ...NEUTRAL, ...auto };
}

/*
   The whole render, not just the tone pass.

   `applyTone` alone would be the obvious shortcut and it is the wrong one:
   exposure, contrast and saturation go through `ctx.filter`, and warmth and
   tint are composited overlays. Only `renderDoc` runs all three stages in the
   right order, so the preview, the download and the editor all agree.
*/
function render(shot: Shot, adjust: Adjustments, scale: number, cache?: BaseCache) {
  const doc = newDoc(shot.file.name, shot.full.width, shot.full.height);
  doc.adjust = adjust;
  return renderDoc(doc, shot.full, scale, { cache });
}

/** Move a freshly rendered canvas onto a visible one, then let it go. */
function paint(target: HTMLCanvasElement, out: HTMLCanvasElement) {
  target.width = out.width;
  target.height = out.height;
  target.getContext("2d")?.drawImage(out, 0, 0);
  out.width = 0;
  out.height = 0;
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

type Shot = { file: File; full: ImageBitmap; base: ImageData; scale: number };

/*
   A labelled group of chips.

   Not `Row`: that is a <label>, and a <label> with no `for` adopts the first
   control inside it — which makes a screen reader announce the first chip as
   "Mode White balance only Levels only". A <label> is right for one slider and
   wrong for a set of buttons, so a group with an explicit label is used here.
*/
function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="mb-4 last:mb-0" role="group" aria-labelledby={id}>
      <span id={id} className="mb-2 block text-[0.875rem] font-semibold text-dim">
        {label}
      </span>
      {children}
    </div>
  );
}

export default function Enhance() {
  const [shot, setShot] = useState<Shot | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [auto, setAuto] = useState<Partial<Adjustments>>({});
  const [adjust, setAdjust] = useState<Adjustments>(NEUTRAL);

  const [mode, setMode] = useState<Mode>("enhance");
  const [strength, setStrength] = useState<AutoStrength>("normal");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(92);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [split, setSplit] = useState(50);

  const beforeRef = useRef<HTMLCanvasElement>(null);
  const afterRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  /* The geometry pass is the expensive part of a render and it does not change
     while a slider is dragged, so it is kept between frames. */
  const cache = useRef<BaseCache>(makeBaseCache());

  /* ------------------------------------------------------------- loading -- */

  const take = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const full = await decode(file);
      const scale = Math.min(1, PREVIEW_EDGE / Math.max(full.width, full.height));
      /* Resize through createImageBitmap, not a canvas draw: the browser does
         it off the main thread and with a decent filter. */
      const small =
        scale < 1
          ? await createImageBitmap(full, {
              resizeWidth: Math.max(1, Math.round(full.width * scale)),
              resizeHeight: Math.max(1, Math.round(full.height * scale)),
              resizeQuality: "high",
            })
          : full;
      const base = imageData(small);
      if (small !== full) small.close();

      const a = analyse(base);
      const decided = autoFor(base, mode, strength);
      // The cache keys on size and scale, not on which photo it holds.
      clearBaseCache(cache.current);
      setShot({ file, full, base, scale });
      setAnalysis(a);
      setAuto(decided);
      setAdjust(merge(decided));
      setSplit(50);
    } catch (e) {
      setShot(null);
      setAnalysis(null);
      setError(e instanceof Error ? e.message : "That photo could not be opened.");
    } finally {
      setBusy(false);
    }
  }, [mode, strength]);

  const redecide = useCallback(
    (nextMode: Mode, nextStrength: AutoStrength) => {
      setMode(nextMode);
      setStrength(nextStrength);
      setSaved(null);
      if (!shot) return;
      const decided = autoFor(shot.base, nextMode, nextStrength);
      setAuto(decided);
      setAdjust(merge(decided));
    },
    [shot],
  );

  const reset = useCallback(() => {
    setAdjust(merge(auto));
    setSaved(null);
  }, [auto]);

  const clear = useCallback(() => {
    setAdjust(NEUTRAL);
    setSaved(null);
  }, []);

  const setKey = useCallback((key: Key, value: number) => {
    setSaved(null);
    setAdjust((prev) => ({ ...prev, [key]: value }));
  }, []);

  /* -------------------------------------------------------------- paint --- */

  useEffect(() => {
    const cv = beforeRef.current;
    if (!cv || !shot) return;
    paint(cv, render(shot, NEUTRAL, shot.scale, cache.current));
  }, [shot]);

  useEffect(() => {
    const cv = afterRef.current;
    if (!cv || !shot) return;
    // The same renderer the editor and the download use; no tone maths here.
    paint(cv, render(shot, adjust, shot.scale, cache.current));
  }, [shot, adjust]);

  useEffect(() => {
    const held = cache.current;
    return () => clearBaseCache(held);
  }, []);

  /* --------------------------------------------------------- comparison --- */

  const seek = useCallback((clientX: number) => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return;
    const next = ((clientX - r.left) / r.width) * 100;
    setSplit(Math.min(100, Math.max(0, next)));
  }, []);

  /* ------------------------------------------------------------- export --- */

  const save = useCallback(async () => {
    if (!shot || saving) return;
    setSaving(true);
    setError(null);
    setSaved(null);
    try {
      // Full resolution, from the untouched original, through the same render.
      const cv = render(shot, adjust, 1);
      const blob = await encode(cv, format, quality / 100);
      const info = formatInfo(format);
      download(blob, `${stem(shot.file.name)}-enhanced.${info.ext}`);
      cv.width = 0;
      cv.height = 0;
      setSaved(`${info.label}, ${bytes(blob.size)}, ${shot.full.width} × ${shot.full.height} px.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo could not be saved.");
    } finally {
      setSaving(false);
    }
  }, [shot, saving, adjust, format, quality]);

  /* -------------------------------------------------------------- derive -- */

  const autoKeys = useMemo(
    () => CONTROLS.filter((c) => auto[c.key] !== undefined && auto[c.key] !== 0),
    [auto],
  );

  const visible = useMemo(
    () =>
      showAll
        ? CONTROLS
        : CONTROLS.filter(
            (c) => (auto[c.key] !== undefined && auto[c.key] !== 0) || adjust[c.key] !== 0,
          ),
    [showAll, auto, adjust],
  );

  const edited = useMemo(
    () => CONTROLS.some((c) => adjust[c.key] !== (auto[c.key] ?? 0)),
    [adjust, auto],
  );

  const untouched = useMemo(() => CONTROLS.every((c) => adjust[c.key] === 0), [adjust]);

  const chosenMode = MODES.find((m) => m.id === mode) ?? MODES[0];
  const lossy = format !== "image/png";

  return (
    <ToolPage
      title="Auto enhance a photo — and see what changed"
      lede="One flat photo in, a corrected one out — with the numbers. This page measures the picture, tells you in plain words which sliders it moved and by how much, and hands every one of them back so you can argue with it. Nothing is uploaded."
    >
      {!shot ? (
        <div className="grid gap-5">
          <DropZone
            onFiles={(f) => void take(f)}
            label={busy ? "Reading the photo…" : "Drop a photo here"}
            hint="or click to choose — it is analysed on your own device and never uploaded"
          />
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP and most other formats your browser can open. iPhone HEIC files
            will not open in Chrome — you will get a message saying so if you try one.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
          {/* ------------------------------------------------ comparison -- */}
          <div className="grid gap-5">
            <Panel title="Before and after">
              <div
                ref={wrapRef}
                onPointerDown={(e) => {
                  dragging.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  seek(e.clientX);
                }}
                onPointerMove={(e) => {
                  if (dragging.current) seek(e.clientX);
                }}
                onPointerUp={() => {
                  dragging.current = false;
                }}
                onPointerCancel={() => {
                  dragging.current = false;
                }}
                className="relative touch-none select-none overflow-hidden rounded-[12px] bg-slab-2 ring-1 ring-edge"
              >
                <canvas ref={beforeRef} className="block h-auto w-full" aria-label="The photo as it came in" />
                <div
                  className="absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 0 0 ${split}%)` }}
                >
                  <canvas
                    ref={afterRef}
                    className="absolute inset-0 block h-full w-full"
                    aria-label="The photo with the enhancement applied"
                  />
                </div>

                <div
                  className="pointer-events-none absolute inset-y-0 w-px bg-coral"
                  style={{ left: `${split}%` }}
                />
                <button
                  type="button"
                  role="slider"
                  aria-label="Drag to compare the original with the enhanced photo"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(split)}
                  aria-valuetext={`${Math.round(split)}% enhanced`}
                  onKeyDown={(e) => {
                    const step = e.shiftKey ? 10 : 2;
                    if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      setSplit((p) => Math.max(0, p - step));
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault();
                      setSplit((p) => Math.min(100, p + step));
                    } else if (e.key === "Home") {
                      e.preventDefault();
                      setSplit(0);
                    } else if (e.key === "End") {
                      e.preventDefault();
                      setSplit(100);
                    }
                  }}
                  style={{ left: `${split}%` }}
                  className="absolute top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-coral bg-night text-[0.8125rem] font-bold text-bright shadow-sm"
                >
                  ↔
                </button>

                <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-night/90 px-2.5 py-1 text-[0.75rem] font-bold text-bright ring-1 ring-edge">
                  Original
                </span>
                <span className="pointer-events-none absolute right-3 top-3 rounded-full bg-night/90 px-2.5 py-1 text-[0.75rem] font-bold text-bright ring-1 ring-edge">
                  Enhanced
                </span>
              </div>
              <div className="mt-3">
                <Note>
                  Drag the handle, or focus it and use the arrow keys. The right of the line
                  is the real tone pass at preview size — the same code that writes your
                  download, so what you see here is what you get.
                </Note>
              </div>
            </Panel>

            {/* --------------------------------------------- what changed -- */}
            <Panel title="What it changed">
              {autoKeys.length === 0 ? (
                <Ok>
                  Nothing worth changing. {chosenMode.label} looked at this photo and decided
                  it is already in good shape — the sliders below are yours to move anyway.
                  Being willing to do nothing is deliberate: the usual failure of auto-enhance
                  is mangling a picture that was fine.
                </Ok>
              ) : (
                <ul className="grid gap-3">
                  {autoKeys.map((c) => {
                    const v = auto[c.key] as number;
                    const now = adjust[c.key];
                    return (
                      <li
                        key={c.key}
                        className="rounded-[12px] border-l-[3px] border-violet bg-night px-4 py-3"
                      >
                        <p className="text-[0.9375rem] font-semibold text-bright">
                          {c.label} {signed(v)}
                          {c.key === "warmth" && kelvinNote(v) && (
                            <span className="font-normal text-muted"> · {kelvinNote(v)}</span>
                          )}
                          {now !== v && (
                            <span className="font-normal text-muted">
                              {" "}
                              · you moved it to {signed(now)}
                            </span>
                          )}
                        </p>
                        <p className="mt-1 text-[0.875rem] leading-[1.6] text-dim">
                          {sentenceFor(c.key, v)}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            {/* ------------------------------------------------- measured -- */}
            {analysis && (
              <Panel title="What it measured">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[0.875rem] sm:grid-cols-3">
                  <div>
                    <dt className="text-muted">Black point</dt>
                    <dd className="font-semibold text-bright">{analysis.blackPoint} / 255</dd>
                  </div>
                  <div>
                    <dt className="text-muted">White point</dt>
                    <dd className="font-semibold text-bright">{analysis.whitePoint} / 255</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Median tone</dt>
                    <dd className="font-semibold text-bright">{analysis.median} / 255</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Range in use</dt>
                    <dd className="font-semibold text-bright">{pct(analysis.contrastUse)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Clipped shadows</dt>
                    <dd className="font-semibold text-bright">{pct(analysis.clippedShadows)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Clipped highlights</dt>
                    <dd className="font-semibold text-bright">
                      {pct(analysis.clippedHighlights)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Colour cast</dt>
                    <dd className="font-semibold text-bright">
                      {Math.abs(analysis.cast.warmth) < 2 && Math.abs(analysis.cast.tint) < 2
                        ? "neutral"
                        : `${signed(Math.round(analysis.cast.warmth))} warm, ${signed(Math.round(analysis.cast.tint))} tint`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Colourfulness</dt>
                    <dd className="font-semibold text-bright">{pct(analysis.saturationMean)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Focus</dt>
                    <dd className="font-semibold text-bright">{pct(analysis.sharpness)}</dd>
                  </div>
                </dl>
                <div className="mt-4">
                  <Note>
                    Percentiles, not extremes: one dead pixel or one blown specular highlight
                    would otherwise decide the correction for the whole photo.
                    {analysis.backlit
                      ? " The middle of this frame is much darker than its surroundings, so this was treated as backlit — shadows are opened instead of exposure raised, which would have blown the background out."
                      : ""}
                  </Note>
                </div>
              </Panel>
            )}
          </div>

          {/* ---------------------------------------------------- controls -- */}
          <div className="grid gap-5">
            <Panel title="Your photo">
              <p className="truncate text-[0.9375rem] font-semibold text-bright">
                {shot.file.name}
              </p>
              <p className="mt-1.5 text-[0.875rem] text-muted">
                {shot.full.width} × {shot.full.height} px · {bytes(shot.file.size)}
              </p>
              <div className="mt-4">
                <Button
                  tone="quiet"
                  onClick={() => {
                    shot.full.close();
                    setShot(null);
                    setAnalysis(null);
                    setAuto({});
                    setAdjust(NEUTRAL);
                    setSaved(null);
                    setError(null);
                  }}
                >
                  Use another photo
                </Button>
              </div>
            </Panel>

            <Panel title="What to fix">
              <Group label="Mode">
                <Chips
                  options={MODES.map((m) => ({ id: m.id, label: m.label }))}
                  value={mode}
                  onChange={(m) => redecide(m, strength)}
                />
              </Group>
              <Note>{chosenMode.blurb}</Note>
              {mode !== "balance" && (
                <div className="mt-4">
                  <Group label="How far to push it">
                    <Chips
                      options={STRENGTHS.map((s) => ({ id: s.id, label: s.label }))}
                      value={strength}
                      onChange={(s) => redecide(mode, s)}
                    />
                  </Group>
                  <Note>
                    Strength scales every decision at once. Gentle is the safe one for a photo
                    that is nearly right; strong is for a genuinely flat scan.
                  </Note>
                </div>
              )}
            </Panel>

            <Panel title="Adjust it yourself">
              {visible.length === 0 ? (
                <Note>
                  Nothing was changed, so there is nothing listed. Show every control to move
                  the sliders by hand.
                </Note>
              ) : (
                visible.map((c) => {
                  const v = adjust[c.key];
                  const a = auto[c.key];
                  const fromAuto = a !== undefined && a !== 0;
                  return (
                    <Row
                      key={c.key}
                      label={`${c.label} · ${signed(v)}${fromAuto ? ` (auto ${signed(a)})` : ""}`}
                    >
                      <Slider
                        value={v}
                        min={c.min}
                        max={c.max}
                        onChange={(n) => setKey(c.key, n)}
                      />
                    </Row>
                  );
                })
              )}
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button tone="quiet" onClick={() => setShowAll((s) => !s)}>
                  {showAll ? "Only what changed" : "Show every control"}
                </Button>
                <Button tone="quiet" onClick={reset} disabled={!edited}>
                  Back to auto
                </Button>
                <Button tone="quiet" onClick={clear} disabled={untouched}>
                  Zero everything
                </Button>
              </div>
            </Panel>

            <Panel title="Save it">
              <Group label="Format">
                <Chips
                  options={OFFERED.map((id) => ({ id, label: formatInfo(id).label }))}
                  value={format}
                  onChange={(f) => {
                    setFormat(f);
                    setSaved(null);
                  }}
                />
              </Group>
              {lossy && (
                <Row label={`Quality · ${quality} of 100`}>
                  <Slider
                    value={quality}
                    min={40}
                    max={100}
                    onChange={(q) => {
                      setQuality(q);
                      setSaved(null);
                    }}
                  />
                </Row>
              )}
              <Note>
                {format === "image/png"
                  ? "PNG is lossless, so the enhancement is the only thing that changes the pixels. The file will be large."
                  : format === "image/webp"
                    ? "WebP reaches a size at better quality than JPG. Check whatever you are uploading to accepts it."
                    : "JPG is accepted everywhere. Above about 90 the extra bytes buy very little."}
              </Note>
              <div className="mt-4 flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={() => void save()} disabled={saving}>
                  {saving ? "Saving…" : "Download enhanced photo"}
                </Button>
              </div>
              {saved && (
                <div className="mt-4">
                  <Ok>Saved at full resolution — {saved}</Ok>
                </div>
              )}
              <div className="mt-3">
                <Note>
                  The download is re-rendered from your untouched original at{" "}
                  {shot.full.width} × {shot.full.height}, not from the preview above. Your
                  original file is never modified.
                </Note>
              </div>
              {error && (
                <div className="mt-4">
                  <Warn>{error}</Warn>
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </ToolPage>
  );
}
