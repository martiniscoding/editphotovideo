"use client";

/**
 * "Set it myself" — the export dialog exactly as it was.
 *
 * Quality presets, the improve-quality block with all seven named filters,
 * resolution, width and height, file name, and the codec panel below. Nothing
 * has been removed or reworded; it has been moved one click behind a
 * destination question that a beginner can answer, which is the whole of the
 * change. Anyone who knows what a bitrate is still gets the dialog they had.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/editor/encode";
import {
  ENHANCE_PRESETS,
  EXPORT_PRESETS,
  enhanceFor,
  estimateSize,
  estimateTime,
  recommendedSettings,
  type EnhancePreset,
  type ExportPreset,
} from "@/video/quality";
import type { Enhance, ExportSettings, Project } from "@/video/types";
import { Chip, Hint, Slider, Toggle } from "../editor/ui";
import { Group } from "./ui.video";
import ExportAdvanced from "./ExportAdvanced";
import EnhancePreview from "./EnhancePreview";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { RESOLUTIONS, clamp, fmtBitrate, fmtDuration } from "./util";

export default function ExportSettingsView({
  api,
  project,
  duration,
  settings,
  setSettings,
  effective,
  source,
  autoEnhance,
}: {
  api: EditorApi;
  project: Project;
  duration: number;
  settings: ExportSettings;
  setSettings: (fn: (s: ExportSettings) => ExportSettings) => void;
  /** Settings with the derived bitrate filled in, for the estimates. */
  effective: ExportSettings;
  /** Largest source frame in the project, for the enlargement note. */
  source: { w: number; h: number };
  /** Set by the ?panel=export&enhance=1 deep link from /video. */
  autoEnhance?: boolean;
}) {
  const caps = api.caps;
  const enhanceRef = useRef<HTMLDivElement | null>(null);
  const didAutoEnhance = useRef(false);

  const [touched, setTouched] = useState(false);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [recipeId, setRecipeId] = useState("off");
  const [fineTune, setFineTune] = useState(false);

  const presets: ExportPreset[] = EXPORT_PRESETS;
  const recipes: EnhancePreset[] = ENHANCE_PRESETS;

  const enlarging = source.w > 0 && settings.width * settings.height > source.w * source.h * 1.05;

  const estBytes = useMemo(() => estimateSize(effective, duration), [effective, duration]);
  const estSeconds = useMemo(
    () => (caps ? estimateTime(effective, project, caps) : 0),
    [effective, project, caps],
  );

  function applyPreset(preset: ExportPreset) {
    setPresetId(preset.id);
    setTouched(true);
    setSettings((s) => preset.apply({ ...s }, project));
  }

  function applyRecipe(recipe: EnhancePreset) {
    setRecipeId(recipe.id);
    setTouched(true);
    setSettings((s) => ({ ...s, enhance: { ...recipe.value } }));
  }

  /** The clean-up `enhanceFor` recommends for this source at this target size. */
  function applyAutoRecipe() {
    if (!source.w) {
      api.toast("Add a clip first", "bad");
      return;
    }
    setRecipeId("auto");
    setTouched(true);
    setSettings((s) => ({
      ...s,
      enhance: enhanceFor(source.w, source.h, s.width, s.height, 0),
    }));
  }

  /* Someone who clicked "Improve video quality" on /video asked for exactly
     one thing; land them on it with it already switched on, not on a dialog
     where it is the fourth section down and off. */
  useEffect(() => {
    if (!autoEnhance || didAutoEnhance.current || !source.w) return;
    didAutoEnhance.current = true;
    setRecipeId("auto");
    setTouched(true);
    setSettings((s) => ({
      ...s,
      enhance: enhanceFor(source.w, source.h, s.width, s.height, 0),
    }));
    const el = enhanceRef.current;
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: "start" }));
  }, [autoEnhance, setSettings, source.w, source.h]);

  function setEnhance(patch: Partial<Enhance>) {
    setTouched(true);
    setSettings((s) => ({ ...s, enhance: { ...s.enhance, ...patch } }));
  }

  return (
    <>
      {caps && !touched && (
        <div className="border-b border-shell-line px-5 py-2.5">
          <button
            type="button"
            onClick={() => {
              setTouched(true);
              setSettings(() => recommendedSettings(project, caps));
              setPresetId(null);
            }}
            className="text-[0.8125rem] font-semibold text-green-on-shell hover:text-shell-ink"
          >
            Use the settings recommended for this browser →
          </button>
        </div>
      )}

      <Group title="Quality">
        <div className="grid gap-2 sm:grid-cols-2">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={presetId === p.id}
              onClick={() => applyPreset(p)}
              className={`rounded-[11px] border p-3 text-left transition-colors ${
                presetId === p.id
                  ? "border-green-on-shell bg-green-on-shell/10"
                  : "border-shell-line bg-shell-3 hover:border-green-on-shell/60"
              }`}
            >
              <span className="block text-[0.9375rem] font-semibold text-shell-ink">{p.label}</span>
              <span className="mt-0.5 block text-[0.8125rem] leading-[1.45] text-shell-text">
                {p.hint}
              </span>
              <span className="mt-1.5 block font-mono text-[0.75rem] text-green-on-shell">
                ≈ {formatBytes(estBytesFor(p, settings, api.project, duration))}
              </span>
            </button>
          ))}
        </div>
        <p className="mt-2.5 font-mono text-[0.75rem] text-shell-text">
          This setup: ≈ {formatBytes(estBytes)} · {fmtBitrate(effective.bitrate)}
          {estSeconds > 0 ? ` · about ${fmtDuration(estSeconds)} to render` : ""}
        </p>
      </Group>

      <div ref={enhanceRef}>
        <Group title="Improve quality">
          <Hint>
            A clean-up pass runs after scaling and before encoding. Drag the divider to compare
            the frame under the playhead.
          </Hint>
          <EnhancePreview
            api={api}
            enhance={settings.enhance}
            width={480}
            height={270}
            kernel={settings.scaleKernel}
          />
          <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
            {recipes.map((r) => (
              <Chip key={r.id} title={r.hint} active={recipeId === r.id} onClick={() => applyRecipe(r)}>
                {r.label}
              </Chip>
            ))}
            <Chip
              title="Pick a clean-up to match this source and this output size"
              active={recipeId === "auto"}
              onClick={applyAutoRecipe}
            >
              Recommend for me
            </Chip>
          </div>
          <p className="mt-2 text-[0.8125rem] leading-[1.5] text-shell-text">
            {recipeId === "auto"
              ? `Chosen for a ${source.w}×${source.h} source going to ${settings.width}×${settings.height}.`
              : (recipes.find((r) => r.id === recipeId)?.hint ?? "")}
          </p>

          <button
            type="button"
            aria-expanded={fineTune}
            onClick={() => setFineTune((v) => !v)}
            className="mt-2 flex items-center gap-1.5 rounded px-1 py-1 text-[0.8125rem] font-semibold text-shell-text hover:text-shell-ink"
          >
            <VIcon.Sliders size={14} /> Fine-tune {fineTune ? "▴" : "▾"}
          </button>
          {fineTune && (
            <div className="rounded-[10px] border border-shell-line bg-shell-3/40 px-3 py-2">
              <Slider label="Sharpen" value={settings.enhance.sharpen} min={0} max={100} onChange={(v) => setEnhance({ sharpen: v })} />
              <Slider label="Denoise" value={settings.enhance.denoise} min={0} max={100} onChange={(v) => setEnhance({ denoise: v })} />
              <Slider label="Deblock" value={settings.enhance.deblock} min={0} max={100} onChange={(v) => setEnhance({ deblock: v })} />
              <Slider label="Clarity" value={settings.enhance.clarity} min={0} max={100} onChange={(v) => setEnhance({ clarity: v })} />
              <Slider label="Saturation" value={settings.enhance.saturation} min={0} max={100} onChange={(v) => setEnhance({ saturation: v })} />
              <Slider label="Grain" value={settings.enhance.grain} min={0} max={100} onChange={(v) => setEnhance({ grain: v })} />
              <Toggle
                label="Dither — stops banding in skies and gradients"
                checked={settings.enhance.dither}
                onChange={(v) => setEnhance({ dither: v })}
              />
            </div>
          )}
        </Group>
      </div>

      <Group title="Size">
        <label className="block text-[0.8125rem] text-shell-text">
          <span className="mb-1.5 block">Resolution</span>
          <select
            value={
              RESOLUTIONS.some((r) => r.w === settings.width && r.h === settings.height)
                ? `${settings.width}x${settings.height}`
                : "custom"
            }
            onChange={(e) => {
              if (e.target.value === "custom") return;
              const [w, h] = e.target.value.split("x").map(Number);
              setTouched(true);
              setSettings((s) => ({ ...s, width: w, height: h }));
            }}
            className="h-9 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 text-[0.8125rem] text-shell-ink outline-none focus:border-green-on-shell"
          >
            {RESOLUTIONS.map((r) => (
              <option key={r.label} value={`${r.w}x${r.h}`}>
                {r.label}
              </option>
            ))}
            <option value="custom">Custom…</option>
          </select>
        </label>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <NumBox
            label="Width"
            value={settings.width}
            min={16}
            max={7680}
            onChange={(v) => setSettings((s) => ({ ...s, width: Math.round(v / 2) * 2 }))}
          />
          <NumBox
            label="Height"
            value={settings.height}
            min={16}
            max={4320}
            onChange={(v) => setSettings((s) => ({ ...s, height: Math.round(v / 2) * 2 }))}
          />
        </div>
        {enlarging && (
          <p className="mt-2.5 rounded-[9px] border border-shell-line bg-shell-3/60 px-2.5 py-2 text-[0.8125rem] leading-[1.5] text-shell-text">
            Your clip is {source.w}×{source.h}. Exporting at {settings.width}×{settings.height}{" "}
            will enlarge it — the detail that is not there cannot be invented, but the
            clean-up pass above will make the enlargement look better.
          </p>
        )}
        <label className="mt-2.5 block text-[0.8125rem] text-shell-text">
          <span className="mb-1.5 block">File name</span>
          <input
            value={settings.fileName}
            onChange={(e) => {
              const fileName = e.target.value;
              setSettings((s) => ({ ...s, fileName }));
            }}
            className="h-9 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 text-[0.8125rem] text-shell-ink outline-none focus:border-green-on-shell"
          />
        </label>
        <Toggle
          label="Burn the captions into the picture"
          checked={settings.burnCaptions}
          onChange={(v) => setSettings((s) => ({ ...s, burnCaptions: v }))}
        />
      </Group>

      <ExportAdvanced api={api} settings={settings} onChange={setSettings} />
    </>
  );
}

/**
 * A preset card shows the estimate for the settings it would actually produce.
 *
 * This used to scale the current estimate by a table keyed on preset ids that
 * no longer exist (`small`, `master`), so six of the nine cards fell through
 * to a factor of 1 and printed the current number — including "Audio only",
 * which is not a video at all. Running the preset's own `apply` and estimating
 * that costs one object allocation and is simply correct.
 */
function estBytesFor(
  preset: ExportPreset,
  settings: ExportSettings,
  project: Project,
  duration: number,
): number {
  try {
    return estimateSize(preset.apply({ ...settings }, project), duration);
  } catch {
    // A preset that cannot apply to this project should not break the dialog.
    return estimateSize(settings, duration);
  }
}

function NumBox({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block text-[0.8125rem] text-shell-text">
      <span className="mb-1.5 block">{label}</span>
      <input
        type="number"
        value={Math.round(value)}
        min={min}
        max={max}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(clamp(n, min, max));
        }}
        className="h-9 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 font-mono text-[0.8125rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell"
      />
    </label>
  );
}
