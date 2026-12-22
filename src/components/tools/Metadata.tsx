"use client";

import { useCallback, useState } from "react";
import {
  Button,
  DropZone,
  Note,
  Ok,
  Panel,
  ToolPage,
  Warn,
  bytes,
  download,
  stem,
} from "./ToolShell";
import {
  describeMetadata,
  readExif,
  stripExifWithReport,
  type ExifData,
  type ExifTag,
  type StripReport,
} from "../../editor/exif";
import { makeZip } from "../../editor/zip";

/**
 * See and remove photo metadata.
 *
 * This page has one job that matters: show someone that their photo says where
 * they were standing, and then get rid of it. Everything else — the camera
 * body, the shutter speed, the tag dump — is secondary.
 *
 * The rule that shapes most of the code below: never claim a file was cleaned
 * unless the engine says it was. `stripExifWithReport` re-muxes JPEG and PNG
 * only; for HEIC, WebP, AVIF, GIF and TIFF it hands the original file straight
 * back with `supported: false`. A UI that showed a green tick there would send
 * someone off to post a HEIC that still carries their home address — worse
 * than no tool at all, because they would have stopped worrying.
 */

/* --------------------------------------------------------------- formats ---- */

type Format = "JPEG" | "PNG" | "WebP" | "GIF" | "AVIF" | "HEIC" | "TIFF" | "unknown";

/** Containers the strip path re-muxes. Kept in step with exif.ts by hand. */
const STRIPPABLE: ReadonlyArray<Format> = ["JPEG", "PNG"];

/**
 * Sniff the container from its leading bytes rather than trusting the file
 * extension or `file.type` — both are whatever the sender typed, and we are
 * about to tell someone whether their file is safe to post.
 */
async function sniff(file: File): Promise<Format> {
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const at = (i: number, s: string) => {
    for (let k = 0; k < s.length; k++) if (head[i + k] !== s.charCodeAt(k)) return false;
    return true;
  };
  if (head[0] === 0xff && head[1] === 0xd8) return "JPEG";
  if (at(0, "\x89PNG\r\n\x1a\n")) return "PNG";
  if (at(0, "RIFF") && at(8, "WEBP")) return "WebP";
  if (at(0, "GIF8")) return "GIF";
  if (at(0, "II") && head[2] === 42) return "TIFF";
  if (at(0, "MM") && head[3] === 42) return "TIFF";
  if (at(4, "ftyp")) {
    // ISO-BMFF: the brand at offset 8 says which flavour.
    const brand = String.fromCharCode(head[8], head[9], head[10], head[11]).toLowerCase();
    if (brand.startsWith("avi")) return "AVIF";
    return "HEIC";
  }
  return "unknown";
}

/* ------------------------------------------------------------------ item ---- */

type Describe = Awaited<ReturnType<typeof describeMetadata>>;

type Item = {
  id: string;
  file: File;
  format: Format;
  describe: Describe;
  exif: ExifData | null;
  showAll: boolean;
  cleaned: { blob: Blob; report: StripReport } | null;
  error: string | null;
};

const EMPTY_DESCRIBE: Describe = {
  exif: false,
  gps: false,
  iccProfile: false,
  xmp: false,
  comment: false,
  thumbnail: false,
  bytes: 0,
};

/* --------------------------------------------------------------- display ---- */

function num(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
}

function valueText(t: ExifTag): string {
  const v = t.value;
  if (Array.isArray(v)) return v.map(num).join(", ");
  if (typeof v === "number") return num(v);
  return v.length === 0 ? "—" : v;
}

const GROUPS: ReadonlyArray<{ id: ExifTag["group"]; label: string }> = [
  { id: "image", label: "Image" },
  { id: "exif", label: "Camera / Exif" },
  { id: "gps", label: "GPS" },
  { id: "interop", label: "Interoperability" },
];

/** The six named things describeMetadata can find, in the order people read. */
function presentThings(d: Describe): string[] {
  const out: string[] = [];
  if (d.exif) out.push("Exif");
  if (d.gps) out.push("GPS location");
  if (d.xmp) out.push("XMP");
  if (d.comment) out.push("comments / IPTC");
  if (d.thumbnail) out.push("embedded thumbnail");
  if (d.iccProfile) out.push("colour profile");
  return out;
}

function osmUrl(lat: number, lon: number): string {
  const la = lat.toFixed(6);
  const lo = lon.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=15/${la}/${lo}`;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-4 border-b border-edge py-2 last:border-0">
      <span className="w-[11rem] shrink-0 text-[0.875rem] text-muted">{label}</span>
      <span className="min-w-0 break-words text-[0.875rem] text-bright">{value}</span>
    </div>
  );
}

function summaryRows(exif: ExifData): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];
  const c = exif.camera;
  if (c?.make || c?.model) rows.push({ label: "Camera", value: [c.make, c.model].filter(Boolean).join(" ") });
  if (c?.lens) rows.push({ label: "Lens", value: c.lens });
  const s = exif.shot;
  if (s?.dateTaken) rows.push({ label: "Date taken", value: s.dateTaken });
  if (s?.iso !== undefined) rows.push({ label: "ISO", value: String(s.iso) });
  if (s?.fNumber !== undefined) rows.push({ label: "Aperture", value: `f/${Number(s.fNumber.toFixed(2))}` });
  if (s?.exposureTime) rows.push({ label: "Shutter", value: s.exposureTime });
  if (s?.focalLength !== undefined) rows.push({ label: "Focal length", value: `${Number(s.focalLength.toFixed(2))} mm` });
  if (s?.flash) rows.push({ label: "Flash", value: s.flash });
  if (exif.orientation !== undefined) rows.push({ label: "Orientation tag", value: String(exif.orientation) });
  if (exif.hasThumbnail) rows.push({ label: "Thumbnail", value: "a small copy of the photo is embedded" });
  return rows;
}

/* ------------------------------------------------------------------ page ---- */

export default function Metadata() {
  const [items, setItems] = useState<Item[]>([]);
  const [keepIcc, setKeepIcc] = useState(false);
  const [busy, setBusy] = useState(false);

  const addFiles = useCallback(async (files: File[]) => {
    setBusy(true);
    const made: Item[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const id = `${Date.now()}-${i}-${file.name}`;
      const format = await sniff(file);
      try {
        // describeMetadata and readExif both only understand JPEG and PNG. For
        // anything else they return "nothing here", which is NOT the same as
        // "there is nothing here" — so we never call them for other formats.
        const readable = format === "JPEG" || format === "PNG";
        const describe = readable ? await describeMetadata(file) : EMPTY_DESCRIBE;
        const exif = readable ? await readExif(file) : null;
        made.push({ id, file, format, describe, exif, showAll: false, cleaned: null, error: null });
      } catch {
        made.push({
          id,
          file,
          format,
          describe: EMPTY_DESCRIBE,
          exif: null,
          showAll: false,
          cleaned: null,
          error: "This file could not be read. It may be damaged.",
        });
      }
    }
    setItems((prev) => prev.concat(made));
    setBusy(false);
  }, []);

  const onFiles = useCallback(
    (files: File[]) => {
      void addFiles(files);
    },
    [addFiles],
  );

  const stripOne = useCallback(
    async (id: string) => {
      const target = items.find((it) => it.id === id);
      if (!target) return;
      setBusy(true);
      const result = await stripExifWithReport(target.file, { keepIcc });
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, cleaned: result } : it)));
      setBusy(false);
    },
    [items, keepIcc],
  );

  const stripAll = useCallback(async () => {
    setBusy(true);
    const results = new Map<string, { blob: Blob; report: StripReport }>();
    for (const it of items) {
      if (it.error) continue;
      results.set(it.id, await stripExifWithReport(it.file, { keepIcc }));
    }
    setItems((prev) =>
      prev.map((it) => {
        const r = results.get(it.id);
        return r ? { ...it, cleaned: r } : it;
      }),
    );
    setBusy(false);
  }, [items, keepIcc]);

  const toggleAll = useCallback((id: string) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, showAll: !it.showAll } : it)));
  }, []);

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  // The batch button must promise only what the engine can actually do.
  const strippableCount = items.filter(
    (it) => it.error === null && STRIPPABLE.indexOf(it.format) >= 0,
  ).length;

  // Only genuinely cleaned files go in the ZIP. An unsupported file in there
  // would be an original wearing a "clean" label.
  const cleanedItems = items.filter((it) => it.cleaned !== null && it.cleaned.report.supported);

  const downloadZip = useCallback(async () => {
    if (cleanedItems.length === 0) return;
    setBusy(true);
    const zip = await makeZip(
      cleanedItems.map((it) => ({
        name: `${stem(it.file.name)}-no-metadata.${it.format === "PNG" ? "png" : "jpg"}`,
        blob: it.cleaned?.blob ?? it.file,
      })),
    );
    download(zip, "photos-no-metadata.zip");
    setBusy(false);
  }, [cleanedItems]);

  return (
    <ToolPage
      title="See and remove photo metadata"
      lede="Photos carry a hidden record: the camera, the moment the shutter fired and, on most phones, the exact spot you were standing. Drop a photo to read what yours says, then remove it. The file is read in this browser and never uploaded."
    >
      <div className="grid gap-6">
        <DropZone
          onFiles={onFiles}
          multiple
          label="Drop photos here to read their metadata"
          hint="JPEG, PNG and more — nothing is uploaded"
        />

        {items.length > 0 && (
          <Panel title="Removing metadata">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <label className="flex cursor-pointer items-center gap-2.5 text-[0.9375rem] text-dim">
                <input
                  type="checkbox"
                  checked={keepIcc}
                  onChange={(e) => setKeepIcc(e.target.checked)}
                  className="h-4 w-4 accent-[var(--color-violet)]"
                />
                Keep the colour profile (ICC)
              </label>
              <Button onClick={() => void stripAll()} disabled={busy || strippableCount === 0}>
                Remove metadata from {strippableCount === items.length ? "all " : ""}
                {strippableCount} {strippableCount === 1 ? "file" : "files"}
              </Button>
              {cleanedItems.length > 1 && (
                <Button tone="quiet" onClick={() => void downloadZip()} disabled={busy}>
                  Download {cleanedItems.length} as a ZIP
                </Button>
              )}
            </div>
            <div className="mt-3">
              <Note>
                An ICC profile says how the colours should be interpreted, not where you were. Keeping it
                makes no difference to privacy; dropping it can make a photo look slightly flatter on a wide
                gamut screen. Changing this setting applies to the next removal, not to files already done.
              </Note>
            </div>
          </Panel>
        )}

        {items.map((it) => (
          <FileCard
            key={it.id}
            item={it}
            busy={busy}
            onStrip={() => void stripOne(it.id)}
            onToggleAll={() => toggleAll(it.id)}
            onRemove={() => remove(it.id)}
          />
        ))}

        {items.length === 0 && (
          <Note>
            What this reads: Exif (camera, date, GPS), XMP, IPTC captions, JPEG comments, embedded
            thumbnails and colour profiles. What it removes: the same, from JPEG and PNG files, by
            rebuilding the container around the untouched compressed pixels — so removing metadata does not
            re-compress your photo or cost it any quality.
          </Note>
        )}
      </div>
    </ToolPage>
  );
}

/* ------------------------------------------------------------- file card ---- */

function FileCard({
  item,
  busy,
  onStrip,
  onToggleAll,
  onRemove,
}: {
  item: Item;
  busy: boolean;
  onStrip: () => void;
  onToggleAll: () => void;
  onRemove: () => void;
}) {
  const { file, format, describe, exif, cleaned } = item;
  const strippable = STRIPPABLE.indexOf(format) >= 0;
  const things = presentThings(describe);
  const named = things.length > 0;
  const gps = exif?.gps ?? null;

  return (
    <Panel>
      <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright">{file.name}</h2>
        <span className="text-[0.875rem] text-muted">
          {format} · {bytes(file.size)}
        </span>
        <button
          type="button"
          onClick={onRemove}
          className="ml-auto text-[0.875rem] text-muted hover:text-bright"
        >
          Remove from list
        </button>
      </div>

      {item.error && <Warn>{item.error}</Warn>}

      {/* GPS first and loudest. It is the whole reason this page exists. */}
      {gps && (
        <div className="mb-4">
          <Warn>
            <strong className="font-bold">This photo records where it was taken.</strong> Latitude{" "}
            {gps.lat.toFixed(6)}, longitude {gps.lon.toFixed(6)}
            {gps.altitude !== undefined ? `, altitude ${Math.round(gps.altitude)} m` : ""}. Anyone who
            receives the file can read it.{" "}
            <a
              href={osmUrl(gps.lat, gps.lon)}
              target="_blank"
              rel="noreferrer noopener"
              className="underline underline-offset-2"
            >
              See the spot on OpenStreetMap
            </a>
            .
          </Warn>
        </div>
      )}

      {/* Formats we cannot read: say so plainly instead of implying "all clear". */}
      {!strippable && !item.error && (
        <div className="mb-4">
          <Warn>
            This is a {format} file. This tool reads and removes metadata in JPEG and PNG only, so it
            cannot tell you what a {format} carries — and a {format} straight from a phone usually carries
            GPS. Treat it as if it still has everything. To clean it, export or save it as a JPEG first,
            then bring the JPEG back here.
          </Warn>
        </div>
      )}

      {strippable && !named && describe.bytes === 0 && !item.error && (
        <div className="mb-4">
          <Ok>No metadata found in this file. Nothing to remove.</Ok>
        </div>
      )}

      {strippable && (named || describe.bytes > 0) && (
        <div className="mb-4 text-[0.9375rem] text-dim">
          Carries{" "}
          {named ? (
            <span className="text-bright">{things.join(", ")}</span>
          ) : (
            // All six flags false but bytes present: unlabelled APPn blocks, such
            // as C2PA Content Credentials, which can name the person or device.
            // Saying "0 things, 5,771 bytes" would read like a bug.
            <span className="text-bright">other metadata we cannot name</span>
          )}{" "}
          — {bytes(describe.bytes)} in all.
        </div>
      )}

      {exif && (
        <>
          <div className="mb-4">{summaryRows(exif).map((r) => <SummaryRow key={r.label} {...r} />)}</div>
          {exif.tags.length > 0 && (
            <button
              type="button"
              onClick={onToggleAll}
              className="text-[0.875rem] font-semibold text-violet hover:text-bright"
            >
              {item.showAll ? "Hide" : "Show"} all {exif.tags.length} tags
            </button>
          )}
          {item.showAll && <TagTables tags={exif.tags} />}
        </>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button onClick={onStrip} disabled={busy || !strippable || item.error !== null}>
          Remove metadata
        </Button>
        {!strippable && <Note>Not available for {format}.</Note>}
      </div>

      {cleaned && <StripResult item={item} cleaned={cleaned} />}
    </Panel>
  );
}

/* ----------------------------------------------------------- strip result ---- */

function StripResult({
  item,
  cleaned,
}: {
  item: Item;
  cleaned: { blob: Blob; report: StripReport };
}) {
  const { report, blob } = cleaned;
  const ext = item.format === "PNG" ? "png" : "jpg";

  // The unsupported path returns the ORIGINAL blob. No success message, and no
  // download that could be mistaken for a cleaned copy.
  if (!report.supported) {
    return (
      <div className="mt-4">
        <Warn>
          <strong className="font-bold">Nothing was removed.</strong> {item.file.name} is a {item.format}{" "}
          file and this tool does not rewrite that container, so its metadata — including any GPS location —
          is still in it. There is no cleaned copy to download.
        </Warn>
      </div>
    );
  }

  return (
    <div className="mt-4 grid gap-3">
      <Ok>
        {report.strippedBytes > 0
          ? `Removed ${bytes(report.strippedBytes)} of metadata. The pixels were copied across untouched, so there is no quality loss.`
          : "There was no metadata to remove, so this copy is the same as the original."}
        {report.keptIcc ? " The colour profile was kept, as asked." : ""}
      </Ok>

      {report.orientationDropped !== null && (
        <Warn>
          This photo was being rotated by its Exif Orientation tag (value {report.orientationDropped}), and
          that tag is part of the metadata that just went. The cleaned copy may appear sideways or upside
          down. To avoid it, rotate the photo in the editor first — that bakes the turn into the pixels —
          and then remove the metadata.
        </Warn>
      )}

      <div>
        <Button
          tone="quiet"
          onClick={() => download(blob, `${stem(item.file.name)}-no-metadata.${ext}`)}
        >
          Download the cleaned photo ({bytes(blob.size)})
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ tag tables ---- */

function TagTables({ tags }: { tags: ExifTag[] }) {
  return (
    <div className="mt-4 grid gap-5">
      {GROUPS.map((g) => {
        const rows = tags.filter((t) => t.group === g.id);
        if (rows.length === 0) return null;
        return (
          <div key={g.id}>
            <h3 className="mb-2 text-[0.875rem] font-bold text-dim">
              {g.label} ({rows.length})
            </h3>
            <div className="overflow-hidden rounded-[12px] ring-1 ring-edge">
              {rows.map((t, i) => (
                <div
                  key={`${g.id}-${t.tag}-${i}`}
                  className="flex gap-4 border-b border-edge px-3 py-2 last:border-0 odd:bg-night/40"
                >
                  <span className="w-[13rem] shrink-0 break-words font-mono text-[0.8125rem] text-dim">
                    {t.name}
                  </span>
                  <span className="min-w-0 break-words font-mono text-[0.8125rem] text-bright">
                    {valueText(t)}
                    {t.raw && <span className="ml-2 text-muted">({t.raw})</span>}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
