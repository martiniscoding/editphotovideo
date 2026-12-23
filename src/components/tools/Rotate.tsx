"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FORMATS, encode, formatBytes, type EncodeFormat } from "../../editor/encode";
import {
  canvasFromPixels,
  cropPixels,
  largestInnerRect,
  mirrorPixels,
  pixelsOf,
  ratioLabel,
  release,
  rotateFree,
  rotateQuarter,
} from "../../editor/geometry";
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
 * "Rotate image" — turn it, flip it, or straighten a horizon.
 *
 * The interesting part of an otherwise simple tool is what *does not* happen.
 * A quarter turn and a mirror are permutations of the pixel grid: every output
 * pixel is an input pixel at another integer position, so nothing is
 * interpolated and nothing is lost. This tool does them that way, by moving
 * bytes (see geometry.ts), rather than by drawing the photo through a rotated
 * canvas transform, where the resampler would touch every pixel for no reason.
 * The only loss left in the round trip is the final encode, and PNG removes
 * even that — which is why the format note says so plainly instead of claiming
 * "lossless" and quietly re-compressing a JPEG.
 *
 * A free angle is different: no angle but a multiple of 90° maps the grid onto
 * itself, so straightening a horizon by 2.4° genuinely does resample. It also
 * leaves four empty wedges in the corners, and the honest fix is to crop them
 * off — offered, explained, and on by default, because a transparent sawtooth
 * edge is almost never what anyone wanted.
 */

const OFFERED: readonly EncodeFormat[] = ["image/png", "image/jpeg", "image/webp"];

function extFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.ext ?? "png";
}

function labelFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.label ?? id;
}

type Source = { file: File; bitmap: ImageBitmap; url: string };

type Result = { blob: Blob; w: number; h: number; lossless: boolean };

export default function Rotate() {
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [turns, setTurns] = useState(0); // quarter turns clockwise, 0..3
  const [flipX, setFlipX] = useState(false);
  const [flipY, setFlipY] = useState(false);
  const [angle, setAngle] = useState(0); // degrees, -45..45
  const [autoCrop, setAutoCrop] = useState(true);
  const [background, setBackground] = useState("#ffffff");

  const [format, setFormat] = useState<EncodeFormat>("image/png");
  const [quality, setQuality] = useState(92);

  const [result, setResult] = useState<Result | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pixels = useRef<ImageData | null>(null);

  useEffect(() => {
    if (!source) return;
    const url = source.url;
    const bitmap = source.bitmap;
    return () => {
      URL.revokeObjectURL(url);
      bitmap.close();
    };
  }, [source]);

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  const take = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setError(null);
    setResult(null);
    setPreview(null);
    setTurns(0);
    setFlipX(false);
    setFlipY(false);
    setAngle(0);
    try {
      const bitmap = await decode(file);
      pixels.current = null;
      setSource({ file, bitmap, url: URL.createObjectURL(file) });
      const t = file.type.toLowerCase();
      // PNG keeps a quarter turn genuinely lossless, so it is the default; a
      // JPEG in is offered JPEG out because that is usually what the person
      // needs back, with the cost spelled out below.
      setFormat(t === "image/jpeg" ? "image/jpeg" : t === "image/webp" ? "image/webp" : "image/png");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That file could not be opened.");
    }
  }, []);

  const touch = useCallback(() => {
    setResult(null);
    setPreview(null);
  }, []);

  /* --------------------------------------------------------- the numbers ---- */

  const straight = angle === 0;
  const lossy = format === "image/jpeg" || format === "image/webp";

  /** Size after the quarter turns, before any free angle. */
  const turned = useMemo(() => {
    if (!source) return null;
    const swap = turns % 2 === 1;
    return {
      w: swap ? source.bitmap.height : source.bitmap.width,
      h: swap ? source.bitmap.width : source.bitmap.height,
    };
  }, [source, turns]);

  /** Final size, including the free angle and the auto-crop. */
  const outSize = useMemo(() => {
    if (!turned) return null;
    if (straight) return turned;
    if (autoCrop) return largestInnerRect(turned.w, turned.h, angle);
    const a = Math.abs((angle * Math.PI) / 180);
    return {
      w: Math.ceil(turned.w * Math.abs(Math.cos(a)) + turned.h * Math.abs(Math.sin(a))),
      h: Math.ceil(turned.w * Math.abs(Math.sin(a)) + turned.h * Math.abs(Math.cos(a))),
    };
  }, [turned, straight, autoCrop, angle]);

  const lost =
    turned && outSize && !straight && autoCrop
      ? Math.round(100 - (outSize.w * outSize.h * 100) / (turned.w * turned.h))
      : 0;

  /* -------------------------------------------------------------- the run ---- */

  const run = useCallback(async () => {
    if (!source || busy || !outSize) return;
    setBusy(true);
    setError(null);
    try {
      if (!pixels.current) pixels.current = imageData(source.bitmap);

      // Right angles and mirrors first, and entirely as integer moves.
      let img: ImageData = pixels.current;
      if (turns % 4 !== 0) img = rotateQuarter(img, turns);
      if (flipX) img = mirrorPixels(img, "x");
      if (flipY) img = mirrorPixels(img, "y");
      if (img === pixels.current) {
        // No permutation ran; copy so the cached source is never written to.
        const copy = new ImageData(
          new Uint8ClampedArray(new ArrayBuffer(img.data.length)),
          img.width,
          img.height,
        );
        copy.data.set(img.data);
        img = copy;
      }

      let canvas: HTMLCanvasElement;
      if (straight) {
        canvas = canvasFromPixels(img, format === "image/jpeg" ? "#ffffff" : undefined);
      } else {
        const flat = canvasFromPixels(img);
        const spun = rotateFree(
          flat,
          img.width,
          img.height,
          angle,
          autoCrop ? undefined : format === "image/jpeg" ? "#ffffff" : background,
        );
        release(flat);
        if (autoCrop) {
          const inner = largestInnerRect(img.width, img.height, angle);
          const whole = pixelsOf(spun);
          release(spun);
          const cut = cropPixels(whole, {
            x: (whole.width - inner.w) / 2,
            y: (whole.height - inner.h) / 2,
            w: inner.w,
            h: inner.h,
          });
          canvas = canvasFromPixels(cut, format === "image/jpeg" ? "#ffffff" : undefined);
        } else {
          canvas = spun;
        }
      }

      try {
        const blob = await encode(canvas, format, lossy ? quality / 100 : undefined);
        setResult({
          blob,
          w: canvas.width,
          h: canvas.height,
          lossless: straight && !lossy,
        });
        setPreview(URL.createObjectURL(blob));
      } finally {
        release(canvas);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Rotating failed.");
    } finally {
      setBusy(false);
    }
  }, [
    source,
    busy,
    outSize,
    turns,
    flipX,
    flipY,
    straight,
    angle,
    autoCrop,
    background,
    format,
    lossy,
    quality,
  ]);

  /* The live preview is CSS only — a transform on the <img>. It costs nothing,
     it is exact for the quarter turns, and it means the slider is smooth on a
     phone where a real re-render per frame would not be. */
  const previewTransform = `rotate(${turns * 90 + angle}deg) scaleX(${flipX ? -1 : 1}) scaleY(${flipY ? -1 : 1})`;

  const nothingToDo = turns === 0 && !flipX && !flipY && angle === 0;

  return (
    <ToolPage
      title="Rotate an image"
      lede="Turn a photo 90° at a time, mirror it, or nudge a crooked horizon back to level. Quarter turns move the pixels without touching their values, and nothing is uploaded."
    >
      {!source ? (
        <div className="grid gap-5">
          <DropZone onFiles={(f) => void take(f)} />
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP, GIF, BMP — anything your browser can open. iPhone HEIC files will
            not open in Chrome.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-start">
          <div className="grid gap-4">
            <div className="rounded-[18px] bg-slab p-4 ring-1 ring-edge sm:p-6">
              <div className="flex min-h-[260px] items-center justify-center overflow-hidden rounded-[12px] bg-slab-2 p-6 sm:min-h-[340px]">
                {/* The person's own photo from a blob URL; next/image cannot help. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={preview ?? source.url}
                  alt={
                    preview
                      ? `${source.file.name}, rotated`
                      : `${source.file.name}, preview of the rotation`
                  }
                  draggable={false}
                  style={preview ? undefined : { transform: previewTransform }}
                  className="max-h-[300px] max-w-full object-contain transition-transform duration-200 sm:max-h-[380px]"
                />
              </div>
              <p className="mt-3 text-center text-[0.875rem] text-muted">
                {preview ? "The finished file." : "Preview — press Rotate to produce the file."}
                {outSize && (
                  <>
                    {" "}
                    Output{" "}
                    <span className="font-semibold text-bright">
                      {outSize.w} × {outSize.h} px
                    </span>{" "}
                    · {ratioLabel(outSize.w, outSize.h)}
                  </>
                )}
              </p>
            </div>

            <Panel title="Turn and flip">
              <div className="flex flex-wrap gap-3">
                <Button
                  tone="quiet"
                  onClick={() => {
                    setTurns((t) => (t + 3) % 4);
                    touch();
                  }}
                >
                  ↺ 90° left
                </Button>
                <Button
                  tone="quiet"
                  onClick={() => {
                    setTurns((t) => (t + 1) % 4);
                    touch();
                  }}
                >
                  ↻ 90° right
                </Button>
                <Button
                  tone="quiet"
                  onClick={() => {
                    setTurns((t) => (t + 2) % 4);
                    touch();
                  }}
                >
                  180°
                </Button>
                <Button
                  tone="quiet"
                  onClick={() => {
                    setFlipX((v) => !v);
                    touch();
                  }}
                >
                  ⇄ Mirror across
                </Button>
                <Button
                  tone="quiet"
                  onClick={() => {
                    setFlipY((v) => !v);
                    touch();
                  }}
                >
                  ⇅ Mirror down
                </Button>
                <Button
                  tone="quiet"
                  onClick={() => {
                    setTurns(0);
                    setFlipX(false);
                    setFlipY(false);
                    setAngle(0);
                    touch();
                  }}
                >
                  Reset
                </Button>
              </div>
              <div className="mt-4">
                <Note>
                  Now at {turns * 90}°{flipX && ", mirrored across"}
                  {flipY && ", mirrored down"}. These move every pixel to a new whole-number
                  position and change none of their values, so the picture itself loses
                  nothing.
                </Note>
              </div>
            </Panel>
          </div>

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
                    pixels.current = null;
                    setSource(null);
                    setResult(null);
                    setPreview(null);
                    setError(null);
                  }}
                >
                  Use another photo
                </Button>
              </div>
            </Panel>

            <Panel title="Straighten">
              <Row label={`Angle — ${angle.toFixed(1)}°`}>
                <Slider
                  value={angle}
                  min={-45}
                  max={45}
                  step={0.1}
                  onChange={(v) => {
                    setAngle(v);
                    touch();
                  }}
                />
              </Row>
              <div className="flex flex-wrap items-center gap-3">
                <div className="w-28">
                  <TextInput
                    value={String(angle)}
                    inputMode="decimal"
                    aria-label="Angle in degrees"
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) setAngle(Math.max(-45, Math.min(45, v)));
                      touch();
                    }}
                  />
                </div>
                <Button
                  tone="quiet"
                  onClick={() => {
                    setAngle(0);
                    touch();
                  }}
                >
                  Level
                </Button>
              </div>

              {!straight && (
                <div className="mt-4 grid gap-3">
                  <label className="flex items-center gap-2.5 text-[0.9375rem] text-bright">
                    <input
                      type="checkbox"
                      checked={autoCrop}
                      onChange={(e) => {
                        setAutoCrop(e.target.checked);
                        touch();
                      }}
                      className="h-4 w-4 accent-[var(--color-violet)]"
                    />
                    Trim the empty corners away
                  </label>
                  {autoCrop ? (
                    <Note>
                      Turning a rectangle by anything but a right angle leaves four empty
                      wedges. Trimming takes the largest rectangle that fits entirely inside
                      the turned photo — here {outSize?.w} × {outSize?.h} px, about {lost}% of
                      the area gone. Its shape is whatever keeps the most of the picture, so
                      it will not match the original ratio exactly.
                    </Note>
                  ) : (
                    <>
                      <Row label="Fill the corners with">
                        <input
                          type="color"
                          value={background}
                          onChange={(e) => {
                            setBackground(e.target.value);
                            touch();
                          }}
                          aria-label="Corner fill colour"
                          className="h-10 w-20 cursor-pointer rounded-[10px] border border-edge bg-night"
                        />
                      </Row>
                      <Note>
                        The whole turned photo is kept, so the corners have to be filled with
                        something. On PNG or WebP you could crop them later; on JPG this colour
                        is permanent.
                      </Note>
                    </>
                  )}
                  <Warn>
                    An angle that is not a multiple of 90° has to resample every pixel, so a
                    straightened photo is very slightly softer than the original. Straighten
                    once, from the original, rather than nudging a saved result repeatedly.
                  </Warn>
                </div>
              )}
            </Panel>

            <Panel title="Save as">
              <Chips
                options={OFFERED.map((id) => ({ id, label: labelFor(id) }))}
                value={format}
                onChange={(f) => {
                  setFormat(f);
                  touch();
                }}
              />
              {lossy && (
                <div className="mt-4">
                  <Row label={`Quality — ${quality}`}>
                    <input
                      type="range"
                      min={40}
                      max={100}
                      value={quality}
                      onChange={(e) => {
                        setQuality(Number(e.target.value));
                        touch();
                      }}
                      className="w-full accent-[var(--color-violet)]"
                      aria-label="Quality"
                    />
                  </Row>
                </div>
              )}
              <Note>
                {format === "image/png"
                  ? "PNG stores the rotated pixels exactly as they came out, so a 90° turn is lossless end to end. The file will be larger than a JPG."
                  : `A ${labelFor(format)} is re-compressed when it is written, so the turn itself loses nothing but the save does. Choose PNG if you need the pixels back untouched.`}
              </Note>
            </Panel>

            <Panel title="Result">
              <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={() => void run()} disabled={busy || nothingToDo}>
                  {busy ? "Rotating…" : result ? "Rotate again" : "Rotate"}
                </Button>
                {result && (
                  <Button
                    tone="quiet"
                    onClick={() =>
                      download(
                        result.blob,
                        `${stem(source.file.name)}-rotated-${result.w}x${result.h}.${extFor(format)}`,
                      )
                    }
                  >
                    Download {labelFor(format)}
                  </Button>
                )}
              </div>
              <div className="mt-4">
                {result ? (
                  <Ok>
                    {result.w} × {result.h} px · {formatBytes(result.blob.size)}
                    {result.lossless
                      ? " — pixel-for-pixel identical to the original, rearranged."
                      : "."}{" "}
                    Your original file is untouched.
                  </Ok>
                ) : nothingToDo ? (
                  <Note>Nothing to do yet — turn, mirror or straighten the photo first.</Note>
                ) : (
                  <Note>Press Rotate to produce the file.</Note>
                )}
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

      <section className="mt-14 max-w-[64ch] border-t border-edge pt-10">
        <h2 className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
          About rotating an image
        </h2>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Most rotations are a quarter turn: a photo that came off a phone sideways, or a scan
          that went in the wrong way round. Those turns and the two mirrors simply move each
          pixel to a new position on the grid — no value is averaged with its neighbour, so
          saving the result as PNG gives you back exactly the pixels you started with, in a
          different arrangement.
        </p>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Straightening a crooked horizon is not the same operation. Any angle that is not a
          multiple of 90° lands pixels between grid positions, so they have to be resampled,
          and it leaves empty wedges in the corners which this tool trims off by default.
          Rotation cannot fix perspective or lens distortion. It all runs in this tab: no
          upload, no sign-up, no watermark, and your original file is left as it was.
        </p>
      </section>
    </ToolPage>
  );
}
