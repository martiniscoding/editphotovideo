"use client";

/**
 * Direct manipulation on the monitor.
 *
 * Before this existed the Text, Shape and Mask tools did nothing at all and an
 * overlay could only be placed by typing numbers into sliders. This layer is
 * the other half of the editor: click to select, drag to move, pull a handle
 * to resize, swing the stalk to rotate, double-click a title to type into it
 * where it will actually appear.
 *
 * Two decisions carry the file:
 *
 *  1. **All drag maths happens in output pixels**, never in CSS pixels and
 *     never in normalised units. The document stores fractions of the output
 *     frame, the renderer multiplies them by the output size, and
 *     `overlayBounds` reports in output pixels — so a handle computed in the
 *     same space as the thing it moves cannot land beside it at one zoom and
 *     on it at another. CSS pixels appear exactly twice: converting the
 *     pointer in, and placing the chrome out.
 *
 *  2. **One gesture is one undo entry.** Every pointermove calls
 *     `api.preview`, which replaces the open history entry, and pointerup
 *     calls `api.commit`. Each preview recomputes its patch from the overlay
 *     as it was when the drag began, so the drag is idempotent and a dropped
 *     move event cannot accumulate drift.
 *
 * Snapping is what makes it feel like a design tool rather than a form: edges
 * and centres snap to the frame, to its centre lines and thirds, and to the
 * edges and centres of the other overlays live at this moment, and the line
 * that was hit is drawn. Shift suspends it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { uid, type Overlay, type TextOverlay } from "@/video/types";
import { hitTestOverlay, liveOverlays } from "@/video/overlay";
import { addOverlay, updateOverlay } from "@/video/timeline.annotations";
import { blankText } from "@/video/titles";
import { SelectionFrame, TextEditor } from "./StageChrome";
import {
  bestSnap,
  boxOf,
  clamp,
  CLICK_CSS,
  MIN_CSS,
  newMask,
  newShape,
  NO_GUIDES,
  rotate,
  SIGN,
  SNAP_CSS,
  snapTargets,
  type Box,
  type Guides,
  type Handle,
} from "./stage-geometry";
import type { Editor } from "./useEditor";

type Gesture =
  | { mode: "move"; id: string; from: Overlay; box: Box; ox: number; oy: number; moved: boolean }
  | { mode: "resize"; id: string; from: Overlay; box: Box; handle: Handle; ox: number; oy: number }
  | { mode: "rotate"; id: string; from: Overlay; box: Box; a0: number }
  | { mode: "create"; kind: "text" | "shape" | "mask"; ox: number; oy: number; x: number; y: number };

/* ---------------------------------------------------------------------------
   The component
--------------------------------------------------------------------------- */

export default function StageOverlay({
  api,
  width,
  height,
  editingId,
  setEditingId,
}: {
  api: Editor;
  /** The drawn frame in CSS pixels — the rectangle `api.frameBox` reports. */
  width: number;
  height: number;
  /** The overlay the monitor must leave undrawn because it is being typed into. */
  editingId: string | null;
  setEditingId: (id: string | null) => void;
}) {
  const { project, time, tool } = api;
  const W = project.width > 0 ? project.width : 1920;
  const H = project.height > 0 ? project.height : 1080;

  const rootRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [active, setActive] = useState<Gesture["mode"] | null>(null);
  const [guides, setGuides] = useState<Guides>(NO_GUIDES);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const creating = tool === "text" || tool === "shape" || tool === "mask";
  const selectedId = api.selection.kind === "overlay" ? api.selection.id : null;
  const selected = selectedId ? (project.overlays.find((o) => o.id === selectedId) ?? null) : null;
  // A selected overlay that is not on screen at this moment has no box to draw.
  const onScreen = selected ? time >= selected.start && time <= selected.end : false;

  /* CSS pixels per output pixel. The monitor always preserves the project's
     aspect, so the two agree to within a rounding; both are kept so a frame
     rounded to an odd pixel does not bend the handles. */
  const kx = W > 0 ? width / W : 1;
  const ky = H > 0 ? height / H : 1;
  const tolX = kx > 0 ? SNAP_CSS / kx : 6;
  const tolY = ky > 0 ? SNAP_CSS / ky : 6;
  const minW = kx > 0 ? MIN_CSS / kx : 10;
  const minH = ky > 0 ? MIN_CSS / ky : 10;

  /** Pointer position in output pixels. */
  const toOutput = useCallback(
    (e: { clientX: number; clientY: number }) => {
      const r = rootRef.current?.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return { x: 0, y: 0 };
      return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
    },
    [H, W],
  );

  const box = useMemo(
    () => (selected && onScreen ? boxOf(selected, W, H) : null),
    [H, W, onScreen, selected],
  );

  /* ---------- one frame of a drag ---------- */

  const patchFor = useCallback(
    (
      g: Gesture,
      px: number,
      py: number,
      shift: boolean,
      alt: boolean,
    ): { patch: Partial<Overlay>; guides: Guides } | null => {
      if (g.mode === "create") return null;
      const snap = !shift;
      const hit: Guides = { x: null, y: null };

      if (g.mode === "move") {
        let cx = g.box.cx + (px - g.ox);
        let cy = g.box.cy + (py - g.oy);
        if (snap) {
          const { xs, ys } = snapTargets(project, time, g.id, W, H);
          const flat = Math.abs(g.box.rot) < 0.01;
          const candX = flat ? [cx - g.box.w / 2, cx, cx + g.box.w / 2] : [cx];
          const candY = flat ? [cy - g.box.h / 2, cy, cy + g.box.h / 2] : [cy];
          const sx = bestSnap(candX, xs, tolX);
          const sy = bestSnap(candY, ys, tolY);
          if (sx) {
            cx += sx.shift;
            hit.x = sx.at;
          }
          if (sy) {
            cy += sy.shift;
            hit.y = sy.at;
          }
        }
        return { patch: { x: cx / W, y: cy / H } as Partial<Overlay>, guides: hit };
      }

      if (g.mode === "rotate") {
        const a = (Math.atan2(py - g.box.cy, px - g.box.cx) * 180) / Math.PI;
        let rot = g.box.rot + (a - g.a0);
        if (shift) rot = Math.round(rot / 15) * 15;
        // Keep it in -180..180 so the inspector's number stays readable.
        rot = ((((rot + 180) % 360) + 360) % 360) - 180;
        return { patch: { rotation: Math.round(rot * 10) / 10 } as Partial<Overlay>, guides: hit };
      }

      /* resize */
      const s = SIGN[g.handle];
      const d = rotate(px - g.ox, py - g.oy, -g.box.rot);
      // Text has no width of its own — its box comes out of the glyphs — so it
      // can only ever be scaled proportionally, through its font size.
      const prop = shift || g.from.kind === "text";
      const grow = alt ? 2 : 1;

      let w = g.box.w + s.x * d.x * grow;
      let h = g.box.h + s.y * d.y * grow;
      if (prop) {
        const kX = s.x !== 0 && g.box.w > 0 ? Math.abs(w / g.box.w) : 0;
        const kY = s.y !== 0 && g.box.h > 0 ? Math.abs(h / g.box.h) : 0;
        const k = Math.max(kX, kY) || 1;
        w = g.box.w * k;
        h = g.box.h * k;
      }
      w = Math.max(minW, w);
      h = Math.max(minH, h);

      let cx = g.box.cx;
      let cy = g.box.cy;
      if (!alt) {
        // The edge or corner opposite the one being pulled stays put.
        const local = rotate((s.x * (w - g.box.w)) / 2, (s.y * (h - g.box.h)) / 2, g.box.rot);
        cx += local.x;
        cy += local.y;
      }

      if (snap && !prop && Math.abs(g.box.rot) < 0.01) {
        const { xs, ys } = snapTargets(project, time, g.id, W, H);
        if (s.x !== 0) {
          const got = bestSnap([cx + (s.x * w) / 2], xs, tolX);
          if (got) {
            const nw = Math.max(minW, w + got.shift * s.x * grow);
            if (!alt) cx += (s.x * (nw - w)) / 2;
            w = nw;
            hit.x = got.at;
          }
        }
        if (s.y !== 0) {
          const got = bestSnap([cy + (s.y * h) / 2], ys, tolY);
          if (got) {
            const nh = Math.max(minH, h + got.shift * s.y * grow);
            if (!alt) cy += (s.y * (nh - h)) / 2;
            h = nh;
            hit.y = got.at;
          }
        }
      }

      if (g.from.kind === "text") {
        const k = g.box.h > 0 ? h / g.box.h : 1;
        const size = clamp(g.from.size * k, 0.005, 2);
        return {
          patch: { x: cx / W, y: cy / H, size } as unknown as Partial<Overlay>,
          guides: hit,
        };
      }
      return {
        patch: { x: cx / W, y: cy / H, w: w / W, h: h / H } as unknown as Partial<Overlay>,
        guides: hit,
      };
    },
    [H, W, minH, minW, project, time, tolX, tolY],
  );

  /* ---------- pointer ---------- */

  const begin = (g: Gesture, e: React.PointerEvent) => {
    gesture.current = g;
    setActive(g.mode);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    rootRef.current?.focus({ preventScroll: true });
  };

  const onStageDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const { x, y } = toOutput(e);

    if (creating) {
      e.preventDefault();
      e.stopPropagation();
      begin({ mode: "create", kind: tool as "text" | "shape" | "mask", ox: x, oy: y, x, y }, e);
      setMarquee({ x, y, w: 0, h: 0 });
      return;
    }

    // Select tool: the topmost overlay under the pointer wins, empty clears.
    let found: Overlay | null = null;
    try {
      found = hitTestOverlay(project, time, x / W, y / H, W, H);
    } catch {
      found = null;
    }
    if (!found) {
      if (selectedId) api.select({ kind: "none" });
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (found.id !== selectedId) api.select({ kind: "overlay", id: found.id });
    begin(
      { mode: "move", id: found.id, from: found, box: boxOf(found, W, H), ox: x, oy: y, moved: false },
      e,
    );
  };

  const onGripDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!selected || !box) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.stopPropagation();
    const { x, y } = toOutput(e);
    const grip = e.currentTarget.dataset.grip;
    if (grip === "rotate") {
      const a0 = (Math.atan2(y - box.cy, x - box.cx) * 180) / Math.PI;
      begin({ mode: "rotate", id: selected.id, from: selected, box, a0 }, e);
      return;
    }
    if (grip === "move") {
      begin({ mode: "move", id: selected.id, from: selected, box, ox: x, oy: y, moved: false }, e);
      return;
    }
    begin(
      { mode: "resize", id: selected.id, from: selected, box, handle: grip as Handle, ox: x, oy: y },
      e,
    );
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const { x, y } = toOutput(e);

    if (g.mode === "create") {
      g.x = x;
      g.y = y;
      setMarquee({
        x: Math.min(g.ox, x),
        y: Math.min(g.oy, y),
        w: Math.abs(x - g.ox),
        h: Math.abs(y - g.oy),
      });
      return;
    }
    if (g.mode === "move") g.moved = true;
    const next = patchFor(g, x, y, e.shiftKey, e.altKey);
    if (!next) return;
    setGuides(next.guides);
    api.preview((p) => updateOverlay(p, g.id, next.patch));
  };

  const finishCreate = (g: Extract<Gesture, { mode: "create" }>) => {
    const dw = Math.abs(g.x - g.ox);
    const dh = Math.abs(g.y - g.oy);
    const tiny = dw * kx < CLICK_CSS && dh * ky < CLICK_CSS;
    const cx = tiny ? g.ox : (g.ox + g.x) / 2;
    const cy = tiny ? g.oy : (g.oy + g.y) / 2;
    const x = clamp(cx / W, 0, 1);
    const y = clamp(cy / H, 0, 1);

    let made: Overlay;
    if (g.kind === "text") {
      made = { ...blankText(api.time), x, y } as TextOverlay;
    } else {
      // A click rather than a drag gets a square measured on screen, so it is
      // square to the eye rather than square in normalised units.
      const bw = tiny ? 0.25 : clamp(dw / W, 0.01, 1);
      const bh = tiny ? clamp((0.25 * W) / H, 0.01, 1) : clamp(dh / H, 0.01, 1);
      made = g.kind === "shape" ? newShape(api.time, x, y, bw, bh) : newMask(api.time, x, y, bw, bh);
    }

    api.edit((p) => addOverlay(p, made), `add-overlay-${made.id}`);
    api.select({ kind: "overlay", id: made.id });
    // Back to Select the moment it exists: a create tool that stays armed
    // plants a second title the next time you reach for the first.
    api.setTool("select");
    if (made.kind === "text") setEditingId(made.id);
  };

  const endDrag = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const el = e.currentTarget as Element;
    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    gesture.current = null;
    setActive(null);
    setGuides(NO_GUIDES);
    if (g.mode === "create") {
      setMarquee(null);
      finishCreate(g);
      return;
    }
    if (g.mode === "move" && !g.moved) return; // a plain click is not an edit
    api.commit(
      g.mode === "rotate" ? "Rotate overlay" : g.mode === "resize" ? "Resize overlay" : "Move overlay",
    );
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const { x, y } = toOutput(e);
    let found: Overlay | null = null;
    try {
      found = hitTestOverlay(project, time, x / W, y / H, W, H);
    } catch {
      found = null;
    }
    if (!found || found.kind !== "text") return;
    e.preventDefault();
    e.stopPropagation();
    api.select({ kind: "overlay", id: found.id });
    setEditingId(found.id);
  };

  /* ---------- keyboard ---------- */

  const cycle = useCallback(
    (back: boolean) => {
      const live = liveOverlays(project, time).filter((o) => !o.locked);
      if (!live.length) return;
      const at = selectedId ? live.findIndex((o) => o.id === selectedId) : -1;
      const next = live[(at + (back ? -1 : 1) + live.length * 2) % live.length];
      api.select({ kind: "overlay", id: next.id });
    },
    [api, project, selectedId, time],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editingId) return; // the textarea owns the keyboard while it is open
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Tab" && !mod) {
      e.preventDefault();
      e.stopPropagation();
      cycle(e.shiftKey);
      return;
    }
    if (!selected) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      api.select({ kind: "none" });
      return;
    }
    if (mod && (e.key === "d" || e.key === "D")) {
      e.preventDefault();
      e.stopPropagation();
      const copy = {
        ...selected,
        id: uid("ov"),
        x: clamp(selected.x + 0.02, 0, 1),
        y: clamp(selected.y + 0.02, 0, 1),
      } as Overlay;
      api.edit((p) => addOverlay(p, copy), `duplicate-overlay-${copy.id}`);
      api.select({ kind: "overlay", id: copy.id });
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      api.deleteSelection();
      return;
    }
    if (e.key === "Enter" && selected.kind === "text") {
      e.preventDefault();
      e.stopPropagation();
      setEditingId(selected.id);
      return;
    }

    let ax = 0;
    let ay = 0;
    if (e.key === "ArrowLeft") ax = -1;
    else if (e.key === "ArrowRight") ax = 1;
    else if (e.key === "ArrowUp") ay = -1;
    else if (e.key === "ArrowDown") ay = 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 10 : 1;
    const id = selected.id;
    // Clamped loosely rather than to 0..1: an overlay may legitimately sit
    // half off the frame, it just may not be lost entirely.
    const x = clamp(selected.x + (ax * step) / W, -0.5, 1.5);
    const y = clamp(selected.y + (ay * step) / H, -0.5, 1.5);
    api.edit((p) => updateOverlay(p, id, { x, y } as Partial<Overlay>), `nudge-overlay-${id}`);
  };

  /* An overlay that goes away under the cursor must not leave a live gesture
     pointing at it, or the next pointermove writes to a ghost. */
  useEffect(() => {
    const g = gesture.current;
    if (g && g.mode !== "create" && !project.overlays.some((o) => o.id === g.id)) {
      gesture.current = null;
      setActive(null);
      setGuides(NO_GUIDES);
    }
  }, [project.overlays]);

  useEffect(() => {
    if (editingId && (!selected || selected.kind !== "text" || selected.id !== editingId)) {
      setEditingId(null);
    }
  }, [editingId, selected, setEditingId]);

  /* ---------- chrome ---------- */

  // The layer stays out of the way unless it has something to do: with the
  // Select tool and nothing on screen to pick, every event falls straight
  // through to whatever sits beneath the monitor.
  const liveCount = useMemo(() => liveOverlays(project, time).length, [project, time]);
  const catchEvents = creating || liveCount > 0 || Boolean(selected);

  const cursor =
    active === "rotate" ? "grabbing" : creating ? "crosshair" : active === "move" ? "move" : "default";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="group"
      aria-label="Arrange titles and shapes on the picture"
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="pointer-events-none absolute inset-0 touch-none outline-none"
    >
      {catchEvents && (
        <div
          role="presentation"
          onPointerDown={onStageDown}
          onDoubleClick={onDoubleClick}
          className="pointer-events-auto absolute inset-0"
          style={{ cursor }}
        />
      )}

      {/* What the armed tool expects you to do. A tool that changes the
          cursor and nothing else is how three of these came to look broken. */}
      {creating && !marquee && (
        <p className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-shell-2/95 px-3 py-1 text-[0.75rem] text-shell-ink ring-1 ring-shell-line backdrop-blur">
          {tool === "text"
            ? "Click the picture to place a title"
            : tool === "shape"
              ? "Drag a box on the picture to draw a shape"
              : "Drag a box over what you want blurred"}
        </p>
      )}

      {/* snap guides — mint, the same signal the crop tool uses */}
      {guides.x !== null && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bg-mint/80"
          style={{ left: guides.x * kx, top: 0, width: 1, height }}
        />
      )}
      {guides.y !== null && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bg-mint/80"
          style={{ left: 0, top: guides.y * ky, width, height: 1 }}
        />
      )}

      {/* the rectangle being pulled out by a create tool */}
      {marquee && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-[2px] bg-green-on-shell/15"
          style={{
            left: marquee.x * kx,
            top: marquee.y * ky,
            width: Math.max(1, marquee.w * kx),
            height: Math.max(1, marquee.h * ky),
            outline: "1.5px solid var(--color-green-on-shell)",
          }}
        />
      )}

      {selected && box && !editingId && (
        <SelectionFrame box={box} kx={kx} ky={ky} locked={selected.locked} onGrip={onGripDown} />
      )}

      {selected && box && editingId === selected.id && selected.kind === "text" && (
        <TextEditor
          api={api}
          overlay={selected}
          box={box}
          kx={kx}
          ky={ky}
          height={height}
          onDone={() => setEditingId(null)}
        />
      )}
    </div>
  );
}
