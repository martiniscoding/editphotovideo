"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** True when the visitor has asked the system for less motion. */
export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return reduced;
}

/**
 * Shared drag/keyboard logic for the hero demo: the photo before/after
 * divider and the video playhead use the same gesture. `onTakeover` fires
 * the moment a person touches the control, which is how the demo knows to
 * stop playing itself and hand over.
 */
export function useScrub(initial: number, onTakeover?: () => void) {
  const [value, setValue] = useState(initial);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const takeover = useRef(onTakeover);
  useEffect(() => {
    takeover.current = onTakeover;
  }, [onTakeover]);

  const setFromX = useCallback((clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0) return;
    setValue(Math.min(1, Math.max(0, (clientX - r.left) / r.width)));
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      dragging.current = true;
      takeover.current?.();
      e.currentTarget.setPointerCapture(e.pointerId);
      setFromX(e.clientX);
    },
    [setFromX],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      setFromX(e.clientX);
    },
    [setFromX],
  );

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    dragging.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.025;
    let handled = true;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      setValue((v) => Math.max(0, v - step));
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      setValue((v) => Math.min(1, v + step));
    } else if (e.key === "Home") {
      setValue(0);
    } else if (e.key === "End") {
      setValue(1);
    } else {
      handled = false;
    }
    if (handled) {
      e.preventDefault();
      takeover.current?.();
    }
  }, []);

  return {
    value,
    setValue,
    trackRef,
    trackProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      style: { touchAction: "none" as const },
    },
    onKeyDown,
  };
}

/**
 * Runs a requestAnimationFrame loop and hands the caller the seconds elapsed
 * since the last frame, so each timeline decides for itself whether to wrap,
 * ping-pong or ease. Stops when the visitor prefers reduced motion, when the
 * tab is hidden, or when `playing` goes false -- which is what happens the
 * moment somebody scrubs the timeline themselves.
 */
export function usePlayhead({
  playing,
  onFrame,
}: {
  playing: boolean;
  onFrame: (deltaSeconds: number) => void;
}) {
  const reduced = usePrefersReducedMotion();
  const frame = useRef<number | null>(null);
  const last = useRef<number | null>(null);
  const cb = useRef(onFrame);
  useEffect(() => {
    cb.current = onFrame;
  }, [onFrame]);

  useEffect(() => {
    if (!playing || reduced) return;

    const stop = () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      last.current = null;
    };

    const tick = (now: number) => {
      if (last.current === null) last.current = now;
      // Clamp the delta so a backgrounded tab does not jump the playhead.
      const dt = Math.min(now - last.current, 64) / 1000;
      last.current = now;
      cb.current(dt);
      frame.current = requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else if (frame.current === null) {
        frame.current = requestAnimationFrame(tick);
      }
    };

    frame.current = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [playing, reduced]);

  return reduced;
}
