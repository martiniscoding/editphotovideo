"use client";

/**
 * "Where did this file go?" — the dialog that gets a restored project playing
 * again.
 *
 * A browser cannot keep your files. The edit survives a reload because it is
 * a few kilobytes of JSON in IndexedDB; the gigabyte of footage behind it may
 * not, and a project opened from a `.epvproj` never carries media at all. The
 * old behaviour was to open a timeline of blank clips and say nothing, which
 * reads as data loss. This says precisely which file is missing, how long it
 * was and how big, and takes you to a file picker.
 *
 * The match check is advisory on purpose. A re-encoded or trimmed copy of the
 * same shot is often exactly what the user means to relink, so a mismatch
 * warns and still links; only a wholly different duration is worth a sentence
 * of doubt.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { formatBytes } from "@/editor/encode";
import { probeFile } from "@/video/probe";
import { BarButton } from "../editor/ui";
import type { EditorApi } from "./useEditor";
import { fmtDuration } from "./util";

type RowState = { busy: boolean; warning: string | null };

/** Within this many seconds, two files are the same shot as far as we care. */
const DURATION_TOLERANCE = 0.25;

export default function RelinkDialog({ api, onClose }: { api: EditorApi; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});

  const missing = api.project.assets.filter((a) => api.missingAssets.includes(a.id));

  useEffect(() => {
    const el = dialogRef.current;
    el?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !el) return;
      const focusable = el.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // Nothing left to relink: the job is done, so get out of the way.
  useEffect(() => {
    if (api.missingAssets.length === 0) onClose();
  }, [api.missingAssets.length, onClose]);

  const locate = useCallback(
    (assetId: string) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "video/*,audio/*,image/*";
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        setRows((cur) => ({ ...cur, [assetId]: { busy: true, warning: null } }));
        const asset = api.project.assets.find((a) => a.id === assetId);
        let warning: string | null = null;
        try {
          const probed = await probeFile(file);
          // probeFile mints its own URLs for an asset we are about to throw
          // away; hand them straight back.
          if (probed.url.startsWith("blob:")) URL.revokeObjectURL(probed.url);
          if (probed.poster?.startsWith("blob:")) URL.revokeObjectURL(probed.poster);
          if (asset) {
            const dt = Math.abs(probed.duration - asset.duration);
            if (asset.duration > 0 && probed.duration > 0 && dt > DURATION_TOLERANCE) {
              warning = `This file runs ${fmtDuration(probed.duration)}, not ${fmtDuration(asset.duration)}. Linked anyway — check the clip before exporting.`;
            } else if (asset.size > 0 && Math.abs(probed.size - asset.size) > asset.size * 0.02) {
              warning = "Same length but a different size — probably a re-encode of the same shot.";
            }
          }
        } catch {
          warning = "That file could not be read as media, but it has been linked.";
        }
        await api.relinkMissing(assetId, file);
        setRows((cur) => ({ ...cur, [assetId]: { busy: false, warning } }));
      };
      input.click();
    },
    [api],
  );

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-black/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-relink-title"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="epv-shell epv-scroll flex max-h-full w-full max-w-[34rem] flex-col overflow-y-auto rounded-[16px] border border-shell-line bg-shell-2 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.6)] outline-none"
      >
        <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-shell-line bg-shell-2/95 px-5 py-3.5 backdrop-blur">
          <h2 id="video-relink-title" className="font-display text-[1.0625rem] font-bold text-shell-ink">
            Find your media
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-auto grid h-9 w-9 place-items-center rounded-full text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>

        <div className="px-5 py-4">
          <p className="text-[0.8125rem] leading-relaxed text-shell-text">
            Your edit is intact — the cuts, crops and colour are all here. What a
            browser cannot keep is the video itself, so{" "}
            {missing.length === 1 ? "one file needs" : `${missing.length} files need`}{" "}
            pointing at again. Clips using them stay on the timeline, marked, until
            you do.
          </p>

          <ul className="mt-4 space-y-2">
            {missing.map((a) => {
              const row = rows[a.id];
              return (
                <li
                  key={a.id}
                  className="rounded-[10px] border border-shell-line bg-shell-3 px-3 py-2.5"
                >
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[0.875rem] font-medium text-shell-ink">{a.name}</p>
                      <p className="font-mono text-[0.6875rem] text-shell-text">
                        {a.duration > 0 ? `${fmtDuration(a.duration)} · ` : ""}
                        {a.size > 0 ? formatBytes(a.size) : "size unknown"}
                        {a.width > 0 ? ` · ${a.width}×${a.height}` : ""}
                      </p>
                    </div>
                    <BarButton primary disabled={row?.busy} onClick={() => locate(a.id)}>
                      {row?.busy ? "Linking…" : "Locate…"}
                    </BarButton>
                  </div>
                  {row?.warning && (
                    <p className="mt-2 text-[0.75rem] leading-relaxed text-shell-ink">
                      <span aria-hidden="true">⚠ </span>
                      {row.warning}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <footer className="flex items-center gap-3 border-t border-shell-line px-5 py-3.5">
          <p className="flex-1 text-[0.75rem] text-shell-text">
            Nothing is uploaded. The file you pick is read on this device only.
          </p>
          <BarButton onClick={onClose}>Later</BarButton>
        </footer>
      </div>
    </div>
  );
}
