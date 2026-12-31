"use client";

/**
 * Motion: keyframes, animation presets and speed ramps for one clip.
 *
 * Mount it from the inspector's clip stack, next to ClipPanel/CropPanel:
 *
 *     import { MotionPanel } from "./panels.motion";
 *     <MotionPanel api={api} clip={clip} />
 *
 * Everything the panel writes goes through `api.edit` (one undo entry) or
 * `api.preview` + `api.commit` (one undo entry per drag), and lands in
 * `clip.keyframes`, which `resolveClipAt` already feeds to both the preview
 * and the exporter — so an animation made here is visible on screen and in
 * the file without any further wiring. The speed ramp is the exception; see
 * the note on `SpeedRamp` in `@/video/anim`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  autoFit,
  freezeAt,
  labelFor,
  presets,
  rampOf,
  rampPresets,
  rampSpeedAt,
  rampedDuration,
  speedRamp,
  type SpeedRamp,
} from "@/video/anim";
import { clipBaseDuration, clipDuration, type AnimatableKey, type Clip, type Project } from "@/video/types";
import { BarButton, Chip, Hint, Row } from "../editor/ui";
import { Group } from "./ui.video";
import { CurveEditor, type KeySel } from "./CurveEditor";
import { KeyframeEditor, animatedKeys } from "./KeyframeEditor";
import type { EditorApi } from "./useEditor";
import { clamp, fmtDuration, patchClips } from "./util";

/** The ramp is a structural extension of Clip until it lands in types.ts. */
type RampPatch = Partial<Clip> & { ramp?: SpeedRamp };

export function MotionPanel({ api, clip }: { api: EditorApi; clip: Clip }) {
  const [opened, setOpened] = useState<AnimatableKey[]>([]);
  const [rawSelection, setSelection] = useState<KeySel[]>([]);

  // Rows: everything that carries keys, plus anything the user opened by hand.
  // Derived rather than stored, so an undo that removes a track removes its row.
  const shown = useMemo(() => {
    const live = animatedKeys(clip);
    const out = [...live];
    for (const k of opened) if (out.indexOf(k) < 0) out.push(k);
    return out;
  }, [clip, opened]);

  // A selection that points at a key that no longer exists would draw nothing
  // and swallow keystrokes. Prune on the way out rather than in an effect, so
  // an undo never leaves a dangling selection even for one frame.
  const selection = useMemo(
    () =>
      rawSelection.filter((s) =>
        clip.keyframes.some((t) => t.key === s.key && t.keys.some((k) => Math.abs(k.t - s.t) < 1e-4)),
      ),
    [rawSelection, clip.keyframes],
  );

  const dur = Math.max(0.1, clipDuration(clip));
  const tLocal = clamp(api.time - clip.start, 0, dur);
  const focus = selection[0]?.key ?? shown[0] ?? null;

  const applyPreset = (id: string) => {
    const preset = presets.find((p) => p.id === id);
    if (!preset) return;
    const next = preset.apply(clip, dur);
    api.edit((p) => patchClips(p, [clip.id], { keyframes: next }), preset.name);
    api.toast(`${preset.name} applied`);
  };

  const setRamp = useCallback(
    (ramp: SpeedRamp | null, label: string, live = false) => {
      const patch = { ramp: ramp ?? undefined } as RampPatch;
      const fn = (p: Project) => patchClips(p, [clip.id], patch);
      if (live) api.preview(fn);
      else api.edit(fn, label);
    },
    [api, clip.id],
  );

  const ramp = rampOf(clip);
  const ramped = rampedDuration(clip);
  // What the clip would run at a flat 1x — the "was" half of the readout.
  // `ramped` and `dur` are the same number now that `clipDuration` knows about
  // ramps, so comparing against them would print one length twice.
  const flat = clipBaseDuration(clip);
  // A collapsed panel still has to admit it is doing something.
  const animated = clip.keyframes.some((t) => t.keys.length > 0) || rampOf(clip) !== null;

  return (
    <>
      <Group
        title="Motion"
        collapsible
        id="motion"
        note="Keyframe position, scale, rotation and opacity over time."
        active={animated}
      >
        <KeyframeEditor
          api={api}
          clip={clip}
          shown={shown}
          onShownChange={setOpened}
          selection={selection}
          onSelection={setSelection}
        />
        {shown.length > 0 && (
          <div className="mt-2.5">
            <CurveEditor
              api={api}
              clip={clip}
              keys={shown}
              selection={selection}
              onSelection={setSelection}
            />
          </div>
        )}
        {focus && (
          <div className="mt-2">
            <Row>
              <Chip
                title="Re-ease this property so it starts and stops gently"
                onClick={() => {
                  const keys = autoFit(clip, focus);
                  if (keys.length < 2) {
                    api.toast("Needs at least two keys", "bad");
                    return;
                  }
                  const next = [...clip.keyframes.filter((t) => t.key !== focus), { key: focus, keys }];
                  api.edit((p) => patchClips(p, [clip.id], { keyframes: next }), "Auto ease");
                }}
              >
                Auto ease {labelFor(focus)}
              </Chip>
              <Chip
                title="Remove every keyframe on this clip"
                disabled={!clip.keyframes.length}
                onClick={() => {
                  api.edit((p) => patchClips(p, [clip.id], { keyframes: [] }), "Clear animation");
                  setOpened([]);
                  setSelection([]);
                }}
              >
                Clear all
              </Chip>
            </Row>
          </div>
        )}
      </Group>

      <Group title="Presets" collapsible id="motion.presets">
        <Hint>Each preset writes real keyframes, so you can reshape it afterwards.</Hint>
        <div className="grid grid-cols-2 gap-1.5">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className="rounded-[8px] border border-shell-line bg-shell-3 px-2.5 py-2 text-left transition-colors hover:border-green-on-shell/70"
            >
              <span className="block text-[0.8125rem] font-semibold text-shell-ink">{p.name}</span>
              <span className="mt-0.5 block text-[0.6875rem] leading-tight text-shell-text">{p.hint}</span>
            </button>
          ))}
        </div>
      </Group>

      <Group title="Speed ramp" collapsible id="motion.ramp" note="Ease a clip into slow motion and back out.">
        <Hint>
          Speed over the length of the clip. 1× is the clip&apos;s own speed; the area under the curve is how
          much of the source gets used, so a slower stretch makes the clip run longer.
        </Hint>
        <RampCurve api={api} clip={clip} ramp={ramp} onChange={setRamp} />
        <div className="mt-2 flex items-baseline justify-between text-[0.75rem]">
          <span className="text-shell-text">Resulting length</span>
          <span className="font-mono tabular-nums text-shell-ink">
            {fmtDuration(ramped)}
            {ramp ? <span className="ml-1.5 text-shell-text">was {fmtDuration(flat)}</span> : null}
          </span>
        </div>
        <div className="mt-2">
          <Row>
            {rampPresets.map((p) => (
              <Chip key={p.id} title={p.hint} onClick={() => setRamp(p.build(clip, tLocal), p.name)}>
                {p.name}
              </Chip>
            ))}
          </Row>
        </div>
        <div className="mt-2">
          <Row>
            <BarButton
              title="Hold the frame under the playhead for one second"
              onClick={() => {
                setRamp(freezeAt(clip, tLocal, 1), "Freeze frame");
                api.toast("Frame held for 1s");
              }}
            >
              Freeze frame
            </BarButton>
            <BarButton disabled={!ramp} onClick={() => setRamp(null, "Remove ramp")}>
              Remove ramp
            </BarButton>
          </Row>
        </div>
      </Group>
    </>
  );
}

/* ---------------------------------------------------------------------------
   The speed curve

   Deliberately plainer than CurveEditor: a ramp has a handful of points and
   one unit, so it needs no axis switching and no marquee — just points you can
   drag, and the same frame snapping.
--------------------------------------------------------------------------- */

const RP = { l: 26, r: 10, t: 10, b: 16 };
const RH = 96;

function RampCurve({
  api,
  clip,
  ramp,
  onChange,
}: {
  api: EditorApi;
  clip: Clip;
  ramp: SpeedRamp | null;
  onChange: (r: SpeedRamp | null, label: string, live?: boolean) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ idx: number; moved: boolean } | null>(null);
  const [width, setWidth] = useState(300);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => setWidth(Math.max(180, el.clientWidth || 300));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dur = Math.max(0.1, clipDuration(clip));
  const fps = Math.max(1, api.project.frameRate || 30);
  const pw = Math.max(40, width - RP.l - RP.r);
  const ph = RH - RP.t - RP.b;

  const top = useMemo(() => {
    let hi = 2;
    for (const p of ramp?.points ?? []) hi = Math.max(hi, p.speed);
    return Math.ceil(hi);
  }, [ramp]);

  const xOf = (t: number) => RP.l + (clamp(t, 0, dur) / dur) * pw;
  const yOf = (s: number) => RP.t + ph - (clamp(s, 0, top) / top) * ph;

  const path = useMemo(() => {
    if (!ramp) return "";
    const steps = Math.max(24, Math.round(pw / 3));
    let d = "";
    for (let i = 0; i < steps; i++) {
      const t = (dur * i) / (steps - 1);
      d += `${i === 0 ? "M" : "L"}${xOf(t).toFixed(2)} ${yOf(rampSpeedAt(ramp, t)).toFixed(2)}`;
    }
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ramp, pw, dur, top]);

  function move(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d || !ramp) return;
    const box = svgRef.current?.getBoundingClientRect();
    if (!box) return;
    d.moved = true;
    const frame = 1 / fps;
    let t = clamp(((e.clientX - box.left - RP.l) / pw) * dur, 0, dur);
    if (!e.shiftKey) t = Math.round(t / frame) * frame;
    let s = clamp((1 - (e.clientY - box.top - RP.t) / ph) * top, 0, top);
    if (!e.shiftKey) s = Math.round(s * 20) / 20;
    const points = ramp.points.map((p, i) => (i === d.idx ? { ...p, t, speed: s } : p));
    onChange(speedRamp(clip, points), "Speed ramp", true);
  }

  function up() {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.moved) api.commit("Speed ramp");
  }

  const playT = api.time - clip.start;

  return (
    <div ref={wrapRef} className="w-full">
      <svg
        ref={svgRef}
        width={width}
        height={RH}
        viewBox={`0 0 ${width} ${RH}`}
        role="application"
        aria-label="Speed over the clip. Drag a point to change the speed at that moment."
        className="touch-none select-none rounded-[10px] border border-shell-line bg-shell-3"
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {[0, 1, 2].map((i) => {
          const s = (top * i) / 2;
          return (
            <g key={i}>
              <line
                x1={RP.l}
                x2={RP.l + pw}
                y1={yOf(s)}
                y2={yOf(s)}
                stroke="currentColor"
                className="text-shell-line"
                strokeWidth={Math.abs(s - 1) < 1e-6 ? 1 : 0.5}
              />
              <text x={3} y={yOf(s) + 3} className="fill-current text-shell-text" style={{ fontSize: 9 }}>
                {s.toFixed(s < 1 ? 1 : 0)}×
              </text>
            </g>
          );
        })}
        <line
          x1={RP.l}
          x2={RP.l + pw}
          y1={yOf(1)}
          y2={yOf(1)}
          stroke="currentColor"
          className="text-shell-ink/30"
          strokeDasharray="3 3"
        />

        {!ramp && (
          <text
            x={RP.l + pw / 2}
            y={RP.t + ph / 2 + 3}
            textAnchor="middle"
            className="fill-current text-shell-text"
            style={{ fontSize: 10 }}
          >
            No ramp — pick one below
          </text>
        )}

        {path && <path d={path} fill="none" stroke="var(--color-green-on-shell)" strokeWidth={1.8} />}

        {playT >= 0 && playT <= dur && (
          <line
            x1={xOf(playT)}
            x2={xOf(playT)}
            y1={RP.t - 3}
            y2={RP.t + ph + 3}
            stroke="currentColor"
            className="text-green-on-shell"
            strokeWidth={1.2}
          />
        )}

        {(ramp?.points ?? []).map((p, i) => (
          <circle
            key={i}
            cx={xOf(p.t)}
            cy={yOf(p.speed)}
            r={5}
            fill="var(--color-shell-2, #fff)"
            stroke="var(--color-green-on-shell)"
            strokeWidth={1.8}
            tabIndex={0}
            role="button"
            aria-label={`Speed ${p.speed.toFixed(2)} times at ${p.t.toFixed(2)} seconds`}
            className="cursor-grab outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-green-on-shell)]"
            onPointerDown={(e) => {
              e.preventDefault();
              dragRef.current = { idx: i, moved: false };
              (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
            }}
            onKeyDown={(e) => {
              if (!ramp) return;
              const big = e.shiftKey ? 10 : 1;
              const frame = 1 / fps;
              let dt = 0;
              let ds = 0;
              if (e.key === "ArrowLeft") dt = -frame * big;
              else if (e.key === "ArrowRight") dt = frame * big;
              else if (e.key === "ArrowUp") ds = 0.05 * big;
              else if (e.key === "ArrowDown") ds = -0.05 * big;
              else if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                onChange(speedRamp(clip, ramp.points.filter((_, j) => j !== i)), "Remove ramp point");
                return;
              } else return;
              e.preventDefault();
              const points = ramp.points.map((q, j) =>
                j === i ? { ...q, t: clamp(q.t + dt, 0, dur), speed: q.speed + ds } : q,
              );
              onChange(speedRamp(clip, points), "Speed ramp");
            }}
          />
        ))}
      </svg>
    </div>
  );
}
