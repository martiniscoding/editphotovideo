"use client";

/**
 * Cropping.
 *
 * A crop is stored normalised to the *source* frame (0..1), never in pixels,
 * which is the whole reason it survives a change of export resolution and is
 * applied identically in the preview and in the exported file. This component
 * therefore works in two coordinate spaces at once: it draws in CSS pixels
 * over the monitor, and it writes back fractions of the clip's own frame.
 *
 * While the tool is open the monitor shows the clip *whole* — uncropped and
 * untransformed — because a crop box you cannot drag outside the current crop
 * is a trap, and because dimming what you are about to cut only means
 * something if it is on screen. The scrim is 55% rather than black for the
 * same reason: you are deciding what to lose, so you need to see it.
 *
 * Cropping deliberately changes nothing but the clip's crop rectangle. It does
 * not resize the project, does not touch the export settings, and does not
 * force a re-encode decision; the renderer fits the cropped region into the
 * frame the project already has. "Match the output to this crop" is a separate,
 * explicit button.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FULL_CROP, type Clip, type Crop } from "@/video/types";
import type { Editor } from "./useEditor";

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type Grip = Handle | "move";

const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Guides every edge snaps to: the frame, the centre and the thirds. */
const GUIDES = [0, 1 / 3, 0.5, 2 / 3, 1];
const SNAP_PX = 7;
const MIN_PX = 16;

type RatioOption = { id: string; label: string; ratio: number | null };

const RATIOS: RatioOption[] = [
  { id: "free", label: "Free", ratio: null },
  { id: "original", label: "Original", ratio: 0 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 },
  { id: "2.39:1", label: "2.39:1", ratio: 2.39 },
];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v: number) => clamp(v, 0, 1);

function snapTo(v: number, tol: number): number {
  let best = v;
  let bestD = tol;
  for (const g of GUIDES) {
    const d = Math.abs(v - g);
    if (d < bestD) {
      bestD = d;
      best = g;
    }
  }
  return best;
}

type DragOpts = {
  /** Width/height ratio expressed in *normalised* units, or null for free. */
  ratioN: number | null;
  center: boolean;
  snap: boolean;
  tolX: number;
  tolY: number;
  minW: number;
  minH: number;
};

/**
 * One frame of a drag. Pure, so the keyboard nudges reuse it by feeding it a
 * synthetic delta — the arrow keys and the mouse cannot drift apart.
 */
function applyDrag(start: Crop, grip: Grip, dx: number, dy: number, o: DragOpts): Crop {
  if (grip === "move") {
    let x = start.x + dx;
    let y = start.y + dy;
    if (o.snap) {
      const lx = snapTo(x, o.tolX);
      const rx = snapTo(x + start.w, o.tolX) - start.w;
      x = Math.abs(lx - x) <= Math.abs(rx - x) ? lx : rx;
      const ty = snapTo(y, o.tolY);
      const by = snapTo(y + start.h, o.tolY) - start.h;
      y = Math.abs(ty - y) <= Math.abs(by - y) ? ty : by;
    }
    return {
      x: clamp(x, 0, Math.max(0, 1 - start.w)),
      y: clamp(y, 0, Math.max(0, 1 - start.h)),
      w: start.w,
      h: start.h,
    };
  }

  const west = grip.includes("w");
  const east = grip.includes("e");
  const north = grip.startsWith("n");
  const south = grip.startsWith("s");
  const cx = start.x + start.w / 2;
  const cy = start.y + start.h / 2;

  let l = west ? start.x + dx : start.x;
  let r = east ? start.x + start.w + dx : start.x + start.w;
  let t = north ? start.y + dy : start.y;
  let b = south ? start.y + start.h + dy : start.y + start.h;

  if (o.snap) {
    if (west) l = snapTo(l, o.tolX);
    if (east) r = snapTo(r, o.tolX);
    if (north) t = snapTo(t, o.tolY);
    if (south) b = snapTo(b, o.tolY);
  }

  // Alt/option resizes about the centre, which is what you want when you are
  // framing a subject rather than trimming an edge.
  if (o.center) {
    if (west) r = 2 * cx - l;
    if (east) l = 2 * cx - r;
    if (north) b = 2 * cy - t;
    if (south) t = 2 * cy - b;
  }

  l = clamp01(l);
  r = clamp01(r);
  t = clamp01(t);
  b = clamp01(b);

  let w = Math.max(o.minW, r - l);
  let h = Math.max(o.minH, b - t);

  if (o.ratioN) {
    if (grip === "n" || grip === "s") w = h * o.ratioN;
    else h = w / o.ratioN;
    if (w > 1) {
      w = 1;
      h = w / o.ratioN;
    }
    if (h > 1) {
      h = 1;
      w = h * o.ratioN;
    }
  }

  // Anchor: the edge you are not dragging stays put; an axis you are not
  // dragging at all grows about its own centre.
  let nx: number;
  let ny: number;
  if (o.center) {
    nx = cx - w / 2;
    ny = cy - h / 2;
  } else {
    nx = west ? r - w : east ? l : cx - w / 2;
    ny = north ? b - h : south ? t : cy - h / 2;
  }

  return {
    x: clamp(nx, 0, Math.max(0, 1 - w)),
    y: clamp(ny, 0, Math.max(0, 1 - h)),
    w,
    h,
  };
}

/** Largest rectangle of `ratio` (w/h, normalised) centred in the frame. */
function maxRect(ratioN: number): Crop {
  let w = 1;
  let h = w / ratioN;
  if (h > 1) {
    h = 1;
    w = h * ratioN;
  }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

const CURSORS: Record<Grip, string> = {
  nw: "nwse-resize",
  n: "ns-resize",
  ne: "nesw-resize",
  e: "ew-resize",
  se: "nwse-resize",
  s: "ns-resize",
  sw: "nesw-resize",
  w: "ew-resize",
  move: "move",
};

export default function CropOverlay({
  api,
  clip,
  width,
  height,
}: {
  api: Editor;
  clip: Clip;
  width: number;
  height: number;
}) {
  const asset = api.project.assets.find((a) => a.id === clip.assetId);
  const AW = asset && asset.width > 0 ? asset.width : api.project.width;
  const AH = asset && asset.height > 0 ? asset.height : api.project.height;

  const crop = api.cropDraft ?? FULL_CROP;
  const [ratioId, setRatioId] = useState("free");
  const [customW, setCustomW] = useState(16);
  const [customH, setCustomH] = useState(9);
  const [golden, setGolden] = useState(false);
  const [dragging, setDragging] = useState<Grip | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ grip: Grip; px: number; py: number; start: Crop } | null>(null);

  /* The clip is drawn contain-fitted into the monitor, so the source frame
     occupies this rectangle of it — every pixel below is measured from here. */
  const fit = useMemo(() => {
    const aAspect = AH > 0 ? AW / AH : 16 / 9;
    const fAspect = height > 0 ? width / height : aAspect;
    const w = aAspect > fAspect ? width : height * aAspect;
    const h = aAspect > fAspect ? width / aAspect : height;
    return { x: (width - w) / 2, y: (height - h) / 2, w, h };
  }, [AW, AH, width, height]);

  /** Pixel ratio (w/h) currently locked, or null. */
  const pixelRatio = useMemo(() => {
    if (ratioId === "free") return null;
    if (ratioId === "original") return AH > 0 ? AW / AH : null;
    if (ratioId === "custom") {
      return customW > 0 && customH > 0 ? customW / customH : null;
    }
    return RATIOS.find((r) => r.id === ratioId)?.ratio ?? null;
  }, [AH, AW, customH, customW, ratioId]);

  /** The same ratio in normalised units, which is what the maths needs. */
  const ratioN = pixelRatio === null ? null : (pixelRatio * AH) / AW;

  useEffect(() => {
    api.setCropRatio(pixelRatio);
    // Only when the lock changes; `api` identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pixelRatio]);

  const opts = useCallback(
    (center: boolean, snap: boolean): DragOpts => ({
      ratioN,
      center,
      snap,
      tolX: fit.w > 0 ? SNAP_PX / fit.w : 0.01,
      tolY: fit.h > 0 ? SNAP_PX / fit.h : 0.01,
      minW: Math.max(0.02, MIN_PX / Math.max(1, AW)),
      minH: Math.max(0.02, MIN_PX / Math.max(1, AH)),
    }),
    [AH, AW, fit.h, fit.w, ratioN],
  );

  const setCrop = api.setCropDraft;

  /** Re-fit the box the moment a ratio is locked, as every editor does. */
  const chooseRatio = useCallback(
    (id: string) => {
      setRatioId(id);
      const option = RATIOS.find((r) => r.id === id);
      let px: number | null = null;
      if (id === "original") px = AH > 0 ? AW / AH : null;
      else if (id === "custom") px = customW > 0 && customH > 0 ? customW / customH : null;
      else px = option?.ratio ?? null;
      if (px === null) return;
      const rn = (px * AH) / AW;
      // Keep the current centre, keep the larger dimension, fix the other.
      const cx = crop.x + crop.w / 2;
      const cy = crop.y + crop.h / 2;
      let w = crop.w;
      let h = w / rn;
      if (h > 1) {
        h = 1;
        w = h * rn;
      }
      if (w > 1) {
        w = 1;
        h = w / rn;
      }
      setCrop({
        x: clamp(cx - w / 2, 0, Math.max(0, 1 - w)),
        y: clamp(cy - h / 2, 0, Math.max(0, 1 - h)),
        w,
        h,
      });
    },
    [AH, AW, crop.h, crop.w, crop.x, crop.y, customH, customW, setCrop],
  );

  /* ---------- pointer ---------- */

  // One handler for all nine grips, read off `data-grip`, because a factory
  // that returns a closure per handle rebuilds nine functions every frame of
  // a drag.
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const grip = e.currentTarget.dataset.grip as Grip | undefined;
    if (!grip) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { grip, px: e.clientX, py: e.clientY, start: { ...crop } };
    setDragging(grip);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || fit.w <= 0 || fit.h <= 0) return;
    e.preventDefault();
    const dx = (e.clientX - d.px) / fit.w;
    const dy = (e.clientY - d.py) / fit.h;
    setCrop(applyDrag(d.start, d.grip, dx, dy, opts(e.altKey, !e.shiftKey)));
  };

  const endDrag = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const el = e.currentTarget as Element;
    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    drag.current = null;
    setDragging(null);
    // One undo entry for the whole drag, not sixty.
    api.commit(`crop-${clip.id}`);
  };

  /* ---------- keyboard ---------- */

  const nudge = useCallback(
    (grip: Grip, ax: number, ay: number, big: boolean) => {
      const step = (big ? 10 : 1) / Math.max(1, fit.w);
      const stepY = (big ? 10 : 1) / Math.max(1, fit.h);
      setCrop(applyDrag({ ...crop }, grip, ax * step, ay * stepY, opts(false, false)));
    },
    [crop, fit.h, fit.w, opts, setCrop],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const focusedGrip = (target?.dataset?.grip as Grip | undefined) ?? "move";
    const big = e.shiftKey;
    let ax = 0;
    let ay = 0;
    if (e.key === "ArrowLeft") ax = -1;
    else if (e.key === "ArrowRight") ax = 1;
    else if (e.key === "ArrowUp") ay = -1;
    else if (e.key === "ArrowDown") ay = 1;
    else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      api.applyCrop();
      return;
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      api.cancelCrop();
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    nudge(focusedGrip, ax, ay, big);
    api.commit(`crop-key-${clip.id}`);
  };

  /* ---------- presets ---------- */

  const projectRatioN = useMemo(
    () => (api.project.height > 0 ? ((api.project.width / api.project.height) * AH) / AW : 1),
    [AH, AW, api.project.height, api.project.width],
  );

  const fillFrame = () => {
    setRatioId("free");
    setCrop(maxRect(projectRatioN));
    api.commit(`crop-${clip.id}`);
  };
  const fitWhole = () => {
    setRatioId("free");
    setCrop({ ...FULL_CROP });
    api.commit(`crop-${clip.id}`);
  };
  const safeArea = () => {
    setCrop({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    api.commit(`crop-${clip.id}`);
  };
  const matchOutput = () => {
    const w = Math.round(crop.w * AW);
    const h = Math.round(crop.h * AH);
    if (w < 16 || h < 16) return;
    api.edit(
      (p) => ({ ...p, width: w - (w % 2), height: h - (h % 2) }),
      `match-output-${Date.now()}`,
    );
    api.toast(`Output set to ${w - (w % 2)} × ${h - (h % 2)}`);
  };

  /* ---------- geometry in CSS pixels ---------- */

  const rx = fit.x + crop.x * fit.w;
  const ry = fit.y + crop.y * fit.h;
  const rw = crop.w * fit.w;
  const rh = crop.h * fit.h;

  const srcW = Math.round(crop.w * AW);
  const srcH = Math.round(crop.h * AH);
  const upscaling = srcW < api.project.width || srcH < api.project.height;

  const snapped = useMemo(() => {
    if (!dragging) return [] as Array<{ axis: "x" | "y"; at: number }>;
    const hits: Array<{ axis: "x" | "y"; at: number }> = [];
    const near = (v: number) => GUIDES.find((g) => Math.abs(g - v) < 1e-4);
    for (const [axis, v] of [
      ["x", crop.x],
      ["x", crop.x + crop.w],
      ["y", crop.y],
      ["y", crop.y + crop.h],
    ] as Array<["x" | "y", number]>) {
      const g = near(v);
      if (g !== undefined) hits.push({ axis, at: g });
    }
    return hits;
  }, [crop.h, crop.w, crop.x, crop.y, dragging]);

  const thirds = [1 / 3, 2 / 3];
  const goldenStops = [0.382, 0.618];
  const guideStops = golden ? goldenStops : thirds;

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label="Crop the clip"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="absolute inset-0 touch-none outline-none"
      style={{ cursor: dragging ? CURSORS[dragging] : "default" }}
    >
      {/* the crop box, with the scrim painted by its own outer shadow */}
      <div
        className="absolute"
        style={{
          left: rx,
          top: ry,
          width: Math.max(1, rw),
          height: Math.max(1, rh),
          boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)",
          outline: "1.5px solid var(--color-green-on-shell)",
        }}
      >
        {/* move region */}
        <button
          type="button"
          data-grip="move"
          aria-label="Move the crop. Arrow keys nudge, shift for ten pixels."
          onPointerDown={onPointerDown}
          className="absolute inset-0 h-full w-full cursor-move bg-transparent"
        />

        {/* guides */}
        {(dragging || golden) && (
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {guideStops.map((g) => (
              <line
                key={`v${g}`}
                x1={g * 100}
                y1="0"
                x2={g * 100}
                y2="100"
                stroke="rgba(255,255,255,0.45)"
                strokeWidth="0.3"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {guideStops.map((g) => (
              <line
                key={`h${g}`}
                x1="0"
                y1={g * 100}
                x2="100"
                y2={g * 100}
                stroke="rgba(255,255,255,0.45)"
                strokeWidth="0.3"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <line x1="50" y1="46" x2="50" y2="54" stroke="rgba(255,255,255,0.8)" strokeWidth="0.4" vectorEffect="non-scaling-stroke" />
            <line x1="46" y1="50" x2="54" y2="50" stroke="rgba(255,255,255,0.8)" strokeWidth="0.4" vectorEffect="non-scaling-stroke" />
          </svg>
        )}

        {/* corner brackets and edge bars — the thing you aim at carries the colour */}
        {HANDLES.map((h) => {
          const corner = h.length === 2;
          const left = h.includes("w") ? 0 : h.includes("e") ? rw : rw / 2;
          const top = h.startsWith("n") ? 0 : h.startsWith("s") ? rh : rh / 2;
          const size = corner ? 22 : Math.max(16, Math.min(34, (h === "n" || h === "s" ? rw : rh) / 3));
          const barW = corner ? size : h === "n" || h === "s" ? size : 8;
          const barH = corner ? size : h === "n" || h === "s" ? 8 : size;
          return (
            <button
              key={h}
              type="button"
              data-grip={h}
              aria-label={`Resize from the ${h} handle`}
              onPointerDown={onPointerDown}
              style={{
                left: left - barW / 2,
                top: top - barH / 2,
                width: barW,
                height: barH,
                cursor: CURSORS[h],
              }}
              className="absolute grid place-items-center rounded-[3px] focus-visible:ring-2 focus-visible:ring-focus-on-shell"
            >
              <span
                aria-hidden="true"
                className="block rounded-[2px] bg-green-on-shell shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
                style={
                  corner
                    ? { width: 14, height: 14, clipPath: cornerClip(h) }
                    : h === "n" || h === "s"
                      ? { width: barW - 6, height: 4 }
                      : { width: 4, height: barH - 6 }
                }
              />
            </button>
          );
        })}
      </div>

      {/* snap indicators, drawn across the whole source frame */}
      {snapped.map((s, i) => (
        <div
          key={`${s.axis}${s.at}${i}`}
          aria-hidden="true"
          className="pointer-events-none absolute bg-mint/80"
          style={
            s.axis === "x"
              ? { left: fit.x + s.at * fit.w, top: fit.y, width: 1, height: fit.h }
              : { left: fit.x, top: fit.y + s.at * fit.h, width: fit.w, height: 1 }
          }
        />
      ))}

      {/* toolbar */}
      <div className="pointer-events-auto absolute left-1/2 top-2 flex max-w-[min(94%,56rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-[10px] bg-shell-2/95 px-2 py-1.5 text-[0.75rem] ring-1 ring-shell-line backdrop-blur">
        {RATIOS.map((r) => (
          <Pill
            key={r.id}
            active={ratioId === r.id}
            onClick={() => chooseRatio(r.id)}
            title={`Lock the crop to ${r.label}`}
          >
            {r.label}
          </Pill>
        ))}
        <Pill active={ratioId === "custom"} onClick={() => chooseRatio("custom")} title="Lock to a ratio you type">
          Custom
        </Pill>
        {ratioId === "custom" && (
          <span className="flex items-center gap-1">
            <NumberBox label="Custom width ratio" value={customW} onChange={setCustomW} />
            <span className="text-shell-text">:</span>
            <NumberBox label="Custom height ratio" value={customH} onChange={setCustomH} />
          </span>
        )}
        <span className="mx-1 h-5 w-px bg-shell-line" aria-hidden="true" />
        <Pill onClick={fillFrame} title="Crop to the project's own aspect, as large as it will go">
          Fill frame
        </Pill>
        <Pill onClick={fitWhole} title="Use the whole source frame">
          Fit
        </Pill>
        <Pill onClick={safeArea} title="Crop to the 90% title-safe area">
          Safe area
        </Pill>
        <Pill
          onClick={() => {
            setRatioId("free");
            setCrop({ ...FULL_CROP });
            api.commit(`crop-${clip.id}`);
          }}
          title="Clear the crop"
        >
          Reset
        </Pill>
        <Pill active={golden} onClick={() => setGolden((v) => !v)} title="Golden-ratio guides instead of thirds">
          φ
        </Pill>
      </div>

      {/* readout and actions */}
      <div className="pointer-events-auto absolute bottom-2 left-1/2 flex max-w-[min(94%,46rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-[10px] bg-shell-2/95 px-2.5 py-1.5 ring-1 ring-shell-line backdrop-blur">
        <span className="font-mono text-[0.75rem] tabular-nums text-shell-ink" aria-live="polite">
          {srcW} × {srcH}
          <span className="text-shell-text"> from {AW} × {AH}</span>
        </span>
        {upscaling && (
          <span className="rounded-full bg-coral-dim px-2 py-0.5 text-[0.6875rem] text-coral">
            Below {api.project.width} × {api.project.height} — this will be upscaled
          </span>
        )}
        <button
          type="button"
          onClick={matchOutput}
          className="h-7 rounded-full px-2.5 text-[0.75rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
        >
          Match output
        </button>
        <button
          type="button"
          onClick={api.cancelCrop}
          className="h-7 rounded-full px-2.5 text-[0.75rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={api.applyCrop}
          className="h-7 rounded-full bg-green px-3.5 text-[0.75rem] font-semibold text-green-ink hover:bg-green-bright"
        >
          Apply crop
        </button>
      </div>
    </div>
  );
}

/** An L-shaped bracket, so a corner grip reads as a corner. */
function cornerClip(h: Handle): string {
  const thick = 30;
  switch (h) {
    case "nw":
      return `polygon(0 0, 100% 0, 100% ${thick}%, ${thick}% ${thick}%, ${thick}% 100%, 0 100%)`;
    case "ne":
      return `polygon(0 0, 100% 0, 100% 100%, ${100 - thick}% 100%, ${100 - thick}% ${thick}%, 0 ${thick}%)`;
    case "sw":
      return `polygon(0 0, ${thick}% 0, ${thick}% ${100 - thick}%, 100% ${100 - thick}%, 100% 100%, 0 100%)`;
    default:
      return `polygon(100% 0, 100% 100%, 0 100%, 0 ${100 - thick}%, ${100 - thick}% ${100 - thick}%, ${100 - thick}% 0)`;
  }
}

function Pill({
  children,
  active,
  onClick,
  title,
}: {
  children: React.ReactNode;
  active?: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      aria-pressed={active}
      className={`h-7 shrink-0 rounded-full px-2.5 text-[0.75rem] transition-colors ${
        active
          ? "bg-green-on-shell font-semibold text-shell"
          : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}

function NumberBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <input
      type="number"
      min={1}
      max={999}
      value={value}
      aria-label={label}
      onChange={(e) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n) && n > 0) onChange(Math.min(999, Math.round(n)));
      }}
      className="h-7 w-14 rounded-[6px] border border-shell-line bg-shell-3 px-1.5 text-center font-mono text-[0.75rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell"
    />
  );
}
