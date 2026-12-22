"use client";

/**
 * The stabilisation panel.
 *
 * The shape of this screen follows the shape of the cost: analysis decodes
 * the whole clip and takes seconds, while smoothing it afterwards takes a
 * millisecond. So "Analyse" is a deliberate, cancellable, progress-reporting
 * button pressed once, and the two sliders re-run only the smoothing — they
 * move live off the camera path the analysis already measured, and the zoom
 * readout updates with them. Making the sliders re-analyse would have been
 * less code and a far worse editor.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openFrameSource } from "@/video/frames";
import {
  DEFAULT_STABILISATION,
  analyse,
  clipStabilisation,
  resmooth,
  resultBytes,
  type StabiliseProgress,
  type Stabilisation,
} from "@/video/stabilise";
import type { Clip, Project } from "@/video/types";
import { BarButton, Hint, Slider, Toggle } from "../editor/ui";
import { Busy, Group } from "./ui.video";
import type { EditorApi } from "./useEditor";

/** `clip.stabilise` is not in `types.ts` yet; see the report. */
type StabClip = Clip & { stabilise?: Stabilisation | null };

function writeStab(p: Project, clipId: string, s: Stabilisation | null): Project {
  return {
    ...p,
    clips: p.clips.map((c) =>
      c.id === clipId ? ({ ...(c as StabClip), stabilise: s } as Clip) : c,
    ),
  };
}

function fmtZoom(zoom: number): string {
  const pct = (zoom - 1) * 100;
  if (pct < 0.05) return "no zoom";
  return `zooms in ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
}

export function StabilisePanel({ api, clip }: { api: EditorApi; clip: Clip }) {
  const [progress, setProgress] = useState<StabiliseProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  // A clip that goes away mid-analysis must not leave a decoder running.
  useEffect(() => {
    const ctl = abort;
    return () => {
      ctl.current?.abort();
      ctl.current = null;
    };
  }, []);

  // Memoised on the clip itself: `clipStabilisation` rebuilds its object
  // every call, and `current` is a dependency of the callbacks below.
  const current: Stabilisation = useMemo(
    () => clipStabilisation(clip) ?? { ...DEFAULT_STABILISATION },
    [clip],
  );
  const result = current.result;

  const set = useCallback(
    (patch: Partial<Stabilisation>, label: string) => {
      api.edit((p) => writeStab(p, clip.id, { ...current, ...patch }), label);
    },
    [api, clip.id, current],
  );

  /** Re-smooth from the measured path. Instant, so it runs on every drag frame. */
  const reshape = useCallback(
    (smoothness: number, maxZoom: number, capZoom: boolean, commit: boolean) => {
      if (!result) return;
      const next: Stabilisation = {
        ...current,
        smoothness,
        maxZoom,
        capZoom,
        result: resmooth(
          result.path,
          smoothness,
          maxZoom,
          capZoom,
          result.aspect,
          result.fps,
          result.confidence,
        ),
      };
      if (commit) api.edit((p) => writeStab(p, clip.id, next), "Stabilisation");
      else api.preview((p) => writeStab(p, clip.id, next));
    },
    [api, clip.id, current, result],
  );

  async function run() {
    const asset = api.project.assets.find((a) => a.id === clip.assetId);
    const blob = api.blobs.get(clip.assetId);
    if (!asset || !blob) {
      setError("The media for this clip is not loaded.");
      return;
    }
    if (asset.kind !== "video") {
      setError("Only video clips can be stabilised.");
      return;
    }
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setProgress({ progress: 0, frame: 0, frames: 1, message: "Opening the clip…" });

    let source: Awaited<ReturnType<typeof openFrameSource>> | null = null;
    try {
      source = await openFrameSource(asset, blob);
      const res = await analyse(
        source,
        clip.inPoint,
        clip.outPoint,
        {
          smoothness: current.smoothness,
          maxZoom: current.maxZoom,
          capZoom: current.capZoom !== false,
          aspect: api.project.width / Math.max(1, api.project.height),
        },
        setProgress,
        ctl.signal,
      );
      api.edit(
        (p) => writeStab(p, clip.id, { ...current, enabled: true, result: res }),
        "Stabilise clip",
      );
      api.toast(
        res.frames.length === 0
          ? "No motion could be measured in this clip"
          : `Stabilised — ${fmtZoom(res.zoom)}`,
        res.frames.length === 0 ? "bad" : "ok",
      );
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        api.toast("Analysis cancelled");
      } else {
        setError(err instanceof Error ? err.message : "The clip could not be analysed.");
      }
    } finally {
      try {
        source?.close();
      } catch {
        /* already gone */
      }
      if (abort.current === ctl) abort.current = null;
      setProgress(null);
    }
  }

  const running = progress !== null;
  const covered =
    result && result.frames.length > 1
      ? {
          from: result.frames[0].t,
          to: result.frames[result.frames.length - 1].t,
        }
      : null;
  // The analysis is pinned to media time, so trimming further out than it
  // measured leaves the new tail uncorrected rather than wrong.
  const stale =
    covered !== null &&
    (clip.inPoint < covered.from - 0.25 || clip.outPoint > covered.to + 0.5);

  return (
    <Group title="Stabilise" collapsible id="stabilise" note="Smooth out a handheld shot by analysing its motion.">
      {!result && !running && (
        <Hint>
          Tracks a grid of points through the clip, works out how the camera
          actually moved, and smooths that path — then pans, rotates and zooms
          each frame onto the smooth one. Handheld footage comes out looking
          shoulder-mounted. Nothing is changed until you press Analyse, and
          the result applies to the preview and the export alike.
        </Hint>
      )}

      {/* The editor's one busy treatment — same bar, same wording, same
          cancel affordance as import, tracking and export. */}
      {running && (
        <div className="mb-3">
          <Busy
            label={progress.message}
            progress={progress.progress}
            detail={progress.frames > 1 ? `Frame ${progress.frame} of ${progress.frames}` : undefined}
            onCancel={() => abort.current?.abort()}
          />
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {!running && (
          <BarButton onClick={() => void run()} primary>
            {result ? "Re-analyse" : "Analyse"}
          </BarButton>
        )}
        {result && !running && (
          <BarButton
            onClick={() => api.edit((p) => writeStab(p, clip.id, null), "Clear stabilisation")}
          >
            Clear
          </BarButton>
        )}
      </div>

      {error && <Hint>{error}</Hint>}

      {result && (
        <>
          <Toggle
            label="Stabilisation on (toggle to compare before and after)"
            checked={current.enabled}
            onChange={(v) => set({ enabled: v }, "Stabilisation on")}
          />

          <Slider
            label="Smoothness"
            value={current.smoothness}
            min={0}
            max={100}
            step={1}
            disabled={running}
            onChange={(v) => reshape(v, current.maxZoom, current.capZoom !== false, false)}
            onCommit={() =>
              reshape(current.smoothness, current.maxZoom, current.capZoom !== false, true)
            }
          />

          <Toggle
            label="Cap the zoom"
            checked={current.capZoom !== false}
            onChange={(v) => reshape(current.smoothness, current.maxZoom, v, true)}
          />

          <Slider
            label="Most zoom allowed"
            value={Math.round((current.maxZoom - 1) * 100)}
            min={0}
            max={25}
            step={1}
            suffix="%"
            disabled={running || current.capZoom === false}
            onChange={(v) =>
              reshape(current.smoothness, 1 + v / 100, current.capZoom !== false, false)
            }
            onCommit={() =>
              reshape(current.smoothness, current.maxZoom, current.capZoom !== false, true)
            }
          />

          <p className="mt-1 text-[0.8125rem] leading-[1.55] text-shell-ink">
            This {fmtZoom(result.zoom)} to hide the edges the correction exposes.
          </p>
          <Hint>
            {current.capZoom === false
              ? "Zooming as far as it takes: perfectly steady, but a shaky clip can end up tight."
              : "Within the cap. Any correction that would need more zoom is eased back, so the shot keeps a little motion instead of showing black edges."}{" "}
            Tracking confidence {Math.round(result.confidence * 100)}%
            {result.confidence < 0.4
              ? " — low. Dark, blurred or near-featureless footage is hard to track; try a shorter range or accept a softer result."
              : "."}{" "}
            {result.frames.length} frames measured, about{" "}
            {Math.round(resultBytes(result) / 1024)} KB saved with the project.
          </Hint>

          {stale && (
            <Hint>
              This clip has been trimmed outside the range that was analysed.
              The part beyond it is left uncorrected — re-analyse to cover it.
            </Hint>
          )}
        </>
      )}
    </Group>
  );
}
