"use client";

/**
 * The curve graph: clip-local time across, value up.
 *
 * Several properties share one box, each normalised to its own sensible range
 * (`niceRange`), because an opacity of 0..1 and a scale of 0.5..4 cannot share
 * an axis and still be readable. The axis labels belong to the *focused*
 * property — the one the selection is in — and its curve is drawn heavier, so
 * it is always clear which numbers are being read.
 *
 * Every key is a real focusable element, so the whole editor works from the
 * keyboard: Tab walks the keys, arrows nudge, Delete removes. Nothing here is
 * reachable by hover alone.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  bounds,
  easeAt,
  labelFor,
  niceRange,
  specFor,
  trackValueAt,
  EASINGS,
} from "@/video/anim";
import { staticValue } from "@/video/timeline";
import { clipDuration, type AnimatableKey, type Clip, type Easing, type Keyframe, type KeyframeTrack } from "@/video/types";
import { Chip, Row } from "../editor/ui";
import type { EditorApi } from "./useEditor";
import { clamp, patchClips } from "./util";

export type KeySel = { key: AnimatableKey; t: number };

/** Distinct, legible on the light shell, and colour-blind safe enough to pair with shape. */
const CURVE_COLORS = ["#6d4aff", "#c2410c", "#0f766e", "#a16207", "#1d4ed8", "#9d174d"];

const PAD = { l: 38, r: 12, t: 14, b: 22 };

type Drag =
  | { mode: "keys"; px: number; py: number; moved: boolean; origin: KeyframeTrack[]; picks: Array<{ key: AnimatableKey; idx: number }> }
  | { mode: "marquee"; px: number; py: number; x: number; y: number; moved: boolean }
  | null;

function trackOf(clip: Clip, key: AnimatableKey): KeyframeTrack | null {
  return clip.keyframes.find((t) => t.key === key) ?? null;
}

function sameSel(a: KeySel, b: KeySel): boolean {
  return a.key === b.key && Math.abs(a.t - b.t) < 1e-4;
}

export function CurveEditor({
  api,
  clip,
  keys,
  selection,
  onSelection,
  height = 190,
}: {
  api: EditorApi;
  clip: Clip;
  /** Which properties to plot, in draw order. */
  keys: AnimatableKey[];
  selection: KeySel[];
  onSelection: (s: KeySel[]) => void;
  height?: number;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<Drag>(null);
  const [width, setWidth] = useState(460);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => setWidth(Math.max(220, el.clientWidth || 460));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dur = Math.max(0.1, clipDuration(clip));
  const fps = Math.max(1, api.project.frameRate || 30);
  const pw = Math.max(40, width - PAD.l - PAD.r);
  const ph = Math.max(40, height - PAD.t - PAD.b);

  // One range per plotted property. Memoised on the keyframe list so dragging
  // a key does not make the axis jump under the pointer mid-drag.
  const ranges = useMemo(() => {
    const m = new Map<AnimatableKey, { min: number; max: number }>();
    for (const k of keys) {
      const tr = trackOf(clip, k);
      const b = tr && tr.keys.length ? bounds(tr) : { min: staticValue(clip, k), max: staticValue(clip, k) };
      m.set(k, niceRange(b.min, b.max, k));
    }
    return m;
  }, [keys, clip]);

  const focusKey: AnimatableKey = selection[0]?.key ?? keys[0] ?? "opacity";
  const focusRange = ranges.get(focusKey) ?? { min: 0, max: 1 };

  const xOf = useCallback((t: number) => PAD.l + (clamp(t, 0, dur) / dur) * pw, [dur, pw]);
  const tOf = useCallback((x: number) => clamp(((x - PAD.l) / pw) * dur, 0, dur), [dur, pw]);
  const yOf = useCallback(
    (v: number, r: { min: number; max: number }) => {
      const span = r.max - r.min || 1;
      return PAD.t + ph - clamp((v - r.min) / span, -0.2, 1.2) * ph;
    },
    [ph],
  );

  const local = useCallback((e: { clientX: number; clientY: number }) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0 };
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }, []);

  /* --------------------------------------------------------------------- */
  /* Editing                                                                */
  /* --------------------------------------------------------------------- */

  const commitKeys = useCallback(
    (next: KeyframeTrack[], live: boolean, label: string) => {
      const fn = (p: typeof api.project) => patchClips(p, [clip.id], { keyframes: next });
      if (live) api.preview(fn);
      else api.edit(fn, label);
    },
    [api, clip.id],
  );

  /** Rebuild the clip's tracks from a snapshot with some keys moved. */
  const moved = useCallback(
    (origin: KeyframeTrack[], picks: Array<{ key: AnimatableKey; idx: number }>, dt: number, dyFrac: number, free: boolean) => {
      const byKey = new Map<AnimatableKey, Set<number>>();
      for (const p of picks) {
        const s = byKey.get(p.key) ?? new Set<number>();
        s.add(p.idx);
        byKey.set(p.key, s);
      }
      const frame = 1 / fps;
      const out: KeyframeTrack[] = [];
      const after: KeySel[] = [];
      for (const tr of origin) {
        const idxs = byKey.get(tr.key);
        if (!idxs) {
          out.push(tr);
          continue;
        }
        const r = ranges.get(tr.key) ?? { min: 0, max: 1 };
        const spec = specFor(tr.key);
        const dv = dyFrac * (r.max - r.min);
        const snapV = spec.step * 5;
        const nextKeys: Keyframe[] = tr.keys.map((k, i) => {
          if (!idxs.has(i)) return k;
          let t = k.t + dt;
          let v = k.value + dv;
          if (!free) {
            t = Math.round(t / frame) * frame;
            v = Math.round(v / snapV) * snapV;
          }
          t = clamp(t, 0, dur);
          v = clamp(v, spec.min, spec.max);
          after.push({ key: tr.key, t });
          return { t, value: v, ease: k.ease };
        });
        nextKeys.sort((a, b) => a.t - b.t);
        out.push({ key: tr.key, keys: nextKeys });
      }
      return { tracks: out, selection: after };
    },
    [dur, fps, ranges],
  );

  const nudge = useCallback(
    (dt: number, dvFrac: number) => {
      if (!selection.length) return;
      const picks: Array<{ key: AnimatableKey; idx: number }> = [];
      for (const s of selection) {
        const tr = trackOf(clip, s.key);
        if (!tr) continue;
        const idx = tr.keys.findIndex((k) => Math.abs(k.t - s.t) < 1e-4);
        if (idx >= 0) picks.push({ key: s.key, idx });
      }
      if (!picks.length) return;
      const res = moved(clip.keyframes, picks, dt, dvFrac, true);
      commitKeys(res.tracks, false, "Nudge keyframe");
      onSelection(res.selection);
    },
    [clip, moved, commitKeys, onSelection, selection],
  );

  const removeSelected = useCallback(() => {
    if (!selection.length) return;
    const next: KeyframeTrack[] = [];
    for (const tr of clip.keyframes) {
      const drop = selection.filter((s) => s.key === tr.key);
      if (!drop.length) {
        next.push(tr);
        continue;
      }
      const kept = tr.keys.filter((k) => !drop.some((d) => Math.abs(d.t - k.t) < 1e-4));
      if (kept.length) next.push({ key: tr.key, keys: kept });
    }
    commitKeys(next, false, "Delete keyframe");
    onSelection([]);
  }, [clip.keyframes, commitKeys, onSelection, selection]);

  const setEase = useCallback(
    (ease: Easing) => {
      if (!selection.length) return;
      const next = clip.keyframes.map((tr) => {
        const drop = selection.filter((s) => s.key === tr.key);
        if (!drop.length) return tr;
        return {
          key: tr.key,
          keys: tr.keys.map((k) => (drop.some((d) => Math.abs(d.t - k.t) < 1e-4) ? { ...k, ease } : k)),
        };
      });
      commitKeys(next, false, "Keyframe easing");
    },
    [clip.keyframes, commitKeys, selection],
  );

  const addKeyAt = useCallback(
    (key: AnimatableKey, t: number) => {
      const tr = trackOf(clip, key);
      const frame = 1 / fps;
      const at = clamp(Math.round(t / frame) * frame, 0, dur);
      const value = tr && tr.keys.length ? trackValueAt(tr, at) : staticValue(clip, key);
      // Inherit the easing of the segment the new key lands in, so inserting a
      // key on a smooth curve does not kink it.
      const left = tr ? [...tr.keys].reverse().find((k) => k.t <= at) : undefined;
      const keysNext = (tr?.keys ?? []).filter((k) => Math.abs(k.t - at) > 1e-4);
      keysNext.push({ t: at, value, ease: left?.ease ?? "ease" });
      keysNext.sort((a, b) => a.t - b.t);
      const next = [...clip.keyframes.filter((x) => x.key !== key), { key, keys: keysNext }];
      commitKeys(next, false, "Add keyframe");
      onSelection([{ key, t: at }]);
    },
    [clip, commitKeys, dur, fps, onSelection],
  );

  /* --------------------------------------------------------------------- */
  /* Pointer                                                                */
  /* --------------------------------------------------------------------- */

  function onKeyPointerDown(e: React.PointerEvent, key: AnimatableKey, t: number) {
    e.stopPropagation();
    e.preventDefault();
    const hit: KeySel = { key, t };
    const already = selection.some((s) => sameSel(s, hit));
    const nextSel = e.shiftKey
      ? already
        ? selection.filter((s) => !sameSel(s, hit))
        : [...selection, hit]
      : already
        ? selection
        : [hit];
    onSelection(nextSel);

    const picks: Array<{ key: AnimatableKey; idx: number }> = [];
    for (const s of nextSel) {
      const tr = trackOf(clip, s.key);
      if (!tr) continue;
      const idx = tr.keys.findIndex((k) => Math.abs(k.t - s.t) < 1e-4);
      if (idx >= 0) picks.push({ key: s.key, idx });
    }
    const p = local(e);
    dragRef.current = { mode: "keys", px: p.x, py: p.y, moved: false, origin: clip.keyframes, picks };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  }

  function onPlotPointerDown(e: React.PointerEvent) {
    const p = local(e);
    // A click within a few pixels of a drawn curve inserts a key on it.
    const near = nearestCurve(p.x, p.y);
    if (near) {
      addKeyAt(near.key, tOf(p.x));
      return;
    }
    dragRef.current = { mode: "marquee", px: p.x, py: p.y, x: p.x, y: p.y, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    const p = local(e);
    if (Math.abs(p.x - d.px) + Math.abs(p.y - d.py) > 2) d.moved = true;
    if (d.mode === "marquee") {
      d.x = p.x;
      d.y = p.y;
      setMarquee(d.moved ? { x0: d.px, y0: d.py, x1: p.x, y1: p.y } : null);
      return;
    }
    const dt = ((p.x - d.px) / pw) * dur;
    const dyFrac = -(p.y - d.py) / ph;
    const res = moved(d.origin, d.picks, dt, dyFrac, e.shiftKey);
    commitKeys(res.tracks, true, "Move keyframe");
    onSelection(res.selection);
  }

  function onPointerUp(e: React.PointerEvent) {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const p = local(e);
    if (d.mode === "marquee") {
      if (d.moved) {
        const x0 = Math.min(d.px, p.x);
        const x1 = Math.max(d.px, p.x);
        const y0 = Math.min(d.py, p.y);
        const y1 = Math.max(d.py, p.y);
        const picked: KeySel[] = [];
        for (const key of keys) {
          const tr = trackOf(clip, key);
          const r = ranges.get(key);
          if (!tr || !r) continue;
          for (const k of tr.keys) {
            const x = xOf(k.t);
            const y = yOf(k.value, r);
            if (x >= x0 && x <= x1 && y >= y0 && y <= y1) picked.push({ key, t: k.t });
          }
        }
        onSelection(picked);
        setMarquee(null);
      } else {
        // A plain click on empty graph moves the playhead — the graph is a
        // timeline too, and people expect to be able to scrub in it.
        api.seek(clip.start + tOf(p.x));
        onSelection([]);
        setMarquee(null);
      }
      return;
    }
    if (d.moved) api.commit("Move keyframe");
  }

  function nearestCurve(x: number, y: number): { key: AnimatableKey } | null {
    const t = tOf(x);
    let best: { key: AnimatableKey; d: number } | null = null;
    for (const key of keys) {
      const tr = trackOf(clip, key);
      const r = ranges.get(key);
      if (!tr || !tr.keys.length || !r) continue;
      const d = Math.abs(yOf(trackValueAt(tr, t), r) - y);
      if (d < 7 && (!best || d < best.d)) best = { key, d };
    }
    return best ? { key: best.key } : null;
  }

  /* --------------------------------------------------------------------- */
  /* Paths                                                                  */
  /* --------------------------------------------------------------------- */

  const paths = useMemo(() => {
    const out: Array<{ key: AnimatableKey; d: string; color: string }> = [];
    keys.forEach((key, i) => {
      const tr = trackOf(clip, key);
      const r = ranges.get(key);
      if (!tr || !tr.keys.length || !r) return;
      // Sampled rather than drawn as bezier segments, because that is the only
      // way "hold" and the cubic eases all come out looking like what the
      // renderer will actually do.
      const steps = Math.max(32, Math.round(pw / 2));
      let d = "";
      for (let s = 0; s < steps; s++) {
        const t = (dur * s) / (steps - 1);
        const v = trackValueAt(tr, t);
        d += `${s === 0 ? "M" : "L"}${xOf(t).toFixed(2)} ${yOf(v, r).toFixed(2)}`;
      }
      out.push({ key, d, color: CURVE_COLORS[i % CURVE_COLORS.length] });
    });
    return out;
  }, [keys, clip, ranges, dur, pw, xOf, yOf]);

  const playT = api.time - clip.start;
  const showPlay = playT >= -0.001 && playT <= dur + 0.001;
  const frame = 1 / fps;

  return (
    <div ref={wrapRef} className="w-full">
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="application"
        aria-label={`Keyframe curves for ${keys.map(labelFor).join(", ")}. Click a curve to add a key; drag keys to move them.`}
        className="touch-none select-none rounded-[10px] border border-shell-line bg-shell-3"
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(e) => {
          if (e.key === "Delete" || e.key === "Backspace") {
            e.preventDefault();
            removeSelected();
          }
        }}
      >
        {/* grid */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={`h${f}`}
            x1={PAD.l}
            x2={PAD.l + pw}
            y1={PAD.t + ph * f}
            y2={PAD.t + ph * f}
            stroke="currentColor"
            className="text-shell-line"
            strokeWidth={f === 0 || f === 1 ? 1 : 0.5}
          />
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={`v${f}`}
            y1={PAD.t}
            y2={PAD.t + ph}
            x1={PAD.l + pw * f}
            x2={PAD.l + pw * f}
            stroke="currentColor"
            className="text-shell-line"
            strokeWidth={0.5}
          />
        ))}

        {/* axis labels, for the focused property */}
        <text x={4} y={PAD.t + 8} className="fill-current text-shell-text" style={{ fontSize: 9 }}>
          {focusRange.max.toFixed(focusRange.max >= 10 ? 0 : 2)}
        </text>
        <text x={4} y={PAD.t + ph} className="fill-current text-shell-text" style={{ fontSize: 9 }}>
          {focusRange.min.toFixed(focusRange.min <= -10 || focusRange.min >= 10 ? 0 : 2)}
        </text>
        <text x={PAD.l} y={height - 7} className="fill-current text-shell-text" style={{ fontSize: 9 }}>
          0s
        </text>
        <text x={PAD.l + pw} y={height - 7} textAnchor="end" className="fill-current text-shell-text" style={{ fontSize: 9 }}>
          {dur.toFixed(2)}s
        </text>

        {/* the hit surface sits under the keys so a key always wins the click */}
        <rect
          x={PAD.l}
          y={PAD.t}
          width={pw}
          height={ph}
          fill="transparent"
          onPointerDown={onPlotPointerDown}
          style={{ cursor: "crosshair" }}
        />

        {paths.map((p) => (
          <path
            key={p.key}
            d={p.d}
            fill="none"
            stroke={p.color}
            strokeWidth={p.key === focusKey ? 2 : 1.1}
            strokeOpacity={p.key === focusKey ? 1 : 0.45}
            pointerEvents="none"
          />
        ))}

        {showPlay && (
          <line
            x1={xOf(playT)}
            x2={xOf(playT)}
            y1={PAD.t - 4}
            y2={PAD.t + ph + 4}
            stroke="currentColor"
            className="text-green-on-shell"
            strokeWidth={1.5}
            pointerEvents="none"
          />
        )}

        {keys.map((key, i) => {
          const tr = trackOf(clip, key);
          const r = ranges.get(key);
          if (!tr || !r) return null;
          const color = CURVE_COLORS[i % CURVE_COLORS.length];
          return tr.keys.map((k, idx) => {
            const sel = selection.some((s) => sameSel(s, { key, t: k.t }));
            const cx = xOf(k.t);
            const cy = yOf(k.value, r);
            return (
              <g
                key={`${key}-${idx}`}
                tabIndex={0}
                role="button"
                aria-label={`${labelFor(key)} key at ${k.t.toFixed(2)} seconds, value ${k.value.toFixed(3)}, easing ${k.ease}${sel ? ", selected" : ""}`}
                onPointerDown={(e) => onKeyPointerDown(e, key, k.t)}
                onFocus={() => onSelection([{ key, t: k.t }])}
                onKeyDown={(e) => {
                  const big = e.shiftKey ? 10 : 1;
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    nudge(-frame * big, 0);
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    nudge(frame * big, 0);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    nudge(0, 0.02 * big);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    nudge(0, -0.02 * big);
                  } else if (e.key === "Delete" || e.key === "Backspace") {
                    e.preventDefault();
                    removeSelected();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    api.seek(clip.start + k.t);
                  }
                }}
                className="cursor-grab outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-green-on-shell)]"
              >
                {/* a square reads as "hold", a diamond as an interpolated key */}
                <rect
                  x={cx - 4.5}
                  y={cy - 4.5}
                  width={9}
                  height={9}
                  transform={k.ease === "hold" ? undefined : `rotate(45 ${cx} ${cy})`}
                  fill={sel ? color : "var(--color-shell-2, #fff)"}
                  stroke={color}
                  strokeWidth={1.6}
                />
                <title>{`${labelFor(key)} · ${k.t.toFixed(2)}s · ${k.value.toFixed(3)} · ${k.ease}`}</title>
              </g>
            );
          });
        })}

        {marquee && (
          <rect
            x={Math.min(marquee.x0, marquee.x1)}
            y={Math.min(marquee.y0, marquee.y1)}
            width={Math.abs(marquee.x1 - marquee.x0)}
            height={Math.abs(marquee.y1 - marquee.y0)}
            fill="currentColor"
            fillOpacity={0.12}
            stroke="currentColor"
            strokeDasharray="3 2"
            className="text-green-on-shell"
            pointerEvents="none"
          />
        )}
      </svg>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[0.75rem] text-shell-text">
          {selection.length === 0
            ? "No key selected"
            : selection.length === 1
              ? `${labelFor(selection[0].key)} at ${selection[0].t.toFixed(2)}s`
              : `${selection.length} keys selected`}
        </span>
        {selection.length > 0 && (
          <button
            type="button"
            onClick={removeSelected}
            className="rounded-[6px] px-2 py-1 text-[0.75rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            Delete
          </button>
        )}
      </div>

      {selection.length > 0 && (
        <div className="mt-1.5">
          <Row>
            {EASINGS.map((e) => (
              <Chip
                key={e.id}
                title={e.hint}
                active={selection.every((s) => {
                  const tr = trackOf(clip, s.key);
                  return tr?.keys.find((k) => Math.abs(k.t - s.t) < 1e-4)?.ease === e.id;
                })}
                onClick={() => setEase(e.id)}
              >
                <EaseGlyph kind={e.id} />
                <span className="ml-1.5">{e.label}</span>
              </Chip>
            ))}
          </Row>
        </div>
      )}
    </div>
  );
}

/** The easing drawn as the shape it actually is, not just named. */
function EaseGlyph({ kind }: { kind: Easing }) {
  const d = useMemo(() => {
    let s = "";
    for (let i = 0; i <= 16; i++) {
      const u = i / 16;
      s += `${i === 0 ? "M" : "L"}${(u * 14 + 1).toFixed(2)} ${(13 - easeAt(u, kind) * 12).toFixed(2)}`;
    }
    return s;
  }, [kind]);
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true" className="shrink-0">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
