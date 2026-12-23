"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { encode, type EncodeFormat } from "../../editor/encode";
import { decodeHeic, isHeic, type HeicPath } from "../../editor/heic";
import { makeZip, uniqueNames } from "../../editor/zip";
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
  download,
  stem,
  toCanvas,
} from "./ToolShell";

/**
 * Convert HEIC to JPG, the thing an iPhone owner needs before they can do
 * anything else at all.
 *
 * Everything on this page exists because the alternatives upload your photos
 * to someone's server to do it. So: files are never sent anywhere, there is no
 * account, there is no cap on how many you convert, and the decode runs in a
 * worker on this device.
 *
 * The flow deliberately does not decode on arrival. A HEIC off a modern iPhone
 * decodes to roughly 48 MB of pixels; holding twenty of those alive while
 * someone picks a format would be a tab crash. Files queue, and each one is
 * decoded, encoded and released in turn when Convert is pressed.
 */

type Status = "queued" | "working" | "done" | "failed";

type Item = {
  id: string;
  file: File;
  status: Status;
  /** Set once converted. */
  out: Blob | null;
  width: number;
  height: number;
  /** How many top-level images the container held. More than one = Live Photo or burst. */
  frames: number;
  /** Which decoder did the work — native, WebCodecs or the WebAssembly fallback. */
  path: HeicPath | null;
  ms: number;
  error: string | null;
};

const OUTPUTS: ReadonlyArray<{ id: EncodeFormat; label: string; ext: string }> = [
  { id: "image/jpeg", label: "JPG", ext: "jpg" },
  { id: "image/png", label: "PNG", ext: "png" },
];

function extFor(format: EncodeFormat): string {
  return OUTPUTS.find((o) => o.id === format)?.ext ?? "jpg";
}

function pathLabel(path: HeicPath): string {
  if (path === "native") return "decoded by this browser";
  if (path === "webcodecs") return "decoded by this device";
  return "decoded here in a background worker";
}

/** Let the browser paint between files, so the list and the counter stay live. */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export default function Heic() {
  const [items, setItems] = useState<Item[]>([]);
  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(90);
  const [running, setRunning] = useState(false);
  const [doneCount, setDoneCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    return () => {
      cancelled.current = true;
    };
  }, []);

  const addFiles = useCallback(async (files: File[]) => {
    const kept: Item[] = [];
    const rejected: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      // Sniff rather than trust the extension: this page is where someone
      // arrives confused about what their file even is.
      if (await isHeic(file)) {
        kept.push({
          id: `${Date.now()}-${i}-${file.name}`,
          file,
          status: "queued",
          out: null,
          width: 0,
          height: 0,
          frames: 1,
          path: null,
          ms: 0,
          error: null,
        });
      } else {
        rejected.push(file.name);
      }
    }
    if (kept.length) setItems((prev) => prev.concat(kept));
    setNotice(
      rejected.length === 0
        ? null
        : rejected.length === 1
          ? `${rejected[0]} is not a HEIC file, so it was left out. If it is already a JPG or PNG, there is nothing to convert.`
          : `${rejected.length} files were left out because they are not HEIC. If they are already JPGs or PNGs, there is nothing to convert.`,
    );
  }, []);

  const onFiles = useCallback(
    (files: File[]) => {
      void addFiles(files);
    },
    [addFiles],
  );

  const convert = useCallback(async () => {
    if (running) return;
    cancelled.current = false;
    setRunning(true);
    setDoneCount(0);

    // Snapshot the queue: state updates land one file at a time below.
    const queue = items.map((it) => it.id);
    let done = 0;

    for (const id of queue) {
      if (cancelled.current) break;
      const current = items.find((it) => it.id === id);
      if (!current) continue;

      setItems((prev) =>
        prev.map((it) => (it.id === id ? { ...it, status: "working", error: null } : it)),
      );
      await yieldToPaint();

      const started = performance.now();
      try {
        const decoded = await decodeHeic(current.file);
        const canvas = toCanvas(decoded.bitmap);
        decoded.bitmap.close();
        const blob = await encode(canvas, format, quality / 100);
        // Release the backing store rather than wait for the collector.
        canvas.width = 0;
        canvas.height = 0;
        const ms = Math.round(performance.now() - started);
        setItems((prev) =>
          prev.map((it) =>
            it.id === id
              ? {
                  ...it,
                  status: "done",
                  out: blob,
                  width: decoded.width,
                  height: decoded.height,
                  frames: decoded.total,
                  path: decoded.path,
                  ms,
                  error: null,
                }
              : it,
          ),
        );
      } catch (err) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === id
              ? {
                  ...it,
                  status: "failed",
                  out: null,
                  error: err instanceof Error ? err.message : "This file could not be converted.",
                }
              : it,
          ),
        );
      }
      done++;
      setDoneCount(done);
      await yieldToPaint();
    }

    setRunning(false);
  }, [items, running, format, quality]);

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    cancelled.current = true;
    setItems([]);
    setNotice(null);
    setDoneCount(0);
  }, []);

  const ext = extFor(format);
  const converted = useMemo(() => items.filter((it) => it.out !== null), [items]);
  const failed = items.filter((it) => it.status === "failed").length;
  const multiFrame = converted.filter((it) => it.frames > 1).length;

  const names = useMemo(
    () => uniqueNames(converted.map((it) => `${stem(it.file.name)}.${ext}`)),
    [converted, ext],
  );

  const downloadZip = useCallback(async () => {
    if (converted.length === 0) return;
    const zip = await makeZip(
      converted.map((it, i) => ({ name: names[i], blob: it.out as Blob })),
    );
    download(zip, `heic-to-${ext}.zip`);
  }, [converted, names, ext]);

  return (
    <ToolPage
      title="Convert HEIC to JPG"
      lede="Drop the photos your iPhone saved as HEIC and get ordinary JPGs back. Nothing is uploaded, there is no account, and there is no limit on how many you convert — the decoding happens on your own device."
    >
      <div className="grid gap-6">
        <DropZone
          onFiles={onFiles}
          multiple
          accept=".heic,.heif,.hif,image/heic,image/heif"
          label="Drop HEIC photos here"
          hint="or click to choose — they never leave your device"
        />

        {notice && <Warn>{notice}</Warn>}

        {items.length > 0 && (
          <Panel title="Convert to">
            <Row label="Format">
              <Chips
                options={OUTPUTS.map((o) => ({
                  id: o.id,
                  label: o.label,
                  title:
                    o.id === "image/jpeg"
                      ? "What everything accepts. Small files, and the right answer for a photo."
                      : "Lossless, so the file is several times larger. Worth it only for screenshots or flat graphics.",
                }))}
                value={format}
                onChange={setFormat}
              />
            </Row>

            {format === "image/jpeg" && (
              <Row label={`JPG quality — ${quality}`}>
                <Slider value={quality} min={50} max={100} onChange={setQuality} />
              </Row>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button onClick={() => void convert()} disabled={running}>
                {running
                  ? `Converting ${doneCount + 1} of ${items.length}…`
                  : `Convert ${items.length} ${items.length === 1 ? "photo" : "photos"}`}
              </Button>
              {converted.length > 1 && !running && (
                <Button tone="quiet" onClick={() => void downloadZip()}>
                  Download all {converted.length} as a ZIP
                </Button>
              )}
              {!running && (
                <Button tone="quiet" onClick={clearAll}>
                  Clear the list
                </Button>
              )}
            </div>

            <div className="mt-3">
              <Note>
                {format === "image/jpeg"
                  ? "90 is a good default: visually the same photo at a fraction of the size. HEIC is itself lossy, so a JPG made from one is a second compression — going above 95 mostly buys file size, not detail."
                  : "PNG keeps every pixel exactly, which for a photograph usually means a file several times larger than the HEIC it came from."}
              </Note>
            </div>
          </Panel>
        )}

        {items.length > 0 && (
          <Panel title={`${items.length} ${items.length === 1 ? "photo" : "photos"}`}>
            <ul className="grid gap-2">
              {items.map((it) => (
                <li
                  key={it.id}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-edge py-3 last:border-0"
                >
                  <span className="min-w-0 flex-1 break-words text-[0.9375rem] text-bright">
                    {it.file.name}
                    <span className="ml-2 text-[0.875rem] text-muted">{bytes(it.file.size)}</span>
                  </span>

                  {it.status === "queued" && (
                    <span className="text-[0.875rem] text-muted">Waiting</span>
                  )}
                  {it.status === "working" && (
                    <span className="text-[0.875rem] text-dim">Decoding…</span>
                  )}
                  {it.status === "done" && it.out && (
                    <>
                      <span className="text-[0.875rem] text-muted">
                        {it.width} × {it.height} px · {bytes(it.out.size)} ·{" "}
                        {(it.ms / 1000).toFixed(1)}s
                      </span>
                      <Button
                        tone="quiet"
                        onClick={() => download(it.out as Blob, `${stem(it.file.name)}.${ext}`)}
                      >
                        Download {ext.toUpperCase()}
                      </Button>
                    </>
                  )}
                  {it.status === "failed" && (
                    <span className="text-[0.875rem] text-bright">{it.error}</span>
                  )}

                  {!running && (
                    <button
                      type="button"
                      onClick={() => remove(it.id)}
                      className="text-[0.875rem] text-muted hover:text-bright"
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>

            {converted.length > 0 && (
              <div className="mt-4 grid gap-3">
                <Ok>
                  {converted.length} of {items.length}{" "}
                  {converted.length === 1 ? "photo is" : "photos are"} ready
                  {converted[0]?.path ? `, ${pathLabel(converted[0].path)}` : ""}. Nothing was
                  uploaded.
                </Ok>
                {multiFrame > 0 && (
                  <Warn>
                    {multiFrame === 1 ? "One file holds" : `${multiFrame} files hold`} more than
                    one image — a Live Photo, a burst or a depth capture. The main photo was
                    converted; the extra frames were not, because a JPG can only hold one image.
                    The original HEIC on your device still has them.
                  </Warn>
                )}
                {failed > 0 && (
                  <Warn>
                    {failed} {failed === 1 ? "file" : "files"} could not be converted. The reason
                    is next to each one above.
                  </Warn>
                )}
              </div>
            )}
          </Panel>
        )}

        <section className="max-w-[68ch] text-[1.0625rem] leading-[1.7] text-dim">
          <h2 className="mb-3 font-display text-[1.375rem] font-bold tracking-[-0.02em] text-bright">
            Why your iPhone photos are HEIC
          </h2>
          <p>
            Since iOS 11 an iPhone saves photos as HEIC, which stores the same picture in about
            half the space of a JPG. Apple&rsquo;s own apps read it; much of the rest of the world
            still does not, so a file that opens on your phone refuses to open on a work laptop or
            in an upload form. Converting it is the only thing this page does.
          </p>
          <h2 className="mb-3 mt-7 font-display text-[1.375rem] font-bold tracking-[-0.02em] text-bright">
            Nothing is uploaded
          </h2>
          <p>
            Almost every HEIC converter online sends your photo to a server — handing a stranger a
            picture that may record where it was taken. This one does the work inside your browser
            instead. Your photos never travel, there is no account, no watermark, and no cap on how
            many you convert at once. If you would rather see what a photo carries before you share
            it, the{" "}
            <Link href="/photo/metadata/" className="text-violet underline underline-offset-2">
              metadata tool
            </Link>{" "}
            reads HEIC too.
          </p>
          <p className="mt-5 text-[0.9375rem] text-muted">
            Browsers that cannot decode HEIC on their own use{" "}
            <Link href="/licences/" className="underline underline-offset-2">
              libheif
            </Link>
            , an open-source decoder loaded on this device only when a HEIC actually arrives.
          </p>
        </section>
      </div>
    </ToolPage>
  );
}
