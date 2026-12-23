"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  DropZone,
  Note,
  Ok,
  Panel,
  Row,
  Slider,
  ToolPage,
  Warn,
  decode,
  download,
  imageData,
  stem,
} from "./ToolShell";
import {
  contrastRatio,
  extractPalette,
  nearestName,
  paletteToCss,
  paletteToImage,
  paletteToJson,
  pickPixel,
  readableInk,
  toCmyk,
  toHex,
  toHslString,
  toRgbString,
  type Rgb,
  type Swatch,
} from "../../editor/palette";

/**
 * Two jobs on one page: read the colour of one pixel, and pull the dominant
 * colours out of the whole photo. They belong together because people arrive
 * wanting "the colours in this picture" and only discover halfway through
 * which of the two they actually meant.
 */

/* The working copy is capped on the long edge. `extractPalette` samples
   internally, but `getImageData` on a 50 MP photo allocates 200 MB before any
   of that happens, and a palette does not change meaningfully at this size. */
const MAX_EDGE = 1600;

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

/* The magnifier is a grid of real pixels, not a smoothed zoom: the whole point
   is being able to land on one exact pixel at the edge of a logo. */
const MAG_SPAN = 11; // pixels across, odd so there is a true centre
const MAG_CELL = 16; // screen px per image px

type Shot = { data: ImageData; name: string };
type Point = { x: number; y: number };

export default function Palette() {
  const [shot, setShot] = useState<Shot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [cursor, setCursor] = useState<Point | null>(null);
  const [locked, setLocked] = useState<Rgb | null>(null);
  const [lockedAt, setLockedAt] = useState<Point | null>(null);

  const [count, setCount] = useState(6);
  const [copied, setCopied] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);

  const viewRef = useRef<HTMLCanvasElement>(null);
  const magRef = useRef<HTMLCanvasElement>(null);

  /* ------------------------------------------------------------- loading -- */

  const take = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const full = await decode(file);
      const scale = Math.min(1, MAX_EDGE / Math.max(full.width, full.height));
      /* Resize through createImageBitmap rather than a canvas draw: the
         browser does it off the main thread and with a decent filter. */
      const small =
        scale < 1
          ? await createImageBitmap(full, {
              resizeWidth: Math.max(1, Math.round(full.width * scale)),
              resizeHeight: Math.max(1, Math.round(full.height * scale)),
              resizeQuality: "high",
            })
          : full;
      const data = imageData(small);
      if (small !== full) small.close();
      full.close();
      setShot({ data, name: file.name });
      setCursor(null);
      setLocked(null);
      setLockedAt(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo could not be opened.");
    } finally {
      setBusy(false);
    }
  }, []);

  /* --------------------------------------------------------------- paint -- */

  useEffect(() => {
    const cv = viewRef.current;
    if (!cv || !shot) return;
    cv.width = shot.data.width;
    cv.height = shot.data.height;
    const ctx = cv.getContext("2d");
    if (ctx) ctx.putImageData(shot.data, 0, 0);
  }, [shot]);

  useEffect(() => {
    const cv = magRef.current;
    if (!cv || !shot) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const half = (MAG_SPAN - 1) / 2;
    ctx.clearRect(0, 0, cv.width, cv.height);

    for (let dy = 0; dy < MAG_SPAN; dy++) {
      for (let dx = 0; dx < MAG_SPAN; dx++) {
        const rgb = cursor
          ? pickPixel(shot.data, cursor.x - half + dx, cursor.y - half + dy)
          : null;
        ctx.fillStyle = rgb ? toHex(rgb) : "rgba(128,128,128,0.12)";
        ctx.fillRect(dx * MAG_CELL, dy * MAG_CELL, MAG_CELL, MAG_CELL);
      }
    }

    /* Hairlines last, so they sit on top of the fills. */
    ctx.strokeStyle = "rgba(0,0,0,0.10)";
    ctx.lineWidth = 1;
    for (let i = 1; i < MAG_SPAN; i++) {
      ctx.beginPath();
      ctx.moveTo(i * MAG_CELL + 0.5, 0);
      ctx.lineTo(i * MAG_CELL + 0.5, cv.height);
      ctx.moveTo(0, i * MAG_CELL + 0.5);
      ctx.lineTo(cv.width, i * MAG_CELL + 0.5);
      ctx.stroke();
    }

    if (cursor) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.strokeRect(half * MAG_CELL - 1, half * MAG_CELL - 1, MAG_CELL + 2, MAG_CELL + 2);
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 1;
      ctx.strokeRect(half * MAG_CELL - 2.5, half * MAG_CELL - 2.5, MAG_CELL + 5, MAG_CELL + 5);
    }
  }, [cursor, shot]);

  /* ------------------------------------------------------------- picking -- */

  const at = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): Point | null => {
      if (!shot) return null;
      const r = e.currentTarget.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      const x = Math.floor(((e.clientX - r.left) / r.width) * shot.data.width);
      const y = Math.floor(((e.clientY - r.top) / r.height) * shot.data.height);
      if (x < 0 || y < 0 || x >= shot.data.width || y >= shot.data.height) return null;
      return { x, y };
    },
    [shot],
  );

  /* Pointer events, not mouse events: on a phone a tap fires pointerdown and
     picks, with no hover state ever happening. */
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => setCursor(at(e));
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = at(e);
    if (!p || !shot) return;
    setCursor(p);
    const rgb = pickPixel(shot.data, p.x, p.y);
    if (rgb) {
      setLocked(rgb);
      setLockedAt(p);
    }
  };

  const hovered = useMemo(
    () => (shot && cursor ? pickPixel(shot.data, cursor.x, cursor.y) : null),
    [shot, cursor],
  );
  const shown = hovered ?? locked;

  /* ------------------------------------------------------------- palette -- */

  const swatches: Swatch[] = useMemo(
    () => (shot ? extractPalette(shot.data, { count }) : []),
    [shot, count],
  );

  /* ---------------------------------------------------------------- copy -- */

  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1400);
    } catch {
      setError("This browser would not let the page write to the clipboard.");
    }
  }, []);

  const savePng = useCallback(async () => {
    if (!shot || swatches.length === 0) return;
    /* `paletteToImage` needs a canvas and returns a promise, so it only ever
       runs from a click, never from render. */
    const blob = await paletteToImage(swatches);
    download(blob, `${stem(shot.name)}-palette.png`);
    setExported("Saved the strip as a PNG.");
    window.setTimeout(() => setExported(null), 2400);
  }, [shot, swatches]);

  /* ----------------------------------------------------------------- ui --- */

  return (
    <ToolPage
      title="Pick colours out of a photo"
      lede="Point at any pixel to read its exact colour, and pull the photo's dominant palette out as hex, CSS or a PNG strip. Everything happens in this tab — the photo is never uploaded."
    >
      <div className="grid gap-6">
        {error && <Warn>{error}</Warn>}

        {!shot ? (
          <DropZone
            onFiles={(f) => void take(f)}
            label={busy ? "Opening…" : "Drop a photo here"}
            hint="or click to choose — it never leaves your device"
          />
        ) : (
          <>
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
              {/* ------------------------------------------------ the photo */}
              <Panel title="Point at a colour">
                <div className="relative overflow-hidden rounded-[12px] ring-1 ring-edge">
                  <canvas
                    ref={viewRef}
                    onPointerMove={onMove}
                    onPointerDown={onDown}
                    onPointerLeave={() => setCursor(null)}
                    className="block h-auto w-full cursor-crosshair select-none"
                  />
                  {lockedAt && shot && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                      style={{
                        left: `${((lockedAt.x + 0.5) / shot.data.width) * 100}%`,
                        top: `${((lockedAt.y + 0.5) / shot.data.height) * 100}%`,
                      }}
                    />
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button tone="quiet" onClick={() => setShot(null)}>
                    Use another photo
                  </Button>
                  <Note>
                    {cursor
                      ? `Pixel ${cursor.x}, ${cursor.y} of ${shot.data.width} × ${shot.data.height}`
                      : "Move over the photo to preview a colour. Click or tap to lock it."}
                  </Note>
                </div>
              </Panel>

              {/* ------------------------------------------------- the pick */}
              <Panel title={hovered ? "Under the cursor" : "Locked colour"}>
                <div
                  className="flex h-28 items-end justify-between rounded-[12px] p-3 ring-1 ring-edge"
                  style={{ background: shown ? toHex(shown) : "var(--color-slab-2)" }}
                >
                  {shown ? (
                    <>
                      <span
                        className="font-display text-[1.125rem] font-bold tracking-[-0.01em]"
                        style={{ color: readableInk(shown) }}
                      >
                        {toHex(shown).toUpperCase()}
                      </span>
                      <span className="text-[0.8125rem]" style={{ color: readableInk(shown) }}>
                        {nearestName(shown)}
                      </span>
                    </>
                  ) : (
                    <span className="text-[0.8125rem] text-muted">Nothing picked yet</span>
                  )}
                </div>

                <div className="mt-4 grid justify-items-center gap-1.5">
                  <canvas
                    ref={magRef}
                    width={MAG_SPAN * MAG_CELL}
                    height={MAG_SPAN * MAG_CELL}
                    className="rounded-[10px] ring-1 ring-edge"
                    style={{ width: MAG_SPAN * MAG_CELL, height: MAG_SPAN * MAG_CELL }}
                  />
                  {/* The empty grid needs a caption, or it reads as a bug. */}
                  <span className="text-[0.75rem] text-muted">
                    {cursor
                      ? `The ${MAG_SPAN} × ${MAG_SPAN} pixels around the cursor`
                      : "Pixel grid, once you point at the photo"}
                  </span>
                </div>

                <div className="mt-4 grid gap-2">
                  {codesFor(shown).map((row) => (
                    <div key={row.label} className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-[0.75rem] font-semibold uppercase tracking-[0.06em] text-muted">
                        {row.label}
                      </span>
                      <code className="min-w-0 flex-1 truncate rounded-[8px] bg-night px-2.5 py-1.5 text-[0.8125rem] text-bright ring-1 ring-edge">
                        {row.value}
                      </code>
                      <button
                        type="button"
                        disabled={!shown}
                        onClick={() => void copy(row.label, row.value)}
                        className="shrink-0 rounded-full px-2.5 py-1.5 text-[0.75rem] font-semibold text-dim ring-1 ring-edge transition-colors enabled:hover:text-bright disabled:opacity-40"
                      >
                        {copied === row.label ? "Copied" : "Copy"}
                      </button>
                    </div>
                  ))}
                </div>
              </Panel>
            </div>

            {/* --------------------------------------------------- contrast */}
            <Panel title="Can you put text on it?">
              {locked ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      { name: "Black text", ink: BLACK, hex: "#000000" },
                      { name: "White text", ink: WHITE, hex: "#ffffff" },
                    ].map((pair) => {
                      const ratio = contrastRatio(locked, pair.ink);
                      return (
                        <div
                          key={pair.name}
                          className="rounded-[12px] p-4 ring-1 ring-edge"
                          style={{ background: toHex(locked) }}
                        >
                          <p
                            className="font-display text-[1.25rem] font-bold tracking-[-0.015em]"
                            style={{ color: pair.hex }}
                          >
                            {pair.name} — {ratio.toFixed(2)}:1
                          </p>
                          <p className="mt-1 text-[0.8125rem]" style={{ color: pair.hex }}>
                            {grade(ratio)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-3">
                    <Note>
                      AA needs 4.5:1 for body text and 3:1 for large text (24px, or 19px bold).
                      AAA needs 7:1. The ratio is measured against the locked colour, not the
                      live preview.
                    </Note>
                  </div>
                </>
              ) : (
                <Note>Click or tap a pixel to lock a colour, and its contrast lands here.</Note>
              )}
            </Panel>

            {/* ---------------------------------------------------- palette */}
            <Panel title="The photo's palette">
              <Row label={`Colours: ${count}`}>
                <Slider value={count} min={3} max={12} onChange={setCount} />
              </Row>

              <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {swatches.map((s, i) => (
                  <button
                    key={`${s.hex}-${i}`}
                    type="button"
                    onClick={() => {
                      setLocked(s.rgb);
                      setLockedAt(null);
                      setCursor(null);
                    }}
                    className="rounded-[12px] p-3 text-left ring-1 ring-edge transition-transform hover:scale-[1.02]"
                    style={{ background: s.hex }}
                  >
                    <span
                      className="block font-display text-[1rem] font-bold tracking-[-0.01em]"
                      style={{ color: readableInk(s.rgb) }}
                    >
                      {s.hex.toUpperCase()}
                    </span>
                    <span
                      className="mt-0.5 block text-[0.8125rem]"
                      style={{ color: readableInk(s.rgb) }}
                    >
                      {nearestName(s.rgb)} · {(s.share * 100).toFixed(1)}%
                    </span>
                  </button>
                ))}
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button
                  tone="quiet"
                  disabled={swatches.length === 0}
                  onClick={() => void copy("css", paletteToCss(swatches))}
                >
                  {copied === "css" ? "Copied CSS" : "Copy as CSS variables"}
                </Button>
                <Button
                  tone="quiet"
                  disabled={swatches.length === 0}
                  onClick={() => void copy("json", paletteToJson(swatches))}
                >
                  {copied === "json" ? "Copied JSON" : "Copy as JSON"}
                </Button>
                <Button disabled={swatches.length === 0} onClick={() => void savePng()}>
                  Download PNG strip
                </Button>
              </div>

              {exported && (
                <div className="mt-4">
                  <Ok>{exported}</Ok>
                </div>
              )}

              <div className="mt-4">
                <Note>
                  Click a swatch to load it into the picker. Each swatch is the average of a
                  cluster of similar pixels, so it can be a colour no single pixel in the photo
                  has — if a swatch and a picked pixel disagree slightly, that is why.
                </Note>
              </div>
            </Panel>
          </>
        )}
      </div>
    </ToolPage>
  );
}

/* ------------------------------------------------------------------ bits -- */

function codesFor(c: Rgb | null): ReadonlyArray<{ label: string; value: string }> {
  if (!c) {
    return [
      { label: "HEX", value: "—" },
      { label: "RGB", value: "—" },
      { label: "HSL", value: "—" },
      { label: "CMYK", value: "—" },
      { label: "Name", value: "—" },
    ];
  }
  const k = toCmyk(c);
  return [
    { label: "HEX", value: toHex(c).toUpperCase() },
    { label: "RGB", value: toRgbString(c) },
    { label: "HSL", value: toHslString(c) },
    // CMYK has no canonical string form in the module, so spell it out here.
    { label: "CMYK", value: `${k.c}% ${k.m}% ${k.y}% ${k.k}%` },
    { label: "Name", value: nearestName(c) },
  ];
}

function grade(ratio: number): string {
  const parts: string[] = [];
  parts.push(ratio >= 4.5 ? "AA body: pass" : "AA body: fail");
  parts.push(ratio >= 3 ? "AA large: pass" : "AA large: fail");
  parts.push(ratio >= 7 ? "AAA: pass" : "AAA: fail");
  return parts.join(" · ");
}
