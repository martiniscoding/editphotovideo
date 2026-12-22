"use client";

import { useCallback, useEffect, useRef } from "react";
import type { EditorApi } from "./useEditor";
import { clamp, fmtTimecode } from "./util";

/**
 * The timecode ruler above the tracks.
 *
 * The non-obvious decision: the canvas is exactly as wide as the visible lane
 * area, not as wide as the project. A two-hour timeline at 200 px/s is 1.4
 * million pixels across — past every browser's canvas limit — so the ruler
 * lives outside the scroll container, is told where the window starts
 * (`scrollLeft`) and paints only that window. Everything else follows.
 */

/** Tick steps in seconds, coarsest last. Frame-level steps are added at runtime. */
const SECOND_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

/** The smallest gap, in pixels, a labelled tick may have before we step up. */
const MIN_LABEL_GAP = 68;

function chooseStep(pxPerSec: number, fps: number): { step: number; minor: number } {
  const rate = fps > 0 ? fps : 30;
  const frame = 1 / rate;
  const candidates = [frame, frame * 2, frame * 5, frame * 10, ...SECOND_STEPS];
  for (const step of candidates) {
    if (step * pxPerSec >= MIN_LABEL_GAP) {
      // Five minor ticks between labels reads as a ruler; ten reads as noise.
      const minor = step / (step * pxPerSec > 220 ? 10 : step * pxPerSec > 120 ? 5 : 2);
      return { step, minor };
    }
  }
  const last = candidates[candidates.length - 1];
  return { step: last, minor: last / 2 };
}

export default function Ruler({
  api,
  viewWidth,
  scrollLeft,
  height = 30,
}: {
  api: EditorApi;
  /** Width of the visible lane area, in pixels. */
  viewWidth: number;
  /** Horizontal scroll offset of the lane area, in pixels. */
  scrollLeft: number;
  height?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragging = useRef(false);
  const { zoom, time, loop, project } = api;
  // In and out markers live on `EditorInternals`, the superset Agent H hands
  // the shell. Read optionally so the ruler works against the bare contract.
  const marks = api as { inPoint?: number | null; outPoint?: number | null };
  const markIn = marks.inPoint ?? null;
  const markOut = marks.outPoint ?? null;

  const timeAt = useCallback(
    (clientX: number) => {
      const el = canvasRef.current;
      if (!el) return 0;
      const box = el.getBoundingClientRect();
      return Math.max(0, (clientX - box.left + scrollLeft) / Math.max(1, zoom));
    },
    [scrollLeft, zoom],
  );

  /* ---- painting ---------------------------------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = Math.max(1, Math.round(viewWidth));
    const h = height;
    const dpr = Math.min(2, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const css = getComputedStyle(canvas);
    const line = css.getPropertyValue("--color-shell-line").trim() || "#30303f";
    const text = css.getPropertyValue("--color-shell-text").trim() || "#a9a7ba";
    const live = css.getPropertyValue("--color-green-on-shell").trim() || "#b5a9f9";
    const mint = css.getPropertyValue("--color-mint").trim() || "#a2e1c2";

    const t0 = scrollLeft / Math.max(1, zoom);
    const t1 = (scrollLeft + w) / Math.max(1, zoom);
    const { step, minor } = chooseStep(zoom, project.frameRate);

    // The loop region is shaded; the in and out markers are flagged. They are
    // separate things — you can mark a range without looping it — so they are
    // drawn separately rather than one standing in for the other.
    if (loop) {
      const x0 = (loop.start - t0) * zoom;
      const x1 = (loop.end - t0) * zoom;
      ctx.fillStyle = "rgba(162, 225, 194, 0.12)";
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
    }
    if (markIn !== null || markOut !== null) {
      ctx.fillStyle = mint;
      if (markIn !== null) {
        const x = (markIn - t0) * zoom;
        ctx.fillRect(Math.round(x) - 1, 0, 2, h);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 8, 0);
        ctx.lineTo(x, 8);
        ctx.closePath();
        ctx.fill();
      }
      if (markOut !== null) {
        const x = (markOut - t0) * zoom;
        ctx.fillRect(Math.round(x) - 1, 0, 2, h);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x - 8, 0);
        ctx.lineTo(x, 8);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Minor ticks.
    ctx.fillStyle = line;
    const firstMinor = Math.floor(t0 / minor) * minor;
    for (let t = firstMinor; t <= t1 + minor; t += minor) {
      if (t < 0) continue;
      const x = Math.round((t - t0) * zoom) + 0.5;
      ctx.fillRect(x, h - 7, 1, 7);
    }

    // Labelled ticks.
    ctx.fillStyle = text;
    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "top";
    const firstMajor = Math.floor(t0 / step) * step;
    for (let t = firstMajor; t <= t1 + step; t += step) {
      if (t < 0) continue;
      const x = Math.round((t - t0) * zoom) + 0.5;
      ctx.fillStyle = line;
      ctx.fillRect(x, h - 13, 1, 13);
      ctx.fillStyle = text;
      ctx.fillText(fmtTimecode(t, project.frameRate), x + 4, 5);
    }

    // Baseline.
    ctx.fillStyle = line;
    ctx.fillRect(0, h - 1, w, 1);

    // Playhead head.
    const px = (time - t0) * zoom;
    if (px >= -10 && px <= w + 10) {
      ctx.fillStyle = live;
      ctx.beginPath();
      ctx.moveTo(px - 6, 0);
      ctx.lineTo(px + 6, 0);
      ctx.lineTo(px + 6, h - 9);
      ctx.lineTo(px, h - 1);
      ctx.lineTo(px - 6, h - 9);
      ctx.closePath();
      ctx.fill();
    }
  }, [viewWidth, height, scrollLeft, zoom, time, loop, markIn, markOut, project.frameRate]);

  /* ---- scrubbing ---------------------------------------------------- */

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    dragging.current = true;
    el.focus();
    api.pause();
    api.seek(timeAt(e.clientX));
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging.current) return;
    api.seek(timeAt(e.clientX));
  };

  const endDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const big = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      api.stepFrames(-big);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      api.stepFrames(big);
    } else if (e.key === "Home") {
      e.preventDefault();
      api.seek(0);
    } else if (e.key === "End") {
      e.preventDefault();
      api.seek(project.duration);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      role="slider"
      tabIndex={0}
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={Math.max(0.001, project.duration)}
      aria-valuenow={clamp(time, 0, Math.max(0.001, project.duration))}
      aria-valuetext={fmtTimecode(time, project.frameRate)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      className="block cursor-ew-resize touch-none bg-shell-2 outline-none focus-visible:ring-1 focus-visible:ring-focus-on-shell"
      style={{ height }}
    />
  );
}
