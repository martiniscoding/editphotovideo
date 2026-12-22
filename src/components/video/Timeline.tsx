"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as T from "@/video/timeline";
import type { Clip, Project, Track, TransitionKind } from "@/video/types";
import { NEUTRAL_COLOR, clipDuration, clipEnd } from "@/video/types";
import { BarButton, Icon } from "../editor/ui";
import ClipBlock, { type ClipDragMode } from "./ClipBlock";
import { ToolbarToggle, TrackHeader } from "./TrackHeader";
import Ruler from "./Ruler";
import { ClipMenu, SpeedSheet, type MenuAction } from "./TimelineMenu";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import {
  addTrack,
  clamp,
  detachAudio,
  duplicateClips,
  fmtTimecode,
  patchClips,
  appendAsset,
  totalDuration,
} from "./util";

/**
 * The multi-track timeline.
 *
 * The decision everything else hangs off: a drag never touches the live
 * project incrementally. On pointerdown we snapshot the project, and every
 * pointermove recomputes the whole drag from that snapshot through
 * `api.preview`. That makes a drag idempotent — you can throw a hundred moves
 * a second at it without the edits compounding — and it leaves exactly one
 * undo entry, pushed by `api.commit` on release.
 *
 * Virtualisation: only clips intersecting the visible window are mounted, and
 * each clip paints a canvas no wider than the window. A 200-clip, two-hour
 * project therefore mounts a couple of dozen nodes, not two hundred.
 */

const HEADER_W = 164;
const RULER_H = 30;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 600;
const SNAP_PX = 8;

type DragState = {
  mode: ClipDragMode | "marquee";
  pointerId: number;
  clipIds: string[];
  startX: number;
  startY: number;
  startRow: number;
  base: Project;
  moved: boolean;
  additive: boolean;
};

export default function Timeline({ api }: { api: EditorApi }) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const lanesRef = useRef<HTMLDivElement | null>(null);
  // The window-level pointer handlers are registered once; they read the
  // latest api through this ref rather than being torn down every render.
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  });

  const [viewW, setViewW] = useState(900);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [menu, setMenu] = useState<{ clip: Clip; x: number; y: number } | null>(null);
  const [speedFor, setSpeedFor] = useState<string | null>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dropRow, setDropRow] = useState<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const shiftRef = useRef(false);

  const { project, zoom } = api;
  const duration = Math.max(project.duration, totalDuration(project));
  const laneW = Math.max(viewW - HEADER_W, 240);
  const contentW = Math.max(laneW, duration * zoom + 480);

  const rows = useMemo(() => {
    const out: Array<{ track: Track; top: number; height: number }> = [];
    for (const t of project.tracks) {
      const prev = out[out.length - 1];
      out.push({
        track: t,
        top: prev ? prev.top + prev.height + 4 : 0,
        height: Math.max(36, t.height),
      });
    }
    return out;
  }, [project.tracks]);
  const lanesH = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;

  const selectedIds = useMemo(
    () => new Set(api.selection.kind === "clip" ? api.selection.ids : []),
    [api.selection],
  );

  /* ---- view plumbing ------------------------------------------------ */

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      shiftRef.current = e.shiftKey;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  }, []);

  // Keep the playhead in view while playing, without fighting a user scroll.
  useEffect(() => {
    if (!api.playing) return;
    const el = scrollerRef.current;
    if (!el) return;
    const px = api.time * zoom;
    if (px < el.scrollLeft + 40 || px > el.scrollLeft + laneW - 80) {
      el.scrollLeft = Math.max(0, px - laneW * 0.35);
    }
  }, [api.time, api.playing, zoom, laneW]);

  const viewLeft = scrollLeft;
  const viewRight = scrollLeft + laneW;

  const setZoomAt = useCallback(
    (next: number, anchorPx: number) => {
      const el = scrollerRef.current;
      const z = clamp(next, MIN_ZOOM, MAX_ZOOM);
      const t = (scrollLeft + anchorPx) / Math.max(MIN_ZOOM, zoom);
      api.setZoom(z);
      requestAnimationFrame(() => {
        if (el) el.scrollLeft = Math.max(0, t * z - anchorPx);
      });
    },
    [api, scrollLeft, zoom],
  );

  const zoomToFit = useCallback(() => {
    const z = clamp(laneW / Math.max(1, duration + 1), MIN_ZOOM, MAX_ZOOM);
    api.setZoom(z);
    const el = scrollerRef.current;
    if (el) el.scrollLeft = 0;
  }, [api, duration, laneW]);

  const onWheel = (e: React.WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const rect = lanesRef.current?.getBoundingClientRect();
    const anchor = rect ? e.clientX - rect.left : laneW / 2;
    setZoomAt(zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), anchor);
  };

  /* ---- geometry helpers --------------------------------------------- */

  const rowAtClientY = useCallback(
    (clientY: number): number => {
      const el = lanesRef.current;
      if (!el) return 0;
      const y = clientY - el.getBoundingClientRect().top;
      for (let i = 0; i < rows.length; i++) {
        if (y < rows[i].top + rows[i].height + 2) return i;
      }
      return Math.max(0, rows.length - 1);
    },
    [rows],
  );

  /** Snaps `t`, ignoring the clips being dragged. Returns the snapped time. */
  const snapTime = useCallback(
    (base: Project, t: number, tol: number, ignore: string[], playhead: number): number => {
      const candidates = T.snapCandidates(base, { playhead, excludeClipIds: ignore });
      return T.snapTime(base, t, candidates, tol).t;
    },
    [],
  );

  /* ---- dragging ------------------------------------------------------ */

  const beginDrag = useCallback(
    (e: React.PointerEvent, clip: Clip, mode: ClipDragMode) => {
      const a = apiRef.current;
      if (clip.locked || e.button !== 0) return;
      const target = e.currentTarget as HTMLElement;
      target.setPointerCapture(e.pointerId);
      e.stopPropagation();

      const already = a.selection.kind === "clip" && a.selection.ids.includes(clip.id);
      const additive = e.shiftKey || e.metaKey || e.ctrlKey;
      let ids: string[];
      if (additive) {
        const base = a.selection.kind === "clip" ? a.selection.ids : [];
        ids = already ? base.filter((i) => i !== clip.id) : [...base, clip.id];
        a.select(ids.length ? { kind: "clip", ids } : { kind: "none" });
        return; // shift-click toggles; it does not start a drag
      }
      ids = already && a.selection.kind === "clip" ? a.selection.ids : [clip.id];
      a.select({ kind: "clip", ids });

      dragRef.current = {
        mode,
        pointerId: e.pointerId,
        clipIds: mode === "move" ? ids : [clip.id],
        startX: e.clientX,
        startY: e.clientY,
        startRow: rowAtClientY(e.clientY),
        base: a.project,
        moved: false,
        additive: false,
      };
    },
    [rowAtClientY],
  );

  useEffect(() => {
    function applyDrag(d: DragState, clientX: number, clientY: number): void {
      const a = apiRef.current;
      const z = Math.max(1, a.zoom);
      const dt = (clientX - d.startX) / z;
      const base = d.base;
      const tol = SNAP_PX / z;
      const snapOn = a.snapping && !shiftRef.current;
      let showSnap: number | null = null;

      if (d.mode === "move") {
        const rowDelta = rowAtClientY(clientY) - d.startRow;
        const anchor = base.clips.find((c) => c.id === d.clipIds[0]);
        let delta = dt;
        if (anchor && snapOn) {
          const rawStart = Math.max(0, anchor.start + dt);
          const rawEnd = rawStart + clipDuration(anchor);
          const sStart = snapTime(base, rawStart, tol, d.clipIds, a.time);
          const sEnd = snapTime(base, rawEnd, tol, d.clipIds, a.time);
          const dStart = Math.abs(sStart - rawStart);
          const dEnd = Math.abs(sEnd - rawEnd);
          if (dStart <= dEnd && dStart > 0) {
            delta = dt + (sStart - rawStart);
            showSnap = sStart;
          } else if (dEnd > 0) {
            delta = dt + (sEnd - rawEnd);
            showSnap = sEnd;
          }
        }
        a.preview(() => {
          let p = base;
          for (const id of d.clipIds) {
            const c = base.clips.find((x) => x.id === id);
            if (!c) continue;
            const fromIdx = base.tracks.findIndex((t) => t.id === c.trackId);
            const toIdx = clamp(fromIdx + rowDelta, 0, base.tracks.length - 1);
            const to = base.tracks[toIdx];
            const target = to && !to.locked && to.kind === (base.tracks[fromIdx]?.kind ?? to.kind) ? to.id : c.trackId;
            const start = Math.max(0, c.start + delta);
            p = T.moveClip(p, id, target, start);
          }
          return { ...p, duration: totalDuration(p) };
        });
      } else if (d.mode === "trim-in" || d.mode === "trim-out") {
        const c = base.clips.find((x) => x.id === d.clipIds[0]);
        if (!c) return;
        const edge = d.mode === "trim-in" ? c.start : clipEnd(c);
        let at = Math.max(0, edge + dt);
        if (snapOn) {
          const s = snapTime(base, at, tol, d.clipIds, a.time);
          if (s !== at) {
            showSnap = s;
            at = s;
          }
        }
        const edgeAt = at;
        a.preview(() => {
          const p = T.trimClip(base, c.id, d.mode === "trim-in" ? "in" : "out", edgeAt, a.ripple);
          return { ...p, duration: totalDuration(p) };
        });
      } else if (d.mode === "fade-in" || d.mode === "fade-out") {
        const c = base.clips.find((x) => x.id === d.clipIds[0]);
        if (!c) return;
        const track = base.tracks.find((t) => t.id === c.trackId);
        const audioLane = track?.kind === "audio";
        const length = clipDuration(c);
        const current = audioLane
          ? d.mode === "fade-in"
            ? c.audioFadeIn
            : c.audioFadeOut
          : d.mode === "fade-in"
            ? c.fadeIn
            : c.fadeOut;
        const next = clamp(current + (d.mode === "fade-in" ? dt : -dt), 0, length);
        const patch: Partial<Clip> = audioLane
          ? d.mode === "fade-in"
            ? { audioFadeIn: next }
            : { audioFadeOut: next }
          : d.mode === "fade-in"
            ? { fadeIn: next }
            : { fadeOut: next };
        a.preview(() => patchClips(base, [c.id], patch));
      } else if (d.mode === "marquee") {
        const el = lanesRef.current;
        if (!el) return;
        const box = el.getBoundingClientRect();
        const x0 = Math.min(d.startX, clientX) - box.left;
        const x1 = Math.max(d.startX, clientX) - box.left;
        const y0 = Math.min(d.startY, clientY) - box.top;
        const y1 = Math.max(d.startY, clientY) - box.top;
        setMarquee({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
        const hit: string[] = [];
        for (const row of rows) {
          if (row.top > y1 || row.top + row.height < y0) continue;
          for (const c of base.clips) {
            if (c.trackId !== row.track.id) continue;
            const cl = c.start * z;
            const cr = clipEnd(c) * z;
            if (cr >= x0 && cl <= x1) hit.push(c.id);
          }
        }
        a.select(hit.length ? { kind: "clip", ids: hit } : { kind: "none" });
      }

      setSnapLine(showSnap);
      d.moved = true;
    }

    function onMove(e: PointerEvent) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      if (!d.moved && Math.abs(e.clientX - d.startX) < 3 && Math.abs(e.clientY - d.startY) < 3) return;
      applyDrag(d, e.clientX, e.clientY);
    }

    function onUp(e: PointerEvent) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      dragRef.current = null;
      setSnapLine(null);
      setMarquee(null);
      if (!d.moved) return;
      const label =
        d.mode === "move"
          ? "Move clip"
          : d.mode === "trim-in" || d.mode === "trim-out"
            ? "Trim clip"
            : d.mode === "marquee"
              ? ""
              : "Fade";
      if (label) apiRef.current.commit(label);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [rowAtClientY, rows, snapTime]);

  const onLanePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = lanesRef.current;
    if (!el) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      mode: "marquee",
      pointerId: e.pointerId,
      clipIds: [],
      startX: e.clientX,
      startY: e.clientY,
      startRow: rowAtClientY(e.clientY),
      base: project,
      moved: false,
      additive: false,
    };
    if (!(e.shiftKey || e.metaKey)) api.select({ kind: "none" });
  };

  /* ---- actions -------------------------------------------------------- */

  const ids = api.selection.kind === "clip" ? api.selection.ids : [];

  const splitAtPlayhead = useCallback(() => {
    const a = apiRef.current;
    const at = a.time;
    const targets = a.selection.kind === "clip" && a.selection.ids.length
      ? a.selection.ids
      : a.project.clips.filter((c) => c.start < at && clipEnd(c) > at && !c.locked).map((c) => c.id);
    if (!targets.length) {
      a.toast("Nothing under the playhead to split", "bad");
      return;
    }
    a.edit((p) => {
      let next = p;
      for (const id of targets) {
        const c = next.clips.find((x) => x.id === id);
        if (!c || c.start >= at || clipEnd(c) <= at) continue;
        next = T.splitAt(next, id, at);
      }
      return { ...next, duration: totalDuration(next) };
    }, "Split clip");
  }, []);

  const deleteSelected = useCallback(
    (ripple: boolean) => {
      const a = apiRef.current;
      if (a.selection.kind !== "clip" || !a.selection.ids.length) return;
      const targets = a.selection.ids;
      a.edit((p) => {
        let next = p;
        for (const id of targets) next = T.removeClip(next, id, ripple);
        return { ...next, duration: totalDuration(next) };
      }, ripple ? "Ripple delete" : "Delete clip");
      a.select({ kind: "none" });
    },
    [],
  );

  const runMenuAction = (clip: Clip, action: MenuAction) => {
    const a = apiRef.current;
    setMenu(null);
    switch (action.kind) {
      case "split":
        a.select({ kind: "clip", ids: [clip.id] });
        splitAtPlayhead();
        break;
      case "delete":
        a.select({ kind: "clip", ids: ids.includes(clip.id) ? ids : [clip.id] });
        deleteSelected(false);
        break;
      case "rippleDelete":
        a.select({ kind: "clip", ids: ids.includes(clip.id) ? ids : [clip.id] });
        deleteSelected(true);
        break;
      case "duplicate":
        a.edit((p) => {
          const next = duplicateClips(p, ids.includes(clip.id) ? ids : [clip.id]);
          return { ...next, duration: totalDuration(next) };
        }, "Duplicate clip");
        break;
      case "detachAudio":
        a.edit((p) => detachAudio(p, clip.id), "Detach audio");
        break;
      case "speed":
        setSpeedFor(clip.id);
        break;
      case "reverse":
        a.edit((p) => patchClips(p, [clip.id], { reversed: !clip.reversed }), "Reverse clip");
        break;
      case "transition": {
        const kind: TransitionKind = action.transition;
        a.edit((p) => T.addTransition(p, clip.id, kind, 0.5), "Add transition");
        break;
      }
      case "crop":
        a.select({ kind: "clip", ids: [clip.id] });
        a.setTool("crop");
        break;
      case "resetLook":
        a.edit(
          (p) => patchClips(p, ids.includes(clip.id) ? ids : [clip.id], { color: { ...NEUTRAL_COLOR }, lutId: null, lutStrength: 1 }),
          "Reset look",
        );
        break;
      case "lock":
        a.edit((p) => patchClips(p, [clip.id], { locked: !clip.locked }), clip.locked ? "Unlock clip" : "Lock clip");
        break;
    }
  };

  const speedClip = speedFor ? project.clips.find((c) => c.id === speedFor) ?? null : null;

  /* ---- render --------------------------------------------------------- */

  return (
    <section
      className="flex min-h-0 flex-1 flex-col bg-shell-2"
      aria-label="Timeline"
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-shell-line px-2 py-1.5">
        <ToolbarToggle
          active={api.snapping}
          label="Snapping"
          onClick={() => api.setSnapping(!api.snapping)}
        >
          <VIcon.Magnet />
        </ToolbarToggle>
        <ToolbarToggle active={api.ripple} label="Ripple edits" onClick={() => api.setRipple(!api.ripple)}>
          <VIcon.Ripple />
        </ToolbarToggle>
        <span className="mx-1 h-5 w-px bg-shell-line" />
        <ToolbarToggle active={false} label="Split at playhead" onClick={splitAtPlayhead}>
          <VIcon.Split />
        </ToolbarToggle>
        <ToolbarToggle
          active={false}
          label={api.ripple ? "Ripple delete selected clips" : "Delete selected clips"}
          disabled={!ids.length}
          onClick={() => deleteSelected(api.ripple)}
        >
          <Icon.Trash />
        </ToolbarToggle>
        <span className="mx-1 h-5 w-px bg-shell-line" />
        <ToolbarToggle active={false} label="Zoom out" onClick={() => setZoomAt(zoom / 1.5, laneW / 2)}>
          <VIcon.ZoomOut />
        </ToolbarToggle>
        <ToolbarToggle active={false} label="Zoom in" onClick={() => setZoomAt(zoom * 1.5, laneW / 2)}>
          <VIcon.ZoomIn />
        </ToolbarToggle>
        <ToolbarToggle active={false} label="Fit the whole project" onClick={zoomToFit}>
          <VIcon.Fit />
        </ToolbarToggle>
        <span className="mx-1 h-5 w-px bg-shell-line" />
        <BarButton onClick={() => api.edit((p) => addTrack(p, "video"), "Add video track")} title="Add a video track">
          <Icon.Plus /> Video track
        </BarButton>
        <BarButton onClick={() => api.edit((p) => addTrack(p, "audio"), "Add audio track")} title="Add an audio track">
          <Icon.Plus /> Audio track
        </BarButton>
        <div className="ml-auto flex items-center gap-3 pr-1 font-mono text-[0.75rem] tabular-nums text-shell-text">
          <span>{Math.round(zoom)} px/s</span>
          <span className="text-shell-ink">{fmtTimecode(api.time, project.frameRate)}</span>
          <span>/ {fmtTimecode(duration, project.frameRate)}</span>
        </div>
      </div>

      {/* Ruler row — outside the scroller, aligned to the lane area. */}
      <div className="flex shrink-0 border-b border-shell-line">
        <div
          className="shrink-0 border-r border-shell-line bg-shell-2 px-3 py-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-shell-text/70"
          style={{ width: HEADER_W, height: RULER_H }}
        >
          Tracks
        </div>
        <div className="min-w-0 flex-1 overflow-hidden">
          <Ruler api={api} viewWidth={laneW} scrollLeft={scrollLeft} height={RULER_H} />
        </div>
      </div>

      {/* Tracks */}
      <div
        ref={scrollerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollLeft(el.scrollLeft);
          api.setScroll(el.scrollLeft / Math.max(MIN_ZOOM, zoom));
        }}
        onWheel={onWheel}
        className="epv-scroll relative min-h-0 flex-1 overflow-auto"
      >
        <div className="relative flex" style={{ width: HEADER_W + contentW, minHeight: lanesH + 12 }}>
          {/* Header column */}
          <div
            className="sticky left-0 z-30 shrink-0 border-r border-shell-line bg-shell-2"
            style={{ width: HEADER_W }}
          >
            {rows.map((r) => (
              <TrackHeader key={r.track.id} api={api} track={r.track} top={r.top} height={r.height} />
            ))}
          </div>

          {/* Lanes */}
          <div
            ref={lanesRef}
            onPointerDown={onLanePointerDown}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("application/x-epv-asset")) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              setDropRow(rowAtClientY(e.clientY));
            }}
            onDragLeave={() => setDropRow(null)}
            onDrop={(e) => {
              const assetId = e.dataTransfer.getData("application/x-epv-asset");
              setDropRow(null);
              if (!assetId) return;
              e.preventDefault();
              const box = lanesRef.current?.getBoundingClientRect();
              const at = box ? Math.max(0, (e.clientX - box.left) / Math.max(MIN_ZOOM, zoom)) : api.time;
              api.edit((p) => {
                const next = appendAsset(p, assetId, at);
                return { ...next, duration: totalDuration(next) };
              }, "Add clip");
            }}
            className="relative min-w-0 flex-1 touch-none"
            style={{ width: contentW, height: Math.max(lanesH, 1) }}
          >
            {rows.map((r, i) => (
              <div
                key={r.track.id}
                className={`absolute left-0 rounded-[6px] ${
                  r.track.kind === "audio" ? "bg-[#17161f]" : "bg-[#15141c]"
                } ${dropRow === i ? "ring-1 ring-green-on-shell" : ""}`}
                style={{ top: r.top, height: r.height, width: contentW }}
              >
                {r.track.locked && (
                  <div className="pointer-events-none absolute inset-0 rounded-[6px] bg-[repeating-linear-gradient(45deg,transparent_0_6px,rgba(255,255,255,0.03)_6px_12px)]" />
                )}
              </div>
            ))}

            {/* Tracks but no clips: this happens the moment someone deletes
                their last clip, and a silent grid of empty lanes reads as a
                broken editor rather than an invitation. */}
            {project.clips.length === 0 && (
              <p className="pointer-events-none absolute left-4 top-1/2 max-w-[24rem] -translate-y-1/2 rounded-[10px] border border-dashed border-shell-line bg-shell-2/90 px-3.5 py-2.5 text-[0.8125rem] leading-[1.5] text-shell-text">
                <span className="font-semibold text-shell-ink">No clips yet.</span> Drag something
                from the media bin onto a track, or drop a file anywhere on this page.
              </p>
            )}

            {rows.map((r) =>
              project.clips
                .filter((c) => c.trackId === r.track.id)
                .map((c) => {
                  const left = c.start * zoom;
                  const width = Math.max(2, clipDuration(c) * zoom);
                  if (left > viewRight + 240 || left + width < viewLeft - 240) return null;
                  return (
                    <div key={c.id} className="absolute" style={{ top: r.top, height: r.height, left: 0 }}>
                      <ClipBlock
                        api={api}
                        clip={c}
                        track={r.track}
                        left={left}
                        width={width}
                        height={r.height}
                        selected={selectedIds.has(c.id)}
                        viewLeft={viewLeft}
                        viewRight={viewRight}
                        onDragStart={beginDrag}
                        onMenu={(clip, at) => setMenu({ clip, x: at.x, y: at.y })}
                      />
                    </div>
                  );
                }),
            )}

            {/* Snap line */}
            {snapLine !== null && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 w-px bg-mint"
                style={{ left: snapLine * zoom, height: lanesH }}
              />
            )}

            {/* Marquee */}
            {marquee && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute rounded-[3px] border border-green-on-shell bg-green-on-shell/15"
                style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
              />
            )}

            {/* Playhead */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 w-px bg-green-on-shell"
              style={{ left: api.time * zoom, height: Math.max(lanesH, 1) }}
            />

            {!project.clips.length && (
              <p className="pointer-events-none absolute left-4 top-4 text-[0.8125rem] text-shell-text/70">
                Drag a file from the media bin onto a track, or double-click one to add it at the playhead.
              </p>
            )}
          </div>
        </div>
      </div>

      {menu && (
        <ClipMenu
          x={menu.x}
          y={menu.y}
          locked={menu.clip.locked}
          hasAudio={project.assets.find((a) => a.id === menu.clip.assetId)?.hasAudio ?? false}
          onAction={(action) => runMenuAction(menu.clip, action)}
          onClose={() => setMenu(null)}
        />
      )}

      {speedClip && (
        <SpeedSheet
          speed={speedClip.speed}
          preservePitch={speedClip.fx?.pitchPreserved ?? true}
          onChange={(speed, pitch) => {
            api.edit((p) => {
              const sped = T.setSpeed(p, speedClip.id, speed, api.ripple);
              // The toggle has to land on the clip, or the mixdown reads the
              // old value and a slowed clip comes out pitch-shifted.
              const next = T.updateClip(sped, speedClip.id, {
                fx: { ...(speedClip.fx ?? {}), pitchPreserved: pitch },
              });
              return { ...next, duration: totalDuration(next) };
            }, "Change speed");
          }}
          onClose={() => setSpeedFor(null)}
        />
      )}
    </section>
  );
}
