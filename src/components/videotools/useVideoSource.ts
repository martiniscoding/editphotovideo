"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { probeFile, releaseAsset } from "../../video/probe";
import { importAssetAsClip } from "../../video/project";
import { capabilities } from "../../video/quality";
import { emptyProject, type Capabilities, type MediaAsset, type Project } from "../../video/types";

/**
 * Opening one file, for a page that only ever has one.
 *
 * The editor's `useEditor` does this and twenty other things; a single-task
 * page needs the first six lines of it. What it does NOT do is invent a second
 * import path — `probeFile` and `importAssetAsClip` are the same two calls the
 * editor makes, so a file that opens here opens there and a file that fails
 * here fails there with the same words.
 *
 * `detachAudio: false` is the one deliberate difference. The editor puts a
 * clip's soundtrack on its own audio track so it can be mixed against others;
 * here there is nothing to mix it against, and one clip instead of two makes
 * every trim, ripple and crop below a single call rather than a loop.
 * `mixdown` picks up audio from any unmuted clip whose asset has sound, so the
 * exported file is identical either way.
 */

export type Source = {
  file: File;
  asset: MediaAsset;
  /** The asset imported as a clip at t=0. Tools derive from this, never mutate it. */
  project: Project;
  /** What the exporter needs to find the bytes again. */
  blobs: Map<string, Blob>;
};

export type SourceState = {
  source: Source | null;
  loading: boolean;
  error: string | null;
  caps: Capabilities | null;
  open: (file: File) => void;
  reset: () => void;
};

/**
 * `needsPicture` is for the tools that cannot do anything with a sound-only
 * file (GIF, trim, vertical). Saying so on import beats letting someone wait
 * for an export that was never going to contain a picture.
 */
export function useVideoSource({ needsPicture = true }: { needsPicture?: boolean } = {}): SourceState {
  const [source, setSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);

  // Held in a ref as well as in state so the unmount cleanup, which runs with
  // the state it closed over at mount, still frees the current asset's URLs.
  const live = useRef<MediaAsset | null>(null);
  const token = useRef(0);

  useEffect(() => {
    let alive = true;
    void capabilities().then((c) => {
      if (alive) setCaps(c);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(
    () => () => {
      if (live.current) releaseAsset(live.current);
      live.current = null;
    },
    [],
  );

  const reset = useCallback(() => {
    token.current++;
    if (live.current) releaseAsset(live.current);
    live.current = null;
    setSource(null);
    setError(null);
    setLoading(false);
  }, []);

  const open = useCallback(
    (file: File) => {
      const mine = ++token.current;
      if (live.current) releaseAsset(live.current);
      live.current = null;
      setSource(null);
      setError(null);
      setLoading(true);

      void (async () => {
        try {
          const asset = await probeFile(file);
          if (token.current !== mine) {
            releaseAsset(asset);
            return;
          }
          if (needsPicture && !asset.hasVideo) {
            releaseAsset(asset);
            setLoading(false);
            setError(
              `${file.name} has sound but no picture, and this tool works on the picture. If you wanted the sound on its own, Get the audio can open it; if this really is a video, it may use a codec this browser cannot decode — try converting it to MP4 first.`,
            );
            return;
          }
          if (asset.duration <= 0 && asset.kind !== "image") {
            releaseAsset(asset);
            setLoading(false);
            setError(
              `${file.name} opened, but this browser could not work out how long it is, which usually means the file is truncated or still being written. Try re-exporting it from wherever it came from, or open it in the full editor where you can set the length by hand.`,
            );
            return;
          }

          const project = importAssetAsClip(emptyProject(baseName(file.name)), asset, {
            detachAudio: false,
            stillDuration: 5,
          });
          live.current = asset;
          setSource({
            file,
            asset,
            project,
            blobs: new Map([[asset.id, file as Blob]]),
          });
          setLoading(false);
        } catch (e) {
          if (token.current !== mine) return;
          setLoading(false);
          setError(messageFor(file, e));
        }
      })();
    },
    [needsPicture],
  );

  return { source, loading, error, caps, open, reset };
}

/** Never a dead end: say what happened and what to try next. */
function messageFor(file: File, e: unknown): string {
  const base = e instanceof Error ? e.message : "That file could not be opened.";
  const ext = (file.name.match(/\.([^.]+)$/)?.[1] ?? "").toLowerCase();
  if (ext === "mkv" || ext === "avi" || ext === "wmv" || ext === "flv") {
    return `${base} ${ext.toUpperCase()} files often hold a codec browsers do not ship. Re-saving it as an MP4 in whatever recorded it is usually the quickest fix.`;
  }
  return `${base} If it plays elsewhere on this machine, the codec inside it is one this browser cannot decode — an MP4 with H.264 always works.`;
}

/** "holiday.final.mp4" -> "holiday.final" */
export function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "video";
}
