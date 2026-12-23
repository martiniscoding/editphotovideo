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
import { FORMATS, encode, formatInfo, supportedFormats, type EncodeFormat } from "../../editor/encode";
import { applyRename, makeZip, uniqueNames } from "../../editor/zip";
import {
  ANCHORS,
  DEFAULT_SPEC,
  FONTS,
  drawWatermark,
  watermarked,
  type Anchor,
  type FontKey,
  type WatermarkSpec,
} from "../../editor/watermark";

/**
 * /photo/watermark — stamp text or a logo across one photo or a hundred.
 *
 * Two things make this worth building rather than pointing people at the free
 * sites: a tiled mode, which is what anyone actually protecting work wants and
 * most tools skip, and a real batch that comes back as one ZIP. Everything is
 * sized as a percentage of the image's width, so a batch of mixed resolutions
 * gets a mark that looks the same on each one rather than a 40 px scribble on
 * the big files.
 */

type Item = {
  id: string;
  file: File;
  width: number;
  height: number;
  /** A downscaled copy, so moving a slider is not a 50 MP redraw. */
  preview: HTMLCanvasElement;
  out?: { blob: Blob; name: string };
  error?: string;
};

/** Long edge of the preview canvas. Big enough to judge, small enough to be instant. */
const PREVIEW_MAX = 1400;

/** Only the formats that make sense as a watermarked deliverable. */
const OUT_FORMATS: EncodeFormat[] = ["image/jpeg", "image/png", "image/webp"];

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong watermarking this image.";
}

function shrink(src: ImageBitmap): HTMLCanvasElement {
  const scale = Math.min(1, PREVIEW_MAX / Math.max(src.width, src.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(src.width * scale));
  c.height = Math.max(1, Math.round(src.height * scale));
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export default function Watermark() {
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState(0);
  const [spec, setSpec] = useState<WatermarkSpec>(DEFAULT_SPEC);
  const [logo, setLogo] = useState<{ name: string; image: ImageBitmap } | null>(null);
  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(88);
  const [supported, setSupported] = useState<ReadonlySet<EncodeFormat> | null>(null);
  const [pattern, setPattern] = useState("{name}-watermarked");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [problem, setProblem] = useState("");

  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let live = true;
    void supportedFormats().then((set) => {
      if (!live) return;
      setSupported(set);
      setFormat((cur) => (set.has(cur) ? cur : "image/png"));
    });
    return () => {
      live = false;
    };
  }, []);

  const set = useCallback(<K extends keyof WatermarkSpec>(key: K, value: WatermarkSpec[K]) => {
    setSpec((prev) => ({ ...prev, [key]: value }));
  }, []);

  const current = items[Math.min(active, Math.max(0, items.length - 1))];

  /* ------------------------------------------------------------- preview -- */

  useEffect(() => {
    const el = canvas.current;
    if (!el || !current) return;
    const src = current.preview;
    if (el.width !== src.width || el.height !== src.height) {
      el.width = src.width;
      el.height = src.height;
    }
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.drawImage(src, 0, 0);
    // The preview is a smaller image, and every size in the spec is a
    // percentage of image width, so the mark lands in the same place at both
    // sizes without any extra scaling here.
    drawWatermark(ctx, el.width, el.height, spec, logo?.image ?? null);
  }, [current, spec, logo]);

  /* ---------------------------------------------------------------- input -- */

  const addPhotos = useCallback(async (files: File[]) => {
    setProblem("");
    const images = files.filter((f) => f.type.startsWith("image/"));
    for (const file of images) {
      try {
        const bitmap = await decode(file);
        const item: Item = {
          id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          width: bitmap.width,
          height: bitmap.height,
          preview: shrink(bitmap),
        };
        bitmap.close();
        setItems((prev) => [...prev, item]);
      } catch (err) {
        setProblem(message(err));
      }
    }
  }, []);

  const onPhotos = useCallback(
    (files: File[]) => {
      void addPhotos(files);
    },
    [addPhotos],
  );

  const addLogo = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    try {
      const image = await decode(file);
      setLogo({ name: file.name, image });
      setSpec((prev) => ({ ...prev, kind: "logo" }));
    } catch (err) {
      setProblem(message(err));
    }
  }, []);

  const onLogo = useCallback(
    (files: File[]) => {
      void addLogo(files);
    },
    [addLogo],
  );

  /* --------------------------------------------------------------- export -- */

  const info = formatInfo(format);

  const names = useMemo(
    () =>
      applyRename(
        items.map((it) => `${stem(it.file.name)}.${info.ext}`),
        { base: pattern || "{name}", keepOriginal: true },
      ),
    [items, info.ext, pattern],
  );

  const render = useCallback(
    async (item: Item): Promise<Blob> => {
      const bitmap = await decode(item.file);
      try {
        const out = watermarked(bitmap, spec, logo?.image ?? null);
        try {
          return await encode(out, format, quality);
        } finally {
          out.width = 0;
          out.height = 0;
        }
      } finally {
        bitmap.close();
      }
    },
    [format, logo, quality, spec],
  );

  const run = useCallback(async () => {
    if (!items.length) return;
    setBusy(true);
    setProblem("");
    const done: Item[] = [];
    for (let i = 0; i < items.length; i++) {
      setProgress(`Watermarking ${i + 1} of ${items.length}…`);
      try {
        const blob = await render(items[i]);
        done.push({ ...items[i], out: { blob, name: names[i] }, error: undefined });
      } catch (err) {
        done.push({ ...items[i], out: undefined, error: message(err) });
      }
    }
    setItems(done);
    setProgress("");
    setBusy(false);
  }, [items, names, render]);

  const saveZip = useCallback(async () => {
    const entries = items
      .filter((it): it is Item & { out: { blob: Blob; name: string } } => Boolean(it.out))
      .map((it) => ({ name: it.out.name, blob: it.out.blob }));
    if (!entries.length) return;
    setBusy(true);
    setProgress("Building the ZIP…");
    try {
      const names2 = uniqueNames(entries.map((e) => e.name));
      const zip = await makeZip(entries.map((e, i) => ({ ...e, name: names2[i] })));
      download(zip, "watermarked.zip");
    } catch (err) {
      setProblem(message(err));
    } finally {
      setProgress("");
      setBusy(false);
    }
  }, [items]);

  const formatOptions = useMemo(
    () =>
      FORMATS.filter((f) => OUT_FORMATS.includes(f.id)).map((f) => ({
        id: f.id,
        label: f.label,
        disabled: supported ? !supported.has(f.id) : false,
        title: `Save as ${f.label}`,
      })),
    [supported],
  );

  const ready = items.filter((it) => it.out).length;
  const textMode = spec.kind === "text";

  return (
    <ToolPage
      title="Add a watermark to a photo"
      lede="Stamp your name or your logo onto one photo or a whole batch — in a corner, or tiled across the whole frame — and download them as a ZIP. Everything runs on your device; nothing is uploaded."
    >
      <div className="grid gap-5">
        <DropZone
          onFiles={onPhotos}
          multiple
          label="Drop photos here"
          hint="or click to choose — add as many as you like, they never leave your device"
        />

        {problem && <Warn>{problem}</Warn>}

        {items.length > 0 && (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
            {/* ------------------------------------------------ preview -- */}
            <div className="grid min-w-0 content-start gap-4">
              <Panel title="Preview">
                <div className="flex min-h-[220px] items-center justify-center rounded-[12px] bg-slab-2 p-3">
                  <canvas
                    ref={canvas}
                    className="h-auto max-h-[62vh] w-auto max-w-full rounded-[8px]"
                  />
                </div>
                {current && (
                  <p className="mt-3 text-[0.875rem] text-muted">
                    {current.file.name} — {current.width} × {current.height},{" "}
                    {bytes(current.file.size)}. The preview is scaled down; the export is
                    full size.
                  </p>
                )}

                {items.length > 1 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {items.map((it, i) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => setActive(i)}
                        className={`max-w-[200px] truncate rounded-full px-3.5 py-1.5 text-[0.875rem] font-semibold transition-colors ${
                          i === active
                            ? "bg-violet text-on-violet"
                            : "bg-night text-dim ring-1 ring-edge hover:text-bright"
                        }`}
                      >
                        {it.file.name}
                      </button>
                    ))}
                  </div>
                )}
              </Panel>

              <Panel title={`Export ${items.length} photo${items.length === 1 ? "" : "s"}`}>
                <Row label="Save as">
                  <Chips options={formatOptions} value={format} onChange={setFormat} />
                </Row>

                {info.lossy && (
                  <Row label={`Quality — ${quality}`}>
                    <Slider value={quality} min={40} max={100} onChange={setQuality} />
                  </Row>
                )}

                {items.length > 1 && (
                  <Row label="Name the files">
                    <TextInput
                      value={pattern}
                      onChange={(e) => setPattern(e.target.value)}
                      placeholder="{name}-watermarked"
                    />
                  </Row>
                )}

                {items.length > 1 && (
                  <div className="mb-4">
                    <Note>
                      {"{name}"} is the original file name, {"{n}"} a number. First one out:{" "}
                      {names[0]}
                    </Note>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                  <Button onClick={() => void run()} disabled={busy}>
                    {busy
                      ? progress || "Working…"
                      : `Watermark ${items.length} photo${items.length === 1 ? "" : "s"}`}
                  </Button>
                  {ready > 1 && (
                    <Button tone="quiet" onClick={() => void saveZip()} disabled={busy}>
                      Download all as ZIP
                    </Button>
                  )}
                  <Button
                    tone="quiet"
                    onClick={() => {
                      setItems([]);
                      setActive(0);
                    }}
                    disabled={busy}
                  >
                    Clear
                  </Button>
                </div>

                {items.some((it) => it.out || it.error) && (
                  <ul className="mt-4 grid gap-2">
                    {items.map((it) => (
                      <li
                        key={it.id}
                        className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[12px] bg-night px-4 py-3"
                      >
                        <span className="min-w-0 flex-1 truncate text-[0.9375rem] text-bright">
                          {it.out ? it.out.name : it.file.name}
                        </span>
                        {it.out && (
                          <>
                            <span className="text-[0.875rem] text-muted">
                              {bytes(it.out.blob.size)}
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
                )}

                {ready > 0 && (
                  <div className="mt-4">
                    <Ok>
                      {ready} of {items.length} watermarked. Files are saved through your
                      browser&rsquo;s normal download, straight from this page.
                    </Ok>
                  </div>
                )}

                <div className="mt-4">
                  <Note>
                    A visible watermark deters casual reuse; it does not prevent it — anyone
                    determined can crop or paint it out. Tiling across the frame makes that
                    harder, not impossible.
                  </Note>
                </div>
              </Panel>
            </div>

            {/* ------------------------------------------------ controls -- */}
            <div className="grid min-w-0 content-start gap-4">
              <Panel title="Watermark">
                <Row label="What to stamp">
                  <Chips
                    options={[
                      { id: "text", label: "Text" },
                      { id: "logo", label: "Logo image" },
                    ]}
                    value={spec.kind}
                    onChange={(v) => set("kind", v)}
                  />
                </Row>

                {textMode ? (
                  <>
                    <Row label="Text">
                      <TextInput
                        value={spec.text}
                        onChange={(e) => set("text", e.target.value)}
                        placeholder="© your name"
                      />
                    </Row>

                    <Row label="Typeface">
                      <Chips
                        options={FONTS.map((f) => ({ id: f.id, label: f.label }))}
                        value={spec.font}
                        onChange={(v: FontKey) => set("font", v)}
                      />
                    </Row>

                    <Row label={`Size — ${spec.sizePct.toFixed(1)}% of the photo's width`}>
                      <Slider
                        value={spec.sizePct}
                        min={1}
                        max={30}
                        step={0.5}
                        onChange={(v) => set("sizePct", v)}
                      />
                    </Row>

                    <Row label="Colour">
                      <span className="flex flex-wrap items-center gap-3">
                        <input
                          type="color"
                          aria-label="Watermark colour"
                          value={spec.color}
                          onChange={(e) => set("color", e.target.value)}
                          className="h-10 w-16 cursor-pointer rounded-[10px] border border-edge bg-night"
                        />
                        <button
                          type="button"
                          onClick={() => set("bold", !spec.bold)}
                          className={`rounded-full px-3.5 py-1.5 text-[0.875rem] font-semibold transition-colors ${
                            spec.bold
                              ? "bg-violet text-on-violet"
                              : "bg-night text-dim ring-1 ring-edge hover:text-bright"
                          }`}
                        >
                          Bold
                        </button>
                        <button
                          type="button"
                          onClick={() => set("outline", !spec.outline)}
                          className={`rounded-full px-3.5 py-1.5 text-[0.875rem] font-semibold transition-colors ${
                            spec.outline
                              ? "bg-violet text-on-violet"
                              : "bg-night text-dim ring-1 ring-edge hover:text-bright"
                          }`}
                        >
                          Outline
                        </button>
                        {spec.outline && (
                          <input
                            type="color"
                            aria-label="Outline colour"
                            value={spec.outlineColor}
                            onChange={(e) => set("outlineColor", e.target.value)}
                            className="h-10 w-16 cursor-pointer rounded-[10px] border border-edge bg-night"
                          />
                        )}
                      </span>
                    </Row>

                    <Note>
                      An outline is what keeps white text readable over a bright sky and a
                      dark one, without turning the opacity up.
                    </Note>
                  </>
                ) : (
                  <>
                    <div className="mb-4">
                      <DropZone
                        onFiles={onLogo}
                        label={logo ? `Logo: ${logo.name}` : "Drop your logo here"}
                        hint={
                          logo
                            ? `${logo.image.width} × ${logo.image.height} — drop another to replace it`
                            : "a PNG with a transparent background works best"
                        }
                      />
                    </div>
                    {logo && (
                      <Row label={`Logo width — ${spec.logoWidthPct.toFixed(0)}% of the photo's width`}>
                        <Slider
                          value={spec.logoWidthPct}
                          min={2}
                          max={100}
                          step={1}
                          onChange={(v) => set("logoWidthPct", v)}
                        />
                      </Row>
                    )}
                    {!logo && (
                      <Note>
                        A JPG logo brings its white box with it. Export your logo as a PNG
                        with transparency and it will sit on the photo cleanly.
                      </Note>
                    )}
                  </>
                )}
              </Panel>

              <Panel title="Placement">
                <Row label="Layout">
                  <Chips
                    options={[
                      { id: "single", label: "One mark" },
                      { id: "tile", label: "Tiled over everything" },
                    ]}
                    value={spec.layout}
                    onChange={(v) => set("layout", v)}
                  />
                </Row>

                {spec.layout === "single" ? (
                  <>
                    <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                      Position
                    </span>
                    <div
                      role="group"
                      aria-label="Watermark position"
                      className="mb-4 grid w-[150px] grid-cols-3 gap-1.5"
                    >
                      {ANCHORS.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          title={a.label}
                          aria-label={a.label}
                          aria-pressed={spec.anchor === a.id}
                          onClick={() => set("anchor", a.id as Anchor)}
                          className={`grid h-11 place-items-center rounded-[10px] transition-colors ${
                            spec.anchor === a.id
                              ? "bg-violet ring-1 ring-violet"
                              : "bg-night ring-1 ring-edge hover:ring-violet"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`block h-1.5 w-1.5 rounded-full ${
                              spec.anchor === a.id ? "bg-on-violet" : "bg-muted"
                            }`}
                          />
                          <span className="sr-only">{a.label}</span>
                        </button>
                      ))}
                    </div>

                    <Row label={`Margin — ${spec.marginPct.toFixed(1)}%`}>
                      <Slider
                        value={spec.marginPct}
                        min={0}
                        max={25}
                        step={0.5}
                        onChange={(v) => set("marginPct", v)}
                      />
                    </Row>
                  </>
                ) : (
                  <>
                    <Row label={`Spacing — ${spec.tileGapPct.toFixed(0)}%`}>
                      <Slider
                        value={spec.tileGapPct}
                        min={0}
                        max={60}
                        step={1}
                        onChange={(v) => set("tileGapPct", v)}
                      />
                    </Row>
                    <Note>
                      Tiling repeats the mark across the whole frame at the angle you set
                      below, staggered row by row so there is no clean gap to crop to. 30–45°
                      with a low opacity is the usual look.
                    </Note>
                  </>
                )}

                <div className="mt-4">
                  <Row label={`Rotation — ${spec.rotation}°`}>
                    <Slider
                      value={spec.rotation}
                      min={-90}
                      max={90}
                      step={1}
                      onChange={(v) => set("rotation", v)}
                    />
                  </Row>

                  <Row label={`Opacity — ${Math.round(spec.opacity * 100)}%`}>
                    <Slider
                      value={Math.round(spec.opacity * 100)}
                      min={2}
                      max={100}
                      step={1}
                      onChange={(v) => set("opacity", v / 100)}
                    />
                  </Row>
                </div>

                <div className="flex flex-wrap gap-3">
                  <Button
                    tone="quiet"
                    onClick={() =>
                      setSpec((prev) => ({
                        ...prev,
                        layout: "tile",
                        rotation: -35,
                        opacity: 0.22,
                        sizePct: 7,
                        tileGapPct: 16,
                      }))
                    }
                  >
                    Protect-my-work preset
                  </Button>
                  <Button tone="quiet" onClick={() => setSpec({ ...DEFAULT_SPEC, kind: spec.kind })}>
                    Reset
                  </Button>
                </div>
              </Panel>
            </div>
          </div>
        )}
      </div>
    </ToolPage>
  );
}
