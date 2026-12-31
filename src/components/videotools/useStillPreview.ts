"use client";

import { useEffect, useRef, useState } from "react";
import { exportStill } from "../../video/export";
import { useSharedRenderer } from "./useSharedRenderer";
import type { ExportSettings, Project } from "../../video/types";

/**
 * A preview frame that is a real export frame.
 *
 * The one rule this project keeps breaking and paying for is "the preview and
 * the export must agree". The cheapest way to never break it is to make the
 * preview *be* the export: `exportStill` composites one frame through the
 * same stage, the same renderer, the same backdrop and the same resampler
 * that `exportProject` walks over every frame. If the preview shows a blurred
 * bed behind a 9:16 crop, the file has one, because the same function drew
 * both.
 *
 * It costs a decode and a composite, so it is driven by a settled key rather
 * than by every pointer move, and stale results are dropped rather than
 * raced, and it draws through the page's one shared WebGL context (see
 * `useSharedRenderer` for why that matters).
 */

export type StillPreview = {
  url: string | null;
  busy: boolean;
  /** True once a frame has been attempted and this browser could not draw it. */
  unavailable: boolean;
};

type Landed = { key: string; url: string | null };

export function useStillPreview({
  project,
  settings,
  blobs,
  time,
  /** Changes to this string are what trigger a new frame. Settle it first. */
  key,
  enabled = true,
}: {
  project: Project | null;
  settings: ExportSettings | null;
  blobs: Map<string, Blob> | null;
  time: number;
  key: string;
  enabled?: boolean;
}): StillPreview {
  const [landed, setLanded] = useState<Landed | null>(null);
  const getRenderer = useSharedRenderer();
  const seq = useRef(0);
  // The live object URL, held outside React so the unmount cleanup can revoke
  // it — a setState during unmount is a no-op and would leak the blob.
  const held = useRef<string | null>(null);

  useEffect(
    () => () => {
      seq.current++;
      if (held.current) URL.revokeObjectURL(held.current);
      held.current = null;
    },
    [],
  );

  const ready = enabled && project !== null && settings !== null && blobs !== null;

  useEffect(() => {
    if (!ready || !project || !settings || !blobs) return;
    const mine = ++seq.current;
    const renderer = getRenderer();

    void exportStill(
      project,
      time,
      settings,
      { blobs, ...(renderer ? { renderer } : {}) },
      "image/jpeg",
      0.9,
    )
      .then((blob) => {
        if (seq.current !== mine) return;
        if (!blob) {
          setLanded({ key, url: null });
          return;
        }
        if (held.current) URL.revokeObjectURL(held.current);
        held.current = URL.createObjectURL(blob);
        setLanded({ key, url: held.current });
      })
      .catch(() => {
        if (seq.current === mine) setLanded({ key, url: null });
      });
    // `key` is the trigger; everything else is read at the moment it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready, getRenderer]);

  return {
    url: landed?.url ?? null,
    // Derived rather than stored, so there is no setState in the effect body
    // and no frame where the spinner and the picture are both stale.
    busy: ready && landed?.key !== key,
    unavailable: landed !== null && landed.url === null,
  };
}
