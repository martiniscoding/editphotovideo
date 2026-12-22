"use client";

/**
 * The chroma key and the motion tracker, as inspector panels.
 *
 * Both need to show the user a frame and let them point at it, and neither
 * can reach the preview canvas — the preview owns its own GL context and
 * repaints on the transport clock. So both panels decode the frame under the
 * playhead into a small canvas of their own. That turns out to be the better
 * answer anyway: the picker holds still while the timeline plays, the
 * eyedropper reads *source* pixels rather than pixels that have already been
 * cropped, graded and scaled to fit a panel, and the colour the user clicks
 * is exactly the colour the shader compares against.
 *
 * One `FrameSource` is opened per panel and closed on unmount. Frames handed
 * back by `frameAt` are owned by the source and are never closed here.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  KEY_PRESETS,
  NEUTRAL_KEY,
  keyStrength,
  sampleKeyColor,
  type ChromaKey,
} from "@/video/gl/keyer";
import { openFrameSource, type FrameSource } from "@/video/frames";
import {
  applyTrackToOverlay,
  smoothTrack,
  trackConfidence,
  trackRegion,
  type TrackBox,
  type TrackResult,
} from "@/video/track";
import { clipMediaTime, type Clip, type MaskOverlay, type Project } from "@/video/types";
import { BarButton, Chip, ColorField, Hint, Icon, Row, Slider } from "../editor/ui";
import { Busy, Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";

/* ---------------------------------------------------------------------------
   Reading and writing clip.key

   `key` is not in `types.ts` yet — the integrator folds it in. Until then it
   is read structurally, which keeps this file compiling against today's model
   and working against tomorrow's.
--------------------------------------------------------------------------- */

type KeyedClip = Clip & { key?: ChromaKey };

function keyOf(clip: Clip): ChromaKey {
  return (clip as KeyedClip).key ?? NEUTRAL_KEY;
}

function writeKey(api: EditorApi, clip: Clip, patch: Partial<ChromaKey>, label: string | null): void {
  const next: ChromaKey = { ...keyOf(clip), ...patch };
  const apply = (p: Project): Project => ({
    ...p,
    clips: p.clips.map((c) => (c.id === clip.id ? ({ ...c, key: next } as KeyedClip) : c)),
  });
  if (label) api.edit(apply, label);
  else api.preview(apply);
}

/* ---------------------------------------------------------------------------
   The shared frame picker
--------------------------------------------------------------------------- */

type Snapshot = { pixels: ImageData; w: number; h: number };

/** Longest side of the decoded still, in CSS pixels. Big enough to aim at,
 *  small enough that decoding and reading it back is imperceptible. */
const VIEW = 300;

function useClipFrame(api: EditorApi, clip: Clip) {
  const sourceRef = useRef<{ id: string; src: FrameSource } | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      sourceRef.current?.src.close();
      sourceRef.current = null;
    },
    [],
  );

  const open = useCallback(async (): Promise<FrameSource | null> => {
    const held = sourceRef.current;
    if (held && held.id === clip.assetId) return held.src;
    held?.src.close();
    sourceRef.current = null;
    const asset = api.project.assets.find((a) => a.id === clip.assetId);
    const blob = api.blobs.get(clip.assetId);
    if (!asset || !blob) return null;
    const src = await openFrameSource(asset, blob);
    sourceRef.current = { id: clip.assetId, src };
    return src;
  }, [api, clip.assetId]);

  const grab = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const src = await open();
      if (!src) {
        setError("This clip's file is not loaded on this device.");
        return;
      }
      const frame = await src.frameAt(clipMediaTime(clip, api.time));
      if (!frame) {
        setError("There is no frame at the playhead.");
        return;
      }
      const asset = api.project.assets.find((a) => a.id === clip.assetId);
      const aw = asset?.width || 16;
      const ah = asset?.height || 9;
      const w = Math.max(16, Math.round(aw >= ah ? VIEW : (VIEW * aw) / ah));
      const h = Math.max(16, Math.round((w * ah) / aw));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        setError("This browser would not give us a canvas.");
        return;
      }
      ctx.drawImage(frame as CanvasImageSource, 0, 0, w, h);
      setSnap({ pixels: ctx.getImageData(0, 0, w, h), w, h });
    } catch {
      setError("That frame could not be read.");
    } finally {
      setBusy(false);
    }
  }, [api, clip, open]);

  // One automatic grab per clip, so the panel is useful the moment it opens
  // without re-decoding every time the playhead moves.
  const grabbedFor = useRef<string>("");
  useEffect(() => {
    if (grabbedFor.current === clip.id) return;
    grabbedFor.current = clip.id;
    setSnap(null);
    void grab();
  }, [clip.id, grab]);

  return { snap, busy, error, grab, open };
}

type FrameViewProps = {
  snap: Snapshot | null;
  busy: boolean;
  error: string | null;
  onRefresh: () => void;
  /** Click to sample a colour; receives image-pixel coordinates. */
  onPick?: (x: number, y: number) => void;
  /** Drag to choose a region; receives a normalised box. */
  onBox?: (box: TrackBox) => void;
  box?: TrackBox | null;
};

function FrameView({ snap, busy, error, onRefresh, onPick, onBox, box }: FrameViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<TrackBox | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !snap) return;
    c.width = snap.w;
    c.height = snap.h;
    c.getContext("2d")?.putImageData(snap.pixels, 0, 0);
  }, [snap]);

  const at = (e: ReactPointerEvent): { nx: number; ny: number } | null => {
    const host = hostRef.current;
    if (!host) return null;
    const r = host.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      nx: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      ny: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };

  const shown = drag ?? box ?? null;

  return (
    <div className="mb-2.5">
      <div
        ref={hostRef}
        className={`relative overflow-hidden rounded-[10px] border border-shell-line bg-shell-3 ${
          onPick ? "cursor-crosshair" : onBox ? "cursor-crosshair" : ""
        }`}
        style={{ aspectRatio: snap ? `${snap.w} / ${snap.h}` : "16 / 9" }}
        onPointerDown={(e) => {
          const p = at(e);
          if (!p || !snap) return;
          if (onPick) {
            onPick(p.nx * snap.w, p.ny * snap.h);
            return;
          }
          if (onBox) {
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { x: p.nx, y: p.ny };
            setDrag({ x: p.nx, y: p.ny, w: 0, h: 0 });
          }
        }}
        onPointerMove={(e) => {
          if (!onBox || !start.current) return;
          const p = at(e);
          if (!p) return;
          const s = start.current;
          setDrag({
            x: Math.min(s.x, p.nx),
            y: Math.min(s.y, p.ny),
            w: Math.abs(p.nx - s.x),
            h: Math.abs(p.ny - s.y),
          });
        }}
        onPointerUp={() => {
          if (!onBox || !start.current) return;
          start.current = null;
          const d = drag;
          setDrag(null);
          // A stray click is not a region; anything under 2% of the frame is
          // smaller than the tracker's own template and would never lock.
          if (d && d.w > 0.02 && d.h > 0.02) onBox(d);
        }}
      >
        <canvas ref={canvasRef} className="h-full w-full object-contain" />
        {shown && (
          <div
            className="pointer-events-none absolute border-2 border-green-on-shell"
            style={{
              left: `${shown.x * 100}%`,
              top: `${shown.y * 100}%`,
              width: `${shown.w * 100}%`,
              height: `${shown.h * 100}%`,
            }}
          />
        )}
        {!snap && (
          <div className="absolute inset-0 grid place-items-center text-[0.8125rem] text-shell-text">
            {busy ? "Reading the frame…" : (error ?? "No frame yet")}
          </div>
        )}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="text-[0.75rem] text-shell-text/80">
          {error ?? (onPick ? "Click the screen behind your subject" : "Drag a box around what to follow")}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          title="Re-read the frame under the playhead"
          className="shrink-0 rounded-[6px] px-2 py-1 text-[0.75rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink disabled:opacity-40"
        >
          {busy ? "…" : "Refresh"}
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   KeyPanel
--------------------------------------------------------------------------- */

export function KeyPanel({ api, clip }: { api: EditorApi; clip: Clip }) {
  const key = keyOf(clip);
  const { snap, busy, error, grab } = useClipFrame(api, clip);
  const strength = keyStrength(key.color);

  type NumField = "similarity" | "smoothness" | "spill" | "choke" | "softness";
  const slider = (label: string, field: NumField, min: number, max: number) => (
    <Slider
      key={field}
      label={label}
      value={key[field]}
      min={min}
      max={max}
      suffix="%"
      disabled={!key.enabled}
      onChange={(v) => {
        const patch: Partial<ChromaKey> = {};
        patch[field] = v;
        writeKey(api, clip, patch, null);
      }}
      onCommit={() => api.commit(`Key: ${label}`)}
    />
  );

  return (
    <>
      <Group
        title="Chroma key"
        collapsible
        id="key"
        note="Green- or blue-screen removal, with spill suppression and a matte view."
        active={key.enabled}
        right={
          <Chip
            active={key.enabled}
            onClick={() => writeKey(api, clip, { enabled: !key.enabled }, "Chroma key")}
          >
            {key.enabled ? "On" : "Off"}
          </Chip>
        }
      >
        <Hint>
          Pulls the screen behind your subject out of the picture. Whatever is on the
          track below shows through, and the project background shows through where
          nothing is.
        </Hint>

        <FrameView
          snap={snap}
          busy={busy}
          error={error}
          onRefresh={() => void grab()}
          onPick={(x, y) => {
            if (!snap) return;
            const picked = sampleKeyColor(snap.pixels, x, y, 4);
            writeKey(api, clip, { color: picked, enabled: true }, "Pick key colour");
            api.toast(`Key colour ${picked}`);
          }}
        />

        <Row>
          <ColorField
            label="Screen colour"
            value={key.color}
            onChange={(v) => writeKey(api, clip, { color: v ?? NEUTRAL_KEY.color }, "Key colour")}
          />
          <span
            className="grid h-10 w-10 shrink-0 place-items-center rounded-[8px] border border-shell-line text-shell-text"
            title="Click the picture above to sample the screen"
            aria-hidden="true"
          >
            <Icon.Dropper />
          </span>
        </Row>

        {strength < 0.25 && (
          <p className="mt-2 flex items-start gap-1.5 text-[0.75rem] leading-snug text-shell-text">
            <span className="mt-0.5 shrink-0 text-green-on-shell">
              <VIcon.Warning />
            </span>
            That colour is close to grey. A key colour needs to be saturated, or the
            matte will take the whole frame with it.
          </p>
        )}

        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
          {KEY_PRESETS.map((p) => (
            <Chip
              key={p.id}
              title={p.hint}
              onClick={() => writeKey(api, clip, { ...p.patch, enabled: true }, `Key: ${p.name}`)}
            >
              {p.name}
            </Chip>
          ))}
        </div>
      </Group>

      {/* Matte controls only mean anything once a key is pulled; showing them
          beside a switched-off keyer made the inspector look like it had two
          unrelated panels for the same job. */}
      {key.enabled && (
      <Group title="Matte" collapsible id="key.matte" defaultOpen>
        <Row>
          <Chip
            grow
            active={key.view === "normal"}
            onClick={() => writeKey(api, clip, { view: "normal" }, "Key view")}
          >
            Picture
          </Chip>
          <Chip
            grow
            active={key.view === "matte"}
            title="Show the alpha channel. White is kept, black is cut, grey is the soft edge."
            onClick={() => writeKey(api, clip, { view: "matte" }, "Key view")}
          >
            Matte
          </Chip>
        </Row>
        {key.view === "matte" && (
          <p className="mt-2 text-[0.75rem] leading-snug text-shell-text">
            White stays, black goes. Raise <em>Similarity</em> until the background is
            solid black, then raise <em>Smoothness</em> until the hair comes back as grey.
            This view is for setting up only — turn it off before you export.
          </p>
        )}

        <div className="mt-2">
          {slider("Similarity", "similarity", 0, 100)}
          {slider("Smoothness", "smoothness", 0, 100)}
          {slider("Spill", "spill", 0, 100)}
          {slider("Choke", "choke", -100, 100)}
          {slider("Edge softness", "softness", 0, 100)}
        </div>

        <BarButton
          onClick={() => writeKey(api, clip, { ...NEUTRAL_KEY, enabled: key.enabled }, "Reset key")}
        >
          <Icon.Reset /> Reset the key
        </BarButton>
      </Group>
      )}
    </>
  );
}

/* ---------------------------------------------------------------------------
   TrackPanel
--------------------------------------------------------------------------- */

type RunState = { progress: number; frame: number; confidence: number } | null;

export function TrackPanel({ api, clip }: { api: EditorApi; clip: Clip }) {
  const { snap, busy, error, grab, open } = useClipFrame(api, clip);
  const [box, setBox] = useState<TrackBox | null>(null);
  const [result, setResult] = useState<TrackResult | null>(null);
  const [run, setRun] = useState<RunState>(null);
  const [smooth, setSmooth] = useState(35);
  const abort = useRef<AbortController | null>(null);
  const lastTick = useRef(0);

  const masks = api.project.overlays.filter((o): o is MaskOverlay => o.kind === "mask");
  const sel = api.selection;
  const selectedMask = sel.kind === "overlay" ? (masks.find((m) => m.id === sel.id) ?? null) : null;
  const [maskId, setMaskId] = useState<string | null>(null);
  const target = masks.find((m) => m.id === maskId) ?? selectedMask ?? masks[0] ?? null;

  useEffect(() => () => abort.current?.abort(), []);

  async function start() {
    if (!box) {
      api.toast("Drag a box around what to follow first", "bad");
      return;
    }
    const src = await open();
    if (!src) {
      api.toast("This clip's file is not loaded on this device", "bad");
      return;
    }
    const now = Math.min(clip.outPoint, Math.max(clip.inPoint, clipMediaTime(clip, api.time)));
    // The source only ever decodes forwards, so a reversed clip is tracked
    // from its in-point up to the playhead and the timeline mapping below
    // puts the samples back in the order the viewer sees them.
    const from = clip.reversed ? clip.inPoint : now;
    const to = clip.reversed ? now : clip.outPoint;

    const ctrl = new AbortController();
    abort.current = ctrl;
    setRun({ progress: 0, frame: 0, confidence: 0 });
    setResult(null);
    try {
      const res = await trackRegion(
        src,
        box,
        from,
        to,
        {},
        (p) => {
          // Thirty state updates a second would re-render the whole
          // inspector for a progress bar; ten is smooth enough to read.
          const t = performance.now();
          if (t - lastTick.current < 100) return;
          lastTick.current = t;
          setRun({ progress: p.progress, frame: p.frame, confidence: p.confidence });
        },
        ctrl.signal,
      );
      setResult(res);
      api.toast(res.message, res.reason === "done" ? "ok" : "bad");
    } finally {
      abort.current = null;
      setRun(null);
    }
  }

  /** Media seconds inside the asset -> timeline seconds. */
  function toTimeline(media: number): number {
    const speed = Math.max(0.01, clip.speed);
    return clip.reversed
      ? clip.start + (clip.outPoint - media) / speed
      : clip.start + (media - clip.inPoint) / speed;
  }

  function applyToMask() {
    if (!result || !target) return;
    const smoothed = smoothTrack(result, smooth / 100);
    const onTimeline: TrackResult = {
      ...smoothed,
      frames: smoothed.frames
        .map((p) => ({ ...p, t: toTimeline(p.t) }))
        .sort((a, b) => a.t - b.t),
    };
    const baked = applyTrackToOverlay(target, onTimeline);
    api.edit(
      (p) => ({ ...p, overlays: p.overlays.map((o) => (o.id === target.id ? baked : o)) }),
      "Track mask",
    );
    api.toast(`${target.name} follows the track`);
  }

  const conf = result ? trackConfidence(result) : null;
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  return (
    <Group title="Motion tracking" collapsible id="track" note="Make a mask or a title follow something in the shot.">
      <Hint>
        Follow a face, a plate or a logo through the shot, then hand the path to a
        blur mask so it travels with the subject instead of sitting in one place.
      </Hint>

      <FrameView
        snap={snap}
        busy={busy}
        error={error}
        onRefresh={() => void grab()}
        onBox={setBox}
        box={box}
      />

      <Row>
        <BarButton
          onClick={() => {
            if (!target) {
              api.toast("No mask on the timeline to borrow a box from", "bad");
              return;
            }
            setBox({
              x: Math.max(0, target.x - target.w / 2),
              y: Math.max(0, target.y - target.h / 2),
              w: target.w,
              h: target.h,
            });
          }}
          disabled={!target}
          title="Start from where the selected mask already is"
        >
          <VIcon.Track /> Use the mask&rsquo;s box
        </BarButton>
        <BarButton onClick={() => setBox(null)} disabled={!box}>
          <Icon.Reset /> Clear
        </BarButton>
      </Row>

      {run ? (
        // The editor's one busy treatment, shared with import, stabilisation
        // and export, rather than this panel's own bar.
        <div className="mt-2.5">
          <Busy
            label="Tracking"
            progress={run.progress}
            detail={`${run.frame} frames · match ${pct(run.confidence)}`}
            onCancel={() => abort.current?.abort()}
          />
        </div>
      ) : (
        <BarButton onClick={() => void start()} disabled={!box}>
          <VIcon.Track /> Track forward
        </BarButton>
      )}

      {conf && result && (
        <div className="mt-2.5 rounded-[8px] border border-shell-line bg-shell-3 px-2.5 py-2 text-[0.75rem] leading-relaxed text-shell-text">
          <div className="flex items-center gap-1.5 text-shell-ink">
            {result.reason === "done" ? <VIcon.Check /> : <VIcon.Warning />}
            <span>{result.message}</span>
          </div>
          <div className="mt-1 font-mono tabular-nums">
            match: last {pct(conf.last)} · average {pct(conf.mean)} · worst {pct(conf.min)}
          </div>
        </div>
      )}

      {result && result.frames.length > 1 && (
        <>
          <Slider
            label="Smoothing"
            value={smooth}
            min={0}
            max={100}
            suffix="%"
            onChange={setSmooth}
          />
          {masks.length > 1 && (
            <div className="mb-2 grid grid-cols-2 gap-1.5">
              {masks.map((m) => (
                <Chip key={m.id} active={target?.id === m.id} onClick={() => setMaskId(m.id)}>
                  {m.name}
                </Chip>
              ))}
            </div>
          )}
          <BarButton onClick={applyToMask} disabled={!target}>
            <VIcon.Check /> {target ? `Apply to ${target.name}` : "No mask to apply to"}
          </BarButton>
        </>
      )}
    </Group>
  );
}
