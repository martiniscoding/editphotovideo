"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/editor/encode";
import { audioBufferToWav, mixdown } from "@/video/audio/mix";
import { openFrameSource } from "@/video/frames";
import { Renderer } from "@/video/gl/renderer";
import {
  ENHANCE_PRESETS,
  EXPORT_PRESETS,
  bitrateFor,
  enhanceFor,
  estimateSize,
  estimateTime,
  recommendedSettings,
  type EnhancePreset,
  type ExportPreset,
} from "@/video/quality";
import type { Enhance, ExportSettings, Project } from "@/video/types";
import {
  NEUTRAL_COLOR,
  NEUTRAL_ENHANCE,
  NEUTRAL_TRANSFORM,
  clipEnd,
  clipMediaTime,
} from "@/video/types";
import { BarButton, Chip, Hint, Icon, Row, Slider, Toggle } from "../editor/ui";
import { Group } from "./ui.video";
import ExportAdvanced from "./ExportAdvanced";
import EnhancePreview from "./EnhancePreview";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import {
  RESOLUTIONS,
  clamp,
  downloadBlob,
  fmtBitrate,
  fmtDuration,
  totalDuration,
} from "./util";

/**
 * The export dialog.
 *
 * Its job is to make quality legible. Codec menus hide the only question most
 * people have — "will this look good?" — so the honest answer is given twice:
 * as an estimated file size next to every preset, and as a real before/after
 * of the enhance pass on the frame you are looking at. Everything a codec
 * nerd wants is still here, one disclosure down.
 */

function defaultSettings(p: Project): ExportSettings {
  return {
    container: "mp4",
    videoCodec: "avc",
    audioCodec: "aac",
    width: p.width,
    height: p.height,
    frameRate: p.frameRate,
    rateControl: "quality",
    quality: 72,
    bitrate: Math.round(p.width * p.height * p.frameRate * 0.08),
    keyframeInterval: 2,
    audioBitrate: 192_000,
    sampleRate: 48_000,
    channels: 2,
    includeAudio: true,
    scaleKernel: "lanczos",
    enhance: { ...NEUTRAL_ENHANCE },
    burnCaptions: false,
    fileName: (p.name || "video").replace(/[^\w\- ]+/g, "").trim() || "video",
  };
}

export default function ExportDialog({
  api,
  onClose,
  autoEnhance = false,
}: {
  api: EditorApi;
  onClose: () => void;
  /** Set by the ?panel=export&enhance=1 deep link from /video. */
  autoEnhance?: boolean;
}) {
  const project = api.project;
  const duration = Math.max(0.1, project.duration || totalDuration(project));
  const caps = api.caps;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const enhanceRef = useRef<HTMLDivElement | null>(null);
  const didAutoEnhance = useRef(false);

  const [settings, setSettings] = useState<ExportSettings>(() =>
    caps ? recommendedSettings(project, caps) : defaultSettings(project),
  );
  /** Once the user has chosen anything, stop re-deriving from capabilities. */
  const [touched, setTouched] = useState(false);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [recipeId, setRecipeId] = useState("off");
  const [fineTune, setFineTune] = useState(false);
  /** Set by \u201cSave another format\u201d, which puts the settings back. */
  const [dismissed, setDismissed] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const [busyNote, setBusyNote] = useState<string | null>(null);

  const job = api.exporting;
  const running = job !== null && job.stage !== "done" && job.stage !== "cancelled" && job.stage !== "failed";

  const presets: ExportPreset[] = EXPORT_PRESETS;
  const recipes: EnhancePreset[] = ENHANCE_PRESETS;

  /* ---- source size, for the enlargement note ------------------------- */

  const source = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const c of project.clips) {
      const a = project.assets.find((x) => x.id === c.assetId);
      if (a && a.width > 0 && a.width * a.height > w * h) {
        w = a.width;
        h = a.height;
      }
    }
    if (!w) {
      const a = project.assets.find((x) => x.width > 0);
      if (a) {
        w = a.width;
        h = a.height;
      }
    }
    return { w, h };
  }, [project.clips, project.assets]);

  const enlarging = source.w > 0 && settings.width * settings.height > source.w * source.h * 1.05;

  /* ---- estimates ------------------------------------------------------ */

  /**
   * `estimateSize` and the encoder both read `settings.bitrate`, so a quality
   * target has to become a number of bits somewhere. Deriving it here rather
   * than storing it keeps one source of truth: move the quality slider and the
   * readout, the preset cards and the exported file all change together.
   */
  const effective: ExportSettings = useMemo(
    () =>
      settings.rateControl === "quality"
        ? {
            ...settings,
            bitrate: bitrateFor(
              settings.width,
              settings.height,
              settings.frameRate,
              settings.quality,
              settings.videoCodec,
            ),
          }
        : settings,
    [settings],
  );

  const estBytes = useMemo(() => estimateSize(effective, duration), [effective, duration]);
  const estSeconds = useMemo(
    () => (caps ? estimateTime(effective, project, caps) : 0),
    [effective, project, caps],
  );

  /* ---- modal plumbing -------------------------------------------------- */

  useEffect(() => {
    const el = dialogRef.current;
    el?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (running) setAskClose(true);
        else onClose();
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
  }, [onClose, running]);

  // The finished file outlives the progress record: `api.exporting` is back
  // to null by the time the job is done, so the summary is gated on the
  // result itself rather than on a stage that has already been cleared.
  const result = dismissed ? null : api.exportResult;

  /* ---- actions --------------------------------------------------------- */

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
    const want = enhanceFor(source.w, source.h, settings.width, settings.height, 0);
    setSettings((s) => ({ ...s, enhance: want }));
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
  }, [autoEnhance, source.w, source.h]);

  function setEnhance(patch: Partial<Enhance>) {
    setTouched(true);
    setSettings((s) => ({ ...s, enhance: { ...s.enhance, ...patch } }));
  }

  async function start() {
    setDismissed(false);
    try {
      await api.startExport(effective);
    } catch {
      api.toast("The export could not be started", "bad");
    }
  }

  async function exportStill() {
    setBusyNote("Rendering the still…");
    try {
      const clip = [...project.clips]
        .filter((c) => api.time >= c.start && api.time < clipEnd(c) && !c.hidden)
        .sort((a, b) => b.start - a.start)[0];
      const asset = clip ? project.assets.find((a) => a.id === clip.assetId) : null;
      const blob = clip ? api.blobs.get(clip.assetId) : null;
      if (!clip || !asset || !blob) {
        api.toast("Put the playhead over a clip first", "bad");
        return;
      }
      const src = await openFrameSource(asset, blob);
      try {
        const frame = await src.frameAt(clamp(clipMediaTime(clip, api.time), 0, Math.max(0, asset.duration - 0.05)));
        if (!frame) {
          api.toast("That frame could not be decoded", "bad");
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = settings.width;
        canvas.height = settings.height;
        const renderer = Renderer.create(canvas);
        if (renderer) {
          try {
            renderer.resize(settings.width, settings.height);
            renderer.draw(
              [
                {
                  texture: frame,
                  crop: clip.crop,
                  transform: { ...NEUTRAL_TRANSFORM, ...clip.transform },
                  color: { ...NEUTRAL_COLOR, ...clip.color },
                  lut: null,
                  opacity: 1,
                  blend: "normal",
                  transition: null,
                },
              ],
              project.background,
            );
            renderer.present(settings.width, settings.height, settings.scaleKernel, settings.enhance);
          } finally {
            renderer.dispose();
          }
        }
        const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
        if (!out) {
          api.toast("The still could not be saved", "bad");
          return;
        }
        downloadBlob(out, `${settings.fileName}-still.png`);
        api.toast("Still saved");
      } finally {
        src.close();
      }
    } catch {
      api.toast("The still could not be rendered", "bad");
    } finally {
      setBusyNote(null);
    }
  }

  async function exportAudio() {
    setBusyNote("Mixing the audio…");
    const controller = new AbortController();
    try {
      const buffer = await mixdown(
        project,
        api.blobs,
        settings.sampleRate,
        settings.channels,
        (f) => setBusyNote(`Mixing the audio… ${Math.round(f * 100)}%`),
        controller.signal,
      );
      downloadBlob(audioBufferToWav(buffer), `${settings.fileName}.wav`);
      api.toast("Audio saved");
    } catch {
      api.toast("The audio could not be mixed", "bad");
    } finally {
      setBusyNote(null);
    }
  }

  /* ---- render ----------------------------------------------------------- */

  return (
    <div
      className="fixed inset-0 z-[80] grid place-items-center bg-[rgba(6,5,10,0.78)] p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-export-title"
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (running) setAskClose(true);
        else onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="epv-shell epv-scroll flex max-h-full w-full max-w-[44rem] flex-col overflow-y-auto rounded-[16px] border border-shell-line bg-shell-2 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.9)] outline-none"
      >
        <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-shell-line bg-shell-2/95 px-5 py-3.5 backdrop-blur">
          <h2 id="video-export-title" className="font-display text-[1.0625rem] font-bold text-shell-ink">
            Export
          </h2>
          <span className="font-mono text-[0.75rem] text-shell-text">
            {fmtDuration(duration)} · {settings.width}×{settings.height}
          </span>
          <button
            type="button"
            onClick={() => (running ? setAskClose(true) : onClose())}
            aria-label="Close"
            className="ml-auto grid h-9 w-9 place-items-center rounded-full text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            <Icon.Close />
          </button>
        </header>

        {/* ---- finished ------------------------------------------------ */}
        {result ? (
          <Group title="Done">
            <p className="flex items-center gap-2 text-[0.9375rem] text-shell-ink">
              <span className="text-mint">
                <VIcon.Check />
              </span>
              {result.fileName} — {formatBytes(result.blob.size)}, {result.width}×{result.height},
              rendered in {fmtDuration(result.elapsed)}
            </p>
            <Row>
              <BarButton primary onClick={() => downloadBlob(result.blob, result.fileName)}>
                <Icon.Download /> Download
              </BarButton>
              <BarButton onClick={() => setDismissed(true)}>Save another format</BarButton>
              <BarButton onClick={onClose}>Close</BarButton>
            </Row>
          </Group>
        ) : job?.stage === "done" ? (
          <Group title="Done">
            <p className="flex items-center gap-2 text-[0.9375rem] text-shell-ink">
              <span className="text-mint">
                <VIcon.Check />
              </span>
              {job.message || "The file is ready."} {formatBytes(job.bytes)} written.
            </p>
            <Row>
              <BarButton primary onClick={onClose}>
                Close
              </BarButton>
            </Row>
          </Group>
        ) : job && running ? (
          /* ---- running ------------------------------------------------ */
          <Group title="Exporting">
            <div aria-live="polite">
              <p className="text-[0.9375rem] text-shell-ink">{job.message || stageLabel(job.stage)}</p>
              <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-shell-ink/10">
                <div
                  // Violet, like every other "this is happening now" bar in
                  // the editor; coral is reserved for the primary action.
                  className="h-full rounded-full bg-green-on-shell transition-[width] duration-200"
                  style={{ width: `${clamp(job.progress, 0, 1) * 100}%` }}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(clamp(job.progress, 0, 1) * 100)}
                />
              </div>
              <p className="mt-2 font-mono text-[0.75rem] text-shell-text">
                {job.frame} / {job.frames} frames · {formatBytes(job.bytes)} written ·{" "}
                {job.eta === null ? "estimating…" : `${fmtDuration(job.eta)} left`}
              </p>
            </div>
            {caps?.fallbackOnly && (
              <p className="mt-3 flex items-start gap-2 rounded-[9px] border border-coral/40 bg-coral-dim/60 px-2.5 py-2 text-[0.8125rem] text-shell-ink">
                <span className="mt-0.5 shrink-0 text-coral">
                  <VIcon.Warning />
                </span>
                This browser has no frame-accurate encoder, so the film is being recorded in real
                time. It will take at least as long as the film lasts, and the window needs to stay
                open.
              </p>
            )}
            <Row>
              <BarButton danger onClick={() => api.cancelExport()}>
                Cancel
              </BarButton>
            </Row>
          </Group>
        ) : (
          /* ---- settings ------------------------------------------------ */
          <>
            {job && (job.stage === "failed" || job.stage === "cancelled") && (
              <p
                role="alert"
                className="border-b border-shell-line px-5 py-3 text-[0.8125rem] text-coral"
              >
                {job.stage === "cancelled" ? "Export cancelled." : `Export failed. ${job.message}`}
              </p>
            )}

            {caps && !touched && (
              <div className="border-b border-shell-line px-5 py-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setTouched(true);
                    setSettings(recommendedSettings(project, caps));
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
                      ≈ {formatBytes(estBytesFor(p, presetId, estBytes))}
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-2.5 font-mono text-[0.75rem] text-shell-text">
                This setup: ≈ {formatBytes(estBytes)} ·{" "}
                {fmtBitrate(settings.bitrate)}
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
                  onChange={(e) => setSettings((s) => ({ ...s, fileName: e.target.value }))}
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

            <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-shell-line bg-shell-2/95 px-5 py-3.5 backdrop-blur">
              <BarButton onClick={() => void exportStill()} disabled={busyNote !== null}>
                <Icon.Image /> Export a still
              </BarButton>
              <BarButton onClick={() => void exportAudio()} disabled={busyNote !== null}>
                <VIcon.Music /> Audio only
              </BarButton>
              <span className="ml-auto font-mono text-[0.75rem] text-shell-text">
                {busyNote ?? `${settings.container.toUpperCase()} · ${formatBytes(estBytes)}`}
              </span>
              <BarButton primary onClick={() => void start()} disabled={!project.clips.length}>
                <Icon.Download /> Export video
              </BarButton>
            </div>
          </>
        )}

        {askClose && (
          <div className="fixed inset-0 z-[90] grid place-items-center bg-[rgba(6,5,10,0.8)] p-4">
            <div className="w-full max-w-[20rem] rounded-[14px] border border-shell-line bg-shell-2 p-4">
              <h3 className="font-display text-[1rem] font-bold text-shell-ink">Stop the export?</h3>
              <p className="mt-2 text-[0.8125rem] text-shell-text">
                It is still rendering. Closing now throws away the frames done so far.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAskClose(false)}
                  className="h-9 rounded-full px-3 text-[0.8125rem] font-semibold text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                >
                  Keep going
                </button>
                <button
                  type="button"
                  onClick={() => {
                    api.cancelExport();
                    setAskClose(false);
                    onClose();
                  }}
                  className="h-9 rounded-full border border-coral/40 px-4 text-[0.8125rem] font-semibold text-coral hover:bg-coral-dim"
                >
                  Stop and close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Small pieces
--------------------------------------------------------------------------- */

function stageLabel(stage: string): string {
  switch (stage) {
    case "preparing":
      return "Getting ready…";
    case "video":
      return "Rendering the picture…";
    case "audio":
      return "Mixing the sound…";
    case "muxing":
      return "Writing the file…";
    default:
      return "Working…";
  }
}

/**
 * A preset card shows the estimate for the settings it would produce. Until it
 * is the chosen preset we only have the current estimate, so cards other than
 * the active one show a rough multiple rather than a precise lie.
 */
function estBytesFor(preset: ExportPreset, activeId: string | null, current: number): number {
  if (preset.id === activeId) return current;
  const scale: Record<string, number> = { small: 0.28, web: 0.6, high: 1.3, master: 3.2 };
  return current * (scale[preset.id] ?? 1);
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
