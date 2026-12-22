"use client";

import { useEffect, useRef, useState } from "react";
import type { Clip, Track } from "@/video/types";
import { clipDuration } from "@/video/types";
import { Icon } from "../editor/ui";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { assetOf, fmtDuration } from "./util";

/**
 * One clip on the timeline.
 *
 * Two decisions worth writing down. First, the filmstrip and the waveform are
 * painted into a canvas that covers only the part of the clip currently on
 * screen: a two-hour clip at 200 px/s is wider than any canvas a browser will
 * allocate, and tiling hundreds of <img> nodes is worse. Second, the component
 * starts drags but never finishes them — it hands the pointer to `Timeline`,
 * which owns cross-track movement, snapping and the single undo entry. A clip
 * that resolved its own drag could not drop onto its neighbour's lane.
 */

export type ClipDragMode = "move" | "trim-in" | "trim-out" | "fade-in" | "fade-out";

/** Decoded posters, shared by every clip that uses the asset. */
const posterCache = new Map<string, ImageBitmap | "pending" | "failed">();
const posterWaiters = new Set<() => void>();

function usePoster(url: string | null): ImageBitmap | null {
  const [, force] = useState(0);
  useEffect(() => {
    if (!url) return;
    const hit = posterCache.get(url);
    if (hit && hit !== "pending") return;
    if (hit === "pending") {
      const w = () => force((n) => n + 1);
      posterWaiters.add(w);
      return () => void posterWaiters.delete(w);
    }
    posterCache.set(url, "pending");
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(url);
        const blob = await res.blob();
        const bmp = await createImageBitmap(blob);
        if (cancelled) {
          bmp.close();
          return;
        }
        posterCache.set(url, bmp);
      } catch {
        posterCache.set(url, "failed");
      }
      for (const w of posterWaiters) w();
      force((n) => n + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);
  if (!url) return null;
  const hit = posterCache.get(url);
  return hit && hit !== "pending" && hit !== "failed" ? hit : null;
}

/** Canvases wider than this are refused by some browsers; stay well under. */
const MAX_CANVAS = 4096;

export default function ClipBlock({
  api,
  clip,
  track,
  left,
  width,
  height,
  selected,
  viewLeft,
  viewRight,
  onDragStart,
  onMenu,
}: {
  api: EditorApi;
  clip: Clip;
  track: Track;
  /** Pixel offset of the clip inside the lane. */
  left: number;
  width: number;
  height: number;
  selected: boolean;
  /** Visible lane window, in lane pixels. */
  viewLeft: number;
  viewRight: number;
  onDragStart: (e: React.PointerEvent, clip: Clip, mode: ClipDragMode) => void;
  onMenu: (clip: Clip, at: { x: number; y: number }) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(clip.name);
  const asset = assetOf(api.project, clip.assetId);
  const poster = usePoster(asset?.poster ?? null);
  const waveform = api.waveforms.get(clip.assetId) ?? null;
  const isAudioLane = track.kind === "audio";
  const length = clipDuration(clip);

  // The slice of the clip that is actually on screen, in clip-local pixels.
  const sliceLeft = Math.max(0, Math.floor(viewLeft - left));
  const sliceRight = Math.min(width, Math.ceil(viewRight - left));
  const sliceWidth = Math.min(MAX_CANVAS, Math.max(0, sliceRight - sliceLeft));

  /* ---- filmstrip + waveform ---------------------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || sliceWidth <= 0 || height <= 0) return;
    let frame = 0;
    frame = requestAnimationFrame(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(sliceWidth));
      const h = Math.max(1, Math.round(height));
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

      const showStrip = !isAudioLane && poster && asset && asset.hasVideo;
      const stripH = showStrip && waveform && asset?.hasAudio ? Math.round(h * 0.62) : h;

      if (showStrip && poster) {
        const ratio = poster.width / Math.max(1, poster.height);
        const tileW = Math.max(18, Math.round(stripH * ratio));
        // Align tiles to the clip's own origin so they do not crawl as the
        // view scrolls.
        const first = Math.floor(sliceLeft / tileW) * tileW;
        ctx.globalAlpha = 0.9;
        for (let x = first; x < sliceLeft + w; x += tileW) {
          ctx.drawImage(poster, x - sliceLeft, 0, tileW, stripH);
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = "rgba(10,9,15,0.28)";
        ctx.fillRect(0, 0, w, stripH);
      } else if (!isAudioLane) {
        ctx.fillStyle = "rgba(255,255,255,0.05)";
        ctx.fillRect(0, 0, w, stripH);
      }

      if (waveform && waveform.length > 1 && (isAudioLane || asset?.hasAudio)) {
        const top = showStrip ? stripH : 0;
        const waveH = h - top;
        const mid = top + waveH / 2;
        const srcDur = asset?.duration && asset.duration > 0 ? asset.duration : Math.max(0.001, length);
        ctx.fillStyle = isAudioLane ? "rgba(181,169,249,0.85)" : "rgba(255,255,255,0.55)";
        for (let px = 0; px < w; px++) {
          const frac = (sliceLeft + px) / Math.max(1, width);
          const mediaT = clip.inPoint + frac * (clip.outPoint - clip.inPoint);
          const idx = Math.floor((mediaT / srcDur) * waveform.length);
          const peak = Math.abs(waveform[Math.min(waveform.length - 1, Math.max(0, idx))] ?? 0);
          const bar = Math.max(1, peak * (waveH * 0.46));
          ctx.fillRect(px, mid - bar, 1, bar * 2);
        }
      }

      // Fade ramps, drawn as the triangles an editor expects.
      const pxPerSec = width / Math.max(0.0001, length);
      const fadeIn = (isAudioLane ? clip.audioFadeIn : clip.fadeIn) * pxPerSec;
      const fadeOut = (isAudioLane ? clip.audioFadeOut : clip.fadeOut) * pxPerSec;
      ctx.fillStyle = "rgba(8,7,12,0.62)";
      if (fadeIn > 1) {
        ctx.beginPath();
        ctx.moveTo(-sliceLeft, 0);
        ctx.lineTo(-sliceLeft + fadeIn, 0);
        ctx.lineTo(-sliceLeft, h);
        ctx.closePath();
        ctx.fill();
      }
      if (fadeOut > 1) {
        const r = width - sliceLeft;
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(r - fadeOut, 0);
        ctx.lineTo(r, h);
        ctx.closePath();
        ctx.fill();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [
    sliceLeft,
    sliceWidth,
    width,
    height,
    poster,
    waveform,
    isAudioLane,
    asset,
    length,
    clip.inPoint,
    clip.outPoint,
    clip.fadeIn,
    clip.fadeOut,
    clip.audioFadeIn,
    clip.audioFadeOut,
  ]);

  /* ---- interaction -------------------------------------------------- */

  function commitRename() {
    setRenaming(false);
    const name = draftName.trim();
    if (!name || name === clip.name) return;
    api.edit(
      (p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, name } : c)) }),
      "Rename clip",
    );
  }

  function nudge(frames: number) {
    const fps = api.project.frameRate > 0 ? api.project.frameRate : 30;
    const delta = frames / fps;
    api.edit(
      (p) => ({
        ...p,
        clips: p.clips.map((c) =>
          c.id === clip.id ? { ...c, start: Math.max(0, c.start + delta) } : c,
        ),
      }),
      "Move clip",
    );
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (clip.locked) return;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      nudge(-step);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      nudge(step);
    } else if (e.key === "F2") {
      e.preventDefault();
      setDraftName(clip.name);
      setRenaming(true);
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      onMenu(clip, { x: box.left + 24, y: box.bottom });
    }
  };

  // A clip paints its own dark fill, whatever the chrome around it does: a
  // filmstrip and a waveform need a dark bed to read against. Everything drawn
  // on top of it — the name plate, the fade grips, the badge pills — therefore
  // stays light-on-dark even though the panels around the timeline are light.
  const tint = isAudioLane
    ? "from-[#2a2440] to-[#201c33]"
    : clip.hidden
      ? "from-[#24242e] to-[#1e1e28]"
      : "from-[#2c2b3c] to-[#232232]";

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${clip.name}, ${fmtDuration(length)}${selected ? ", selected" : ""}${clip.locked ? ", locked" : ""}`}
      aria-pressed={selected}
      data-clip-id={clip.id}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        if (e.button === 2) return;
        onDragStart(e, clip, "move");
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(clip, { x: e.clientX, y: e.clientY });
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraftName(clip.name);
        setRenaming(true);
      }}
      className={`group absolute top-0 select-none overflow-hidden rounded-[7px] bg-gradient-to-b ${tint} outline-none transition-shadow ${
        selected
          ? "z-10 ring-2 ring-green-on-shell"
          : "ring-1 ring-shell-line hover:ring-green-on-shell/50"
      } ${clip.locked ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing"} ${
        clip.hidden ? "opacity-45" : ""
      } focus-visible:ring-2 focus-visible:ring-focus-on-shell`}
      style={{ left, width: Math.max(2, width), height }}
    >
      {sliceWidth > 0 && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-0"
          style={{ left: sliceLeft }}
        />
      )}

      {/* Name plate. Sticks to the left of the visible slice so a long clip
          keeps its label on screen while you scroll along it. */}
      <div
        className="pointer-events-none absolute top-0 flex max-w-full items-center gap-1 px-1.5 py-[3px] text-[0.6875rem] font-semibold leading-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]"
        style={{ left: Math.min(Math.max(0, sliceLeft), Math.max(0, width - 40)) }}
      >
        {clip.locked && <Icon.Lock />}
        {clip.transition && clip.transition.kind !== "none" && (
          <span className="pointer-events-auto inline-flex items-center gap-1 rounded-[4px] bg-green-on-shell/90 px-1 text-[0.625rem] font-bold text-shell">
            <VIcon.Transition size={10} />
            {clip.transition.duration.toFixed(1)}s
          </span>
        )}
        {clip.muted && <VIcon.VolumeOff size={11} />}
        {clip.speed !== 1 && (
          <span className="rounded-[4px] bg-black/55 px-1 text-[0.625rem]">{clip.speed}×</span>
        )}
        {clip.reversed && <span className="rounded-[4px] bg-black/55 px-1 text-[0.625rem]">rev</span>}
        {width > 56 && <span className="truncate">{clip.name}</span>}
      </div>

      {renaming && (
        <input
          autoFocus
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={commitRename}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          aria-label="Clip name"
          className="absolute left-1 top-1 z-20 w-[calc(100%-0.5rem)] rounded-[4px] border border-green-on-shell bg-shell px-1 py-0.5 text-[0.6875rem] text-shell-ink outline-none"
        />
      )}

      {!clip.locked && (
        <>
          {/* Trim handles. */}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Trim the start of this clip"
            onPointerDown={(e) => {
              e.stopPropagation();
              onDragStart(e, clip, "trim-in");
            }}
            className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-green-on-shell/0 transition-colors hover:bg-green-on-shell/70"
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label="Trim the end of this clip"
            onPointerDown={(e) => {
              e.stopPropagation();
              onDragStart(e, clip, "trim-out");
            }}
            className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-green-on-shell/0 transition-colors hover:bg-green-on-shell/70"
          />
          {/* Fade handles, top corners. `pointer-coarse` keeps these and the
              clip menu reachable on a touch screen, where there is no hover
              to reveal them at all. */}
          {width > 44 && (
            <>
              <button
                type="button"
                tabIndex={-1}
                aria-label="Fade in"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onDragStart(e, clip, "fade-in");
                }}
                className="absolute top-[3px] h-2.5 w-2.5 -translate-x-1/2 rotate-45 cursor-ew-resize rounded-[2px] bg-white/70 opacity-0 transition-opacity hover:bg-white group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
                style={{
                  left:
                    Math.max(0, (isAudioLane ? clip.audioFadeIn : clip.fadeIn)) *
                      (width / Math.max(0.0001, length)) +
                    6,
                }}
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label="Fade out"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onDragStart(e, clip, "fade-out");
                }}
                className="absolute top-[3px] h-2.5 w-2.5 translate-x-1/2 rotate-45 cursor-ew-resize rounded-[2px] bg-white/70 opacity-0 transition-opacity hover:bg-white group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
                style={{
                  right:
                    Math.max(0, (isAudioLane ? clip.audioFadeOut : clip.fadeOut)) *
                      (width / Math.max(0.0001, length)) +
                    6,
                }}
              />
            </>
          )}
        </>
      )}

      {/* Keyboard-reachable menu. */}
      {width > 44 && (
        <button
          type="button"
          aria-label={`Actions for ${clip.name}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            onMenu(clip, { x: box.left, y: box.bottom + 2 });
          }}
          className="absolute bottom-0 right-0 grid h-5 w-6 place-items-center rounded-tl-[6px] bg-black/55 text-white/80 opacity-0 transition-opacity hover:text-white focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
        >
          <VIcon.More size={13} />
        </button>
      )}
    </div>
  );
}
