"use client";

import { useEffect, useRef, useState } from "react";
import { openFrameSource, type FrameSource } from "@/video/frames";
import { Renderer, type RenderLayer } from "@/video/gl/renderer";
import type { Clip, Enhance, MediaAsset, Project, ScaleKernel } from "@/video/types";
import { NEUTRAL_COLOR, NEUTRAL_ENHANCE, NEUTRAL_TRANSFORM, clipEnd } from "@/video/types";
// The export warps time through the ramp, so the A/B must sample the same frame.
import { rampedMediaTime } from "@/video/anim";
import type { EditorApi } from "./useEditor";
import { clamp } from "./util";

/**
 * A press-and-drag before/after of the enhance pass, on the frame under the
 * playhead.
 *
 * It renders the *same* frame twice through the *same* renderer code the
 * exporter uses — once with a neutral `Enhance`, once with the chosen one —
 * rather than faking the difference with a CSS filter. That is the whole
 * point: if the two halves look identical, the settings genuinely do nothing,
 * and the user should find that out here rather than after a ten-minute
 * export.
 */

type Ready = {
  source: FrameSource;
  frame: VideoFrame | ImageBitmap | HTMLVideoElement;
  clip: Clip;
  asset: MediaAsset;
};

function topClipAt(p: Project, t: number): Clip | null {
  // Video tracks are listed top-first, so the first match wins.
  for (const track of p.tracks) {
    if (track.kind !== "video" || track.hidden) continue;
    for (const c of p.clips) {
      if (c.trackId !== track.id || c.hidden) continue;
      if (t >= c.start && t < clipEnd(c)) return c;
    }
  }
  const first = [...p.clips].sort((a, b) => a.start - b.start)[0];
  return first ?? null;
}

export default function EnhancePreview({
  api,
  enhance,
  width,
  height,
  kernel,
}: {
  api: EditorApi;
  enhance: Enhance;
  width: number;
  height: number;
  kernel: ScaleKernel;
}) {
  const beforeRef = useRef<HTMLCanvasElement | null>(null);
  const afterRef = useRef<HTMLCanvasElement | null>(null);
  const readyRef = useRef<Ready | null>(null);
  const [split, setSplit] = useState(50);
  const [state, setState] = useState<"loading" | "ok" | "none" | "failed">("loading");
  const hostRef = useRef<HTMLDivElement | null>(null);

  const timeKey = Math.round(api.time * 4) / 4; // re-grab at most four times a second

  /* ---- grab the frame ------------------------------------------------ */

  useEffect(() => {
    let cancelled = false;
    const prev = readyRef.current;
    readyRef.current = null;
    if (prev) prev.source.close();

    (async () => {
      const p = api.project;
      const clip = topClipAt(p, api.time);
      if (!clip) {
        setState("none");
        return;
      }
      const asset = p.assets.find((a) => a.id === clip.assetId);
      const blob = api.blobs.get(clip.assetId);
      if (!asset || !blob) {
        setState("none");
        return;
      }
      setState("loading");
      try {
        const source = await openFrameSource(asset, blob);
        if (cancelled) {
          source.close();
          return;
        }
        const mediaTime = clamp(rampedMediaTime(clip, api.time), 0, Math.max(0, asset.duration - 0.05));
        const frame = await source.frameAt(mediaTime);
        if (cancelled || !frame) {
          source.close();
          if (!cancelled) setState("failed");
          return;
        }
        readyRef.current = { source, frame, clip, asset };
        setState("ok");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();

    return () => {
      cancelled = true;
      const r = readyRef.current;
      readyRef.current = null;
      if (r) r.source.close();
    };
    // `api.time` is deliberately quantised through timeKey so a scrub does not
    // open a decoder per frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeKey, api.project.clips.length, api.blobs]);

  /* ---- paint both halves --------------------------------------------- */

  useEffect(() => {
    if (state !== "ok") return;
    let handle = 0;
    const timer = window.setTimeout(() => {
      handle = requestAnimationFrame(() => {
        const ready = readyRef.current;
        const before = beforeRef.current;
        const after = afterRef.current;
        if (!ready || !before || !after) return;

        const layerFor = (): RenderLayer => ({
          texture: ready.frame,
          crop: ready.clip.crop,
          transform: { ...NEUTRAL_TRANSFORM, ...ready.clip.transform },
          color: { ...NEUTRAL_COLOR, ...ready.clip.color },
          lut: null,
          opacity: 1,
          blend: "normal",
          transition: null,
        });

        for (const [canvas, pass] of [
          [before, NEUTRAL_ENHANCE] as const,
          [after, enhance] as const,
        ]) {
          canvas.width = width;
          canvas.height = height;
          const renderer = Renderer.create(canvas);
          if (!renderer) {
            // No WebGL2: fall back to a plain draw so the panel still shows
            // the frame rather than two black boxes.
            const ctx = canvas.getContext("2d");
            if (ctx && !(ready.frame instanceof HTMLVideoElement)) {
              ctx.drawImage(ready.frame as CanvasImageSource, 0, 0, width, height);
            }
            continue;
          }
          try {
            // Composite at the PROJECT size and resample to the panel size,
            // exactly as the exporter does. Compositing straight into the
            // output size leaves `present` with src === dst, which makes
            // `pickKernel` return "none" — the Lanczos and enhance passes
            // would never run and this panel would preview a scale the real
            // export does not perform.
            renderer.resize(api.project.width, api.project.height);
            renderer.draw([layerFor()], api.project.background, { present: false });
            renderer.present(width, height, kernel, pass);
          } finally {
            renderer.dispose();
          }
        }
      });
    }, 90);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(handle);
    };
  }, [
    state,
    enhance,
    width,
    height,
    kernel,
    api.project.background,
    api.project.width,
    api.project.height,
  ]);

  /* ---- the split handle ---------------------------------------------- */

  const onDrag = (e: React.PointerEvent) => {
    const host = hostRef.current;
    if (!host || e.buttons === 0) return;
    const box = host.getBoundingClientRect();
    setSplit(clamp(((e.clientX - box.left) / Math.max(1, box.width)) * 100, 0, 100));
  };

  return (
    <div>
      <div
        ref={hostRef}
        className="relative aspect-video w-full overflow-hidden rounded-[10px] border border-shell-line bg-[#0d0c12]"
        onPointerDown={(e) => {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          onDrag(e);
        }}
        onPointerMove={onDrag}
      >
        <canvas ref={beforeRef} className="absolute inset-0 h-full w-full object-contain" aria-label="Before" />
        <canvas
          ref={afterRef}
          className="absolute inset-0 h-full w-full object-contain"
          aria-label="After"
          style={{ clipPath: `inset(0 0 0 ${split}%)` }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-green-on-shell"
          style={{ left: `${split}%` }}
        />
        <span className="pointer-events-none absolute left-2 top-2 rounded-[5px] bg-black/65 px-1.5 py-0.5 text-[0.6875rem] font-semibold text-white">
          Before
        </span>
        <span className="pointer-events-none absolute right-2 top-2 rounded-[5px] bg-green-on-shell/90 px-1.5 py-0.5 text-[0.6875rem] font-semibold text-shell">
          After
        </span>
        {state !== "ok" && (
          <p className="absolute inset-0 grid place-items-center px-4 text-center text-[0.8125rem] text-shell-text">
            {state === "loading"
              ? "Grabbing the frame under the playhead…"
              : state === "none"
                ? "Put the playhead over a clip to compare."
                : "That frame could not be decoded in this browser."}
          </p>
        )}
      </div>
      <label className="mt-1.5 block text-[0.75rem] text-shell-text">
        <span className="sr-only">Comparison split</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(split)}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label="Comparison split"
          className="epv-range"
        />
      </label>
    </div>
  );
}
