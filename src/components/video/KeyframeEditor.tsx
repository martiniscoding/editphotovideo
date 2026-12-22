"use client";

/**
 * The track list beside the curve: one row per animated property.
 *
 * This is the part that makes animation *discoverable*. The curve graph is
 * where you shape a move; this is where you see at a glance that scale and
 * opacity are animated and nothing else is, and where you turn a property's
 * animation on in the first place.
 *
 * The stopwatch follows the convention every editor uses: switching it on
 * plants a key at the playhead holding the property's current value, so the
 * picture does not change until you move the playhead and change something.
 * Switching it off bakes the value at the playhead into the plain field, so
 * again the picture does not jump.
 */

import { useMemo } from "react";
import { ANIM_SPECS, formatValue, labelFor, specFor, staticPatch } from "@/video/anim";
import { staticValue, valueAt } from "@/video/timeline";
import { clipDuration, type AnimatableKey, type Clip, type KeyframeTrack } from "@/video/types";
import type { EditorApi } from "./useEditor";
import { clamp, patchClips } from "./util";
import type { KeySel } from "./CurveEditor";

function trackOf(clip: Clip, key: AnimatableKey): KeyframeTrack | null {
  return clip.keyframes.find((t) => t.key === key) ?? null;
}

export function KeyframeEditor({
  api,
  clip,
  shown,
  onShownChange,
  selection,
  onSelection,
}: {
  api: EditorApi;
  clip: Clip;
  /** Rows to display: every animated property plus any the user has opened. */
  shown: AnimatableKey[];
  onShownChange: (keys: AnimatableKey[]) => void;
  selection: KeySel[];
  onSelection: (s: KeySel[]) => void;
}) {
  const dur = Math.max(0.1, clipDuration(clip));
  const tLocal = clamp(api.time - clip.start, 0, dur);
  const fps = Math.max(1, api.project.frameRate || 30);

  const unused = useMemo(
    () => ANIM_SPECS.filter((s) => shown.indexOf(s.key) < 0),
    [shown],
  );

  function writeKeys(key: AnimatableKey, keys: KeyframeTrack["keys"], label: string, extra: Partial<Clip> = {}) {
    const rest = clip.keyframes.filter((t) => t.key !== key);
    const next = keys.length ? [...rest, { key, keys: keys.slice().sort((a, b) => a.t - b.t) }] : rest;
    api.edit((p) => patchClips(p, [clip.id], { keyframes: next, ...extra }), label);
  }

  function keyHere(key: AnimatableKey) {
    const tr = trackOf(clip, key);
    const at = Math.round(tLocal * fps) / fps;
    const value = tr && tr.keys.length ? valueAt(clip, key, at) : staticValue(clip, key);
    const keys = (tr?.keys ?? []).filter((k) => Math.abs(k.t - at) > 1e-4);
    keys.push({ t: at, value, ease: "ease" });
    writeKeys(key, keys, "Add keyframe");
    onSelection([{ key, t: at }]);
  }

  function stopwatch(key: AnimatableKey, on: boolean) {
    if (on) {
      keyHere(key);
      if (shown.indexOf(key) < 0) onShownChange([...shown, key]);
    } else {
      // Bake the value the viewer is looking at, then drop the keys.
      const v = valueAt(clip, key, tLocal);
      writeKeys(key, [], "Stop animating", staticPatch(clip, key, v));
      onSelection(selection.filter((s) => s.key !== key));
    }
  }

  function resetRow(key: AnimatableKey) {
    writeKeys(key, [], "Reset property");
    onSelection(selection.filter((s) => s.key !== key));
    onShownChange(shown.filter((k) => k !== key));
  }

  return (
    <div className="rounded-[10px] border border-shell-line bg-shell-3">
      <ul className="divide-y divide-shell-line/70">
        {shown.length === 0 && (
          <li className="px-3 py-3 text-[0.8125rem] text-shell-text">
            Nothing is animated yet. Pick a property below, or use a preset.
          </li>
        )}
        {shown.map((key) => {
          const tr = trackOf(clip, key);
          const animated = !!tr && tr.keys.length > 0;
          const spec = specFor(key);
          const v = animated ? valueAt(clip, key, tLocal) : staticValue(clip, key);
          return (
            <li key={key} className="flex items-center gap-2 px-2.5 py-2">
              <button
                type="button"
                aria-pressed={animated}
                aria-label={`${animated ? "Stop" : "Start"} animating ${spec.label}`}
                title={animated ? "Stop animating this property" : "Start animating this property"}
                onClick={() => stopwatch(key, !animated)}
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-full border transition-colors ${
                  animated
                    ? "border-green-on-shell bg-green-on-shell text-shell"
                    : "border-shell-line text-shell-text hover:text-shell-ink"
                }`}
              >
                <Stopwatch />
              </button>

              <span className="w-[5.5rem] shrink-0 truncate text-[0.8125rem] text-shell-ink">{spec.label}</span>

              {/* mini timeline: one diamond per key */}
              <div
                role="group"
                aria-label={`${spec.label} keyframes`}
                className="relative h-6 min-w-0 flex-1 rounded-[5px] bg-shell-2 ring-1 ring-inset ring-shell-line"
              >
                <span
                  aria-hidden="true"
                  className="absolute top-0 h-full w-px bg-green-on-shell"
                  style={{ left: `${(tLocal / dur) * 100}%` }}
                />
                {(tr?.keys ?? []).map((k, i) => {
                  const sel = selection.some((s) => s.key === key && Math.abs(s.t - k.t) < 1e-4);
                  return (
                    <button
                      key={i}
                      type="button"
                      aria-label={`${spec.label} key at ${k.t.toFixed(2)} seconds, value ${k.value.toFixed(3)}`}
                      aria-pressed={sel}
                      onClick={() => {
                        onSelection([{ key, t: k.t }]);
                        api.seek(clip.start + k.t);
                      }}
                      className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border transition-colors"
                      style={{ left: `${(clamp(k.t, 0, dur) / dur) * 100}%` }}
                    >
                      <span
                        aria-hidden="true"
                        className={`block h-full w-full rounded-[2px] border ${
                          sel ? "border-green-on-shell bg-green-on-shell" : "border-shell-ink/60 bg-shell"
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              <span className="w-[3.75rem] shrink-0 text-right font-mono text-[0.75rem] tabular-nums text-shell-text">
                {formatValue(key, v)}
              </span>

              <button
                type="button"
                aria-label={`Add a ${spec.label} key at the playhead`}
                title="Key at the playhead"
                onClick={() => keyHere(key)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
              >
                <Diamond />
              </button>
              <button
                type="button"
                aria-label={`Remove all ${spec.label} keys`}
                title="Reset this property"
                onClick={() => resetRow(key)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
              >
                <Undo />
              </button>
            </li>
          );
        })}
      </ul>

      <div className="flex items-center gap-2 border-t border-shell-line/70 px-2.5 py-2">
        <label htmlFor="kf-add" className="shrink-0 text-[0.75rem] text-shell-text">
          Animate
        </label>
        <select
          id="kf-add"
          value=""
          onChange={(e) => {
            const key = e.target.value as AnimatableKey;
            if (!key) return;
            onShownChange([...shown, key]);
            onSelection([]);
          }}
          className="h-8 min-w-0 flex-1 rounded-[7px] border border-shell-line bg-shell-2 px-2 text-[0.8125rem] text-shell-ink outline-none focus:border-green-on-shell"
        >
          <option value="">Add a property…</option>
          {["Transform", "Opacity", "Crop", "Colour", "Audio"].map((g) => {
            const items = unused.filter((s) => s.group === g);
            if (!items.length) return null;
            return (
              <optgroup key={g} label={g}>
                {items.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </div>
    </div>
  );
}

/** Which properties already carry keys — the rows that must always be shown. */
export function animatedKeys(clip: Clip): AnimatableKey[] {
  return clip.keyframes.filter((t) => t.keys.length > 0).map((t) => t.key);
}

export { labelFor };

function Stopwatch() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="13" r="7.5" />
      <path d="M12 13V9M9.5 2h5" strokeLinecap="round" />
    </svg>
  );
}

function Diamond() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 .8 11.2 6 6 11.2.8 6z" fill="currentColor" />
    </svg>
  );
}

function Undo() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M4 10h9a5 5 0 1 1 0 10H8" />
      <path d="M4 10l4-4M4 10l4 4" />
    </svg>
  );
}
