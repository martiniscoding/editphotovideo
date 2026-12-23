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
  toCanvas,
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
import { exifTiffAsJpeg, readHeicMetadata } from "../../editor/heicExif";
import { decodeHeic } from "../../editor/heic";
import { encode } from "../../editor/encode";

/**
 * See and remove photo metadata.
 *
 * This page has one job that matters: show someone that their photo says where
 * they were standing, and then get rid of it. Everything else — the camera
 * body, the shutter speed, the tag dump — is secondary.
 *
 * The rule that shapes most of the code below: never claim a file was cleaned
 * unless something measured says it was. `stripExifWithReport` re-muxes JPEG
 * and PNG only; for WebP, AVIF, GIF and TIFF it hands the original file
 * straight back with `supported: false`. A UI that showed a green tick there
 * would send someone off to post a file that still carries their home address
 * — worse than no tool at all, because they would have stopped worrying.
 *
 * HEIC used to fall in that second group, which was the worst possible place
 * for it: it is what an iPhone shoots, it almost always carries GPS, and this
 * page simply waved it through. It now has a route of its own, and that route
 * is honest about what it costs. A HEIC cannot be re-muxed — its item offset
 * table points at absolute byte positions, so removing a block moves the
 * pixels out from under their own pointers — so the metadata is READ out of
 * the container (`heicExif.ts`, parsed by the same EXIF code as everything
 * else) and the photo is DECODED AND RE-ENCODED as a JPEG that carries none.
 * That is a re-compression, it is said plainly in the result, and the output
 * is re-inspected afterwards so the "nothing left" claim is a measurement
 * rather than a promise.
 */

/* --------------------------------------------------------------- formats ---- */

type Format = "JPEG" | "PNG" | "WebP" | "GIF" | "AVIF" | "HEIC" | "TIFF" | "unknown";

/** Containers the strip path re-muxes byte for byte. Kept in step with exif.ts by hand. */
const REMUXABLE: ReadonlyArray<Format> = ["JPEG", "PNG"];

/**
 * Containers we can clean at all. HEIC is on this list but not on REMUXABLE:
 * it is cleaned by re-encoding, which costs a generation of quality. The two
 * lists are kept apart so no message can accidentally promise the cheap route
 * for the expensive one.
 */
const STRIPPABLE: ReadonlyArray<Format> = ["JPEG", "PNG", "HEIC"];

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

type Cleaned = {
  blob: Blob;
  report: StripReport;
  /** True when the file was re-encoded rather than re-muxed, i.e. the HEIC path. */
  converted: boolean;
  /**
   * What a fresh read of the OUTPUT found. The success message is written from
   * this, not from what we intended to do, so a strip that silently failed
   * cannot be reported as a strip that worked.
   */
  verified: Describe | null;
};

type Item = {
  id: string;
  file: File;
  format: Format;
  describe: Describe;
  exif: ExifData | null;
  showAll: boolean;
  cleaned: Cleaned | null;
  /**
   * Set when a container we can normally read refused to parse. "We could not
   * look" must never render as "there was nothing to find".
   */
  unreadable: boolean;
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

/* ------------------------------------------------------------- heic path ---- */

/**
 * Read what a HEIC is carrying.
 *
 * The Exif block inside a HEIC is the same TIFF structure a JPEG carries, so
 * it is lifted out of the container and handed to the ordinary `readExif`
 * wrapped in a throwaway JPEG. One parser, one set of results, no second
 * implementation to drift out of step with the first.
 */
async function inspectHeic(
  file: File,
): Promise<{ describe: Describe; exif: ExifData | null; unreadable: boolean }> {
  const meta = await readHeicMetadata(file);
  if (meta.itemTypes.length === 0) {
    // The container defeated the parser. Say so; do not report "clean".
    return { describe: EMPTY_DESCRIBE, exif: null, unreadable: true };
  }

  let exif: ExifData | null = null;
  if (meta.exifTiff) {
    const asJpeg = exifTiffAsJpeg(meta.exifTiff);
    if (asJpeg) exif = await readExif(asJpeg);
  }

  return {
    describe: {
      exif: meta.exifBytes > 0,
      gps: exif?.gps != null,
      iccProfile: meta.iccBytes > 0,
      xmp: meta.xmpBytes > 0,
      // A HEIC has no JPEG comment segment, and IPTC inside one is vanishingly
      // rare; claiming either without looking would be guessing.
      comment: false,
      thumbnail: exif?.hasThumbnail ?? false,
      bytes: meta.totalBytes,
    },
    exif,
    // An Exif item we could see but not parse is still a thing we cannot
    // describe, so the UI must not imply we read it all.
    unreadable: meta.exifBytes > 0 && exif === null,
  };
}

/**
 * Clean a HEIC by decoding it and writing a new JPEG.
 *
 * Canvas encoding writes pixels and nothing else: no Exif, no GPS, no XMP.
 * The result is checked rather than assumed — `describeMetadata` is run over
 * the output and reported next to the claim.
 */
async function convertHeic(file: File): Promise<Cleaned> {
  const before = await readHeicMetadata(file);
  const decoded = await decodeHeic(file);
  const canvas = toCanvas(decoded.bitmap);
  decoded.bitmap.close();
  const blob = await encode(canvas, "image/jpeg", 0.92);
  canvas.width = 0;
  canvas.height = 0;
  const verified = await describeMetadata(blob);
  return {
    blob,
    report: {
      strippedBytes: before.totalBytes,
      // Any rotation a HEIC carries is in its container properties, and the
      // decoder applies it before we ever see the pixels. Nothing is left to
      // drop, so there is nothing to warn about.
      orientationDropped: null,
      keptIcc: false,
      supported: true,
    },
    converted: true,
    verified,
  };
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
        // describeMetadata and readExif only understand JPEG and PNG, and a
        // HEIC needs its container unpicked first. For everything else they
        // would return "nothing here", which is NOT the same as "there is
        // nothing here" — so they are never called for those formats.
        if (format === "HEIC") {
          const { describe, exif, unreadable } = await inspectHeic(file);
          made.push({
            id, file, format, describe, exif,
            showAll: false, cleaned: null, unreadable, error: null,
          });
        } else {
          const readable = format === "JPEG" || format === "PNG";
          const describe = readable ? await describeMetadata(file) : EMPTY_DESCRIBE;
          const exif = readable ? await readExif(file) : null;
          made.push({
            id, file, format, describe, exif,
            showAll: false, cleaned: null, unreadable: false, error: null,
          });
        }
      } catch {
        made.push({
          id,
          file,
          format,
          describe: EMPTY_DESCRIBE,
          exif: null,
          showAll: false,
          cleaned: null,
          unreadable: true,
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

  const cleanFile = useCallback(
    async (item: Item): Promise<Cleaned> => {
      if (item.format === "HEIC") return convertHeic(item.file);
      const result = await stripExifWithReport(item.file, { keepIcc });
      // Only a supported strip produced a new file worth re-reading; the
      // unsupported path hands back the original, which there is no point
      // inspecting because nothing was done to it.
      const verified =
        result.report.supported && REMUXABLE.indexOf(item.format) >= 0
          ? await describeMetadata(result.blob)
          : null;
      return { ...result, converted: false, verified };
    },
    [keepIcc],
  );

  const stripOne = useCallback(
    async (id: string) => {
      const target = items.find((it) => it.id === id);
      if (!target) return;
      setBusy(true);
      try {
        const result = await cleanFile(target);
        setItems((prev) => prev.map((it) => (it.id === id ? { ...it, cleaned: result } : it)));
      } catch (e) {
        const why = e instanceof Error ? e.message : "This file could not be cleaned.";
        setItems((prev) => prev.map((it) => (it.id === id ? { ...it, error: why } : it)));
      }
      setBusy(false);
    },
    [items, cleanFile],
  );

  const stripAll = useCallback(async () => {
    setBusy(true);
    const results = new Map<string, Cleaned>();
    const failures = new Map<string, string>();
    for (const it of items) {
      if (it.error) continue;
      if (STRIPPABLE.indexOf(it.format) < 0) continue;
      try {
        results.set(it.id, await cleanFile(it));
      } catch (e) {
        failures.set(it.id, e instanceof Error ? e.message : "This file could not be cleaned.");
      }
    }
    setItems((prev) =>
      prev.map((it) => {
        const r = results.get(it.id);
        if (r) return { ...it, cleaned: r };
        const f = failures.get(it.id);
        return f ? { ...it, error: f } : it;
      }),
    );
    setBusy(false);
  }, [items, cleanFile]);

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
          hint="JPEG, PNG and iPhone HEIC — nothing is uploaded"
        />

        {items.length > 0 && (
          <Panel title="Removing metadata">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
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
            thumbnails and colour profiles, in JPEG, PNG and the HEIC an iPhone shoots. What it removes:
            the same. A JPEG or PNG is rebuilt around its untouched compressed pixels, so removing metadata
            costs it no quality at all. A HEIC cannot be rebuilt that way, so it is converted to a JPEG
            instead — which does re-compress it, and which the result says plainly.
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
            This is a {format} file. This tool reads and removes metadata in JPEG, PNG and HEIC only, so
            it cannot tell you what a {format} carries — and a {format} straight from a phone usually
            carries GPS. Treat it as if it still has everything. To clean it, export or save it as a JPEG
            first, then bring the JPEG back here.
          </Warn>
        </div>
      )}

      {/* A container we should have been able to read, but could not. */}
      {strippable && item.unreadable && !item.error && (
        <div className="mb-4">
          <Warn>
            Parts of this file could not be read, so what is listed below may not be everything it
            carries. Treat it as if it still has metadata until the cleaned copy says otherwise.
          </Warn>
        </div>
      )}

      {/* HEIC is cleanable, but not for free. Say the price before the button. */}
      {format === "HEIC" && !item.error && (
        <div className="mb-4">
          <Note>
            A HEIC cannot have its metadata cut out in place — the container records where every block
            of the file sits, so removing one moves the photo out from under its own pointers. Removing
            metadata here therefore converts the photo to a JPEG, which is a re-compression: the picture
            is the same, the pixels are encoded afresh. Your original HEIC is not touched.
          </Note>
        </div>
      )}

      {strippable && !item.unreadable && !named && describe.bytes === 0 && !item.error && (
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
          {format === "HEIC" ? "Remove metadata and convert to JPG" : "Remove metadata"}
        </Button>
        {!strippable && <Note>Not available for {format}.</Note>}
      </div>

      {cleaned && <StripResult item={item} cleaned={cleaned} />}
    </Panel>
  );
}

/* ----------------------------------------------------------- strip result ---- */

/** What a fresh read of the output actually found, named in the order people read. */
function leftovers(d: Describe): string[] {
  const out: string[] = [];
  if (d.gps) out.push("GPS location");
  if (d.exif) out.push("Exif");
  if (d.xmp) out.push("XMP");
  if (d.comment) out.push("comments / IPTC");
  if (d.thumbnail) out.push("an embedded thumbnail");
  return out;
}

function StripResult({ item, cleaned }: { item: Item; cleaned: Cleaned }) {
  const { report, blob, converted, verified } = cleaned;
  const ext = item.format === "PNG" ? "png" : "jpg";
  // The ICC profile is not a privacy concern and is kept on request, so it is
  // not counted as something left behind.
  const remaining = verified ? leftovers(verified) : null;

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

  // If a fresh read of the OUTPUT still finds something, that is what gets
  // said — never the success message. A green tick over a file that still
  // carries GPS is the one failure this page exists to prevent.
  if (remaining && remaining.length > 0) {
    return (
      <div className="mt-4 grid gap-3">
        <Warn>
          <strong className="font-bold">This copy is not clean.</strong> Reading the result back
          still finds {remaining.join(", ")} in it. Do not treat it as safe to post. Please report
          this file type — it means the removal did not do what it claimed.
        </Warn>
        <div>
          <Button
            tone="quiet"
            onClick={() => download(blob, `${stem(item.file.name)}-NOT-clean.${ext}`)}
          >
            Download it anyway ({bytes(blob.size)})
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-4 grid gap-3">
      <Ok>
        {converted
          ? report.strippedBytes > 0
            ? `Removed ${bytes(report.strippedBytes)} of metadata by converting the photo to a JPG. The new file carries no Exif, no GPS and no XMP.`
            : "No metadata was found, and the photo was converted to a JPG that carries none."
          : report.strippedBytes > 0
            ? `Removed ${bytes(report.strippedBytes)} of metadata. The pixels were copied across untouched, so there is no quality loss.`
            : "There was no metadata to remove, so this copy is the same as the original."}
        {report.keptIcc ? " The colour profile was kept, as asked." : ""}
        {verified ? " Checked by reading the result back." : ""}
      </Ok>

      {converted && (
        <Note>
          This is a new JPG, not your HEIC with the metadata cut out — see above for why that is not
          possible. It was written at quality 92, so it is a second generation of lossy compression
          on top of the HEIC&rsquo;s own. The colour profile the HEIC carried went with the rest of
          the metadata; the browser tags the new file as plain sRGB.
        </Note>
      )}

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
