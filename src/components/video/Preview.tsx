"use client";

/**
 * The monitor.
 *
 * The one decision worth explaining: the preview is rendered at the size it is
 * displayed, never at the project's output size. A 4K project painted into a
 * 600px box would decode and shade sixteen times the pixels anybody can see,
 * and on a laptop that is the difference between scrubbing and stuttering.
 * Because the renderer is resolution independent and every rectangle in the
 * document is normalised, the small render and the full-size export come out
 * of the same code path — what you line up here is what lands in the file.
 *
 * Frames arrive asynchronously, so a scrub must be allowed to overtake itself:
 * at most one decode is in flight and at most one is queued, and the canvas
 * keeps the last good frame rather than flashing black while it waits.
 *
 * Three things sit on top of that loop, and all three are invisible when they
 * work: a *proxy* substitutes a 540p stand-in for the decoder on oversized
 * media, a *render cache* returns the finished picture for a frame nothing has
 * changed about, and a *governor* drops the render scale when frames run late
 * and raises it again when they do not. None of them touch the document, so
 * none of them can change what the export produces.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { rampedMediaTime } from "@/video/anim";
import { openFrameSource, type FrameSource } from "@/video/frames";
import { Renderer, type RenderLayer } from "@/video/gl/renderer";
import { lutForClip } from "@/video/gl/lut";
import { disposeOverlayImages, drawCaptions, drawOverlays, primeOverlayImages } from "@/video/overlay";
import { stabilisedTransform } from "@/video/stabilise";
import { frameBackground, pushBackdropUnder } from "@/video/backdrop";
import { PerfRecorder, type PerfStats, EMPTY_STATS } from "@/video/perf";
import { RenderCache, blitLayer, captureFrame, hashFrame, type CacheStats } from "@/video/rendercache";
import { ProxyStore } from "@/video/proxy";
import * as T from "@/video/timeline";
import CropOverlay from "./CropOverlay";
import StageOverlay from "./StageOverlay";
import PerfBadge, { usePerfBadge } from "./PerfBadge";
import {
  fadedOpacity,
  fallbackDraw,
  needsBackingCopy,
  visibleClipsAt,
  type Texture,
} from "./preview-draw";
import { formatTimecode, type Editor } from "./useEditor";

/** No preview is ever painted larger than this on its long edge. */
const MAX_PREVIEW = 2048;
/** How often the badge's figures are allowed to re-render, milliseconds. */
const BADGE_MS = 400;

export default function Preview({ api }: { api: Editor }) {
  const { project, time } = api;
  const wrapRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);

  const rendererRef = useRef<Renderer | null>(null);
  const soft = useRef<CanvasRenderingContext2D | null>(null);
  const sources = useRef(new Map<string, FrameSource>());
  const opening = useRef(new Map<string, Promise<FrameSource | null>>());
  /** Which open sources were opened against a proxy rather than the original. */
  const viaProxy = useRef(new Map<string, boolean>());

  const proxies = useRef<ProxyStore | null>(null);
  /** Set below; declared here so the effects above may schedule a repaint. */
  const runner = useRef<() => void>(() => {});

  // Lazy state rather than refs: both are plain objects that must outlive
  // every render and must never be rebuilt by one.
  const [perf] = useState(() => new PerfRecorder({ enabled: true }));
  const [cache] = useState(() => new RenderCache());

  const [box, setBox] = useState({ w: 0, h: 0 });
  const [softFallback, setSoftFallback] = useState(false);
  const [editingOverlay, setEditingOverlay] = useState<string | null>(null);
  const [, setProxyTick] = useState(0);

  const badge = usePerfBadge();
  const [stats, setStats] = useState<PerfStats>(EMPTY_STATS);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [proxyStats, setProxyStats] = useState<ReturnType<ProxyStore["summary"]> | null>(null);
  const lastBadgeAt = useRef(0);

  /* ---------- measurement ---------- */

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      setBox({ w: Math.max(0, r.width), h: Math.max(0, r.height) });
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const aspect = project.height > 0 ? project.width / project.height : 16 / 9;

  /* Derived during render rather than held in state: the box is the only
     thing actually measured, so everything else is a function of it. */
  const display = useMemo(() => {
    if (box.w <= 0 || box.h <= 0) return { w: 0, h: 0, x: 0, y: 0 };
    const pad = 24;
    const availW = Math.max(32, box.w - pad);
    const availH = Math.max(32, box.h - pad);
    const w = Math.min(availW, availH * aspect);
    const h = w / aspect;
    return {
      w: Math.round(w),
      h: Math.round(h),
      x: Math.round((box.w - w) / 2),
      y: Math.round((box.h - h) / 2),
    };
  }, [aspect, box.h, box.w]);

  const report = api.setFrameBox;
  useEffect(() => {
    report({ x: display.x, y: display.y, w: display.w, h: display.h });
  }, [report, display.x, display.y, display.w, display.h]);

  /* ---------- renderer lifetime ---------- */

  useEffect(() => {
    const canvas = glRef.current;
    if (!canvas) return;
    const made = Renderer.create(canvas);
    if (made) {
      rendererRef.current = made;
    } else {
      rendererRef.current = null;
      soft.current = canvas.getContext("2d");
      setSoftFallback(true);
      api.setNote("WebGL2 is unavailable — the preview is drawn on the CPU.");
    }
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      soft.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- proxies ---------- */

  /**
   * The size the monitor's backing store is actually allocated at. The proxy
   * decides whether a stand-in is worth building by comparing the media
   * against this, so it must be device pixels, not the CSS box.
   */
  const deviceSize = useMemo(() => {
    const dpr = typeof window === "undefined" ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const long = Math.max(display.w, display.h) * dpr;
    const shrink = long > MAX_PREVIEW ? MAX_PREVIEW / long : 1;
    return {
      w: Math.max(2, Math.round(display.w * dpr * shrink)),
      h: Math.max(2, Math.round(display.h * dpr * shrink)),
    };
  }, [display.h, display.w]);

  useEffect(() => {
    const store = new ProxyStore(() => setProxyTick((n) => n + 1));
    proxies.current = store;
    return () => {
      proxies.current = null;
      store.dispose();
    };
  }, []);

  // Fire-and-forget and idempotent: the store decides whether anything is
  // worth doing, and the user edits against the original until it is ready.
  useEffect(() => {
    const store = proxies.current;
    if (!store || deviceSize.w < 2) return;
    const used = new Set(project.clips.map((c) => c.assetId));
    for (const asset of project.assets) {
      if (!used.has(asset.id)) continue;
      const blob = api.blobs.get(asset.id);
      if (blob) store.request(asset, blob, deviceSize);
    }
  }, [api.blobs, deviceSize, project.assets, project.clips]);

  /* ---------- frame sources ---------- */

  const ensureSource = useCallback(
    async (assetId: string): Promise<FrameSource | null> => {
      const have = sources.current.get(assetId);
      if (have) return have;
      const pending = opening.current.get(assetId);
      if (pending) return pending;

      // The proxy is a decoder-side substitution and nothing more: the export
      // goes through its own `SourcePool` over the project's real assets.
      const stand = proxies.current?.use(assetId) ?? null;
      const asset = stand?.asset ?? project.assets.find((a) => a.id === assetId);
      const blob = stand?.blob ?? api.blobs.get(assetId);
      if (!asset || !blob) return null;
      viaProxy.current.set(assetId, Boolean(stand));
      const job = openFrameSource(asset, blob)
        .then((src) => {
          sources.current.set(assetId, src);
          return src;
        })
        .catch(() => null)
        .finally(() => {
          opening.current.delete(assetId);
        });
      opening.current.set(assetId, job);
      return job;
    },
    [api.blobs, project.assets],
  );

  const closeSource = useCallback((id: string) => {
    const src = sources.current.get(id);
    if (!src) return;
    try {
      src.close();
    } catch {
      /* already gone */
    }
    sources.current.delete(id);
    viaProxy.current.delete(id);
  }, []);

  // A source held open for an asset nobody uses is a decoder and a few hundred
  // megabytes doing nothing.
  useEffect(() => {
    const used = new Set(project.clips.map((c) => c.assetId));
    for (const id of Array.from(sources.current.keys())) {
      if (!used.has(id)) closeSource(id);
    }
  }, [closeSource, project.clips]);

  // A proxy that has just finished is only useful once the decoder it
  // replaces has been let go; the next frame reopens against the stand-in.
  useEffect(() => {
    const store = proxies.current;
    if (!store) return;
    let swapped = false;
    for (const [id, wasProxy] of Array.from(viaProxy.current.entries())) {
      if (!wasProxy && store.stateOf(id) === "ready") {
        closeSource(id);
        swapped = true;
      }
    }
    if (swapped) {
      cache.clear();
      perf.reset();
    }
  });

  useEffect(() => {
    const open = sources.current;
    return () => {
      for (const src of open.values()) {
        try {
          src.close();
        } catch {
          /* already gone */
        }
      }
      open.clear();
      cache.clear();
      disposeOverlayImages();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- overlay images ---------- */

  // Without this the image cache is empty and every ImageOverlay draws
  // nothing. Re-priming is cheap: assets already decoded are left alone.
  useEffect(() => {
    let alive = true;
    void primeOverlayImages(project, api.blobs).then(() => {
      if (alive) runner.current();
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.overlays, api.blobs]);

  /* ---------- render cache invalidation ---------- */

  /*
   * The key already guarantees correctness — it hashes everything that affects
   * the picture, so a stale entry can never be served. Invalidation exists
   * only to hand the memory back, which is why it can be this precise: every
   * `@/video/timeline` operation is pure, so a clip whose object identity
   * survived an edit cannot have changed.
   */
  const prevClips = useRef(project.clips);
  const prevOverlays = useRef(project.overlays);
  useEffect(() => {
    const before = new Map(prevClips.current.map((c) => [c.id, c]));
    const touched: string[] = [];
    for (const c of project.clips) {
      if (before.get(c.id) !== c) touched.push(c.id);
      before.delete(c.id);
    }
    for (const id of before.keys()) touched.push(id);
    if (touched.length) cache.invalidateClips(touched);
    prevClips.current = project.clips;

    const wasO = new Map(prevOverlays.current.map((o) => [o.id, o]));
    const touchedO: string[] = [];
    for (const o of project.overlays) {
      if (wasO.get(o.id) !== o) touchedO.push(o.id);
      wasO.delete(o.id);
    }
    for (const id of wasO.keys()) touchedO.push(id);
    if (touchedO.length) cache.invalidateOverlays(touchedO);
    prevOverlays.current = project.overlays;
  }, [cache, project.clips, project.overlays]);

  /* ---------- compose ---------- */

  const busy = useRef(false);
  const again = useRef(false);
  const cropClipId = api.tool === "crop" && api.activeClip ? api.activeClip.id : null;

  const stateRef = useRef({ project, time, display, cropClipId, editingOverlay });
  useEffect(() => {
    stateRef.current = { project, time, display, cropClipId, editingOverlay };
  });

  const compose = useCallback(async () => {
    const { project: p, time: t, display: d, cropClipId: cropId, editingOverlay: typing } =
      stateRef.current;
    const canvas = glRef.current;
    const over = overlayRef.current;
    if (!canvas || d.w <= 0 || d.h <= 0) return;

    const recorder = perf;
    const frames = cache;
    const scale = recorder.read().scale || 1;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const long = Math.max(d.w, d.h) * dpr;
    const shrink = long > MAX_PREVIEW ? MAX_PREVIEW / long : 1;
    const cw = Math.max(2, Math.round(d.w * dpr * shrink * scale));
    const ch = Math.max(2, Math.round(d.h * dpr * shrink * scale));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      rendererRef.current?.resize(cw, ch);
      // Every entry was captured at the old size, so none of them can be used.
      frames.clear();
    }
    if (over && (over.width !== cw || over.height !== ch)) {
      over.width = cw;
      over.height = ch;
    }

    const renderer = rendererRef.current;
    const key = hashFrame(p, t, { w: cw, h: ch }, { cropClipId: cropId, scale });

    recorder.mark("decode");
    const hit = frames.get(key);
    const layers: RenderLayer[] = [];
    let bytes = 0;

    if (!hit) {
      for (const clip of visibleClipsAt(p, t)) {
        const src = await ensureSource(clip.assetId);
        if (!src) continue;
        // The one media time for this clip on this frame: the decode and the
        // stabiliser must be keyed on exactly the same number, or a trimmed or
        // ramped clip is corrected with the wrong frame's measurement.
        const mediaT = rampedMediaTime(clip, t - clip.start);
        let frame: Awaited<ReturnType<FrameSource["frameAt"]>> = null;
        try {
          frame = await src.frameAt(mediaT);
        } catch {
          frame = null;
        }
        if (!frame) continue;

        // Keyframes are resolved against time *inside the clip*, so moving a
        // clip never disturbs its animation.
        let resolved: T.ResolvedClip = {
          crop: clip.crop,
          transform: clip.transform,
          color: clip.color,
          opacity: clip.opacity,
          volume: clip.volume,
        };
        try {
          resolved = T.resolveClipAt(clip, t - clip.start) ?? resolved;
        } catch {
          /* an unreadable keyframe falls back to the static values */
        }

        const cropping = cropId === clip.id;
        // Built-in looks live in code, not in project.luts, so resolving only
        // the project's own list made all twelve of them silently do nothing.
        const lut = lutForClip(p, clip.lutId);
        const trans =
          clip.transition &&
          clip.transition.kind !== "none" &&
          clip.transition.duration > 0 &&
          t - clip.start < clip.transition.duration
            ? {
                kind: clip.transition.kind,
                progress: Math.max(0, Math.min(1, (t - clip.start) / clip.transition.duration)),
              }
            : null;

        // Never read pixel dimensions off the decoded frame: with a proxy it
        // is 540p, and the asset is the only honest answer.
        const asset = p.assets.find((a) => a.id === clip.assetId);
        if (asset) bytes += Math.max(0, asset.width * asset.height * 2);

        layers.push({
          texture: frame as Texture,
          // While the crop tool is open the clip is shown whole and
          // untransformed, because you cannot judge what you are cutting away
          // if it is not drawn.
          crop: cropping ? null : resolved.crop,
          transform: cropping
            ? {
                rotate90: 0,
                flipH: false,
                flipV: false,
                straighten: 0,
                scale: 1,
                offsetX: 0,
                offsetY: 0,
              }
            : stabilisedTransform(clip, resolved.transform, mediaT),
          color: resolved.color,
          lut: lut ? { data: lut.data, size: lut.size, strength: clip.lutStrength } : null,
          // Keyed on the source plate by the renderer; the blurred bed below
          // deliberately keeps its green, because a keyed bed is a hole.
          key: clip.key ?? null,
          opacity: fadedOpacity(clip, t, resolved.opacity),
          blend: clip.blend,
          transition: trans,
        });

        // The blurred bed goes in directly underneath the shot it belongs to,
        // which is why this runs after the push and not before it. The export
        // makes the same call, so the two paths cannot drift.
        if (!cropping) pushBackdropUnder(layers, clip, p.width / Math.max(1, p.height));
      }
      recorder.noteBytes(bytes);
    }

    recorder.mark("render");
    const drawn = hit ? [blitLayer(hit)] : layers;
    if (renderer) {
      try {
        renderer.draw(drawn, frameBackground(visibleClipsAt(p, t), p.background));
      } catch {
        /* a lost context recovers on the next frame */
      }
    } else if (soft.current) {
      fallbackDraw(soft.current, drawn, frameBackground(visibleClipsAt(p, t), p.background), cw, ch);
    }

    recorder.mark("present");
    if (over) {
      const ctx = over.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, cw, ch);
        // A blur or pixelate patch reads the picture back out of this canvas,
        // so it needs the picture to be in it — the same blit the exporter
        // does, paid for only when such a patch is live.
        if (needsBackingCopy(p, t)) {
          try {
            ctx.drawImage(canvas, 0, 0, cw, ch);
          } catch {
            /* a canvas in a bad state loses the mask, not the monitor */
          }
        }
        // The overlay being typed into is drawn by its own textarea, on the
        // stage, in the overlay's own font — drawing it here as well would
        // double it up behind the caret.
        const shown =
          typing && p.overlays.some((o) => o.id === typing)
            ? { ...p, overlays: p.overlays.map((o) => (o.id === typing ? { ...o, hidden: true } : o)) }
            : p;
        try {
          drawOverlays(ctx, shown, t, cw, ch);
          drawCaptions(ctx, shown, t, cw, ch);
        } catch {
          /* an overlay that cannot draw must not take the monitor down */
        }
      }
    }

    if (!hit && renderer) {
      // Capturing is asynchronous and nothing waits on it: a cache that fails
      // to fill is slow, never wrong.
      void captureFrame(canvas).then((bmp) => {
        if (bmp) frames.put(key, bmp);
      });
    }

    const measured = recorder.measure();
    const now = performance.now();
    if (now - lastBadgeAt.current > BADGE_MS) {
      lastBadgeAt.current = now;
      setStats(measured);
      setCacheStats(frames.stats());
      setProxyStats(proxies.current?.summary() ?? null);
    }
  }, [cache, ensureSource, perf]);

  /**
   * At most one decode in flight and at most one queued: a fast scrub must be
   * allowed to overtake itself, and a stale frame is thrown away rather than
   * drawn.
   */
  useEffect(() => {
    runner.current = () => {
      if (busy.current) {
        again.current = true;
        return;
      }
      busy.current = true;
      requestAnimationFrame(() => {
        void compose().finally(() => {
          busy.current = false;
          if (again.current) {
            again.current = false;
            runner.current();
          }
        });
      });
    };
  }, [compose]);

  useEffect(() => {
    runner.current();
  }, [compose, project, time, display.w, display.h, cropClipId, editingOverlay]);

  /* ---------- chrome ---------- */

  const fps = project.frameRate > 0 ? project.frameRate : 30;
  const note = softFallback
    ? "Canvas2D"
    : api.caps && !api.caps.webCodecs
      ? "No WebCodecs"
      : null;

  return (
    <div
      ref={wrapRef}
      className="relative grid h-full min-h-0 w-full place-items-center overflow-hidden bg-shell"
    >
      {/* The frame's shadow is tuned for the white surround: a heavy black
          drop reads as soot against #ffffff, so it is soft and ink-tinted. */}
      <div
        className="relative shadow-[0_18px_44px_-24px_rgba(22,16,28,0.35)]"
        style={{ width: display.w || 1, height: display.h || 1 }}
      >
        <canvas
          ref={glRef}
          aria-label="Video preview"
          className="absolute inset-0 h-full w-full rounded-[4px]"
          style={{ background: project.background }}
        />
        <canvas
          ref={overlayRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
        {api.tool === "crop" && api.cropDraft && api.activeClip && (
          <CropOverlay api={api} clip={api.activeClip} width={display.w} height={display.h} />
        )}
        {/* The stage layer stands down entirely while the crop tool is open,
            so it can never swallow a grip meant for the crop box. */}
        {api.tool !== "crop" && (
          <StageOverlay
            api={api}
            width={display.w}
            height={display.h}
            editingId={editingOverlay}
            setEditingId={setEditingOverlay}
          />
        )}
      </div>

      {badge.on && (
        <PerfBadge
          stats={stats}
          cache={cacheStats}
          proxy={proxyStats}
          onClose={() => badge.setOn(false)}
        />
      )}

      {/* The readout sits at the bottom of the surround, but a tall frame
          reaches under it — so each figure carries its own dark pill and stays
          legible over white chrome and over the picture alike. */}
      <div className="pointer-events-none absolute bottom-2 left-3 right-3 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[0.6875rem] tabular-nums">
        <span className="rounded-full bg-ink/70 px-2 py-0.5 text-paper/80">
          {project.width} × {project.height}
        </span>
        <span className="rounded-full bg-ink/70 px-2 py-0.5 text-paper/80">
          {Math.round(fps * 100) / 100} fps
        </span>
        <span className="rounded-full bg-ink/70 px-2 py-0.5 text-paper">
          {formatTimecode(time, fps)}
        </span>
        {/* Captions stay on screen while you edit, but the export only burns
            them in when you ask it to — so say which you are looking at. */}
        {project.captions.length > 0 && (
          <span
            title="Captions are shown while you edit. They are only in the exported file if “Burn in captions” is on in Export."
            className="rounded-full bg-shell-3/90 px-2 py-0.5 text-[0.625rem] uppercase tracking-[0.08em] text-shell-text ring-1 ring-shell-line"
          >
            CC preview
          </span>
        )}
        {note && (
          <span className="rounded-full bg-shell-3/90 px-2 py-0.5 text-[0.625rem] uppercase tracking-[0.08em] text-shell-text ring-1 ring-shell-line">
            {note}
          </span>
        )}
        {/* Proxy building makes the first thirty seconds of a big clip scrub
            badly, and the only previous evidence of it was a figure inside a
            diagnostic badge that is off by default. One pill, while it runs,
            so the stutter has a visible reason and a visible end. */}
        {proxyStats && proxyStats.building > 0 && (
          <span
            aria-live="polite"
            title="A smaller stand-in is being built so scrubbing stays smooth. The export always uses the original."
            className="rounded-full bg-shell-3/90 px-2 py-0.5 text-[0.625rem] uppercase tracking-[0.08em] text-green-on-shell ring-1 ring-shell-line"
          >
            Preparing preview {Math.round(proxyStats.progress * 100)}%
          </span>
        )}
      </div>
    </div>
  );
}
