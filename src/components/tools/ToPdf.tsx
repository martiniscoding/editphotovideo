"use client";

/**
 * Photos → PDF.
 *
 * The reason this page exists separately from the editor: the job is almost
 * never "edit a picture". It is "I have eight phone photos of a signed form and
 * the portal only takes one PDF under 2 MB". So the page is a list, an order,
 * a few page options and a size budget — nothing else.
 *
 * Everything runs in the browser. src/editor/pdf.ts writes the file by hand and
 * embeds JPEG bytes untouched, which is why the honesty notes below matter:
 * a JPEG in is the same JPEG out, and anything else gets re-encoded.
 */

import { useCallback, useEffect, useRef, useState } from "react";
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
  PAGE_SIZES_MM,
  imagesToPdf,
  type FitMode,
  type Orientation,
  type PageSize,
  type PdfImage,
} from "../../editor/pdf";
import { fitToSize, parseSize } from "../../editor/fit";

/* ------------------------------------------------------------ EXIF check ---- */

/**
 * Read the EXIF orientation flag out of a JPEG.
 *
 * pdf.ts embeds JPEG bytes verbatim, and a PDF image XObject has nowhere to put
 * "rotate me 90°". A phone photo carrying orientation 6 or 8 therefore looks
 * upright everywhere else and lands sideways in the PDF. We cannot detect that
 * from the decoded bitmap — the browser has already applied the flag by the
 * time we see pixels — so we read the flag itself and warn.
 *
 * Returns 1 (upright) for anything we cannot read: a false alarm on every file
 * would be worse than missing one.
 */
async function readExifOrientation(file: File): Promise<number> {
  // EXIF lives in the first APP1 segment, right after SOI. 128 KB is far more
  // than enough and keeps us from pulling a 12 MB photo into memory twice.
  let view: DataView;
  try {
    view = new DataView(await file.slice(0, 131_072).arrayBuffer());
  } catch {
    return 1;
  }
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1;

  let i = 2;
  while (i + 4 <= view.byteLength) {
    if (view.getUint8(i) !== 0xff) {
      i++; // padding or desync; walk to the next marker byte
      continue;
    }
    const marker = view.getUint8(i + 1);
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Standalone markers carry no length. SOS means pixel data has started.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    if (marker === 0xda) return 1;

    const len = view.getUint16(i + 2);
    if (len < 2) return 1;
    if (marker === 0xe1 && i + 10 <= view.byteLength) {
      // "Exif\0\0" then a TIFF header.
      if (view.getUint32(i + 4) === 0x45786966 && view.getUint16(i + 8) === 0) {
        return orientationFromTiff(view, i + 10);
      }
    }
    i += 2 + len;
  }
  return 1;
}

function orientationFromTiff(view: DataView, base: number): number {
  if (base + 8 > view.byteLength) return 1;
  const le = view.getUint16(base) === 0x4949;
  if (!le && view.getUint16(base) !== 0x4d4d) return 1;
  if (view.getUint16(base + 2, le) !== 42) return 1;

  const ifd = base + view.getUint32(base + 4, le);
  if (ifd + 2 > view.byteLength) return 1;
  const count = view.getUint16(ifd, le);
  for (let e = 0; e < count; e++) {
    const entry = ifd + 2 + e * 12;
    if (entry + 12 > view.byteLength) break;
    if (view.getUint16(entry, le) === 0x0112) {
      const v = view.getUint16(entry + 8, le);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/* ----------------------------------------------------------------- state ---- */

type Item = {
  id: string;
  file: File;
  /** Object URL for the thumbnail. Revoked when the item goes. */
  url: string;
  width: number;
  height: number;
  /** True when pdf.ts will embed the bytes untouched. */
  passthrough: boolean;
  /** 1 means upright. Anything else means the page will come out rotated. */
  orientation: number;
};

type Phase = "reading" | "shrinking" | "writing";
type Progress = { phase: Phase; done: number; total: number };

type Result = {
  size: number;
  pages: number;
  /** Null when no budget was asked for. */
  budget: number | null;
  hitBudget: boolean;
  /** How far the images had to be scaled down, 1 = untouched. */
  worstScale: number;
};

const PAGE_OPTIONS: ReadonlyArray<{ id: PageSize; label: string; title?: string }> = [
  { id: "a4", label: "A4", title: `${PAGE_SIZES_MM.a4.w} × ${PAGE_SIZES_MM.a4.h} mm` },
  { id: "letter", label: "Letter", title: `${PAGE_SIZES_MM.letter.w} × ${PAGE_SIZES_MM.letter.h} mm` },
  { id: "legal", label: "Legal", title: `${PAGE_SIZES_MM.legal.w} × ${PAGE_SIZES_MM.legal.h} mm` },
  { id: "a5", label: "A5", title: `${PAGE_SIZES_MM.a5.w} × ${PAGE_SIZES_MM.a5.h} mm` },
  { id: "fit", label: "Fit to image", title: "Each page takes the shape of its own photo" },
];

const ORIENTATION_OPTIONS: ReadonlyArray<{ id: Orientation; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
];

const FIT_OPTIONS: ReadonlyArray<{ id: FitMode; label: string; title?: string }> = [
  { id: "contain", label: "Contain", title: "Whole photo on the page, blank space around it" },
  { id: "cover", label: "Cover", title: "Fills the page, edges of the photo are cut off" },
  { id: "stretch", label: "Stretch", title: "Fills the page by distorting the photo" },
];

/** Measured on real files: page object, content stream and xref rows. */
const PDF_BYTES_PER_PAGE = 460;
const PDF_BYTES_FIXED = 760;

let nextId = 0;

export default function ToPdf() {
  const [items, setItems] = useState<Item[]>([]);
  const [pageSize, setPageSize] = useState<PageSize>("a4");
  const [orientation, setOrientation] = useState<Orientation>("auto");
  const [marginMm, setMarginMm] = useState(10);
  const [fit, setFit] = useState<FitMode>("contain");
  const [background, setBackground] = useState("#ffffff");
  const [budgetOn, setBudgetOn] = useState(false);
  const [budgetText, setBudgetText] = useState("2 MB");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  // Object URLs outlive React state unless we revoke them by hand.
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const live = urls.current;
    return () => {
      for (const u of live) URL.revokeObjectURL(u);
      live.clear();
    };
  }, []);

  const addFiles = useCallback(async (files: File[]) => {
    setError(null);
    setResult(null);
    const added: Item[] = [];
    const failures: string[] = [];
    for (const file of files) {
      try {
        const bitmap = await decode(file);
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        const isJpeg =
          file.type === "image/jpeg" || /\.jpe?g$/i.test(file.name);
        added.push({
          id: `i${nextId++}`,
          file,
          url,
          width: bitmap.width,
          height: bitmap.height,
          passthrough: isJpeg,
          orientation: isJpeg ? await readExifOrientation(file) : 1,
        });
        bitmap.close();
      } catch (e) {
        failures.push(e instanceof Error ? e.message : `${file.name} could not be read.`);
      }
    }
    // Append, never reorder: someone who has just spent a minute getting the
    // page order right should not lose it by dropping in one more scan.
    if (added.length) setItems((prev) => [...prev, ...added]);
    if (failures.length) setError(failures.join(" "));
  }, []);

  const move = (id: string, by: number) => {
    setResult(null);
    setItems((prev) => {
      const at = prev.findIndex((p) => p.id === id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= prev.length) return prev;
      const next = prev.slice();
      const [item] = next.splice(at, 1);
      next.splice(to, 0, item);
      return next;
    });
  };

  const dropOn = (targetId: string) => {
    const sourceId = dragId;
    setDragId(null);
    if (!sourceId || sourceId === targetId) return;
    setResult(null);
    setItems((prev) => {
      const from = prev.findIndex((p) => p.id === sourceId);
      const to = prev.findIndex((p) => p.id === targetId);
      if (from < 0 || to < 0) return prev;
      const next = prev.slice();
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  };

  const remove = (id: string) => {
    setResult(null);
    setItems((prev) => {
      const gone = prev.find((p) => p.id === id);
      if (gone) {
        URL.revokeObjectURL(gone.url);
        urls.current.delete(gone.url);
      }
      return prev.filter((p) => p.id !== id);
    });
  };

  const clearAll = () => {
    setResult(null);
    setError(null);
    for (const item of items) {
      URL.revokeObjectURL(item.url);
      urls.current.delete(item.url);
    }
    setItems([]);
  };

  const build = async () => {
    if (!items.length || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);

    const options = {
      pageSize,
      orientation,
      marginMm,
      fit,
      background,
      title: stem(items[0].file.name),
    };

    try {
      let budget: number | null = null;
      if (budgetOn) {
        budget = parseSize(budgetText);
        if (budget === null) {
          throw new Error(
            `"${budgetText}" is not a size. Try 500 KB, 2 MB, or a bare number, which means KB.`,
          );
        }
      }

      let blob: Blob;
      let worstScale = 1;

      if (budget === null) {
        setProgress({ phase: "reading", done: 0, total: items.length });
        const sources: PdfImage[] = items.map((item) => ({
          blob: item.file,
          width: item.width,
          height: item.height,
          name: item.file.name,
        }));
        setProgress({ phase: "writing", done: 0, total: items.length });
        blob = await imagesToPdf(sources, options);
      } else {
        // The budget is for the whole file, but the only knob is per image, so
        // divide it up, build, measure and correct. Two or three passes is
        // enough in practice — JPEG size is close to linear in pixel count.
        const n = items.length;
        const bitmaps: ImageBitmap[] = [];
        try {
          for (let i = 0; i < n; i++) {
            setProgress({ phase: "reading", done: i, total: n });
            bitmaps.push(await decode(items[i].file));
          }

          const room = budget - PDF_BYTES_FIXED - PDF_BYTES_PER_PAGE * n;
          let perImage = Math.max(2048, Math.floor(room / n));
          let best: Blob | null = null;
          let bestScale = 1;

          for (let attempt = 0; attempt < 3; attempt++) {
            const shrunk: PdfImage[] = [];
            let scale = 1;
            for (let i = 0; i < n; i++) {
              setProgress({ phase: "shrinking", done: i, total: n });
              const r = await fitToSize(bitmaps[i], "image/jpeg", perImage, {
                background,
              });
              scale = Math.min(scale, r.scale);
              shrunk.push({
                blob: r.blob,
                width: r.width,
                height: r.height,
                name: items[i].file.name,
              });
            }
            setProgress({ phase: "writing", done: n, total: n });
            const candidate = await imagesToPdf(shrunk, options);
            best = candidate;
            bestScale = scale;
            if (candidate.size <= budget) break;
            // Overshot. Scale the per-image budget by how far out we were and
            // aim a little under, so the next pass is not another near miss.
            const factor = (budget * 0.96) / candidate.size;
            const nextPer = Math.max(2048, Math.floor(perImage * factor));
            if (nextPer >= perImage) break; // no headroom left; stop honestly
            perImage = nextPer;
          }

          if (!best) throw new Error("The PDF could not be built.");
          blob = best;
          worstScale = bestScale;
        } finally {
          for (const b of bitmaps) b.close();
        }
      }

      download(blob, `${stem(items[0].file.name)}.pdf`);
      setResult({
        size: blob.size,
        pages: items.length,
        budget,
        hitBudget: budget === null || blob.size <= budget,
        worstScale,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The PDF could not be built.");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const reEncoded = items.filter((i) => !i.passthrough);
  const rotated = items.filter((i) => i.orientation !== 1);
  const totalIn = items.reduce((sum, i) => sum + i.file.size, 0);

  return (
    <ToolPage
      title="Turn photos into a PDF"
      lede="Drop in photos or scans, put them in the right order, and get one PDF back. It is built in this tab — nothing is uploaded, and there is no watermark."
    >
      {items.length === 0 ? (
        <div className="space-y-6">
          <DropZone
            multiple
            onFiles={addFiles}
            label="Drop your photos here"
            hint="or click to choose several — they never leave your device"
          />
          <Panel title="Before you start">
            <div className="space-y-3">
              <Note>
                Every page is a picture. The PDF has no selectable or searchable text, even
                from a photo of a document — if you need text you can copy or a reader can
                read aloud, you need OCR, which this tool does not do.
              </Note>
              <Note>
                JPEG photos are copied into the PDF byte for byte, so they lose nothing.
                PNG, WebP and screenshots are re-encoded as JPEG, which can leave faint
                halos around sharp text and thin lines.
              </Note>
            </div>
          </Panel>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1.35fr_1fr] lg:items-start">
          {/* ------------------------------------------------ page order ---- */}
          <div className="space-y-6">
            <Panel title={`${items.length} ${items.length === 1 ? "page" : "pages"}, in this order`}>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {items.map((item, index) => (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={() => setDragId(item.id)}
                    onDragEnd={() => setDragId(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      dropOn(item.id);
                    }}
                    className={`rounded-[14px] bg-night p-2 ring-1 transition-opacity ${
                      dragId === item.id ? "opacity-40 ring-violet" : "ring-edge"
                    }`}
                  >
                    <div className="relative aspect-square overflow-hidden rounded-[10px] bg-slab-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={item.url}
                        alt={item.file.name}
                        className="h-full w-full object-contain"
                        draggable={false}
                      />
                      <span className="absolute left-1.5 top-1.5 rounded-full bg-violet px-2 py-0.5 text-[0.75rem] font-bold text-on-violet">
                        {index + 1}
                      </span>
                      {item.orientation !== 1 && (
                        <span
                          title="This photo carries a rotation flag that a PDF cannot store"
                          className="absolute right-1.5 top-1.5 rounded-full bg-coral px-2 py-0.5 text-[0.75rem] font-bold text-on-coral"
                        >
                          rotated
                        </span>
                      )}
                    </div>
                    <p className="mt-2 truncate text-[0.8125rem] text-dim" title={item.file.name}>
                      {item.file.name}
                    </p>
                    <p className="text-[0.75rem] text-muted">
                      {item.width} × {item.height} · {bytes(item.file.size)}
                    </p>
                    <div className="mt-2 flex gap-1">
                      <button
                        type="button"
                        onClick={() => move(item.id, -1)}
                        disabled={index === 0 || busy}
                        aria-label={`Move ${item.file.name} earlier`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge enabled:hover:text-bright disabled:opacity-35"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => move(item.id, 1)}
                        disabled={index === items.length - 1 || busy}
                        aria-label={`Move ${item.file.name} later`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge enabled:hover:text-bright disabled:opacity-35"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(item.id)}
                        disabled={busy}
                        aria-label={`Remove ${item.file.name}`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-coral ring-1 ring-edge enabled:hover:bg-coral-dim disabled:opacity-35"
                      >
                        ✕
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-[0.8125rem] text-muted">
                Drag a thumbnail onto another to swap their places, or use the arrows.
                Total in: {bytes(totalIn)}.
              </p>
            </Panel>

            <DropZone
              multiple
              onFiles={addFiles}
              label="Add more photos"
              hint="they go on the end, so the order you have stays put"
            />
          </div>

          {/* --------------------------------------------------- options ---- */}
          <div className="space-y-6">
            <Panel title="Page">
              <Row label="Page size">
                <Chips options={PAGE_OPTIONS} value={pageSize} onChange={setPageSize} />
              </Row>
              {pageSize === "fit" ? (
                <Note>
                  <strong className="text-dim">Fit to image</strong> gives every page the exact
                  shape of its own photo, at the photo&apos;s own pixel size. No blank margins,
                  nothing cropped, and pages can differ from each other. This is what you want
                  for scans and screenshots. The others force every page to a printable paper
                  size, which leaves bands of background colour around photos of a different
                  shape.
                </Note>
              ) : (
                <Note>
                  Every page comes out {PAGE_SIZES_MM[pageSize].w} × {PAGE_SIZES_MM[pageSize].h} mm,
                  so photos of a different shape get background colour around them. Pick
                  &ldquo;fit to image&rdquo; if you would rather each page matched its photo.
                </Note>
              )}

              <div className="mt-4">
                <Row label="Orientation">
                  <Chips
                    options={ORIENTATION_OPTIONS.map((o) => ({
                      ...o,
                      disabled: pageSize === "fit",
                      title: pageSize === "fit" ? "Fit to image decides this per photo" : undefined,
                    }))}
                    value={orientation}
                    onChange={setOrientation}
                  />
                </Row>
              </div>

              <Row label={`Margin: ${marginMm} mm`}>
                <Slider value={marginMm} min={0} max={40} onChange={setMarginMm} />
              </Row>

              <Row label="How the photo fills the page">
                <Chips options={FIT_OPTIONS} value={fit} onChange={setFit} />
              </Row>
              {fit === "cover" && (
                <Note>Cover crops whatever does not fit. On a document scan that can cut off a line.</Note>
              )}

              <div className="mt-4">
                <Row label="Background">
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      value={background}
                      onChange={(e) => setBackground(e.target.value)}
                      aria-label="Page background colour"
                      className="h-10 w-16 cursor-pointer rounded-[10px] border border-edge bg-night"
                    />
                    <span className="text-[0.875rem] text-muted">{background}</span>
                  </div>
                </Row>
              </div>
              <Note>
                This fills the margins and any space the photo does not reach. A PDF page here
                carries no transparency, so anything see-through in a PNG is flattened onto this
                colour.
              </Note>
            </Panel>

            <Panel title="Keep the PDF under a size">
              <label className="mb-3 flex items-center gap-2.5 text-[0.9375rem] text-dim">
                <input
                  type="checkbox"
                  checked={budgetOn}
                  onChange={(e) => setBudgetOn(e.target.checked)}
                  className="h-4 w-4 accent-[var(--color-violet)]"
                />
                Set a size limit
              </label>
              {budgetOn && (
                <>
                  <TextInput
                    value={budgetText}
                    onChange={(e) => setBudgetText(e.target.value)}
                    aria-label="Maximum PDF size"
                    placeholder="2 MB"
                  />
                  <div className="mt-3 space-y-3">
                    <Note>
                      The photos are shrunk — fewer pixels and lower JPEG quality — until the
                      whole file fits. If it cannot be done, you get the smallest we managed and
                      a plain statement of the size.
                    </Note>
                    <Note>
                      This re-encodes every image, JPEGs included, so the byte-for-byte copy no
                      longer applies. Leave the limit off if you want full quality.
                    </Note>
                  </div>
                </>
              )}
            </Panel>

            <Panel title="What you will get">
              <div className="space-y-3">
                <Note>
                  One page per photo: {items.length} {items.length === 1 ? "page" : "pages"}.
                </Note>
                <Note>
                  No selectable or searchable text. A photo of a document stays a photo — you
                  cannot copy from it, search it, or have a screen reader read it. There is no
                  OCR here.
                </Note>
                {reEncoded.length > 0 && (
                  <Warn>
                    {reEncoded.length} of these {reEncoded.length === 1 ? "file is" : "files are"}{" "}
                    not JPEG ({reEncoded
                      .slice(0, 3)
                      .map((i) => i.file.name)
                      .join(", ")}
                    {reEncoded.length > 3 ? ", …" : ""}). They are re-encoded as JPEG at about 92%
                    quality. Photos survive that fine; screenshots and anything with sharp text or
                    thin lines pick up faint halos around the edges.
                  </Warn>
                )}
                {reEncoded.length === 0 && !budgetOn && (
                  <Ok>Every file is a JPEG, so the bytes go into the PDF untouched. No quality is lost.</Ok>
                )}
                {rotated.length > 0 && (
                  <Warn>
                    {rotated.length} {rotated.length === 1 ? "photo carries" : "photos carry"} a
                    rotation flag ({rotated
                      .slice(0, 3)
                      .map((i) => i.file.name)
                      .join(", ")}
                    {rotated.length > 3 ? ", …" : ""}). Phones record &ldquo;turn this sideways&rdquo;
                    rather than turning the pixels, and a PDF page cannot store that, so{" "}
                    {rotated.length === 1 ? "it" : "they"} will come out rotated. Rotate in the
                    editor first and save, then come back. Nothing is rotated behind your back
                    here.
                  </Warn>
                )}
              </div>
            </Panel>

            <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
              <Button onClick={build} disabled={busy}>
                {busy ? "Building…" : `Build PDF (${items.length} ${items.length === 1 ? "page" : "pages"})`}
              </Button>
              <Button tone="quiet" onClick={clearAll} disabled={busy}>
                Start over
              </Button>
            </div>

            {progress && (
              <div>
                <p className="text-[0.875rem] text-dim">
                  {progress.phase === "reading" && `Reading photos — ${progress.done} of ${progress.total}`}
                  {progress.phase === "shrinking" && `Shrinking to fit the limit — ${progress.done} of ${progress.total}`}
                  {progress.phase === "writing" && "Writing the PDF"}
                </p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slab-2">
                  <div
                    className="h-full bg-violet transition-[width]"
                    style={{
                      width: `${
                        progress.phase === "writing"
                          ? 100
                          : Math.round((progress.done / Math.max(1, progress.total)) * 100)
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {error && <Warn>{error}</Warn>}

            {result && (
              <div className="space-y-3">
                {result.hitBudget ? (
                  <Ok>
                    Done: {result.pages} {result.pages === 1 ? "page" : "pages"}, {bytes(result.size)}
                    {result.budget !== null ? `, under the ${bytes(result.budget)} limit` : ""}. It
                    is in your downloads.
                  </Ok>
                ) : (
                  <Warn>
                    {result.pages} {result.pages === 1 ? "page" : "pages"}, {bytes(result.size)}. That
                    is over the {bytes(result.budget ?? 0)} you asked for — this is the smallest we
                    could get without dropping below a readable size. Remove a page or two, or raise
                    the limit. The file has downloaded anyway.
                  </Warn>
                )}
                {result.budget !== null && result.worstScale < 0.999 && (
                  <Note>
                    To fit, the images were scaled to as little as {Math.round(result.worstScale * 100)}%
                    of their width. Small print may no longer be readable — open it and check before
                    you submit it.
                  </Note>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </ToolPage>
  );
}
