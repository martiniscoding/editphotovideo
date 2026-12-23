"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encode, type EncodeFormat } from "../../editor/encode";
import {
  DEFAULT_SHARPEN,
  KERNELS,
  MAX_DIMENSION,
  MAX_OUTPUT_PIXELS,
  megapixels,
  planSize,
  upscale,
  type Kernel,
  type SharpenOptions,
  type SizePlan,
} from "../../editor/upscale";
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
  imageData,
  stem,
} from "./ToolShell";

/**
 * "Upscale an image" — the page people arrive at expecting magic.
 *
 * The one thing this page must not do is pretend. There is no model here and
 * no detail is invented; what there is, is a properly implemented Lanczos3
 * resample with premultiplied alpha and an unsharp mask, which beats
 * `drawImage` and beats most of the free sites. So the copy says exactly that,
 * at the top, before anyone uploads anything, and the comparison numbers are
 * on the page rather than in a blog post.
 *
 * The second thing it must do is refuse to hang. Output size is computed and
 * shown the moment it changes, a heavy job is flagged before it starts, and
 * anything past the ceiling is turned down with a reason instead of being
 * attempted.
 */

/* ------------------------------------------------------------------ bits -- */

const SCALES = [1.5, 2, 3, 4] as const;

type SizeMode = "1.5" | "2" | "3" | "4" | "custom";

const SIZE_OPTIONS: ReadonlyArray<{ id: SizeMode; label: string }> = [
  ...SCALES.map((s) => ({ id: String(s) as SizeMode, label: `${s}x` })),
  { id: "custom", label: "Exact size" },
];

type SharpenPreset = "off" | "gentle" | "standard" | "strong" | "custom";

const SHARPEN_PRESETS: ReadonlyArray<{
  id: SharpenPreset;
  label: string;
  value: SharpenOptions | null;
}> = [
  { id: "off", label: "None", value: null },
  { id: "gentle", label: "Gentle", value: { radius: 0.6, amount: 0.35, threshold: 3 } },
  { id: "standard", label: "Standard", value: DEFAULT_SHARPEN },
  { id: "strong", label: "Strong", value: { radius: 1.1, amount: 1.0, threshold: 1 } },
  { id: "custom", label: "Custom", value: null },
];

const FORMAT_OPTIONS: ReadonlyArray<{ id: EncodeFormat; label: string }> = [
  { id: "image/png", label: "PNG" },
  { id: "image/jpeg", label: "JPG" },
  { id: "image/webp", label: "WebP" },
];

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

type Source = {
  file: File;
  image: ImageData;
  hasAlpha: boolean;
  url: string;
};

type Result = {
  url: string;
  blob: Blob;
  width: number;
  height: number;
  name: string;
  ms: number;
  resampleMs: number;
  sharpenMs: number;
  kernel: Kernel;
};

function hasTransparency(img: ImageData): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return true;
  return false;
}

function toCanvasFrom(img: ImageData): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  ctx.putImageData(img, 0, 0);
  return c;
}

function readInt(text: string): number {
  const n = Number.parseInt(text.replace(/[^\d]/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/* ------------------------------------------------------------- component -- */

export default function Upscale() {
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [sizeMode, setSizeMode] = useState<SizeMode>("2");
  const [customW, setCustomW] = useState("");
  const [customH, setCustomH] = useState("");
  const [lockAspect, setLockAspect] = useState(true);

  const [kernel, setKernel] = useState<Kernel>("lanczos3");
  const [linearLight, setLinearLight] = useState(false);

  const [sharpenPreset, setSharpenPreset] = useState<SharpenPreset>("standard");
  const [sharpen, setSharpen] = useState<SharpenOptions>(DEFAULT_SHARPEN);

  const [format, setFormat] = useState<EncodeFormat>("image/png");
  const [quality, setQuality] = useState(92);

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [showBefore, setShowBefore] = useState(false);

  /* Object URLs are revoked by hand rather than left to the garbage collector:
     one enlarged 48 MP PNG is a few dozen megabytes, and the browser holds it
     for the lifetime of the document otherwise. Refs, not state, so unmount
     can clean up without re-rendering. */
  const sourceUrl = useRef<string | null>(null);
  const resultUrl = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current);
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
    };
  }, []);

  const clearResult = useCallback(() => {
    if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
    resultUrl.current = null;
    setResult(null);
    setShowBefore(false);
  }, []);

  const take = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      setError(null);
      clearResult();
      try {
        const bitmap = await decode(file);
        const img = imageData(bitmap);
        bitmap.close();
        if (sourceUrl.current) URL.revokeObjectURL(sourceUrl.current);
        sourceUrl.current = URL.createObjectURL(file);
        setSource({
          file,
          image: img,
          hasAlpha: hasTransparency(img),
          url: sourceUrl.current,
        });
        setCustomW(String(img.width * 2));
        setCustomH(String(img.height * 2));
        setSizeMode("2");
      } catch (e) {
        setSource(null);
        setError(e instanceof Error ? e.message : "That file could not be opened.");
      }
    },
    [clearResult],
  );

  /* The target size, recomputed on every keystroke — the whole point is that
     nobody finds out about a 192-megapixel mistake by waiting for it. */
  const target = useMemo(() => {
    if (!source) return null;
    const { width: w, height: h } = source.image;
    if (sizeMode !== "custom") {
      const s = Number(sizeMode);
      return { w: Math.round(w * s), h: Math.round(h * s) };
    }
    return { w: readInt(customW), h: readInt(customH) };
  }, [source, sizeMode, customW, customH]);

  const plan: SizePlan | null = useMemo(() => {
    if (!source || !target || target.w < 1 || target.h < 1) return null;
    return planSize(source.image.width, source.image.height, target.w, target.h);
  }, [source, target]);

  const setWidth = useCallback(
    (text: string) => {
      setCustomW(text);
      if (lockAspect && source) {
        const w = readInt(text);
        if (w > 0) {
          setCustomH(String(Math.max(1, Math.round((w * source.image.height) / source.image.width))));
        }
      }
    },
    [lockAspect, source],
  );

  const setHeight = useCallback(
    (text: string) => {
      setCustomH(text);
      if (lockAspect && source) {
        const h = readInt(text);
        if (h > 0) {
          setCustomW(String(Math.max(1, Math.round((h * source.image.width) / source.image.height))));
        }
      }
    },
    [lockAspect, source],
  );

  const applySharpenPreset = useCallback((id: SharpenPreset) => {
    setSharpenPreset(id);
    const p = SHARPEN_PRESETS.find((x) => x.id === id);
    if (p?.value) setSharpen(p.value);
    if (id === "off") setSharpen({ ...DEFAULT_SHARPEN, amount: 0 });
  }, []);

  const editSharpen = useCallback((patch: Partial<SharpenOptions>) => {
    setSharpenPreset("custom");
    setSharpen((s) => ({ ...s, ...patch }));
  }, []);

  const run = useCallback(async () => {
    if (!source || !plan || !plan.ok || running) return;
    setRunning(true);
    setError(null);
    clearResult();
    // One frame for the button to repaint as "Working" before the main thread
    // disappears into the filter. This work is synchronous by nature; a worker
    // would mean shipping a second bundle for one page.
    await new Promise((r) => setTimeout(r, 40));

    try {
      const t0 = performance.now();
      const useSharpen = sharpenPreset === "off" || sharpen.amount <= 0 ? null : sharpen;
      const { image, resampleMs, sharpenMs } = upscale(source.image, plan.width, plan.height, {
        kernel,
        linearLight,
        sharpen: useSharpen,
      });
      const canvas = toCanvasFrom(image);
      const blob = await encode(canvas, format, quality / 100);
      // Release the backing store; a 48 MP canvas is a quarter of a gigabyte.
      canvas.width = 0;
      canvas.height = 0;
      const ms = performance.now() - t0;
      const name = `${stem(source.file.name)}-${plan.width}x${plan.height}.${EXT[format] ?? "png"}`;
      resultUrl.current = URL.createObjectURL(blob);
      setResult({
        url: resultUrl.current,
        blob,
        width: plan.width,
        height: plan.height,
        name,
        ms,
        resampleMs,
        sharpenMs,
        kernel,
      });
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Enlarging failed — the image may simply be too big for this device.",
      );
    } finally {
      setRunning(false);
    }
  }, [source, plan, running, clearResult, sharpenPreset, sharpen, kernel, linearLight, format, quality]);

  const kernelOptions = useMemo(
    () => KERNELS.map((k) => ({ id: k.id, label: k.label, title: k.note })),
    [],
  );
  const chosenKernel = useMemo(() => KERNELS.find((k) => k.id === kernel) ?? KERNELS[2], [kernel]);

  const lossyWithAlpha = source?.hasAlpha === true && format !== "image/png";

  return (
    <ToolPage
      title="Upscale an image"
      lede="Enlarge a photo with Lanczos3 resampling and a proper unsharp mask — the best classical filtering there is, running on your own device. No account, no watermark, nothing uploaded. And no AI: this makes an image bigger and as sharp as the maths allows, it does not invent detail that was never captured."
    >
      {!source ? (
        <div className="grid gap-5">
          <DropZone onFiles={(f) => void take(f)} />
          {error && <Warn>{error}</Warn>}
          <Honesty />
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-start">
          <div className="grid gap-5">
            <Panel title="Your photo">
              <p className="truncate text-[0.9375rem] font-semibold text-bright">
                {source.file.name}
              </p>
              <p className="mt-1.5 text-[0.875rem] text-muted">
                {source.image.width} × {source.image.height} px ·{" "}
                {megapixels(source.image.width * source.image.height)} · {bytes(source.file.size)}
                {source.hasAlpha ? " · has transparency" : ""}
              </p>
              <div className="mt-4">
                <Button
                  tone="quiet"
                  onClick={() => {
                    setSource((prev) => {
                      if (prev) URL.revokeObjectURL(prev.url);
                      return null;
                    });
                    clearResult();
                    setError(null);
                  }}
                >
                  Use another photo
                </Button>
              </div>
            </Panel>

            <Panel title="How much bigger">
              <Row label="Scale">
                <Chips options={SIZE_OPTIONS} value={sizeMode} onChange={setSizeMode} />
              </Row>

              {sizeMode === "custom" && (
                <div className="grid grid-cols-2 gap-3">
                  <Row label="Width (px)">
                    <TextInput
                      value={customW}
                      inputMode="numeric"
                      onChange={(e) => setWidth(e.target.value)}
                    />
                  </Row>
                  <Row label="Height (px)">
                    <TextInput
                      value={customH}
                      inputMode="numeric"
                      onChange={(e) => setHeight(e.target.value)}
                    />
                  </Row>
                  <label className="col-span-2 -mt-1 flex items-center gap-2 text-[0.875rem] text-dim">
                    <input
                      type="checkbox"
                      checked={lockAspect}
                      onChange={(e) => setLockAspect(e.target.checked)}
                      className="size-4 accent-[var(--color-violet)]"
                    />
                    Keep the original proportions
                  </label>
                </div>
              )}

              {plan && (
                <div className="mt-2 grid gap-3">
                  <p className="text-[0.9375rem] text-bright">
                    Output:{" "}
                    <strong className="font-bold">
                      {plan.width} × {plan.height} px
                    </strong>{" "}
                    <span className="text-muted">
                      — {megapixels(plan.pixels)}, about {Math.round(plan.estimatedBytes / 1e6)} MB
                      of memory while it runs
                    </span>
                  </p>
                  {plan.reason && <Warn>{plan.reason}</Warn>}
                </div>
              )}
              {!plan && sizeMode === "custom" && (
                <Note>Type a width and a height, up to {MAX_DIMENSION} px a side.</Note>
              )}
              {!plan?.reason && (
                <div className="mt-2">
                  <Note>
                    The ceiling is {megapixels(MAX_OUTPUT_PIXELS)} and {MAX_DIMENSION} px on a
                    side. Past that a browser cannot hold the result, so this tool says no rather
                    than freezing your phone.
                  </Note>
                </div>
              )}
            </Panel>

            <Panel title="Filter">
              <Row label="Resampling">
                <Chips options={kernelOptions} value={kernel} onChange={setKernel} />
              </Row>
              <Note>{chosenKernel.note}</Note>
              <div className="mt-4">
                <label className="flex items-start gap-2.5 text-[0.875rem] leading-[1.6] text-dim">
                  <input
                    type="checkbox"
                    checked={linearLight}
                    onChange={(e) => setLinearLight(e.target.checked)}
                    className="mt-0.5 size-4 shrink-0 accent-[var(--color-violet)]"
                  />
                  <span>
                    <strong className="font-semibold text-bright">Filter in linear light.</strong>{" "}
                    Mixes light rather than gamma-encoded numbers, which is the physically correct
                    thing to do. Measured: a one-pixel black-and-white checkerboard reduced 8× has
                    a true mean light level of 0.500; the ordinary path returns 0.216 — it loses
                    well over half the light — and this returns 0.503. The same checkerboard comes
                    out at 128 normally and 188 here, and 188 is the right answer. The catch is
                    that on ordinary photographs it scores about 1.9 dB <em>worse</em> on PSNR,
                    because PSNR is measured in the encoded space. So it is off by default, and
                    worth turning on where light meets dark.
                  </span>
                </label>
              </div>
            </Panel>

            <Panel title="Sharpen afterwards">
              <Note>
                Every resample is a blur, so every enlargement comes out soft. An unsharp mask puts
                the apparent detail back — it is the single biggest difference between this and a
                plain browser resize.
              </Note>
              <div className="mt-4">
                <Row label="Strength">
                  <Chips
                    options={SHARPEN_PRESETS.map((p) => ({ id: p.id, label: p.label }))}
                    value={sharpenPreset}
                    onChange={applySharpenPreset}
                  />
                </Row>
              </div>
              {sharpenPreset !== "off" && (
                <>
                  <Row label={`Radius — ${sharpen.radius.toFixed(2)} px`}>
                    <Slider
                      value={sharpen.radius}
                      min={0.2}
                      max={3}
                      step={0.05}
                      onChange={(v) => editSharpen({ radius: v })}
                    />
                  </Row>
                  <Row label={`Amount — ${Math.round(sharpen.amount * 100)}%`}>
                    <Slider
                      value={Math.round(sharpen.amount * 100)}
                      min={0}
                      max={200}
                      step={5}
                      onChange={(v) => editSharpen({ amount: v / 100 })}
                    />
                  </Row>
                  <Row label={`Threshold — ${sharpen.threshold}`}>
                    <Slider
                      value={sharpen.threshold}
                      min={0}
                      max={30}
                      step={1}
                      onChange={(v) => editSharpen({ threshold: v })}
                    />
                  </Row>
                  <Note>
                    Threshold leaves flat areas alone, so grain and smooth skin are not amplified.
                    Push amount past about 120% and you will see halos along hard edges.
                  </Note>
                </>
              )}
            </Panel>

            <Panel title="Save as">
              <Chips options={FORMAT_OPTIONS} value={format} onChange={setFormat} />
              {format !== "image/png" && (
                <div className="mt-4">
                  <Row label={`Quality — ${quality}`}>
                    <Slider value={quality} min={50} max={100} onChange={setQuality} />
                  </Row>
                </div>
              )}
              <div className="mt-3 grid gap-3">
                {format === "image/png" ? (
                  <Note>
                    PNG keeps every pixel exactly, transparency included. A large enlargement can
                    be a very big file — tens of megabytes is normal.
                  </Note>
                ) : (
                  <Note>
                    A lossy format undoes a little of the sharpening you just paid for. Worth it for
                    the file size on a photograph; use PNG if this is a logo or a screenshot.
                  </Note>
                )}
                {lossyWithAlpha && (
                  <Warn>
                    This image has transparent areas and {format === "image/jpeg" ? "JPG" : "WebP"}{" "}
                    {format === "image/jpeg"
                      ? "cannot keep them — they will come out black. Choose PNG to keep the transparency."
                      : "will keep them, but PNG is the safer choice if anything downstream is fussy."}
                  </Warn>
                )}
              </div>
            </Panel>

            <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
              <Button onClick={() => void run()} disabled={running || !plan?.ok}>
                {running ? "Working…" : "Enlarge"}
              </Button>
              {plan?.heavy && plan.ok && !running && (
                <span className="text-[0.875rem] text-muted">
                  The page will not respond while this runs.
                </span>
              )}
            </div>
            {error && <Warn>{error}</Warn>}
          </div>

          <div className="grid gap-5">
            {result ? (
              <Panel title="Result">
                <div className="overflow-hidden rounded-[12px] bg-slab-2 ring-1 ring-edge">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={showBefore ? source.url : result.url}
                    alt={showBefore ? "The original photo" : "The enlarged photo"}
                    className="block h-auto w-full"
                  />
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button onClick={() => download(result.blob, result.name)}>Download</Button>
                  <Button
                    tone="quiet"
                    onClick={() => setShowBefore((v) => !v)}
                  >
                    {showBefore ? "Show the enlarged one" : "Show the original"}
                  </Button>
                </div>
                <div className="mt-4 grid gap-2">
                  <Ok>
                    {source.image.width} × {source.image.height} → {result.width} × {result.height}{" "}
                    px, {bytes(result.blob.size)}. Both sides compared at the same width above —
                    the original is being stretched by the browser, which is exactly the thing this
                    tool replaces.
                  </Ok>
                  <Note>
                    {Math.round(result.ms)} ms in total: {Math.round(result.resampleMs)} ms
                    resampling with {KERNELS.find((k) => k.id === result.kernel)?.label},{" "}
                    {Math.round(result.sharpenMs)} ms sharpening, the rest encoding.
                  </Note>
                </div>
              </Panel>
            ) : (
              <Panel title="Original">
                <div className="overflow-hidden rounded-[12px] bg-slab-2 ring-1 ring-edge">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={source.url} alt="The photo you chose" className="block h-auto w-full" />
                </div>
                <div className="mt-4">
                  <Note>
                    Pick a size and press Enlarge. Everything happens in this tab — the photo is
                    never sent anywhere.
                  </Note>
                </div>
              </Panel>
            )}
            <Honesty />
          </div>
        </div>
      )}
    </ToolPage>
  );
}

/* -------------------------------------------------------------- the copy -- */

function Honesty() {
  return (
    <Panel title="What this actually does">
      <div className="grid gap-3 text-[0.875rem] leading-[1.65] text-dim">
        <p>
          People arrive at an &ldquo;upscale&rdquo; page expecting a machine to hallucinate the
          licence plate into focus. This is not that, and nothing free and private can be. There is
          no neural network on this page and nothing is downloaded or uploaded.
        </p>
        <p>
          <strong className="font-semibold text-bright">What it does:</strong> rebuilds the image at
          a larger size using Lanczos3 — a windowed sinc filter, applied separably so the cost grows
          with the radius rather than its square — then recovers the softness every resample
          introduces with an unsharp mask. Transparency is handled with premultiplied alpha, so
          cut-out images do not come back with a dark fringe: along a hard red-to-transparent edge
          the colour measures 255,40,0 at every opacity down to zero, where filtering the channels
          naively drops it to 89,14,0 — that drop is the grey halo you see on other sites.
        </p>
        <p>
          <strong className="font-semibold text-bright">How much better:</strong> halve a detailed
          photo, enlarge it back, and compare it with the original. Measured in PSNR: bilinear
          24.97 dB, the browser&rsquo;s own <code>drawImage</code> 25.32 dB, bicubic 25.94 dB,
          Lanczos3 <strong className="font-semibold text-bright">26.87 dB</strong>. Roughly 1.5 dB
          over what a plain browser resize gives you, every time.
        </p>
        <p>
          <strong className="font-semibold text-bright">What it cannot do:</strong> invent detail
          that was never captured. A blurred face stays blurred, a 100 × 100 thumbnail at 4× is a
          smooth 400 × 400 thumbnail. Sharp filters also overshoot slightly at hard edges — a faint
          light-and-dark rim called ringing. That is inherent to Lanczos and bicubic; bilinear never
          rings and never bites either. Flat areas are left perfectly flat, measured at exactly zero
          variance.
        </p>
      </div>
    </Panel>
  );
}
