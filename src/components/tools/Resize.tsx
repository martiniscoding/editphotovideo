"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FORMATS, encode, formatBytes, type EncodeFormat } from "../../editor/encode";
import {
  canvasFromPixels,
  fitBox,
  ratioLabel,
  release,
  scaleTo,
} from "../../editor/geometry";
import { MAX_DIMENSION, megapixels, unsharpMask } from "../../editor/upscale";
import { makeZip, uniqueNames } from "../../editor/zip";
import {
  Button,
  Chips,
  DropZone,
  Note,
  Ok,
  Panel,
  Row,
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
 * "Resize image to 500x500" — a form, two numbers and a download.
 *
 * The thing that makes this worth building rather than pointing at the editor
 * is that people arrive already knowing the answer: a pixel size, a
 * percentage, or a screen size they have been given. So the three ways in are
 * three modes, not three settings, and the output size and the real byte count
 * are both on screen before anyone presses Download.
 *
 * On quality: the scaling runs through `scaleTo`, which is Lanczos3 with the
 * kernel widened for minification. A single `drawImage` downscale is the lazy
 * route and it aliases badly on anything detailed; see the note at the top of
 * geometry.ts. The cost is a second or so on a big photo, which is why the
 * measurement below is debounced rather than run on every keystroke.
 */

/* Only sizes that are fixed by a standard or by hardware, and so cannot go
   stale: video and display resolutions, and ISO 216 paper at 300 DPI. Social
   network crops change every few months and a page full of wrong ones is worse
   than a page with none. */
const PRESETS: ReadonlyArray<{ id: string; label: string; w: number; h: number; note: string }> = [
  { id: "fhd", label: "1920 × 1080", w: 1920, h: 1080, note: "Full HD, the usual 16:9 screen." },
  { id: "hd", label: "1280 × 720", w: 1280, h: 720, note: "HD 720p." },
  { id: "qhd", label: "2560 × 1440", w: 2560, h: 1440, note: "QHD / 1440p." },
  { id: "uhd", label: "3840 × 2160", w: 3840, h: 2160, note: "4K UHD." },
  { id: "sq", label: "1080 × 1080", w: 1080, h: 1080, note: "A square at 1080 px." },
  { id: "xga", label: "1024 × 768", w: 1024, h: 768, note: "XGA, 4:3." },
  { id: "svga", label: "800 × 600", w: 800, h: 600, note: "SVGA, 4:3." },
  { id: "vga", label: "640 × 480", w: 640, h: 480, note: "VGA, 4:3." },
  { id: "a4", label: "2480 × 3508", w: 2480, h: 3508, note: "A4 portrait at 300 DPI (ISO 216)." },
];

const LONG_EDGES = [2560, 2048, 1600, 1200, 1024, 800] as const;

type Mode = "pixels" | "percent" | "longest";

const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: "pixels", label: "Exact pixels" },
  { id: "percent", label: "Percentage" },
  { id: "longest", label: "Longest side" },
];

const OFFERED: readonly EncodeFormat[] = ["image/jpeg", "image/png", "image/webp"];

function extFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.ext ?? "jpg";
}

function labelFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.label ?? id;
}

function formatOf(file: File): EncodeFormat {
  const t = file.type.toLowerCase();
  if (t === "image/png" || t === "image/webp") return t;
  return "image/jpeg";
}

type Item = {
  id: string;
  file: File;
  bitmap: ImageBitmap;
  width: number;
  height: number;
};

let nextId = 1;

/** A positive integer from a text field, or null. */
function int(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

type Target = { w: number; h: number };

export default function Resize() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<Mode>("pixels");
  const [widthText, setWidthText] = useState("");
  const [heightText, setHeightText] = useState("");
  const [lock, setLock] = useState(true);
  const [percentText, setPercentText] = useState("50");
  const [longText, setLongText] = useState("1600");
  const [noUpscale, setNoUpscale] = useState(true);
  const [sharpen, setSharpen] = useState(false);

  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(90);

  const [result, setResult] = useState<
    { key: string; blob: Blob; w: number; h: number; ms: number } | null
  >(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [zipping, setZipping] = useState<{ done: number; total: number } | null>(null);

  // Decoding a 24 MP photo to an ImageData costs ~100 MB and a noticeable
  // pause; doing it once per file rather than once per keystroke is the
  // difference between a responsive form and a stuttering one.
  const pixelCache = useRef<Map<string, ImageData>>(new Map());
  const live = useRef<Set<ImageBitmap>>(new Set());

  useEffect(() => {
    const held = live.current;
    const cache = pixelCache.current;
    return () => {
      for (const b of held) b.close();
      held.clear();
      cache.clear();
    };
  }, []);

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  const primary = items[0] ?? null;

  /* ------------------------------------------------------------- intake ---- */

  const first = items.length === 0;

  const take = useCallback(
    async (files: File[]) => {
      setError(null);
      const added: Item[] = [];
      const failures: string[] = [];
      for (const file of files.slice(0, 60)) {
        try {
          const bitmap = await decode(file);
          live.current.add(bitmap);
          added.push({
            id: `r${nextId++}`,
            file,
            bitmap,
            width: bitmap.width,
            height: bitmap.height,
          });
        } catch (e) {
          failures.push(e instanceof Error ? e.message : `${file.name} could not be opened.`);
        }
      }
      if (added.length) {
        if (first) {
          // Seed the fields from the first photo, so the form opens showing
          // the size the person already has rather than two empty boxes.
          setWidthText(String(added[0].width));
          setHeightText(String(added[0].height));
          setFormat(formatOf(added[0].file));
        }
        setItems((prev) => [...prev, ...added]);
      }
      if (failures.length) setError(failures.join(" "));
    },
    [first],
  );

  const clearAll = useCallback(() => {
    setItems((prev) => {
      for (const it of prev) {
        it.bitmap.close();
        live.current.delete(it.bitmap);
      }
      return [];
    });
    pixelCache.current.clear();
    setResult(null);
    setPreview(null);
    setError(null);
  }, []);

  const removeOne = useCallback((id: string) => {
    setItems((prev) => {
      const gone = prev.find((p) => p.id === id);
      if (gone) {
        gone.bitmap.close();
        live.current.delete(gone.bitmap);
        pixelCache.current.delete(gone.id);
      }
      return prev.filter((p) => p.id !== id);
    });
  }, []);

  /* -------------------------------------------------------------- target ---- */

  const typedW = int(widthText);
  const typedH = int(heightText);
  const percent = useMemo(() => {
    const n = Number(percentText.trim().replace("%", ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [percentText]);
  const longEdge = int(longText);

  /** What this one photo becomes under the current settings. */
  const targetFor = useCallback(
    (w: number, h: number): Target | null => {
      if (mode === "percent") {
        if (percent === null) return null;
        return { w: Math.max(1, Math.round(w * percent / 100)), h: Math.max(1, Math.round(h * percent / 100)) };
      }
      if (mode === "longest") {
        if (longEdge === null) return null;
        const box = w >= h ? { w: longEdge, h: Infinity } : { w: Infinity, h: longEdge };
        const k = Math.min(box.w / w, box.h / h);
        const use = noUpscale ? Math.min(k, 1) : k;
        return { w: Math.max(1, Math.round(w * use)), h: Math.max(1, Math.round(h * use)) };
      }
      if (typedW === null || typedH === null) return null;
      if (lock) {
        // Keeping the ratio means the box is a bound, not a demand: fit the
        // photo's own shape into it. For one photo the two numbers already
        // agree, so this changes nothing; for a batch of mixed shapes it is
        // the only answer that does not distort anything.
        const fitted = fitBox(w, h, typedW, typedH);
        if (noUpscale && (fitted.w > w || fitted.h > h)) return { w, h };
        return fitted;
      }
      return { w: typedW, h: typedH };
    },
    [mode, percent, longEdge, typedW, typedH, lock, noUpscale],
  );

  /** Typing a width with the ratio locked has to move the height, and the reverse. */
  const onWidth = useCallback(
    (text: string) => {
      setWidthText(text);
      if (!lock || !primary) return;
      const w = int(text);
      if (w === null) return;
      setHeightText(String(Math.max(1, Math.round((w * primary.height) / primary.width))));
    },
    [lock, primary],
  );

  const onHeight = useCallback(
    (text: string) => {
      setHeightText(text);
      if (!lock || !primary) return;
      const h = int(text);
      if (h === null) return;
      setWidthText(String(Math.max(1, Math.round((h * primary.width) / primary.height))));
    },
    [lock, primary],
  );

  const target = useMemo(
    () => (primary ? targetFor(primary.width, primary.height) : null),
    [primary, targetFor],
  );

  const tooBig =
    target !== null && (target.w > MAX_DIMENSION || target.h > MAX_DIMENSION);
  const enlarging =
    primary !== null && target !== null && target.w * target.h > primary.width * primary.height;
  const distorting =
    primary !== null &&
    target !== null &&
    Math.abs(target.w / target.h - primary.width / primary.height) > 0.01;

  const lossy = format === "image/jpeg" || format === "image/webp";

  const key =
    primary && target && !tooBig
      ? `${primary.id}|${target.w}x${target.h}|${format}|${lossy ? quality : 0}|${sharpen ? 1 : 0}`
      : "";

  /* ---------------------------------------------------------- the render ---- */

  const renderOne = useCallback(
    async (item: Item, t: Target): Promise<Blob> => {
      let src = pixelCache.current.get(item.id);
      if (!src) {
        src = imageData(item.bitmap);
        pixelCache.current.set(item.id, src);
      }
      const out = scaleTo(src, t.w, t.h);
      if (sharpen) unsharpMask(out, { radius: 0.7, amount: 0.5, threshold: 2 });
      const canvas = canvasFromPixels(out, format === "image/jpeg" ? "#ffffff" : undefined);
      try {
        return await encode(canvas, format, lossy ? quality / 100 : undefined);
      } finally {
        release(canvas);
      }
    },
    [format, lossy, quality, sharpen],
  );

  // The exact output, measured rather than guessed, 400 ms after the last
  // change. People change their mind about a number four times before they
  // mean it; running a Lanczos pass on each of those would lock the tab.
  useEffect(() => {
    if (!key || !primary || !target) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const started = performance.now();
        try {
          const blob = await renderOne(primary, target);
          if (!alive) return;
          setResult({ key, blob, w: target.w, h: target.h, ms: performance.now() - started });
          setPreview(URL.createObjectURL(blob));
          setError(null);
        } catch (e) {
          if (!alive) return;
          setError(e instanceof Error ? e.message : "Resizing failed.");
        }
      })();
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [key, primary, target, renderOne]);

  const measuring = key !== "" && (result === null || result.key !== key);
  const shown = result && result.key === key ? result : null;

  /* ------------------------------------------------------------ download ---- */

  const downloadOne = useCallback(() => {
    if (!shown || !primary) return;
    download(shown.blob, `${stem(primary.file.name)}-${shown.w}x${shown.h}.${extFor(format)}`);
  }, [shown, primary, format]);

  const downloadZip = useCallback(async () => {
    if (items.length === 0 || zipping) return;
    setZipping({ done: 0, total: items.length });
    setError(null);
    try {
      const entries: { name: string; blob: Blob }[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const t = targetFor(item.width, item.height);
        if (!t) continue;
        const blob = await renderOne(item, t);
        entries.push({ name: `${stem(item.file.name)}-${t.w}x${t.h}.${extFor(format)}`, blob });
        setZipping({ done: i + 1, total: items.length });
      }
      const names = uniqueNames(entries.map((e) => e.name));
      const zip = await makeZip(entries.map((e, i) => ({ ...e, name: names[i] })));
      download(zip, `resized-${items.length}-photos.zip`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Building the ZIP failed.");
    } finally {
      setZipping(null);
    }
  }, [items, zipping, targetFor, renderOne, format]);

  /* ---------------------------------------------------------------- view ---- */

  const presetValue = PRESETS.find((p) => p.w === typedW && p.h === typedH)?.id ?? "";
  const chosenPreset = PRESETS.find((p) => p.id === presetValue);

  return (
    <ToolPage
      title="Resize an image"
      lede="Set an exact width and height, a percentage, or a longest side — see the real output size before you download. One photo or a batch, and nothing is uploaded."
    >
      {items.length === 0 ? (
        <div className="grid gap-5">
          <DropZone
            onFiles={(f) => void take(f)}
            multiple
            label="Drop photos here"
            hint="one or several — they never leave your device"
          />
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP, GIF, BMP — anything your browser can open. iPhone HEIC files
            will not open in Chrome.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:items-start">
          <div className="grid gap-5">
            <Panel title={items.length === 1 ? "Your photo" : `${items.length} photos`}>
              {items.length === 1 && primary ? (
                <>
                  <p className="truncate text-[0.9375rem] font-semibold text-bright">
                    {primary.file.name}
                  </p>
                  <p className="mt-1.5 text-[0.875rem] text-muted">
                    {primary.width} × {primary.height} px ·{" "}
                    {ratioLabel(primary.width, primary.height)} · {bytes(primary.file.size)}
                  </p>
                </>
              ) : (
                <ul className="max-h-[180px] overflow-auto text-[0.875rem]">
                  {items.map((it) => {
                    const t = targetFor(it.width, it.height);
                    return (
                      <li
                        key={it.id}
                        className="flex items-center gap-3 border-b border-edge py-2 last:border-0"
                      >
                        <span className="min-w-0 flex-1 truncate text-bright">{it.file.name}</span>
                        <span className="shrink-0 text-muted">
                          {it.width}×{it.height}
                          {t ? ` → ${t.w}×${t.h}` : ""}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeOne(it.id)}
                          aria-label={`Remove ${it.file.name}`}
                          className="shrink-0 rounded-full px-2 py-1 text-muted hover:text-bright"
                        >
                          ✕
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="mt-4 flex flex-wrap gap-3">
                <Button tone="quiet" onClick={clearAll}>
                  Start over
                </Button>
              </div>
            </Panel>

            <Panel title="New size">
              <Row label="How to set it">
                <Chips options={MODES} value={mode} onChange={setMode} />
              </Row>

              {mode === "pixels" && (
                <>
                  <div className="mb-4 grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                        Width (px)
                      </span>
                      <TextInput
                        value={widthText}
                        inputMode="numeric"
                        placeholder="1920"
                        onChange={(e) => onWidth(e.target.value)}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                        Height (px)
                      </span>
                      <TextInput
                        value={heightText}
                        inputMode="numeric"
                        placeholder="1080"
                        onChange={(e) => onHeight(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="mb-4 flex items-center gap-2.5 text-[0.9375rem] text-bright">
                    <input
                      type="checkbox"
                      checked={lock}
                      onChange={(e) => {
                        setLock(e.target.checked);
                        if (e.target.checked && primary) {
                          const w = int(widthText);
                          if (w !== null) {
                            setHeightText(
                              String(Math.max(1, Math.round((w * primary.height) / primary.width))),
                            );
                          }
                        }
                      }}
                      className="h-4 w-4 accent-[var(--color-violet)]"
                    />
                    Keep the aspect ratio
                  </label>
                  <Row label="Or pick a standard size">
                    <Chips
                      options={PRESETS.map((p) => ({ id: p.id, label: p.label, title: p.note }))}
                      value={presetValue}
                      onChange={(id) => {
                        const p = PRESETS.find((x) => x.id === id);
                        if (!p) return;
                        setLock(false);
                        setWidthText(String(p.w));
                        setHeightText(String(p.h));
                      }}
                    />
                  </Row>
                  {chosenPreset && <Note>{chosenPreset.note}</Note>}
                </>
              )}

              {mode === "percent" && (
                <>
                  <Row label="Percentage of the original">
                    <TextInput
                      value={percentText}
                      inputMode="decimal"
                      placeholder="50"
                      onChange={(e) => setPercentText(e.target.value)}
                    />
                  </Row>
                  <Chips
                    options={["10", "25", "50", "75", "150", "200"].map((p) => ({
                      id: p,
                      label: `${p}%`,
                    }))}
                    value={percentText.trim()}
                    onChange={setPercentText}
                  />
                </>
              )}

              {mode === "longest" && (
                <>
                  <Row label="Longest side (px)">
                    <TextInput
                      value={longText}
                      inputMode="numeric"
                      placeholder="1600"
                      onChange={(e) => setLongText(e.target.value)}
                    />
                  </Row>
                  <Chips
                    options={LONG_EDGES.map((n) => ({ id: String(n), label: `${n} px` }))}
                    value={longText.trim()}
                    onChange={setLongText}
                  />
                  <div className="mt-3">
                    <Note>
                      Whichever side is longer becomes this many pixels and the other follows,
                      so a batch of portraits and landscapes all come out the same size on
                      screen.
                    </Note>
                  </div>
                </>
              )}

              <div className="mt-4 grid gap-2">
                <label className="flex items-center gap-2.5 text-[0.9375rem] text-bright">
                  <input
                    type="checkbox"
                    checked={noUpscale}
                    onChange={(e) => setNoUpscale(e.target.checked)}
                    className="h-4 w-4 accent-[var(--color-violet)]"
                  />
                  Never enlarge past the original
                </label>
                <label className="flex items-center gap-2.5 text-[0.9375rem] text-bright">
                  <input
                    type="checkbox"
                    checked={sharpen}
                    onChange={(e) => setSharpen(e.target.checked)}
                    className="h-4 w-4 accent-[var(--color-violet)]"
                  />
                  Sharpen afterwards
                </label>
                <Note>
                  Any resampling filter is a low-pass filter, so a shrunk photo comes out a
                  touch softer than the original. A light unsharp mask puts the apparent
                  detail back; on a noisy or already-crisp photo it can look harsh, so it is
                  off until you ask.
                </Note>
              </div>
            </Panel>

            <Panel title="Save as">
              <Chips
                options={OFFERED.map((id) => ({ id, label: labelFor(id) }))}
                value={format}
                onChange={setFormat}
              />
              {lossy && (
                <div className="mt-4">
                  <Row label={`Quality — ${quality}`}>
                    <input
                      type="range"
                      min={40}
                      max={100}
                      value={quality}
                      onChange={(e) => setQuality(Number(e.target.value))}
                      className="w-full accent-[var(--color-violet)]"
                      aria-label="Quality"
                    />
                  </Row>
                </div>
              )}
              <Note>
                {format === "image/png"
                  ? "PNG keeps every resized pixel exactly and keeps transparency, at a much larger file."
                  : format === "image/webp"
                    ? "WebP reaches a given quality in fewer bytes than JPG and keeps transparency. A few older upload forms still refuse it."
                    : "JPG is accepted everywhere. It has no transparency, so transparent areas are filled with white."}
              </Note>
            </Panel>
          </div>

          <div className="grid gap-5">
            <Panel title="Output">
              {tooBig ? (
                <Warn>
                  {target?.w} × {target?.h} px is past the {MAX_DIMENSION} px limit a browser
                  canvas accepts on one side. Ask for less.
                </Warn>
              ) : !target ? (
                <Note>Fill in a size above and the exact output appears here.</Note>
              ) : (
                <>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[0.875rem]">
                    <div>
                      <dt className="text-muted">New size</dt>
                      <dd className="font-semibold text-bright">
                        {target.w} × {target.h} px
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">File size</dt>
                      <dd className="font-semibold text-bright">
                        {shown ? formatBytes(shown.blob.size) : measuring ? "measuring…" : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Was</dt>
                      <dd className="font-semibold text-bright">
                        {primary?.width} × {primary?.height} px ·{" "}
                        {primary ? bytes(primary.file.size) : ""}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Pixels</dt>
                      <dd className="font-semibold text-bright">
                        {megapixels(target.w * target.h)}
                      </dd>
                    </div>
                  </dl>

                  {distorting && !lock && (
                    <div className="mt-4">
                      <Warn>
                        {target.w} × {target.h} is {ratioLabel(target.w, target.h)} but the photo
                        is {primary ? ratioLabel(primary.width, primary.height) : "—"}, so it
                        will be stretched. Tick &ldquo;Keep the aspect ratio&rdquo; to fit
                        inside this box instead, or crop it first.
                      </Warn>
                    </div>
                  )}
                  {enlarging && !noUpscale && (
                    <div className="mt-4">
                      <Note>
                        This is bigger than the original. Enlarging cannot recover detail the
                        camera never recorded — it only makes the existing detail larger and
                        softer. For a careful enlargement, the upscale tool offers the filter
                        choices.
                      </Note>
                    </div>
                  )}

                  <div className="mt-5 overflow-hidden rounded-[12px] bg-slab-2 ring-1 ring-edge">
                    {preview && shown && primary ? (
                      // A blob URL of the person's own photo; next/image has nothing to add.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={preview}
                        alt={`${primary.file.name} resized to ${shown.w} by ${shown.h} pixels`}
                        className="mx-auto block max-h-[380px] w-auto max-w-full"
                      />
                    ) : (
                      <p className="px-4 py-10 text-center text-[0.875rem] text-muted">
                        {measuring ? "Resampling…" : "No preview yet."}
                      </p>
                    )}
                  </div>
                  <div className="mt-2">
                    <Note>
                      This is the finished file, not a mock-up — the number above is its real
                      byte count, measured by encoding it.
                    </Note>
                  </div>

                  {/* Sticky on a phone: this row sat near y=2094 against a
                      664px screen, three screens below the photo it acts on. */}
                  <div className="mt-5 fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                    {items.length === 1 ? (
                      <Button onClick={downloadOne} disabled={!shown}>
                        {shown ? `Download ${labelFor(format)}` : "Preparing…"}
                      </Button>
                    ) : (
                      <>
                        <Button onClick={() => void downloadZip()} disabled={zipping !== null}>
                          {zipping
                            ? `Resizing ${zipping.done} of ${zipping.total}…`
                            : `Download all ${items.length} as ZIP`}
                        </Button>
                        <Button tone="quiet" onClick={downloadOne} disabled={!shown}>
                          Just the first one
                        </Button>
                      </>
                    )}
                  </div>
                  {items.length > 1 && (
                    <div className="mt-3">
                      <Note>
                        Every photo gets the same setting. With &ldquo;keep the aspect
                        ratio&rdquo; on, portraits and landscapes each fit inside the box you
                        gave rather than being squashed into it.
                      </Note>
                    </div>
                  )}
                  {shown && (
                    <div className="mt-3">
                      <Ok>
                        Resampled with Lanczos 3 in {Math.round(shown.ms)} ms. Your original
                        file is untouched.
                      </Ok>
                    </div>
                  )}
                </>
              )}
              {error && (
                <div className="mt-4">
                  <Warn>{error}</Warn>
                </div>
              )}
            </Panel>

            <Panel title="Add more">
              <DropZone
                onFiles={(f) => void take(f)}
                multiple
                label="Drop more photos"
                hint="they are resized with the same setting"
              />
            </Panel>
          </div>
        </div>
      )}

      <section className="mt-14 max-w-[64ch] border-t border-edge pt-10">
        <h2 className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
          About resizing an image
        </h2>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Resizing changes how many pixels a photo is made of. Give an exact width and height
          when a form has told you one, a percentage when you just want it smaller, or a
          longest side when a batch of portraits and landscapes needs to come out matching.
          The scaling uses a Lanczos 3 filter rather than a single canvas draw, which is what
          keeps a big reduction from turning fine detail into shimmer.
        </p>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          What it will not do: invent detail. Making a 400 px photo 4000 px wide gives you a
          larger, softer version of the same information, not a sharper one. It also does not
          crop — if your target shape differs from the photo&rsquo;s, either keep the ratio and
          fit inside the box, or crop to the shape first and resize after.
        </p>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Everything runs in this tab. The photo is never uploaded, there is no sign-up and no
          watermark, and the file you started with is left exactly as it was.
        </p>
      </section>
    </ToolPage>
  );
}
