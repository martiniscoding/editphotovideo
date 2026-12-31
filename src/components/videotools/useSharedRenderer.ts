"use client";

import { useCallback, useEffect, useRef } from "react";
import { Renderer } from "../../video/gl/renderer";

/**
 * One WebGL2 context for the lifetime of a tool page.
 *
 * Every live readout on these pages — the measured GIF weight, the vertical
 * preview frame — runs part of the export pipeline, and each of those calls
 * will happily build a renderer of its own. The problem is that
 * `Renderer.dispose()` releases the GL objects but does not force the context
 * to be lost; the browser reclaims it at some later garbage collection, and
 * browsers cap live contexts at around sixteen per page. Fifteen drags of a
 * slider would be enough to start losing contexts that are still in use.
 *
 * So: one context, created on first need, resized by `createStage` on every
 * call, disposed when the page goes away.
 *
 * The caller must not run two things through it at once. On these pages
 * nothing does — a page has either a weigher or a preview, never both — and
 * each of those is single-flight.
 */
export function useSharedRenderer(): () => Renderer | undefined {
  const made = useRef(false);
  const renderer = useRef<Renderer | null>(null);

  useEffect(
    () => () => {
      renderer.current?.dispose();
      renderer.current = null;
      made.current = false;
    },
    [],
  );

  return useCallback(() => {
    if (!made.current && typeof document !== "undefined") {
      made.current = true;
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 16;
      renderer.current = Renderer.create(canvas);
    }
    return renderer.current ?? undefined;
  }, []);
}
