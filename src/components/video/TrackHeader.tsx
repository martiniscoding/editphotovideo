"use client";

import { useRef, useState } from "react";
import type { Track } from "@/video/types";
import { Icon } from "../editor/ui";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { clamp, patchTrack, removeTrack } from "./util";

/**
 * The sticky left-hand column of the timeline: one row per track, with its
 * name, its mute/hide/lock switches, its volume and a grip for its height.
 *
 * The grip previews through `api.preview` while it is dragged and commits once
 * on release, for the same reason every drag in this editor does: a row of
 * undo entries called "Resize track" is worse than useless.
 */

export function ToolbarToggle({
  active,
  label,
  onClick,
  disabled,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-[7px] transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
        active ? "bg-green-on-shell text-shell" : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}

export function TrackHeader({
  api,
  track,
  top,
  height,
}: {
  api: EditorApi;
  track: Track;
  top: number;
  height: number;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(track.name);
  const resizeRef = useRef<{ y: number; h: number } | null>(null);

  const onResizeDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    resizeRef.current = { y: e.clientY, h: height };
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    const h = clamp(Math.round(r.h + (e.clientY - r.y)), 36, 220);
    api.preview((p) => patchTrack(p, track.id, { height: h }));
  };
  const onResizeUp = () => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    api.commit("Resize track");
  };

  return (
    <div
      className="absolute left-0 right-0 flex flex-col justify-between rounded-l-[6px] bg-shell-3/60 px-2 py-1.5"
      style={{ top, height }}
    >
      <div className="flex items-center gap-1.5">
        <span className="text-shell-text/70" aria-hidden="true">
          {track.kind === "audio" ? <VIcon.Music size={13} /> : <VIcon.Film size={13} />}
        </span>
        {renaming ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              setRenaming(false);
              const name = draft.trim();
              if (name && name !== track.name) {
                api.edit((p) => patchTrack(p, track.id, { name }), "Rename track");
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setRenaming(false);
            }}
            aria-label="Track name"
            className="h-6 min-w-0 flex-1 rounded-[4px] border border-green-on-shell bg-shell px-1 text-[0.75rem] text-shell-ink outline-none"
          />
        ) : (
          <button
            type="button"
            onDoubleClick={() => {
              setDraft(track.name);
              setRenaming(true);
            }}
            onClick={() => api.select({ kind: "none" })}
            className="min-w-0 flex-1 truncate text-left text-[0.75rem] font-semibold text-shell-ink"
            title={`${track.name} — double-click to rename`}
          >
            {track.name}
          </button>
        )}
      </div>

      <div className="flex items-center gap-0.5">
        <HeaderToggle
          label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
          active={track.muted}
          onClick={() => api.edit((p) => patchTrack(p, track.id, { muted: !track.muted }), "Mute track")}
        >
          {track.muted ? <VIcon.VolumeOff size={13} /> : <VIcon.Volume size={13} />}
        </HeaderToggle>
        {track.kind === "video" && (
          <HeaderToggle
            label={track.hidden ? `Show ${track.name}` : `Hide ${track.name}`}
            active={track.hidden}
            onClick={() => api.edit((p) => patchTrack(p, track.id, { hidden: !track.hidden }), "Hide track")}
          >
            {track.hidden ? <Icon.EyeOff /> : <Icon.Eye />}
          </HeaderToggle>
        )}
        <HeaderToggle
          label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
          active={track.locked}
          onClick={() => api.edit((p) => patchTrack(p, track.id, { locked: !track.locked }), "Lock track")}
        >
          {track.locked ? <Icon.Lock /> : <Icon.Unlock />}
        </HeaderToggle>
        <input
          type="range"
          min={0}
          max={200}
          step={1}
          value={Math.round(track.volume * 100)}
          aria-label={`${track.name} volume`}
          onChange={(e) => api.preview((p) => patchTrack(p, track.id, { volume: Number(e.target.value) / 100 }))}
          onPointerUp={() => api.commit("Track volume")}
          onKeyUp={() => api.commit("Track volume")}
          className="epv-range ml-1 h-3 min-w-0 flex-1"
        />
        <HeaderToggle
          label={`Remove ${track.name}`}
          active={false}
          onClick={() => api.edit((p) => removeTrack(p, track.id), "Remove track")}
        >
          <Icon.Trash />
        </HeaderToggle>
      </div>

      {/* Height grip. */}
      <div
        role="separator"
        aria-label={`Resize ${track.name}`}
        tabIndex={0}
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeUp}
        onPointerCancel={onResizeUp}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 20 : 4;
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const h = clamp(height + (e.key === "ArrowUp" ? -step : step), 36, 220);
            api.edit((p) => patchTrack(p, track.id, { height: h }), "Resize track");
          }
        }}
        className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize touch-none rounded-b-[6px] hover:bg-green-on-shell/60 focus-visible:bg-green-on-shell/60 focus-visible:outline-none"
      />
    </div>
  );
}

function HeaderToggle({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`grid h-6 w-6 shrink-0 place-items-center rounded-[5px] transition-colors ${
        active ? "bg-green-on-shell/85 text-shell" : "text-shell-text/80 hover:bg-shell-ink/10 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}
