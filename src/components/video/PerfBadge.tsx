"use client";

/**
 * A diagnostic, not a dashboard.
 *
 * The temptation with performance work is to build a graph. A graph is a
 * second thing on screen competing with the picture, and the picture is the
 * product. So this is one quiet line of figures in a corner: the resolution
 * the preview is actually rendering at, the frame rate, whether a proxy is
 * carrying the scrub, and how often the render cache is hitting. Off by
 * default, dismissible, and it never moves or resizes as the numbers change —
 * every figure is tabular and fixed-width, because a readout that jitters is
 * more distracting than the stutter it is there to explain.
 */

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { describe, formatBytesShort, type PerfStats } from "@/video/perf";
import type { CacheStats } from "@/video/rendercache";

const STORAGE_KEY = "epv.video.perfBadge";

/* ---------------------------------------------------------------------------
   The toggle lives outside React.

   The page is statically exported, so the prerendered HTML cannot know what
   is in localStorage. Reading it in an effect and calling setState works but
   costs a cascading render on every mount; `useSyncExternalStore` with a
   server snapshot of `false` is the same behaviour expressed as what it
   actually is — a subscription to a value React does not own.
--------------------------------------------------------------------------- */

let badgeOn = false;
let badgeLoaded = false;
const badgeListeners = new Set<() => void>();

function loadBadge(): void {
  if (badgeLoaded) return;
  badgeLoaded = true;
  try {
    badgeOn = window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    /* private mode: stay off */
  }
}

function subscribeBadge(listener: () => void): () => void {
  loadBadge();
  badgeListeners.add(listener);
  return () => {
    badgeListeners.delete(listener);
  };
}

function setBadge(v: boolean): void {
  if (badgeOn === v) return;
  badgeOn = v;
  try {
    window.localStorage.setItem(STORAGE_KEY, v ? "1" : "0");
  } catch {
    /* private mode */
  }
  for (const l of badgeListeners) l();
}

/**
 * Whether the badge is showing, remembered across reloads and toggled with
 * Shift+Alt+P. Kept here rather than in the editor's state so wiring it up is
 * one line and nothing else has to know the badge exists.
 */
export function usePerfBadge(): { on: boolean; setOn: (v: boolean) => void; toggle: () => void } {
  const on = useSyncExternalStore(
    subscribeBadge,
    () => badgeOn,
    () => false,
  );

  const setOn = useCallback((v: boolean) => setBadge(v), []);
  const toggle = useCallback(() => setBadge(!badgeOn), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey) return;
      if (e.key.toLowerCase() !== "p") return;
      e.preventDefault();
      setBadge(!badgeOn);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return { on, setOn, toggle };
}

export type PerfBadgeProps = {
  stats: PerfStats;
  /** Render-cache figures, when there is a cache. */
  cache?: CacheStats | null;
  /** Proxy roll-up from `ProxyStore.summary()`. */
  proxy?: { building: number; ready: number; failed: number; progress: number } | null;
  onClose?: () => void;
};

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex items-baseline gap-1">
      <span className="text-[0.5625rem] uppercase tracking-[0.08em] text-shell-text">{label}</span>
      <span className="tabular-nums text-shell-ink">{value}</span>
    </span>
  );
}

export default function PerfBadge({ stats, cache, proxy, onClose }: PerfBadgeProps) {
  const sentence = describe(stats);
  const proxyLabel = !proxy
    ? null
    : proxy.building > 0
      ? `${Math.round(proxy.progress * 100)}%`
      : proxy.ready > 0
        ? "on"
        : proxy.failed > 0
          ? "off"
          : null;

  return (
    <div
      role="status"
      aria-live="off"
      aria-label="Preview performance"
      className="pointer-events-auto absolute bottom-2 right-2 z-20 max-w-[min(22rem,calc(100%-1rem))] rounded-md bg-shell-2/95 px-2 py-1 font-mono text-[0.625rem] leading-tight text-shell-ink shadow-[0_6px_18px_-12px_rgba(22,16,28,0.45)] ring-1 ring-shell-line backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <Figure label="fps" value={stats.fps > 0 ? stats.fps.toFixed(0) : "—"} />
        <Figure label="scale" value={`${Math.round(stats.scale * 100)}%`} />
        <Figure label="frame" value={`${stats.frame.toFixed(1)}ms`} />
        {cache && (
          <Figure
            label="cache"
            value={`${Math.round(cache.hitRate * 100)}% · ${formatBytesShort(cache.bytes)}`}
          />
        )}
        {proxyLabel && <Figure label="proxy" value={proxyLabel} />}
        {stats.peakBytes > 0 && <Figure label="mem" value={formatBytesShort(stats.bytesInFlight)} />}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Hide the performance readout"
            className="ml-auto -mr-0.5 rounded px-1 text-shell-text transition-colors hover:text-shell-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-shell-line"
          >
            ×
          </button>
        )}
      </div>
      {sentence && (
        <div className="mt-0.5 font-sans text-[0.625rem] text-shell-text">{sentence}</div>
      )}
    </div>
  );
}
