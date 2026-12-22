"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/editor/encode";
import type { MediaAsset } from "@/video/types";
import { Icon } from "../editor/ui";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { appendAsset, fmtDuration, totalDuration, usesAsset } from "./util";

/**
 * The imported files.
 *
 * A tile is a native drag source carrying `application/x-epv-asset`; the
 * timeline's lanes are the drop target. Using the HTML drag API rather than
 * pointer events here is deliberate — it is the one interaction that has to
 * cross two components that know nothing about each other, and the browser
 * already draws the drag image for free.
 */

export default function MediaBin({ api }: { api: EditorApi }) {
  const [filter, setFilter] = useState("");
  const [confirm, setConfirm] = useState<{ asset: MediaAsset; uses: number } | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [dropping, setDropping] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const assets = api.project.assets;

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter((a) => a.name.toLowerCase().includes(q));
  }, [assets, filter]);

  // Storage readout, if the persistence module offers one. It is optional, so
  // a missing module leaves the line out rather than breaking the panel.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const mod: unknown = await import("@/video/persist");
        const fn = (mod as { estimateUsage?: () => Promise<{ used: number; quota: number }> })
          .estimateUsage;
        if (typeof fn !== "function") return;
        const u = await fn();
        if (alive && u && Number.isFinite(u.used)) setUsage(u);
      } catch {
        /* no persistence module, or the browser refused the estimate */
      }
    })();
    return () => {
      alive = false;
    };
  }, [assets.length]);

  function addAt(assetId: string) {
    api.edit((p) => {
      const next = appendAsset(p, assetId, api.time);
      return { ...next, duration: totalDuration(next) };
    }, "Add clip");
  }

  function removeAsset(asset: MediaAsset) {
    api.edit(
      (p) => {
        const next = {
          ...p,
          assets: p.assets.filter((a) => a.id !== asset.id),
          clips: p.clips.filter((c) => c.assetId !== asset.id),
          overlays: p.overlays.filter((o) => !(o.kind === "image" && o.assetId === asset.id)),
        };
        return { ...next, duration: totalDuration(next) };
      },
      "Remove media",
    );
    setConfirm(null);
  }

  return (
    <section
      aria-label="Media"
      className={`flex min-h-0 w-full flex-col border-r border-shell-line bg-shell-2 ${
        dropping ? "ring-1 ring-inset ring-green-on-shell" : ""
      }`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDropping(false);
      }}
      onDrop={(e) => {
        setDropping(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void api.importFiles(e.dataTransfer.files);
      }}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-shell-line px-3 py-2">
        <h2 className="font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.1em] text-shell-ink">
          Media
        </h2>
        <span className="text-[0.75rem] text-shell-text/70">{assets.length}</span>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="ml-auto inline-flex h-8 items-center gap-1 rounded-full bg-green px-3 text-[0.75rem] font-semibold text-green-ink hover:bg-green-bright"
        >
          <Icon.Plus /> Add media
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept="video/*,audio/*,image/*"
          className="sr-only"
          onChange={(e) => {
            if (e.target.files?.length) void api.importFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </header>

      <div className="shrink-0 px-3 py-2">
        <label className="flex h-8 items-center gap-2 rounded-[8px] border border-shell-line bg-shell-3 px-2">
          <span className="text-shell-text/70">
            <VIcon.Search />
          </span>
          <span className="sr-only">Filter media by name</span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter…"
            className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-shell-ink outline-none placeholder:text-shell-text/50"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter("")}
              aria-label="Clear the filter"
              className="text-shell-text hover:text-shell-ink"
            >
              <Icon.Close />
            </button>
          )}
        </label>
      </div>

      {api.importing && (
        <p
          aria-live="polite"
          className="shrink-0 px-3 pb-2 text-[0.75rem] text-green-on-shell"
        >
          Importing {api.importing.name} — {api.importing.done} of {api.importing.total}
        </p>
      )}

      <div className="epv-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {!assets.length ? (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="grid w-full place-items-center gap-2 rounded-[10px] border border-dashed border-shell-line px-3 py-8 text-center text-[0.8125rem] text-shell-text hover:border-green-on-shell hover:text-shell-ink"
          >
            <VIcon.Film size={22} />
            Drop video, audio or images here
            <span className="text-[0.75rem] text-shell-text/70">
              Nothing leaves your device.
            </span>
          </button>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(116px,1fr))] gap-2">
            {shown.map((a) => (
              <li key={a.id}>
                <div
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("application/x-epv-asset", a.id);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onDoubleClick={() => addAt(a.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      addAt(a.id);
                    }
                  }}
                  title={`${a.name} — drag onto a track, or press Enter to add at the playhead`}
                  className="group relative block w-full cursor-grab overflow-hidden rounded-[9px] border border-shell-line bg-shell-3 text-left outline-none transition-colors hover:border-green-on-shell focus-visible:border-focus-on-shell active:cursor-grabbing"
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-[#0f0e15]">
                    {a.poster ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={a.poster}
                        alt=""
                        className="h-full w-full object-cover"
                        draggable={false}
                      />
                    ) : (
                      <span className="grid h-full w-full place-items-center text-shell-text/60">
                        {a.kind === "audio" ? <VIcon.Music size={20} /> : <Icon.Image />}
                      </span>
                    )}
                    {a.duration > 0 && (
                      <span className="absolute bottom-1 right-1 rounded-[4px] bg-black/70 px-1 font-mono text-[0.625rem] text-white">
                        {fmtDuration(a.duration)}
                      </span>
                    )}
                  </div>
                  <div className="px-1.5 py-1">
                    <p className="truncate text-[0.75rem] font-semibold text-shell-ink">{a.name}</p>
                    <p className="truncate font-mono text-[0.625rem] text-shell-text/75">
                      {a.width > 0 ? `${a.width}×${a.height}` : a.kind}
                      {a.frameRate > 0 ? ` · ${Math.round(a.frameRate)}fps` : ""} ·{" "}
                      {formatBytes(a.size)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${a.name}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      const uses = usesAsset(api.project, a.id);
                      if (uses > 0) setConfirm({ asset: a, uses });
                      else removeAsset(a);
                    }}
                    // A touch device has no hover, so a control revealed only on
                    // hover does not exist there. Coarse pointers always see it.
                    className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-[6px] bg-black/65 text-white/85 opacity-0 transition-opacity hover:text-coral focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
                  >
                    <Icon.Trash />
                  </button>
                </div>
              </li>
            ))}
            {!shown.length && (
              <li className="col-span-full py-6 text-center text-[0.8125rem] text-shell-text">
                Nothing matches “{filter}”.
              </li>
            )}
          </ul>
        )}
      </div>

      {usage && (
        <p className="shrink-0 border-t border-shell-line px-3 py-1.5 font-mono text-[0.6875rem] text-shell-text/75">
          {formatBytes(usage.used)} used
          {usage.quota > 0 ? ` of ${formatBytes(usage.quota)} available` : ""} on this device
        </p>
      )}

      {confirm && (
        <div
          className="fixed inset-0 z-[70] grid place-items-center bg-[rgba(6,5,10,0.72)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Remove media"
          onPointerDown={(e) => e.target === e.currentTarget && setConfirm(null)}
        >
          <div className="epv-shell w-full max-w-[22rem] rounded-[14px] border border-shell-line bg-shell-2 p-4">
            <h2 className="font-display text-[1rem] font-bold text-shell-ink">
              Remove “{confirm.asset.name}”?
            </h2>
            <p className="mt-2 text-[0.8125rem] leading-[1.55] text-shell-text">
              {confirm.uses === 1
                ? "One clip on the timeline uses this file. It will be removed too."
                : `${confirm.uses} clips on the timeline use this file. They will be removed too.`}{" "}
              You can undo this.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirm(null)}
                className="h-9 rounded-full px-3 text-[0.8125rem] font-semibold text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
              >
                Keep it
              </button>
              <button
                type="button"
                onClick={() => removeAsset(confirm.asset)}
                className="h-9 rounded-full border border-coral/40 px-4 text-[0.8125rem] font-semibold text-coral hover:bg-coral-dim"
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
