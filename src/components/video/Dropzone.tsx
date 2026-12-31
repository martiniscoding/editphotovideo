"use client";

/**
 * The first screen.
 *
 * This used to be a *file* screen: one dashed box, one heading reading "Open
 * a video to edit", one green **Choose a video** button. It is now a *job*
 * screen — three cards naming the three things people actually arrive to do —
 * because that is what every easy editor in this market opens on and because
 * the blank-page effect is the documented reason beginners stop. The
 * reasoning, the evidence and the choice of the three jobs are in `jobs.tsx`.
 *
 * Everything the file screen did still works. Each card is itself a drop
 * target, the whole page is still a drop target, Ctrl+V still pastes, "Just
 * open the editor" is there for anyone who does not want to be asked, and the
 * sample clip is still one click for anyone with no footage to hand.
 *
 * The claim about what this browser can do is read live from `capabilities()`
 * rather than asserted. A promise about privacy is cheap; a promise about
 * codecs is checkable, so this checks it before making it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Capabilities } from "@/video/types";
import { Busy, useBrowserValue } from "./ui.video";
import { canMakeSample, makeSampleClip } from "./sample";
import { JOBS, type JobId } from "./jobs";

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
  onCancelImport,
  onStart,
  onError,
}: {
  caps: Capabilities | null;
  importing: { done: number; total: number; name: string } | null;
  onCancelImport?: () => void;
  /**
   * Files, and the job they were opened for. `null` means "no job" — the
   * plain editor, which is what the sample clip and "Just open the editor"
   * send. The shell holds the job until the first clip lands; see
   * `VideoEditor`.
   */
  onStart: (files: FileList | File[], job: JobId | null) => void;
  /** Reported in words the user can act on; the shell turns it into a toast. */
  onError?: (message: string) => void;
}) {
  /** Which card the pointer is over, or "page" for the whole surface. */
  const [over, setOver] = useState<JobId | "page" | null>(null);
  const [sample, setSample] = useState<number | null>(null);
  /* Feature-detected on the client only: the page is prerendered, so deciding
     this during the server render would hydrate differently from the HTML. */
  const canSample = useBrowserValue(canMakeSample, false);
  const input = useRef<HTMLInputElement>(null);
  /* Which job the file picker was opened for. A ref, not state: it is read
     once in the change handler and must not cause a render. */
  const pending = useRef<JobId | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const pick = useCallback((job: JobId | null) => {
    pending.current = job;
    input.current?.click();
  }, []);

  const dropOn = useCallback(
    (job: JobId | null) => (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOver(null);
      const files = Array.from(e.dataTransfer.files);
      if (files.length) onStart(files, job);
    },
    [onStart],
  );

  const trySample = useCallback(async () => {
    setSample(0);
    try {
      const file = await makeSampleClip((p) => {
        if (live.current) setSample(p);
      });
      onStart([file], null);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : "The sample could not be built here.");
    } finally {
      if (live.current) setSample(null);
    }
  }, [onStart, onError]);

  const busy = sample !== null || importing !== null;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver((cur) => cur ?? "page");
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setOver(null);
      }}
      onDrop={dropOn(null)}
      className={`epv-checker flex h-full w-full items-center justify-center overflow-y-auto p-5 transition-colors sm:p-6 ${
        over === "page" ? "bg-green/10" : "bg-shell"
      }`}
    >
      <div className="w-full max-w-[52rem] py-4 text-center">
        <h2 className="font-display text-[1.75rem] font-bold leading-tight tracking-[-0.02em] text-shell-ink">
          What do you want to do with your video?
        </h2>
        <p className="mx-auto mt-2.5 max-w-[48ch] text-[0.9375rem] leading-relaxed text-shell-text">
          Pick one and choose your file — or drop a file straight onto it. It all runs
          on your machine: nothing is uploaded, there is no account, and nothing is
          watermarked.
        </p>

        <div className="mt-7 grid gap-3 sm:grid-cols-3">
          {JOBS.map((job) => {
            const Glyph = job.icon;
            const hot = over === job.id;
            return (
              <button
                key={job.id}
                type="button"
                disabled={busy}
                onClick={() => pick(job.id)}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setOver(job.id);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setOver(null);
                }}
                onDrop={dropOn(job.id)}
                className={`group flex min-h-[9.5rem] flex-col items-center justify-center gap-2 rounded-[16px] border-2 border-dashed px-4 py-6 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  hot
                    ? "border-green-bright bg-green/15"
                    : "border-shell-line bg-shell-2/80 hover:border-green-on-shell hover:bg-shell-3"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`transition-colors ${hot ? "text-green-on-shell" : "text-shell-text group-hover:text-green-on-shell"}`}
                >
                  <Glyph />
                </span>
                <span className="font-display text-[1rem] font-bold leading-snug text-shell-ink">
                  {job.title}
                </span>
                <span className="max-w-[24ch] text-[0.8125rem] leading-[1.45] text-shell-text">
                  {hot ? "Drop it here" : job.sub}
                </span>
              </button>
            );
          })}
        </div>

        {/* The escape hatch, deliberately quieter than the cards but not
            hidden: someone who already knows the editor should not have to
            answer a question to get into it. */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[0.875rem]">
          <button
            type="button"
            onClick={() => pick(null)}
            disabled={busy}
            className="font-semibold text-shell-ink underline decoration-shell-line underline-offset-4 hover:decoration-green-on-shell disabled:opacity-40"
          >
            Just open the editor
          </button>
          {canSample && (
            <button
              type="button"
              onClick={() => void trySample()}
              disabled={busy}
              className="font-semibold text-shell-text underline decoration-shell-line underline-offset-4 hover:text-green-on-shell disabled:opacity-40"
            >
              Try a sample clip
            </button>
          )}
          <span className="font-mono text-[0.75rem] text-shell-text/70">
            MP4 · MOV · WebM · M4V · MP3 · WAV · PNG · JPEG
          </span>
        </div>

        {/* One busy treatment, shared with every other long job in the editor. */}
        {sample !== null && (
          <div className="mx-auto mt-5 max-w-[26rem] text-left">
            <Busy
              label="Drawing a five-second sample"
              progress={sample}
              detail="Rendered on this device — nothing is downloaded."
            />
          </div>
        )}
        {importing && (
          <div className="mx-auto mt-5 max-w-[26rem] text-left">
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
              onCancel={onCancelImport}
            />
          </div>
        )}

        <p className="mx-auto mt-6 max-w-[52ch] text-[0.8125rem] leading-relaxed text-shell-text/85">
          {codecLine(caps)} Your work is saved on this device, so a reload does not lose
          it, and there is nowhere for us to send your video — there is no server.
        </p>
      </div>

      <input
        ref={input}
        type="file"
        accept="video/*,audio/*,image/*"
        multiple
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          const job = pending.current;
          pending.current = null;
          if (files.length) onStart(files, job);
          e.target.value = "";
        }}
      />
    </div>
  );
}
