"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { downloadResult } from "../../video/export";
import type { VideoExportResult } from "../../video/export-common";
import type { ExportProgress } from "../../video/types";

/**
 * Running one long job: progress, cancel, the file, and the words when it
 * goes wrong.
 *
 * Every tool on these pages ends in exactly the same shape — a function that
 * takes a progress callback and an AbortSignal and resolves with a
 * `VideoExportResult` — whether it is `exportProject`, `exportGif`,
 * `exportAudioOnly` or a WAV written from a mixdown. So the plumbing is here
 * once and the tools only supply the function.
 *
 * Two behaviours worth naming:
 *
 *  - **The exporter never rejects on a cancel.** It resolves with
 *    `stage: "cancelled"` and an empty blob, so both that and the throw have
 *    to be read or a deliberate stop shows up as a crash.
 *  - **The file saves itself the moment it exists.** That is what the button
 *    promised. The finish panel then stays up with a second download, because
 *    a browser that silently dropped the file into a folder is the most
 *    common "where did it go" moment in this whole category.
 */

export type ExportRunner = (
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
) => Promise<VideoExportResult>;

export type ExportJob = {
  running: boolean;
  progress: ExportProgress | null;
  result: VideoExportResult | null;
  error: string | null;
  run: (fn: ExportRunner) => void;
  cancel: () => void;
  clear: () => void;
  saveAgain: () => void;
};

export function useExportJob(): ExportJob {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<VideoExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  // A half-finished export is minutes of the user's machine. Losing it to a
  // stray Cmd-W is the kind of thing people never come back from.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const run = useCallback((fn: ExportRunner) => {
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setResult(null);
    setError(null);
    setProgress({
      stage: "preparing",
      progress: 0,
      frame: 0,
      frames: 0,
      eta: null,
      bytes: 0,
      message: "Getting ready…",
    });

    void (async () => {
      try {
        const out = await fn((p) => setProgress(p), controller.signal);
        if (controller.signal.aborted || out.stage === "cancelled") {
          setError(null);
        } else if (out.stage === "failed" || out.blob.size === 0) {
          setError(
            out.message ||
              "The export stopped before it wrote anything. Try a smaller size, or close other heavy tabs and run it again.",
          );
        } else {
          downloadResult(out);
          setResult(out);
        }
      } catch (e) {
        if (controller.signal.aborted) setError(null);
        else {
          const why = e instanceof Error ? e.message : "The export failed.";
          setError(
            `${why} If it got part way, the file was probably too big for the memory this tab has — try a smaller output size, or trim it shorter first.`,
          );
        }
      } finally {
        if (abort.current === controller) abort.current = null;
        setRunning(false);
        setProgress(null);
      }
    })();
  }, []);

  const cancel = useCallback(() => {
    abort.current?.abort();
  }, []);

  const clear = useCallback(() => {
    setResult(null);
    setError(null);
  }, []);

  const saveAgain = useCallback(() => {
    if (result) downloadResult(result);
  }, [result]);

  return { running, progress, result, error, run, cancel, clear, saveAgain };
}
