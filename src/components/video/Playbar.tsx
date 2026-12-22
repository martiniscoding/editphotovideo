"use client";

/**
 * Transport.
 *
 * The timecode field is editable because scrubbing is for finding a moment and
 * typing is for landing on one; an editor that only lets you drag makes the
 * last half-frame impossible. Everything here that changes speed or volume is
 * marked preview-only, and genuinely is: none of it is written to the project,
 * so an export never inherits the rate you were reviewing at.
 */

import { useState } from "react";
import { formatTimecode, parseTimecode, type Editor } from "./useEditor";

const S = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const VIcon = {
  Play: () => (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
    </svg>
  ),
  Pause: () => (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" />
    </svg>
  ),
  StepBack: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M17 5.5v13L8 12zM6 5v14" />
    </svg>
  ),
  StepFwd: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M7 5.5v13L16 12zM18 5v14" />
    </svg>
  ),
  PrevCut: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M19 5.5v13L9 12zM5 5v14" />
    </svg>
  ),
  NextCut: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M5 5.5v13L15 12zM19 5v14" />
    </svg>
  ),
  Loop: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M4 10a5 5 0 0 1 5-5h11m0 0-3-3m3 3-3 3M20 14a5 5 0 0 1-5 5H4m0 0 3 3m-3-3 3-3" />
    </svg>
  ),
  Volume: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" />
    </svg>
  ),
  Mute: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4zM16 10l4 4M20 10l-4 4" />
    </svg>
  ),
  Fullscreen: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" />
    </svg>
  ),
  Fit: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="M8 10.5h8M8 13.5h5" />
    </svg>
  ),
  MarkIn: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M7 4v16M11 8l6-4v16l-6-4z" />
    </svg>
  ),
  MarkOut: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <path d="M17 4v16M13 8 7 4v16l6-4z" />
    </svg>
  ),
  Crop: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14" />
    </svg>
  ),
  Cursor: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="m5 3 14 8-6 1.5L10 19z" />
    </svg>
  ),
  Text: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <path d="M4 6V4h16v2M12 4v16M8.5 20h7" />
    </svg>
  ),
  Shape: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <rect x="3" y="12" width="9" height="9" rx="1.5" />
      <circle cx="16.5" cy="7.5" r="4.5" />
    </svg>
  ),
  Mask: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="M8.5 12a3.5 3.5 0 0 1 7 0 3.5 3.5 0 0 1-7 0Z" />
    </svg>
  ),
  Captions: () => (
    <svg width="20" height="20" viewBox="0 0 24 24" {...S}>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M9.5 10.5a2.5 2.5 0 1 0 0 3M16.5 10.5a2.5 2.5 0 1 0 0 3" />
    </svg>
  ),
  Keyboard: () => (
    <svg width="17" height="17" viewBox="0 0 24 24" {...S}>
      <rect x="2" y="5.5" width="20" height="13" rx="2.5" />
      <path d="M6 9.5h.01M9.5 9.5h.01M13 9.5h.01M16.5 9.5h.01M6 13h.01M18 13h.01M9 15.8h6" />
    </svg>
  ),
};

function Tap({
  label,
  onClick,
  active,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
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
      className={`grid h-9 w-9 shrink-0 place-items-center rounded-[8px] transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
        active ? "bg-green-on-shell text-shell" : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}

export default function Playbar({
  api,
  onFit,
  onFullscreen,
}: {
  api: Editor;
  onFit: () => void;
  onFullscreen: () => void;
}) {
  const fps = api.project.frameRate > 0 ? api.project.frameRate : 30;
  const duration = api.project.duration;
  const [typed, setTyped] = useState<string | null>(null);

  const commitTimecode = () => {
    if (typed === null) return;
    const t = parseTimecode(typed, fps);
    if (t === null) api.toast("That is not a timecode", "bad");
    else api.seek(t);
    setTyped(null);
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-shell-line bg-shell-2 px-2 py-1.5">
      <Tap label="Previous cut" onClick={() => api.gotoCut(-1)}>
        <VIcon.PrevCut />
      </Tap>
      <Tap label="Step back one frame (left arrow)" onClick={() => api.stepFrames(-1)}>
        <VIcon.StepBack />
      </Tap>
      <button
        type="button"
        onClick={api.togglePlay}
        aria-label={api.playing ? "Pause (space)" : "Play (space)"}
        title={api.playing ? "Pause (space)" : "Play (space)"}
        disabled={duration <= 0}
        className="grid h-9 w-11 shrink-0 place-items-center rounded-[8px] bg-green text-green-ink transition-colors hover:bg-green-bright disabled:cursor-not-allowed disabled:opacity-30"
      >
        {api.playing ? <VIcon.Pause /> : <VIcon.Play />}
      </button>
      <Tap label="Step forward one frame (right arrow)" onClick={() => api.stepFrames(1)}>
        <VIcon.StepFwd />
      </Tap>
      <Tap label="Next cut" onClick={() => api.gotoCut(1)}>
        <VIcon.NextCut />
      </Tap>

      <span className="mx-1 h-6 w-px bg-shell-line" aria-hidden="true" />

      <Tap label="Mark in (I)" onClick={api.markIn} active={api.inPoint !== null}>
        <VIcon.MarkIn />
      </Tap>
      <Tap label="Mark out (O)" onClick={api.markOut} active={api.outPoint !== null}>
        <VIcon.MarkOut />
      </Tap>
      <Tap label="Loop the in/out region" onClick={api.toggleLoop} active={api.looping}>
        <VIcon.Loop />
      </Tap>
      {(api.inPoint !== null || api.outPoint !== null) && (
        <button
          type="button"
          onClick={api.clearInOut}
          className="h-8 rounded-full px-2 font-mono text-[0.6875rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
        >
          {api.inPoint !== null ? formatTimecode(api.inPoint, fps).slice(3) : "--:--:--"}
          {" → "}
          {api.outPoint !== null ? formatTimecode(api.outPoint, fps).slice(3) : "--:--:--"}
          <span className="ml-1">✕</span>
        </button>
      )}

      <span className="mx-1 h-6 w-px bg-shell-line" aria-hidden="true" />

      <label className="flex items-center gap-1.5">
        <span className="sr-only">Playhead timecode</span>
        <input
          value={typed ?? formatTimecode(api.time, fps)}
          onChange={(e) => setTyped(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={commitTimecode}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitTimecode();
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              setTyped(null);
              e.currentTarget.blur();
            }
          }}
          inputMode="numeric"
          spellCheck={false}
          className="h-8 w-[9.5ch] rounded-[7px] border border-shell-line bg-shell-3 px-1.5 text-center font-mono text-[0.75rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell"
        />
      </label>
      <span className="font-mono text-[0.75rem] tabular-nums text-shell-text">
        / {formatTimecode(duration, fps)}
      </span>

      <span className="ml-auto flex items-center gap-1">
        {/* volume with a level meter sitting under the track */}
        <Tap
          label={api.muted ? "Unmute" : "Mute"}
          onClick={() => api.setMuted(!api.muted)}
          active={api.muted}
        >
          {api.muted ? <VIcon.Mute /> : <VIcon.Volume />}
        </Tap>
        <span className="relative flex w-24 shrink-0 items-center">
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={api.muted ? 0 : api.volume}
            aria-label="Preview volume"
            onChange={(e) => {
              api.setMuted(false);
              api.setVolume(Number(e.target.value));
            }}
            className="h-8 w-full cursor-pointer accent-green-on-shell"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1 left-0 h-[3px] rounded-full bg-mint/80 transition-[width] duration-75"
            style={{ width: `${Math.round(Math.min(1, api.level) * 100)}%` }}
          />
        </span>

        <label className="flex items-center gap-1">
          <span className="sr-only">Playback speed, preview only</span>
          <select
            value={api.rate}
            onChange={(e) => api.setRate(Number(e.target.value))}
            title="Playback speed (preview only)"
            className="h-8 rounded-[7px] border border-shell-line bg-shell-3 px-1 font-mono text-[0.75rem] text-shell-ink outline-none focus:border-green-on-shell"
          >
            {[0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4].map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </label>

        <Tap label="Fit the preview to the window" onClick={onFit}>
          <VIcon.Fit />
        </Tap>
        <Tap label="Fullscreen preview" onClick={onFullscreen}>
          <VIcon.Fullscreen />
        </Tap>
      </span>
    </div>
  );
}
