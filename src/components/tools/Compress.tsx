"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FORMATS,
  formatBytes,
  supportedFormats,
  type EncodeFormat,
} from "../../editor/encode";
import {
  SIZE_PRESETS,
  fitToSize,
  parseSize,
  type FitResult,
  type FitStrategy,
} from "../../editor/fit";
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
  stem,
} from "./ToolShell";

/**
 * "Compress a photo to 20 KB" — the request people actually arrive with.
 *
 * The whole page is built around one awkward truth: a byte budget is a promise
 * the pixels may not be able to keep. So nothing here claims success until the
 * blob is measured, the cost of each strategy is spelled out before it is
 * chosen, and a miss is reported as a size, not as an error.
 */

/* The three formats worth offering for a size budget. AVIF is smaller still but
   patchily supported; BMP and ICO cannot compress at all. */
const OFFERED: readonly EncodeFormat[] = ["image/jpeg", "image/webp", "image/png"];

const STRATEGIES: ReadonlyArray<{
  id: FitStrategy;
  label: string;
  /* What it costs, in the order a person decides: what you keep, what you lose. */
  cost: string;
}> = [
  {
    id: "quality-first",
    label: "Spend quality first",
    cost: "Drops encoder quality as far as it will go before removing a single pixel. Keeps the photo as large as it can, so blocking and smeared detail show up first. Pixels still go if quality alone cannot reach the budget.",
  },
  {
    id: "balanced",
    label: "Balanced",
    cost: "Gives up some quality, then some size, then buys quality back. Usually the best-looking result, and the one to start with.",
  },
  {
    id: "dimension-first",
    label: "Shrink first",
    cost: "Protects quality and removes pixels instead. What is left looks sharp, but the photo can end up a lot smaller on screen than the one you put in.",
  },
];

/** A short tag for the filename: 20kb, 1.5mb. */
function sizeTag(n: number): string {
  if (n >= 1024 * 1024) {
    const mb = n / (1024 * 1024);
    return `${mb >= 10 ? Math.round(mb) : Number(mb.toFixed(1))}mb`;
  }
  return `${Math.max(1, Math.round(n / 1024))}kb`;
}

function extFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.ext ?? "jpg";
}

function labelFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.label ?? id;
}

type Source = {
  file: File;
  bitmap: ImageBitmap;
};

type Progress = { pass: number; bytes: number; target: number };

export default function Compress() {
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [targetText, setTargetText] = useState("100 KB");
  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [available, setAvailable] = useState<Set<EncodeFormat> | null>(null);
  const [strategy, setStrategy] = useState<FitStrategy>("balanced");

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<FitResult | null>(null);
  /* The target the visible result was actually made for — the field can change
     under it, and a stale "fits in 20 KB" next to a 200 KB run would be a lie. */
  const [resultTarget, setResultTarget] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);

  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void supportedFormats().then((s) => {
      if (!live) return;
      setAvailable(s);
      // JPEG is all but universal; fall back rather than offer a dead button.
      if (!s.has("image/jpeg")) setFormat("image/png");
    });
    return () => {
      live = false;
    };
  }, []);

  // One object URL at a time; the old one is dead the moment a new run lands.
  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  useEffect(() => {
    return () => abort.current?.abort();
  }, []);

  const targetBytes = useMemo(() => parseSize(targetText), [targetText]);

  const clearResult = useCallback(() => {
    setResult(null);
    setPreview(null);
    setProgress(null);
  }, []);

  const take = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      setError(null);
      clearResult();
      try {
        const bitmap = await decode(file);
        // The drop zone only exists while there is no photo loaded, so there is
        // never a previous bitmap to close here.
        setSource({ file, bitmap });
      } catch (e) {
        setSource(null);
        setError(e instanceof Error ? e.message : "That file could not be opened.");
      }
    },
    [clearResult],
  );

  const run = useCallback(async () => {
    if (!source || targetBytes === null || running) return;
    const controller = new AbortController();
    abort.current?.abort();
    abort.current = controller;

    setRunning(true);
    setError(null);
    clearResult();
    setProgress({ pass: 0, bytes: 0, target: targetBytes });

    try {
      const out = await fitToSize(source.bitmap, format, targetBytes, {
        strategy,
        signal: controller.signal,
        onProgress: (pass, size, target) => setProgress({ pass, bytes: size, target }),
      });
      if (controller.signal.aborted) return;
      setResult(out);
      setResultTarget(targetBytes);
      setPreview(URL.createObjectURL(out.blob));
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(e instanceof Error ? e.message : "Compressing failed.");
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setRunning(false);
        setProgress(null);
      }
    }
  }, [source, targetBytes, running, format, strategy, clearResult]);

  const formatOptions = useMemo(
    () =>
      OFFERED.map((id) => ({
        id,
        label: labelFor(id),
        disabled: available ? !available.has(id) : false,
        title:
          id === "image/png"
            ? "Lossless. Good for screenshots and flat graphics, and usually the wrong choice for a photo on a budget."
            : id === "image/webp"
              ? "Smaller than JPEG at the same quality. Every current browser opens it; a few old uploaders do not accept it."
              : "The safe one. Every form and portal accepts a JPG.",
      })),
    [available],
  );

  const presetOptions = useMemo(
    () => SIZE_PRESETS.map((p) => ({ id: p.label, label: p.label })),
    [],
  );
  const presetValue = SIZE_PRESETS.find((p) => p.bytes === targetBytes)?.label ?? "";

  const chosenStrategy = STRATEGIES.find((s) => s.id === strategy) ?? STRATEGIES[1];

  /* Below about 30 KB there is no setting that saves a photograph — say it
     before the run, not after it. */
  const tiny = targetBytes !== null && targetBytes < 30 * 1024;
  const alreadySmaller = source !== null && targetBytes !== null && source.file.size <= targetBytes;

  const delta = result && source ? source.file.size - result.bytes : 0;
  const rawPct =
    result && source && source.file.size > 0
      ? Math.round((Math.abs(delta) / source.file.size) * 100)
      : 0;
  // 99.7% rounds to 100, and "100% smaller" reads as if the photo vanished.
  const pct = delta > 0 && result && result.bytes > 0 ? Math.min(99, rawPct) : rawPct;

  return (
    <ToolPage
      title="Compress a photo to a size"
      lede="Name the size the form will accept — 20 KB, 100 KB, 2 MB — and get a file at or under it. The work happens on your own device; the photo is never uploaded."
    >
      {!source ? (
        <div className="grid gap-5">
          <DropZone onFiles={(f) => void take(f)} />
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP and most other formats your browser can open. iPhone HEIC files
            will not open in Chrome — see the message if you try one.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-start">
          <div className="grid gap-5">
            <Panel title="Your photo">
              <p className="truncate text-[0.9375rem] font-semibold text-bright">
                {source.file.name}
              </p>
              <p className="mt-1.5 text-[0.875rem] text-muted">
                {source.bitmap.width} × {source.bitmap.height} px · {bytes(source.file.size)}
              </p>
              <div className="mt-4">
                <Button
                  tone="quiet"
                  onClick={() => {
                    abort.current?.abort();
                    abort.current = null;
                    setRunning(false);
                    source.bitmap.close();
                    setSource(null);
                    clearResult();
                    setError(null);
                  }}
                >
                  Use another photo
                </Button>
              </div>
            </Panel>

            <Panel title="Target size">
              <Row label="Common limits">
                <Chips
                  options={presetOptions}
                  value={presetValue}
                  onChange={(label) => {
                    const preset = SIZE_PRESETS.find((p) => p.label === label);
                    if (preset) setTargetText(preset.label);
                  }}
                />
              </Row>
              <Row label="Or type one">
                <TextInput
                  value={targetText}
                  inputMode="text"
                  placeholder="20kb, 1.5MB, 200"
                  onChange={(e) => setTargetText(e.target.value)}
                />
              </Row>
              {targetText.trim() !== "" && targetBytes === null ? (
                <Warn>
                  &ldquo;{targetText}&rdquo; is not a size we can read. Try a number with a
                  unit, like 20kb or 1.5MB. A bare number is read as kilobytes.
                </Warn>
              ) : targetBytes !== null ? (
                <Note>Aiming for {formatBytes(targetBytes)} or less.</Note>
              ) : (
                <Note>A bare number is read as kilobytes, because that is what forms mean.</Note>
              )}
              {tiny && (
                <div className="mt-3">
                  <Warn>
                    Under 30 KB a photograph will visibly degrade whatever we do — soft
                    detail, blocky edges, or far fewer pixels than you started with. If the
                    form allows more, ask for more.
                  </Warn>
                </div>
              )}
              {alreadySmaller && !tiny && (
                <div className="mt-3">
                  <Note>
                    This photo is already {bytes(source.file.size)}, under that budget. Running
                    it will still re-encode and usually shrink it further.
                  </Note>
                </div>
              )}
            </Panel>

            <Panel title="Format">
              <Chips options={formatOptions} value={format} onChange={setFormat} />
              <div className="mt-3">
                <Note>
                  {format === "image/png"
                    ? "PNG is lossless, so quality cannot be traded for bytes — only pixels can. For a photo on a tight budget, JPG or WebP will look better at the same size."
                    : format === "image/webp"
                      ? "WebP reaches a size at better quality than JPG. Check the form accepts it before you rely on it."
                      : "JPG is accepted everywhere, which is usually the reason you are here."}
                </Note>
              </div>
            </Panel>

            <Panel title="What to give up first">
              <Chips
                options={STRATEGIES.map((s) => ({ id: s.id, label: s.label }))}
                value={strategy}
                onChange={setStrategy}
              />
              <div className="mt-3">
                <Note>{chosenStrategy.cost}</Note>
              </div>
            </Panel>

            {/*
              Sticky on a phone only. Measured on an iPhone viewport: once a
              photo was open this row sat past y=1452 against a 664px screen,
              because the controls sit between the picture and the button --
              two screens of scrolling to reach the thing you came to press.
              Nothing overflowed; it was simply out of reach. From `sm` up it
              behaves exactly as before, where it was never the problem.
            */}
            <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
              <Button onClick={() => void run()} disabled={running || targetBytes === null}>
                {running ? "Working…" : result ? "Run again" : "Compress"}
              </Button>
              {running && (
                <Button
                  tone="quiet"
                  onClick={() => {
                    abort.current?.abort();
                    abort.current = null;
                    setRunning(false);
                    setProgress(null);
                  }}
                >
                  Stop
                </Button>
              )}
              {progress && (
                <span className="text-[0.875rem] text-muted">
                  {progress.pass === 0
                    ? "Starting…"
                    : `Pass ${progress.pass} — ${formatBytes(progress.bytes)} against ${formatBytes(progress.target)}`}
                </span>
              )}
            </div>
            {!running && result && (
              <Note>
                Change the target, format or strategy above and press Run again — the photo
                stays loaded.
              </Note>
            )}
            {error && <Warn>{error}</Warn>}
          </div>

          <div className="grid gap-5">
            {result ? (
              <Panel title="Result">
                {result.hitTarget && delta < 0 ? (
                  /* Under budget but bigger than what came in — PNG does this to a
                     JPEG every time. Fitting the budget is not the same as helping. */
                  <Warn>
                    This fits {formatBytes(resultTarget)}, but at {formatBytes(result.bytes)} it
                    is larger than the {bytes(source.file.size)} you started with. {labelFor(format)} cannot
                    compress a photo the way JPG does. Keep your original, or try JPG.
                  </Warn>
                ) : result.hitTarget ? (
                  <Ok>
                    {formatBytes(result.bytes)} — at or under the {formatBytes(resultTarget)} you
                    asked for.
                  </Ok>
                ) : (
                  <Warn>
                    {formatBytes(resultTarget)} was not reachable for this photo. The smallest
                    we got was {formatBytes(result.bytes)}, at {result.width} × {result.height}{" "}
                    px. Either raise the budget to {formatBytes(result.bytes)} or more, or
                    let it shrink further by choosing &ldquo;Shrink first&rdquo; — and if you
                    are on PNG, JPG will go much further.
                  </Warn>
                )}

                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-[0.875rem]">
                  <div>
                    <dt className="text-muted">Before</dt>
                    <dd className="font-semibold text-bright">{bytes(source.file.size)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">After</dt>
                    <dd className="font-semibold text-bright">{formatBytes(result.bytes)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Change</dt>
                    <dd className="font-semibold text-bright">
                      {/* Never render a negative saving: PNG can grow a file. */}
                      {pct === 0
                        ? "about the same size"
                        : delta > 0
                          ? `${pct}% smaller`
                          : `${pct}% larger`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Dimensions</dt>
                    <dd className="font-semibold text-bright">
                      {result.width} × {result.height} px
                      {result.scale < 1 && (
                        <span className="font-normal text-muted">
                          {" "}
                          (was {source.bitmap.width} × {source.bitmap.height})
                        </span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Quality</dt>
                    <dd className="font-semibold text-bright">
                      {format === "image/png"
                        ? "lossless"
                        : `${Math.round(result.quality * 100)} of 100`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Encodes</dt>
                    <dd className="font-semibold text-bright">{result.passes}</dd>
                  </div>
                </dl>

                <div className="mt-5 overflow-hidden rounded-[12px] bg-slab-2 ring-1 ring-edge">
                  {preview && (
                    // A blob URL of the user's own photo; next/image has nothing to add.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={preview}
                      alt={`${source.file.name} after compressing to ${formatBytes(result.bytes)}`}
                      className="mx-auto block max-h-[420px] w-auto max-w-full"
                    />
                  )}
                </div>
                <div className="mt-2">
                  <Note>
                    This is the compressed file itself, not a mock-up. Look at faces, text and
                    flat sky before you download — that is where the damage shows.
                  </Note>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <Button
                    onClick={() =>
                      download(
                        result.blob,
                        `${stem(source.file.name)}-${sizeTag(result.bytes)}.${extFor(format)}`,
                      )
                    }
                  >
                    Download {labelFor(format)}
                  </Button>
                </div>
                <div className="mt-3">
                  <Note>
                    {result.quality < 1 || result.scale < 1
                      ? "Compressing throws detail away and cannot be undone. This saves a new file next to your original, which is untouched."
                      : "This saves a new file next to your original, which is untouched."}
                  </Note>
                </div>
              </Panel>
            ) : (
              <Panel title="Result">
                <Note>
                  Nothing yet. Set a size and press Compress — a few megapixels takes a few
                  seconds, because every attempt is a full encode.
                </Note>
              </Panel>
            )}
          </div>
        </div>
      )}
    </ToolPage>
  );
}
