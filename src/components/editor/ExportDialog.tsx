"use client";

import { useEffect, useState } from "react";
import { canvasToBlob, geomSize, renderDoc, type Source } from "../../editor/render";
import type { Doc } from "../../editor/types";
import { BarButton, Chip, Group, Hint, Slider } from "./ui";

export type ExportItem = { id: string; name: string; doc: Doc; source: Source };

const FORMATS = [
  { id: "image/png", label: "PNG", ext: "png", lossy: false },
  { id: "image/jpeg", label: "JPEG", ext: "jpg", lossy: true },
  { id: "image/webp", label: "WebP", ext: "webp", lossy: true },
];

export default function ExportDialog({
  items,
  activeId,
  onClose,
  onDone,
}: {
  items: ExportItem[];
  activeId: string;
  onClose: () => void;
  onDone?: (count: number) => void;
}) {
  const active = items.find((i) => i.id === activeId) ?? items[0];
  const doc = active.doc;

  const [format, setFormat] = useState(FORMATS[0]);
  const [quality, setQuality] = useState(92);
  const [scalePct, setScalePct] = useState(100);
  const [name, setName] = useState(doc.name || "photo");
  const [everything, setEverything] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const batch = everything && items.length > 1;
  const geom = geomSize(doc);
  const base = doc.crop ?? { x: 0, y: 0, w: geom.w, h: geom.h };
  const outW = Math.max(1, Math.round(base.w * (scalePct / 100)));
  const outH = Math.max(1, Math.round(base.h * (scalePct / 100)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function download(item: ExportItem, fileName: string) {
    const canvas = renderDoc(item.doc, item.source, scalePct / 100);
    const blob = await canvasToBlob(canvas, format.id, format.lossy ? quality / 100 : 1);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileName}.${format.ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (batch) {
        // One file at a time, each with its own name, with a breath between
        // them: browsers quietly drop downloads fired in a tight loop.
        const used = new Set<string>();
        let n = 0;
        for (const item of items) {
          let fileName = item.name || "photo";
          while (used.has(fileName)) fileName = `${fileName}-1`;
          used.add(fileName);
          setProgress(`Saving ${++n} of ${items.length}…`);
          await download(item, fileName);
          await new Promise((r) => setTimeout(r, 350));
        }
        onDone?.(items.length);
      } else {
        await download(active, name || "photo");
        onDone?.(1);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the image");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-[rgba(22,16,28,0.42)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-title"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="epv-shell w-full max-w-[26rem] overflow-hidden rounded-[14px] border border-shell-line bg-shell-2 shadow-[0_30px_80px_-24px_rgba(22,16,28,0.28)]">
        <div className="flex items-center justify-between border-b border-shell-line px-5 py-4">
          <h2 id="export-title" className="font-display text-[1.0625rem] font-bold text-shell-ink">
            {batch ? `Save ${items.length} photos` : "Save your photo"}
          </h2>
          <BarButton onClick={onClose} title="Close">
            Cancel
          </BarButton>
        </div>

        {items.length > 1 && (
          <Group title="What to save">
            <div className="flex flex-wrap gap-2">
              <Chip active={!everything} onClick={() => setEverything(false)}>
                This photo
              </Chip>
              <Chip active={everything} onClick={() => setEverything(true)}>
                All {items.length}
              </Chip>
            </div>
            {batch && (
              <Hint>
                Each photo is saved under its own name, with the format and size below
                applied to all of them. Your browser may ask once to allow several files.
              </Hint>
            )}
          </Group>
        )}

        {!batch && (
          <Group title="File name">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-[6px] border border-shell-line bg-shell-3 px-3 py-2 text-[0.875rem] text-shell-ink outline-none focus:border-green"
            />
          </Group>
        )}

        <Group title="Format">
          <div className="flex flex-wrap gap-2">
            {FORMATS.map((f) => (
              <Chip key={f.id} active={f.id === format.id} onClick={() => setFormat(f)}>
                {f.label}
              </Chip>
            ))}
          </div>
          {format.lossy && (
            <Slider
              label="Quality"
              value={quality}
              min={40}
              max={100}
              suffix="%"
              onChange={setQuality}
            />
          )}
        </Group>

        <Group title="Size">
          <Slider
            label="Scale"
            value={scalePct}
            min={10}
            max={100}
            suffix="%"
            onChange={setScalePct}
          />
          <p className="font-mono text-[0.75rem] text-shell-text">
            {batch ? `${scalePct}% of each photo` : `${outW} × ${outH} px`}
          </p>
        </Group>

        <div className="flex items-center justify-between gap-3 border-t border-shell-line px-5 py-4">
          <p className="text-[0.75rem] text-shell-text">No watermark. Saved to your device.</p>
          <BarButton onClick={save} disabled={busy} primary>
            {busy ? (progress ?? "Saving…") : batch ? `Save ${items.length} photos` : "Save photo"}
          </BarButton>
        </div>
        {error && (
          <p role="alert" className="border-t border-shell-line px-5 py-3 text-[0.8125rem] text-red-300">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
