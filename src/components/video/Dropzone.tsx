"use client";

/**
 * The first screen.
 *
 * Everything a first-time visitor needs to believe the claim is on this one
 * card: that nothing is uploaded, that the work happens here, and — read live
 * from `capabilities()` rather than asserted — exactly what this browser can
 * do. A promise about privacy is cheap; a promise about codecs is checkable,
 * so this checks it before making it.
 *
 * It also offers a way in that needs no file at all. Asking for footage before
 * showing anything is a steep toll on someone who is still deciding whether to
 * trust the page, and the only honest way to pay it on a product with no
 * server is to generate the sample here — see `sample.ts`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Capabilities } from "@/video/types";
import { Busy, useBrowserValue } from "./ui.video";
import { canMakeSample, makeSampleClip } from "./sample";

function codecLine(caps: Capabilities | null): string {
  if (!caps) return "Checking what this browser can do…";
  if (caps.fallbackOnly) {
    return "This browser has no WebCodecs, so exports are recorded in real time as WebM.";
  }
  const names: Record<string, string> = { avc: "H.264", hevc: "HEVC", vp9: "VP9", av1: "AV1" };
  const out = caps.encodeVideo.map((c) => names[c] ?? c);
  const audio = caps.encodeAudio.map((c) => (c === "aac" ? "AAC" : "Opus"));
  if (!out.length) return "This browser cannot encode video — you can still edit and play back.";
  return `Exports here: ${out.join(" · ")}${audio.length ? ` with ${audio.join(" / ")}` : ""}.`;
}

export default function Dropzone({
  caps,
  importing,
  onFiles,
  onError,
}: {
  caps: Capabilities | null;
  importing: { done: number; total: number; name: string } | null;
  onFiles: (files: FileList | File[]) => void;
  /** Reported in words the user can act on; the shell turns it into a toast. */
  onError?: (message: string) => void;
}) {
  const [over, setOver] = useState(false);
  const [sample, setSample] = useState<number | null>(null);
  /* Feature-detected on the client only: the page is prerendered, so deciding
     this during the server render would hydrate differently from the HTML. */
  const canSample = useBrowserValue(canMakeSample, false);
  const input = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const drop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setOver(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length) onFiles(files);
    },
    [onFiles],
  );

  const trySample = useCallback(async () => {
    setSample(0);
    try {
      const file = await makeSampleClip((p) => {
        if (live.current) setSample(p);
      });
      onFiles([file]);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : "The sample could not be built here.");
    } finally {
      if (live.current) setSample(null);
    }
  }, [onFiles, onError]);

  const busy = sample !== null || importing !== null;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className="epv-checker flex h-full w-full items-center justify-center overflow-y-auto bg-shell p-6"
    >
      <div
        className={`w-full max-w-[36rem] rounded-[18px] border-2 border-dashed p-8 text-center backdrop-blur transition-colors sm:p-12 ${
          over ? "border-green-bright bg-green/15" : "border-shell-line bg-shell-2/80"
        }`}
      >
        <h2 className="font-display text-[1.75rem] font-bold leading-tight tracking-[-0.02em] text-shell-ink">
          Open a video to edit
        </h2>
        <p className="mx-auto mt-3 max-w-[44ch] text-[0.9375rem] leading-relaxed text-shell-text">
          Drop a file anywhere on this page, paste one with Ctrl&nbsp;+&nbsp;V, or
          choose from your device. Cut, crop, grade, caption and export — all of
          it runs here, on your machine. Nothing is uploaded, there is no server,
          and your video never leaves this tab.
        </p>

        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-full bg-green px-7 py-3 text-[0.9375rem] font-semibold text-green-ink shadow-[0_8px_30px_-8px_var(--color-green-glow)] transition-transform hover:scale-[1.03] active:scale-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100"
          >
            Choose a video
          </button>
          {canSample && (
            <button
              type="button"
              onClick={() => void trySample()}
              disabled={busy}
              className="inline-flex items-center justify-center rounded-full border border-shell-line bg-shell-3 px-6 py-3 text-[0.9375rem] font-semibold text-shell-ink transition-colors hover:border-green-on-shell hover:text-green-on-shell disabled:cursor-not-allowed disabled:opacity-40"
            >
              Try a sample clip
            </button>
          )}
        </div>

        <p className="mt-4 font-mono text-[0.75rem] text-shell-text/70">
          MP4 · MOV · WebM · M4V · MP3 · WAV · PNG · JPEG
        </p>

        {/* One busy treatment, shared with every other long job in the editor. */}
        {sample !== null && (
          <div className="mt-5 text-left">
            <Busy
              label="Drawing a five-second sample"
              progress={sample}
              detail="Rendered on this device — nothing is downloaded."
            />
          </div>
        )}
        {importing && (
          <div className="mt-5 text-left">
            <Busy
              // One file has no measurable progress — `done/total` would sit
              // at a stuck-looking 0% for the whole decode — so it pulses
              // instead of lying about a position it does not know.
              label={
                importing.total > 1
                  ? `Reading ${importing.done + 1} of ${importing.total}`
                  : "Reading your file"
              }
              progress={importing.total > 1 ? importing.done / importing.total : undefined}
              detail={importing.name}
            />
          </div>
        )}

        <p className="mx-auto mt-6 max-w-[46ch] text-[0.8125rem] leading-relaxed text-shell-text/85">
          {codecLine(caps)}
        </p>

        <ul className="mx-auto mt-7 grid max-w-[30rem] gap-2 text-left text-[0.8125rem] leading-relaxed text-shell-text">
          <li>
            <span className="font-semibold text-shell-ink">Crop properly.</span> Aspect
            locks, rule-of-thirds guides, snapping, and a readout in source pixels
            so you know when you are losing resolution.
          </li>
          <li>
            <span className="font-semibold text-shell-ink">Export better than you
            imported.</span> Lanczos resampling, sharpening, denoise and deblock on
            the way out.
          </li>
          <li>
            <span className="font-semibold text-shell-ink">No account, no watermark.</span>{" "}
            Your work is saved on this device so a reload does not lose it.
          </li>
        </ul>
      </div>

      <input
        ref={input}
        type="file"
        accept="video/*,audio/*,image/*"
        multiple
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onFiles(files);
          e.target.value = "";
        }}
      />
    </div>
  );
}
