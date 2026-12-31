"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Note, TextInput } from "../tools/ToolShell";
import { parseTimecode, timecode } from "./VideoToolShell";

/**
 * Pick a piece of a video: the picture, a filmstrip, two handles and two
 * timecode boxes.
 *
 * Three findings shaped this and are worth keeping in view if it is ever
 * rewritten:
 *
 *  - A CapCut reviewer's complaint, verbatim: *"there is nowhere to edit the
 *    length except by the slider"*. So the handles have typed timecode boxes
 *    beside them, and the boxes accept `7`, `7.5` or `0:07.5`.
 *  - img.ly's mobile-timeline write-up: the handles must be big (44px of hit
 *    area on touch) and the preview frame must follow the handle you are
 *    dragging, not the playhead, so you are judging the cut you are making.
 *  - CMU's novice study: people lose their place. The filmstrip is here so the
 *    whole clip is always visible as pictures, never as an abstract bar.
 *
 * The filmstrip is drawn by seeking a second, hidden video element. If that
 * fails — some codecs seek badly, some files are longer than the decoder
 * likes — the bar renders plain and nothing else changes.
 */

const HANDLE_HIT = 44; // px; the touch target, not the drawn width.

export type Range = { a: number; b: number };

/* -------------------------------------------------------------- strip ---- */

function useFilmstrip(url: string, duration: number, count: number): string[] {
  const [frames, setFrames] = useState<string[]>([]);

  useEffect(() => {
    if (!url || duration <= 0) return;
    let dead = false;
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = "anonymous";
    video.src = url;

    const out: string[] = [];

    const seekTo = (t: number) =>
      new Promise<boolean>((resolve) => {
        // A seek that never lands must not hang the strip for ever.
        const timer = setTimeout(() => {
          cleanup();
          resolve(false);
        }, 4000);
        const ok = () => {
          clearTimeout(timer);
          cleanup();
          resolve(true);
        };
        const bad = () => {
          clearTimeout(timer);
          cleanup();
          resolve(false);
        };
        const cleanup = () => {
          video.removeEventListener("seeked", ok);
          video.removeEventListener("error", bad);
        };
        video.addEventListener("seeked", ok);
        video.addEventListener("error", bad);
        video.currentTime = t;
      });

    void (async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          const ok = () => resolve();
          const bad = () => reject(new Error("metadata"));
          video.addEventListener("loadeddata", ok, { once: true });
          video.addEventListener("error", bad, { once: true });
          setTimeout(() => reject(new Error("slow")), 8000);
        });
        if (dead) return;

        const h = 56;
        const w = Math.max(
          2,
          Math.round((h * (video.videoWidth || 16)) / (video.videoHeight || 9)),
        );
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        for (let i = 0; i < count; i++) {
          if (dead) return;
          // Mid-cell rather than cell start: a thumbnail of the very first
          // frame of a fade-in is a black rectangle.
          const t = ((i + 0.5) / count) * duration;
          if (!(await seekTo(Math.min(t, Math.max(0, duration - 0.05))))) break;
          if (dead) return;
          ctx.drawImage(video, 0, 0, w, h);
          out.push(canvas.toDataURL("image/jpeg", 0.6));
          setFrames(out.slice());
        }
      } catch {
        // No strip. The bar still works; that is the whole fallback.
      } finally {
        video.removeAttribute("src");
        video.load();
      }
    })();

    return () => {
      dead = true;
      video.removeAttribute("src");
      video.load();
    };
  }, [url, duration, count]);

  return frames;
}

/* ------------------------------------------------------------ the bar ---- */

function Handle({
  side,
  pct,
  label,
  value,
  min,
  max,
  onDrag,
  onKey,
}: {
  side: "a" | "b";
  pct: number;
  label: string;
  value: number;
  min: number;
  max: number;
  onDrag: (pointer: React.PointerEvent<HTMLDivElement>) => void;
  onKey: (delta: number) => void;
}) {
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={Number(min.toFixed(2))}
      aria-valuemax={Number(max.toFixed(2))}
      aria-valuenow={Number(value.toFixed(2))}
      aria-valuetext={timecode(value)}
      onPointerDown={onDrag}
      onKeyDown={(e) => {
        const big = e.shiftKey ? 1 : 0.1;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          onKey(-big);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          onKey(big);
        }
      }}
      style={{ left: `${pct}%`, width: HANDLE_HIT, marginLeft: -HANDLE_HIT / 2 }}
      className="absolute inset-y-0 z-10 flex cursor-ew-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-violet"
    >
      <span
        aria-hidden="true"
        className={`h-full w-[10px] rounded-[4px] bg-coral shadow-[0_0_0_1px_rgba(0,0,0,0.25)] ${
          side === "a" ? "mr-auto" : "ml-auto"
        }`}
      />
    </div>
  );
}

export function TrimBar({
  duration,
  value,
  onChange,
  posterUrl,
  onScrub,
}: {
  duration: number;
  value: Range;
  onChange: (next: Range) => void;
  /** The media URL used to draw the filmstrip. */
  posterUrl: string;
  /** Called with the time under the handle while one is being dragged. */
  onScrub?: (t: number | null) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const strip = useFilmstrip(posterUrl, duration, 10);
  const minSpan = Math.min(0.1, duration / 20);

  const pick = useCallback(
    (clientX: number): number => {
      const el = track.current;
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      const f = r.width > 0 ? (clientX - r.left) / r.width : 0;
      return Math.max(0, Math.min(duration, f * duration));
    },
    [duration],
  );

  const drag = useCallback(
    (side: "a" | "b") => (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const t = pick(ev.clientX);
        if (side === "a") {
          const a = Math.min(t, value.b - minSpan);
          onChange({ a: Math.max(0, a), b: value.b });
          onScrub?.(Math.max(0, a));
        } else {
          const b = Math.max(t, value.a + minSpan);
          onChange({ a: value.a, b: Math.min(duration, b) });
          onScrub?.(Math.min(duration, b));
        }
      };
      const up = () => {
        el.releasePointerCapture(e.pointerId);
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        onScrub?.(null);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    },
    [pick, value.a, value.b, minSpan, duration, onChange, onScrub],
  );

  const pctA = duration > 0 ? (value.a / duration) * 100 : 0;
  const pctB = duration > 0 ? (value.b / duration) * 100 : 100;

  return (
    <div
      ref={track}
      className="relative h-[56px] w-full select-none overflow-hidden rounded-[10px] bg-night ring-1 ring-edge"
    >
      <div aria-hidden="true" className="absolute inset-0 flex">
        {strip.length > 0
          ? strip.map((src, i) => (
              // Data URLs of the user's own frames; next/image has nothing to add.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                src={src}
                alt=""
                className="h-full min-w-0 flex-1 object-cover opacity-80"
              />
            ))
          : null}
      </div>
      {/* Everything outside the selection is dimmed, so the kept part reads
          as the picture and the rest reads as gone. */}
      <div
        aria-hidden="true"
        className="absolute inset-y-0 left-0 bg-night/75"
        style={{ width: `${pctA}%` }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-y-0 right-0 bg-night/75"
        style={{ width: `${100 - pctB}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 border-y-2 border-coral"
        style={{ left: `${pctA}%`, width: `${Math.max(0, pctB - pctA)}%` }}
      />
      <Handle
        side="a"
        pct={pctA}
        label="Start of the selection"
        value={value.a}
        min={0}
        max={duration}
        onDrag={drag("a")}
        onKey={(d) =>
          onChange({ a: Math.max(0, Math.min(value.a + d, value.b - minSpan)), b: value.b })
        }
      />
      <Handle
        side="b"
        pct={pctB}
        label="End of the selection"
        value={value.b}
        min={0}
        max={duration}
        onDrag={drag("b")}
        onKey={(d) =>
          onChange({ a: value.a, b: Math.min(duration, Math.max(value.b + d, value.a + minSpan)) })
        }
      />
    </div>
  );
}

/* -------------------------------------------------------- the picture ---- */

/**
 * The video, playing only the selection.
 *
 * `scrub` wins over playback: while a handle is being dragged the frame under
 * that handle is what is shown, which is the whole point of dragging it.
 */
export function RangePreview({
  url,
  range,
  scrub,
  className = "",
}: {
  url: string;
  range: Range;
  scrub?: number | null;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const v = ref.current;
    if (!v || scrub === null || scrub === undefined) return;
    v.pause();
    setPlaying(false);
    v.currentTime = scrub;
  }, [scrub]);

  // Loop the selection rather than the file.
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const tick = () => {
      if (v.currentTime >= range.b - 0.02 || v.currentTime < range.a - 0.3) {
        v.currentTime = range.a;
      }
    };
    v.addEventListener("timeupdate", tick);
    return () => v.removeEventListener("timeupdate", tick);
  }, [range.a, range.b]);

  return (
    <div className={`relative overflow-hidden rounded-[12px] bg-night ring-1 ring-edge ${className}`}>      <video
        ref={ref}
        src={url}
        playsInline
        muted
        preload="metadata"
        className="mx-auto block max-h-[46vh] w-auto max-w-full"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button
        type="button"
        onClick={() => {
          const v = ref.current;
          if (!v) return;
          if (v.paused) {
            if (v.currentTime < range.a || v.currentTime >= range.b - 0.02) v.currentTime = range.a;
            void v.play();
          } else {
            v.pause();
          }
        }}
        className="absolute bottom-3 left-3 rounded-full bg-night/85 px-4 py-2 text-[0.875rem] font-bold text-bright ring-1 ring-edge backdrop-blur-sm hover:bg-night"
      >
        {playing ? "Pause" : "Play the selection"}
      </button>
    </div>
  );
}

/* --------------------------------------------------------- the numbers ---- */

export function RangeFields({
  duration,
  value,
  onChange,
}: {
  duration: number;
  value: Range;
  onChange: (next: Range) => void;
}) {
  const id = useId();
  const [aText, setA] = useState(timecode(value.a));
  const [bText, setB] = useState(timecode(value.b));
  const [bad, setBad] = useState<"a" | "b" | null>(null);

  // The boxes follow the handles, except while they are being typed in.
  const focused = useRef<"a" | "b" | null>(null);
  useEffect(() => {
    if (focused.current !== "a") setA(timecode(value.a));
    if (focused.current !== "b") setB(timecode(value.b));
  }, [value.a, value.b]);

  const commit = (which: "a" | "b", text: string) => {
    const n = parseTimecode(text);
    if (n === null || n < 0 || n > duration + 0.01) {
      setBad(which);
      return;
    }
    setBad(null);
    if (which === "a") onChange({ a: Math.min(n, value.b - 0.1), b: value.b });
    else onChange({ a: value.a, b: Math.max(n, value.a + 0.1) });
  };

  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <label className="block">
        <span className="mb-2 block text-[0.875rem] font-semibold text-dim">Starts at</span>
        <TextInput
          id={`${id}-a`}
          value={aText}
          inputMode="decimal"
          onFocus={() => (focused.current = "a")}
          onBlur={(e) => {
            focused.current = null;
            commit("a", e.target.value);
          }}
          onChange={(e) => setA(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit("a", (e.target as HTMLInputElement).value);
          }}
        />
      </label>
      <label className="block">
        <span className="mb-2 block text-[0.875rem] font-semibold text-dim">Ends at</span>
        <TextInput
          id={`${id}-b`}
          value={bText}
          inputMode="decimal"
          onFocus={() => (focused.current = "b")}
          onBlur={(e) => {
            focused.current = null;
            commit("b", e.target.value);
          }}
          onChange={(e) => setB(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit("b", (e.target as HTMLInputElement).value);
          }}
        />
      </label>
      <p className="pb-2.5 text-[0.9375rem] font-semibold text-bright">
        {timecode(value.b - value.a)} long
      </p>
      {bad && (
        <div className="sm:col-span-3">
          <Note>
            That is not a time inside this video. Type seconds (7.5) or minutes and seconds
            (1:07.5), anywhere from 0 to {timecode(duration)}.
          </Note>
        </div>
      )}
    </div>
  );
}
