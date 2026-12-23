"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
  toCanvas,
} from "./ToolShell";
import {
  FORMATS,
  ICO_SIZES,
  encode,
  encodeIco,
  formatInfo,
  savings,
  supportedFormats,
  type EncodeFormat,
} from "../../editor/encode";
import { makeZip, uniqueNames } from "../../editor/zip";

/**
 * /photo/convert — change the file format of one or many images.
 *
 * The honest parts of this job are the ones people get wrong: a browser that
 * cannot write AVIF, a BMP that comes out ten times bigger than its input, a
 * JPEG "upgraded" to PNG in the hope of recovering detail that is already gone.
 * So the page feature-detects before offering a format, and says what a
 * conversion will actually do before it does it.
 */

type Item = {
  id: string;
  file: File;
  /** Decoded once on arrival so the list can show real numbers immediately. */
  width: number;
  height: number;
  /** Drives the background-colour control: only alpha needs somewhere to land. */
  transparent: boolean;
  out?: { blob: Blob; name: string };
  error?: string;
};

/** Formats with no alpha channel. Transparency has to be flattened onto a colour. */
const OPAQUE: ReadonlySet<EncodeFormat> = new Set<EncodeFormat>(["image/jpeg", "image/bmp"]);

const DEFAULT_ICO_SIZES: number[] = [16, 32, 48];

function why(id: EncodeFormat): string {
  if (id === "image/avif") {
    return "This browser cannot write AVIF. Encoding works in Chrome and Edge; Safari and Firefox can display AVIF but not create it.";
  }
  return "This browser cannot write this format.";
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong converting this image.";
}

/**
 * Does the image use its alpha channel? Sampled rather than exhaustive: a full
 * scan of a 50 MP photo blocks the main thread for no extra certainty, and a
 * stride of 4 pixels still catches every real transparent region.
 */
function looksTransparent(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 16) if (data[i] !== 255) return true;
  return false;
}

export default function Convert() {
  const [items, setItems] = useState<Item[]>([]);
  const [target, setTarget] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(82);
  const [icoSizes, setIcoSizes] = useState<number[]>(DEFAULT_ICO_SIZES);
  const [bg, setBg] = useState("#ffffff");
  const [supported, setSupported] = useState<ReadonlySet<EncodeFormat> | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  // Probe once: the answer cannot change while the page is open, and offering a
  // format the browser will refuse is worse than not offering it at all.
  useEffect(() => {
    let live = true;
    void supportedFormats().then((set) => {
      if (!live) return;
      setSupported(set);
      setTarget((cur) => (set.has(cur) ? cur : "image/png"));
    });
    return () => {
      live = false;
    };
  }, []);

  const info = formatInfo(target);

  const add = useCallback(async (files: File[]) => {
    setProblem("");
    const images = files.filter((f) => f.type.startsWith("image/") || /\.(bmp|ico)$/i.test(f.name));
    for (const file of images) {
      try {
        const bitmap = await decode(file);
        const canvas = toCanvas(bitmap);
        const item: Item = {
          id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          width: bitmap.width,
          height: bitmap.height,
          transparent: looksTransparent(canvas),
        };
        bitmap.close();
        canvas.width = 0;
        canvas.height = 0;
        setItems((prev) => [...prev, item]);
      } catch (err) {
        setProblem(message(err));
      }
    }
  }, []);

  const onFiles = useCallback(
    (files: File[]) => {
      void add(files);
    },
    [add],
  );

  const convert = useCallback(async () => {
    if (!items.length) return;
    setBusy(true);
    setProblem("");

    // Names are de-duplicated across the whole batch so two folders' worth of
    // "screenshot.png" do not both land as "screenshot.jpg".
    const names = uniqueNames(items.map((it) => `${stem(it.file.name)}.${info.ext}`));
    const done: Item[] = [];

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      try {
        const bitmap = await decode(it.file);
        let canvas = toCanvas(bitmap);
        bitmap.close();

        if (OPAQUE.has(target) && it.transparent) {
          // Draw the photo over the chosen colour; otherwise the browser turns
          // transparent pixels black, which nobody ever wants.
          const flat = document.createElement("canvas");
          flat.width = canvas.width;
          flat.height = canvas.height;
          const ctx = flat.getContext("2d");
          if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, flat.width, flat.height);
          ctx.drawImage(canvas, 0, 0);
          canvas.width = 0;
          canvas.height = 0;
          canvas = flat;
        }

        const blob =
          target === "image/x-icon"
            ? await encodeIco(canvas, icoSizes.length ? icoSizes : DEFAULT_ICO_SIZES)
            : await encode(canvas, target, quality);

        canvas.width = 0;
        canvas.height = 0;
        done.push({ ...it, out: { blob, name: names[i] }, error: undefined });
      } catch (err) {
        // encode() throws a readable sentence when a format is unwritable here.
        done.push({ ...it, out: undefined, error: message(err) });
      }
    }

    setItems(done);
    setBusy(false);
  }, [bg, icoSizes, info.ext, items, quality, target]);

  const saveZip = useCallback(async () => {
    const entries = items
      .filter((it): it is Item & { out: { blob: Blob; name: string } } => Boolean(it.out))
      .map((it) => ({ name: it.out.name, blob: it.out.blob }));
    if (!entries.length) return;
    setBusy(true);
    try {
      download(await makeZip(entries), `converted-${info.ext}.zip`);
    } catch (err) {
      setProblem(message(err));
    } finally {
      setBusy(false);
    }
  }, [info.ext, items]);

  const options = useMemo(
    () =>
      FORMATS.map((f) => {
        // Before the probe resolves nothing is disabled, so the list never
        // flickers from "all available" to "all greyed out".
        const ok = supported ? supported.has(f.id) : true;
        return {
          id: f.id,
          label: f.label,
          disabled: !ok,
          title: ok ? `Convert to ${f.label}` : why(f.id),
        };
      }),
    [supported],
  );

  const anyTransparent = items.some((it) => it.transparent);
  const anyJpegInput = items.some((it) => /jpe?g/i.test(it.file.type) || /\.jpe?g$/i.test(it.file.name));
  const converted = items.filter((it) => it.out).length;

  return (
    <ToolPage
      title="Convert an image"
      lede="Change one photo or a hundred into PNG, JPG, WebP, AVIF, BMP or ICO. Conversion happens on your device — nothing is uploaded, and nothing is watermarked."
    >
      <div className="grid gap-5">
        <DropZone
          onFiles={onFiles}
          multiple
          label="Drop photos here"
          hint="or click to choose — add as many as you like, they never leave your device"
        />

        {problem && <Warn>{problem}</Warn>}

        {items.length > 0 && (
          <>
            <Panel title="Convert to">
              <Chips options={options} value={target} onChange={setTarget} />

              {/* Quality is meaningless for PNG, BMP and ICO, so it is absent
                  rather than present and ignored. */}
              {info.lossy && (
                <div className="mt-5">
                  <Row label={`Quality — ${quality}`}>
                    <Slider value={quality} min={30} max={100} onChange={setQuality} />
                  </Row>
                </div>
              )}

              {target === "image/x-icon" && (
                <div className="mt-5">
                  <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                    Sizes in the icon
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {ICO_SIZES.map((s) => {
                      const on = icoSizes.includes(s);
                      return (
                        <button
                          key={s}
                          type="button"
                          onClick={() =>
                            setIcoSizes((prev) =>
                              prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s],
                            )
                          }
                          className={`rounded-full px-3.5 py-1.5 text-[0.875rem] font-semibold transition-colors ${
                            on
                              ? "bg-violet text-on-violet"
                              : "bg-night text-dim ring-1 ring-edge hover:text-bright"
                          }`}
                        >
                          {s}px
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-3">
                    <Note>
                      One .ico file holds every size you tick. 16, 32 and 48 cover browser
                      tabs and Windows shortcuts; add 256 if you want a large desktop icon.
                    </Note>
                  </div>
                </div>
              )}

              {/* Only worth asking when the answer changes a pixel. */}
              {OPAQUE.has(target) && anyTransparent && (
                <div className="mt-5">
                  <Row label="Background behind transparent areas">
                    <span className="flex items-center gap-3">
                      <input
                        type="color"
                        value={bg}
                        onChange={(e) => setBg(e.target.value)}
                        className="h-10 w-16 cursor-pointer rounded-[10px] border border-edge bg-night"
                      />
                      <span className="text-[0.875rem] text-muted">
                        {info.label} has no transparency. See-through pixels are painted
                        onto this colour.
                      </span>
                    </span>
                  </Row>
                </div>
              )}

              <div className="mt-5 grid gap-3">
                {target === "image/bmp" && (
                  <Warn>
                    BMP stores every pixel uncompressed. The result will almost certainly
                    be much larger than what you put in — a 1 MP image comes out around 3 MB
                    whatever it started as. Pick PNG if you want lossless and small.
                  </Warn>
                )}
                {anyJpegInput && target === "image/png" && (
                  <Warn>
                    JPEG to PNG does not bring back detail the JPEG already discarded. It
                    locks in what is there now and makes a bigger file. It is worth doing
                    only if you need lossless editing from this point on.
                  </Warn>
                )}
                {info.lossy && (
                  <Note>
                    {info.label} is lossy: it re-compresses the picture, so a little more
                    detail goes each time you convert. Convert from the original where you
                    can, rather than from an earlier conversion.
                  </Note>
                )}
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={() => void convert()} disabled={busy}>
                  {busy ? "Working…" : `Convert ${items.length} to ${info.label}`}
                </Button>
                {converted > 1 && (
                  <Button tone="quiet" onClick={() => void saveZip()} disabled={busy}>
                    Download all as ZIP
                  </Button>
                )}
                <Button tone="quiet" onClick={() => setItems([])} disabled={busy}>
                  Clear
                </Button>
              </div>
            </Panel>

            <Panel title={`${items.length} image${items.length === 1 ? "" : "s"}`}>
              <ul className="grid gap-2">
                {items.map((it) => (
                  <li
                    key={it.id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[12px] bg-night px-4 py-3"
                  >
                    <span className="min-w-0 flex-1 truncate text-[0.9375rem] text-bright">
                      {it.file.name}
                    </span>
                    <span className="text-[0.875rem] text-muted">
                      {it.width} × {it.height}
                    </span>
                    <span className="text-[0.875rem] text-muted">{bytes(it.file.size)}</span>
                    {it.out && (
                      <>
                        <span className="text-[0.875rem] text-bright">
                          → {bytes(it.out.blob.size)}
                        </span>
                        <span className="text-[0.875rem] text-muted">
                          {savings(it.file.size, it.out.blob.size)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (it.out) download(it.out.blob, it.out.name);
                          }}
                          className="rounded-full bg-night px-3.5 py-1.5 text-[0.875rem] font-semibold text-bright ring-1 ring-edge hover:ring-violet"
                        >
                          Download
                        </button>
                      </>
                    )}
                    {it.error && (
                      <span className="w-full text-[0.875rem] text-coral">{it.error}</span>
                    )}
                  </li>
                ))}
              </ul>

              {converted > 0 && (
                <div className="mt-4">
                  <Ok>
                    {converted} of {items.length} converted to {info.label}. Files are saved
                    through your browser&rsquo;s normal download, straight from this page.
                  </Ok>
                </div>
              )}
            </Panel>
          </>
        )}

        <Note>
          Everything here runs in your browser with the same encoders your browser uses
          for the web. AVIF can be written by Chrome and Edge only; Safari and Firefox
          display AVIF but cannot create it, so that chip is switched off where it would
          not work.
        </Note>
      </div>
    </ToolPage>
  );
}
