"use client";

import { useId, useState } from "react";
import type { Clip, Crop } from "@/video/types";
import {
  FULL_CROP,
  NEUTRAL_TRANSFORM,
  clipDuration,
  clipEnd,
} from "@/video/types";
import { BarButton, Chip, ColorField, Hint, Icon, Row, Slider, Toggle } from "../editor/ui";
import { Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { backdropOf, coverScale } from "@/video/backdrop";
import {
  ASPECTS as FRAME_ASPECTS,
  FRAME_HEIGHTS,
  fitProjectTo,
  frameSizeFor,
  type AspectId,
} from "@/video/project";
import {
  ASPECTS,
  BLEND_MODES,
  FRAME_RATES,
  clamp,
  fmtTimecode,
  parseTimecode,
  patchClips,
  totalDuration,
} from "./util";

/**
 * The inspector's panels.
 *
 * The rule every panel follows: a slider drag calls `api.preview` on each
 * change and `api.commit` once on release, so dragging exposure across its
 * whole range leaves one undo entry rather than two hundred. Discrete controls
 * (a chip, a toggle) call `api.edit` directly.
 */

/* ---------------------------------------------------------------------------
   Shared fields
--------------------------------------------------------------------------- */

export function TimecodeField({
  label,
  seconds,
  fps,
  disabled,
  onCommit,
}: {
  label: string;
  seconds: number;
  fps: number;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? fmtTimecode(seconds, fps);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <label htmlFor={id} className="shrink-0 text-[0.8125rem] text-shell-text">
        {label}
      </label>
      <input
        id={id}
        value={shown}
        disabled={disabled}
        inputMode="numeric"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null) {
            const v = parseTimecode(draft, fps);
            if (v !== null) onCommit(v);
          }
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
        className="h-9 w-full min-w-0 rounded-[8px] border border-shell-line bg-shell-3 px-2.5 font-mono text-[0.8125rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell disabled:opacity-40"
      />
    </div>
  );
}

function PixelField({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <label htmlFor={id} className="w-4 shrink-0 text-[0.75rem] text-shell-text">
        {label}
      </label>
      <input
        id={id}
        type="number"
        value={Math.round(value)}
        min={0}
        max={Math.round(max)}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(clamp(n, 0, max));
        }}
        className="h-9 w-full min-w-0 rounded-[8px] border border-shell-line bg-shell-3 px-2 font-mono text-[0.8125rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell"
      />
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Clip
--------------------------------------------------------------------------- */

export function ClipPanel({ api, clip, ids }: { api: EditorApi; clip: Clip; ids: string[] }) {
  const fps = api.project.frameRate;
  const length = clipDuration(clip);
  const [pitch, setPitch] = useState(true);

  const set = (patch: Partial<Clip>, label: string) =>
    api.edit((p) => {
      const next = patchClips(p, ids, patch);
      return { ...next, duration: totalDuration(next) };
    }, label);

  return (
    <>
      <Group title="Clip">
        <label className="block text-[0.8125rem] text-shell-text">
          <span className="mb-1.5 block">Name</span>
          <input
            value={clip.name}
            onChange={(e) => set({ name: e.target.value }, "Rename clip")}
            className="h-9 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 text-[0.875rem] text-shell-ink outline-none focus:border-green-on-shell"
          />
        </label>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <TimecodeField
            label="At"
            seconds={clip.start}
            fps={fps}
            onCommit={(v) => set({ start: Math.max(0, v) }, "Move clip")}
          />
          <TimecodeField label="Length" seconds={length} fps={fps} disabled onCommit={() => {}} />
          <TimecodeField
            label="In"
            seconds={clip.inPoint}
            fps={fps}
            onCommit={(v) => set({ inPoint: clamp(v, 0, clip.outPoint - 1 / Math.max(1, fps)) }, "Trim clip")}
          />
          <TimecodeField
            label="Out"
            seconds={clip.outPoint}
            fps={fps}
            onCommit={(v) => set({ outPoint: Math.max(clip.inPoint + 1 / Math.max(1, fps), v) }, "Trim clip")}
          />
        </div>
        <p className="mt-2 font-mono text-[0.6875rem] text-shell-text/70">
          Ends at {fmtTimecode(clipEnd(clip), fps)}
        </p>
      </Group>

      <Group
        title="Playback"
        collapsible
        id="clip.playback"
        defaultOpen={false}
        note="Speed, direction, blending and the clip’s own fades."
      >
        <Slider
          label="Speed"
          value={Math.round(clip.speed * 100) / 100}
          min={0.1}
          max={8}
          step={0.05}
          suffix="×"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { speed: v }))}
          onCommit={() => api.commit("Change speed")}
        />
        <Toggle label="Preserve pitch" checked={pitch} onChange={setPitch} />
        <Toggle
          label="Play backwards"
          checked={clip.reversed}
          onChange={(v) => set({ reversed: v }, "Reverse clip")}
        />
        <Slider
          label="Opacity"
          value={Math.round(clip.opacity * 100)}
          min={0}
          max={100}
          suffix="%"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { opacity: v / 100 }))}
          onCommit={() => api.commit("Opacity")}
        />
        <div className="mt-1.5 grid grid-cols-3 gap-1.5">
          {BLEND_MODES.map((b) => (
            <Chip key={b.id} active={clip.blend === b.id} onClick={() => set({ blend: b.id }, "Blend mode")}>
              {b.label}
            </Chip>
          ))}
        </div>
        <div className="mt-2.5 grid grid-cols-2 gap-2">
          <Slider
            label="Fade in"
            value={Math.round(clip.fadeIn * 100) / 100}
            min={0}
            max={Math.max(0.5, length)}
            step={0.05}
            suffix="s"
            onChange={(v) => api.preview((p) => patchClips(p, ids, { fadeIn: v }))}
            onCommit={() => api.commit("Fade")}
          />
          <Slider
            label="Fade out"
            value={Math.round(clip.fadeOut * 100) / 100}
            min={0}
            max={Math.max(0.5, length)}
            step={0.05}
            suffix="s"
            onChange={(v) => api.preview((p) => patchClips(p, ids, { fadeOut: v }))}
            onCommit={() => api.commit("Fade")}
          />
        </div>
      </Group>
    </>
  );
}

/* ---------------------------------------------------------------------------
   Crop and transform
--------------------------------------------------------------------------- */

export function CropPanel({ api, clip, ids }: { api: EditorApi; clip: Clip; ids: string[] }) {
  const asset = api.project.assets.find((a) => a.id === clip.assetId);
  const srcW = asset && asset.width > 0 ? asset.width : api.project.width;
  const srcH = asset && asset.height > 0 ? asset.height : api.project.height;
  const crop: Crop = api.cropDraft ?? clip.crop ?? FULL_CROP;
  const live = api.cropDraft !== null;
  const t = clip.transform;

  /** Writes a crop back through the draft while the tool is open, else commits. */
  function setCrop(next: Crop, label = "Crop") {
    const c: Crop = {
      x: clamp(next.x, 0, 1),
      y: clamp(next.y, 0, 1),
      w: clamp(next.w, 0.01, 1 - clamp(next.x, 0, 0.99)),
      h: clamp(next.h, 0.01, 1 - clamp(next.y, 0, 0.99)),
    };
    if (live) api.setCropDraft(c);
    else api.edit((p) => patchClips(p, ids, { crop: c }), label);
  }

  function setTransform(patch: Partial<typeof t>, label: string) {
    api.edit((p) => patchClips(p, ids, { transform: { ...t, ...patch } }), label);
  }

  const px = {
    x: crop.x * srcW,
    y: crop.y * srcH,
    w: crop.w * srcW,
    h: crop.h * srcH,
  };
  const ratio = px.w / Math.max(1, px.h);

  return (
    <>
      <Group title="Crop">
        <Hint>
          Drag the frame on the picture, or set it exactly here. Numbers are pixels
          of the source, so a crop survives a change of export size.
        </Hint>
        <div className="grid grid-cols-2 gap-2">
          <PixelField label="X" value={px.x} max={srcW - 1} onChange={(v) => setCrop({ ...crop, x: v / srcW })} />
          <PixelField label="Y" value={px.y} max={srcH - 1} onChange={(v) => setCrop({ ...crop, y: v / srcH })} />
          <PixelField label="W" value={px.w} max={srcW} onChange={(v) => setCrop({ ...crop, w: v / srcW })} />
          <PixelField label="H" value={px.h} max={srcH} onChange={(v) => setCrop({ ...crop, h: v / srcH })} />
        </div>
        <p className="mt-2 font-mono text-[0.75rem] text-shell-text">
          {Math.round(px.w)} × {Math.round(px.h)} px
          <span className="ml-2 text-shell-text/60">{ratio.toFixed(2)} : 1</span>
        </p>

        <div className="mt-3 grid grid-cols-4 gap-1.5">
          {ASPECTS.map((a) => {
            const active =
              a.r === null
                ? api.cropRatio === null
                : api.cropRatio !== null && Math.abs(api.cropRatio - a.r) < 1e-6;
            return (
              <Chip
                key={a.label}
                active={active}
                onClick={() => {
                  api.setCropRatio(a.r);
                  if (a.r === null) return;
                  // Keep the centre, shrink to fit the ratio inside the frame.
                  const target = a.r * (srcH / srcW); // in normalised space
                  let w = crop.w;
                  let h = w / target;
                  if (h > 1) {
                    h = 1;
                    w = h * target;
                  }
                  const cx = crop.x + crop.w / 2;
                  const cy = crop.y + crop.h / 2;
                  setCrop({ x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), w, h }, "Crop ratio");
                }}
              >
                {a.label}
              </Chip>
            );
          })}
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          {live ? (
            <>
              <BarButton primary onClick={() => api.applyCrop()}>
                Apply crop
              </BarButton>
              <BarButton onClick={() => api.cancelCrop()}>Cancel</BarButton>
            </>
          ) : (
            <BarButton primary onClick={() => api.setTool("crop")}>
              <Icon.Crop /> Crop on the picture
            </BarButton>
          )}
          <BarButton
            onClick={() => {
              api.setCropRatio(null);
              if (live) api.setCropDraft({ ...FULL_CROP });
              else api.edit((p) => patchClips(p, ids, { crop: null }), "Reset crop");
            }}
          >
            <Icon.Reset /> Reset
          </BarButton>
        </div>
      </Group>

      <Group
        title="Transform"
        collapsible
        id="clip.transform"
        defaultOpen={false}
        note="Scale, position, rotation and straightening inside the frame."
      >
        <Row>
          <IconAction
            label="Rotate left"
            onClick={() => setTransform({ rotate90: (((t.rotate90 + 3) % 4) as 0 | 1 | 2 | 3) }, "Rotate")}
          >
            <VIcon.RotateLeft />
          </IconAction>
          <IconAction
            label="Rotate right"
            onClick={() => setTransform({ rotate90: (((t.rotate90 + 1) % 4) as 0 | 1 | 2 | 3) }, "Rotate")}
          >
            <VIcon.RotateRight />
          </IconAction>
          <IconAction
            label="Flip horizontally"
            active={t.flipH}
            onClick={() => setTransform({ flipH: !t.flipH }, "Flip")}
          >
            <VIcon.FlipH />
          </IconAction>
          <IconAction
            label="Flip vertically"
            active={t.flipV}
            onClick={() => setTransform({ flipV: !t.flipV }, "Flip")}
          >
            <VIcon.FlipV />
          </IconAction>
        </Row>
        <Slider
          label="Straighten"
          value={Math.round(t.straighten * 10) / 10}
          min={-45}
          max={45}
          step={0.1}
          suffix="°"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { transform: { ...t, straighten: v } }))}
          onCommit={() => api.commit("Straighten")}
        />
        <Slider
          label="Scale"
          value={Math.round(t.scale * 100)}
          min={10}
          max={400}
          suffix="%"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { transform: { ...t, scale: v / 100 } }))}
          onCommit={() => api.commit("Scale")}
        />
        <Slider
          label="Position X"
          value={Math.round(t.offsetX * 100)}
          min={-100}
          max={100}
          suffix="%"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { transform: { ...t, offsetX: v / 100 } }))}
          onCommit={() => api.commit("Position")}
        />
        <Slider
          label="Position Y"
          value={Math.round(t.offsetY * 100)}
          min={-100}
          max={100}
          suffix="%"
          onChange={(v) => api.preview((p) => patchClips(p, ids, { transform: { ...t, offsetY: v / 100 } }))}
          onCommit={() => api.commit("Position")}
        />
        <BarButton onClick={() => setTransform({ ...NEUTRAL_TRANSFORM }, "Reset transform")}>
          <Icon.Reset /> Reset transform
        </BarButton>
      </Group>

      <BackdropGroup api={api} clip={clip} ids={ids} />
    </>
  );
}

/**
 * What sits behind a shot that does not fill the frame.
 *
 * Only worth showing when there is actually a gap — a 16:9 clip in a 16:9
 * project has no bars to fill, and offering the control there is noise. The
 * blurred bed is the signature vertical-video look; the plain colour is for
 * people who want the bars to be deliberate rather than disguised.
 */
function BackdropGroup({ api, clip, ids }: { api: EditorApi; clip: Clip; ids: string[] }) {
  const b = backdropOf(clip);
  const asset = api.project.assets.find((a) => a.id === clip.assetId);
  const srcAspect = asset && asset.height > 0 ? asset.width / asset.height : 16 / 9;
  const frameAspect = api.project.width / Math.max(1, api.project.height);
  const fills = Math.abs(srcAspect - frameAspect) < 0.01 || clip.transform.scale >= coverScale(srcAspect, frameAspect) - 1e-3;

  const write = (patch: Partial<typeof b>, label: string) =>
    api.edit((p) => patchClips(p, ids, { backdrop: { ...b, ...patch } }), label);

  return (
    <Group
        title="Behind the shot"
        collapsible
        id="clip.backdrop"
        defaultOpen={!fills && b.mode !== "none"}
        note="Fill the bars beside a shot that does not fill the frame."
        active={b.mode !== "none"}
      >
      {fills ? (
        <Hint>
          This clip already fills the frame, so there is nothing behind it. Change the
          project shape, or scale the clip down, to use a backdrop.
        </Hint>
      ) : (
        <Hint>Your clip does not fill the frame. Choose what fills the gap.</Hint>
      )}
      <Row>
        {(["none", "blur", "colour"] as const).map((mode) => (
          <Chip
            key={mode}
            active={b.mode === mode}
            onClick={() => write({ mode }, "Backdrop")}
          >
            {mode === "none" ? "Bars" : mode === "blur" ? "Blurred" : "Colour"}
          </Chip>
        ))}
      </Row>
      {b.mode === "blur" && (
        <>
          <Slider
            label="Blur"
            value={b.blur}
            min={0}
            max={100}
            onChange={(v) => api.preview((p) => patchClips(p, ids, { backdrop: { ...b, blur: v } }))}
            onCommit={() => api.commit("Backdrop blur")}
          />
          <Slider
            label="Darken"
            value={b.dim}
            min={0}
            max={100}
            onChange={(v) => api.preview((p) => patchClips(p, ids, { backdrop: { ...b, dim: v } }))}
            onCommit={() => api.commit("Backdrop darken")}
          />
          <Slider
            label="Zoom"
            value={Math.round(b.scale * 100)}
            min={100}
            max={200}
            suffix="%"
            onChange={(v) =>
              api.preview((p) => patchClips(p, ids, { backdrop: { ...b, scale: v / 100 } }))
            }
            onCommit={() => api.commit("Backdrop zoom")}
          />
        </>
      )}
      {b.mode === "colour" && (
        <ColorField
          label="Colour"
          value={b.colour}
          // ColorField can clear to null; a backdrop always has a colour.
          onChange={(v) => write({ colour: v ?? "#000000" }, "Backdrop colour")}
        />
      )}
    </Group>
  );
}

function IconAction({
  label,
  onClick,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`grid h-10 w-10 place-items-center rounded-[8px] border transition-colors ${
        active
          ? "border-green-on-shell bg-green-on-shell text-shell"
          : "border-shell-line bg-shell-3 text-shell-text hover:border-green-on-shell/70 hover:text-shell-ink"
      }`}
    >
      {children}
    </button>
  );
}

/* ---------------------------------------------------------------------------
   Project
--------------------------------------------------------------------------- */

/** How a reframe treats the clips already on the timeline. */
type FitMode = "fill" | "fit" | "keep";

const FIT_MODES: Array<{ id: FitMode; label: string; why: string }> = [
  { id: "fill", label: "Fill the frame (crop the sides)", why: "cropped to fill the frame" },
  { id: "fit", label: "Fit inside (bars)", why: "shown whole, with bars" },
  { id: "keep", label: "Leave clips where they are", why: "left exactly as they are" },
];

/**
 * Frame size for an aspect at a given *short-edge* quality.
 *
 * Asking for "1080" vertical has to mean 1080×1920, not 608×1080: everyone
 * names a format by its short edge, and `frameSizeFor` quite correctly takes
 * a frame height, so the conversion belongs here rather than in the engine.
 */
function sizeForQuality(aspect: AspectId, quality: number): { width: number; height: number } {
  const a = FRAME_ASPECTS.find((x) => x.id === aspect) ?? FRAME_ASPECTS[0];
  const height = a.w >= a.h ? quality : Math.round((quality * a.h) / a.w);
  return frameSizeFor(aspect, height);
}

export function ProjectPanel({ api }: { api: EditorApi }) {
  const p = api.project;
  // A draft only exists while someone is typing in the custom boxes; the rest
  // of the time the fields simply show the project, so there is nothing to
  // keep in sync.
  const [draft, setDraft] = useState<{ w: number; h: number } | null>(null);
  const [mode, setMode] = useState<FitMode>("fill");
  const customW = draft?.w ?? p.width;
  const customH = draft?.h ?? p.height;

  const firstClip = [...p.clips].sort((a, b) => a.start - b.start)[0];
  const firstAsset = firstClip ? p.assets.find((a) => a.id === firstClip.assetId) : undefined;

  /**
   * Every size change goes through `fitProjectTo`, never through a bare
   * width/height write. Resizing the frame on its own is what made switching
   * to 9:16 produce a letterboxed strip: the clips kept the scale that fitted
   * the old frame. `fitProjectTo` re-fits each clip, accounting for its crop
   * and rotation, which is the whole of "reframe for social".
   */
  const setSize = (width: number, height: number, m: FitMode = mode) => {
    setDraft(null);
    api.edit(
      (q) => fitProjectTo(q, { width: Math.max(16, width), height: Math.max(16, height) }, m),
      "Output size",
    );
  };

  const quality = Math.min(p.width, p.height);
  const currentAspect = FRAME_ASPECTS.find(
    (a) => Math.abs(a.w / a.h - p.width / Math.max(1, p.height)) < 0.02,
  );

  /** What the chosen mode will do to the footage, in the user's own terms. */
  const note = (() => {
    if (!firstAsset || firstAsset.width <= 0) {
      return "Add a clip and this will say what the change does to it.";
    }
    const src = `${firstAsset.width}×${firstAsset.height}`;
    const out = `${p.width}×${p.height}`;
    const same = Math.abs(firstAsset.width / firstAsset.height - p.width / p.height) < 0.02;
    if (same) return `Your clips are ${src}; the frame is ${out} — same shape, nothing is cut.`;
    const why = FIT_MODES.find((f) => f.id === mode)?.why ?? "";
    return `Your clips are ${src}; at ${out} they are ${why}.`;
  })();

  return (
    <>
      <Group title="Project">
        <label className="block text-[0.8125rem] text-shell-text">
          <span className="mb-1.5 block">Name</span>
          <input
            value={p.name}
            onChange={(e) => api.edit((q) => ({ ...q, name: e.target.value }), "Project name")}
            className="h-9 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 text-[0.875rem] text-shell-ink outline-none focus:border-green-on-shell"
          />
        </label>
      </Group>

      <Group title="Shape and size">
        <p className="mb-1.5 text-[0.75rem] text-shell-text">Shape</p>
        <div className="grid grid-cols-3 gap-1.5">
          {FRAME_ASPECTS.map((a) => (
            <Chip
              key={a.id}
              active={currentAspect?.id === a.id}
              title={a.hint}
              onClick={() => {
                const size = sizeForQuality(a.id, quality);
                setSize(size.width, size.height);
              }}
            >
              {a.label}
            </Chip>
          ))}
        </div>

        <p className="mb-1.5 mt-3 text-[0.75rem] text-shell-text">Size (short edge)</p>
        <div className="grid grid-cols-5 gap-1.5">
          {FRAME_HEIGHTS.map((h) => (
            <Chip
              key={h}
              active={quality === h}
              onClick={() => {
                const size = sizeForQuality(currentAspect?.id ?? "16:9", h);
                setSize(size.width, size.height);
              }}
            >
              {h === 2160 ? "4K" : `${h}p`}
            </Chip>
          ))}
        </div>

        <p className="mb-1.5 mt-3 text-[0.75rem] text-shell-text">When the shape changes</p>
        <div className="grid gap-1.5">
          {FIT_MODES.map((f) => (
            <Chip
              key={f.id}
              active={mode === f.id}
              onClick={() => {
                setMode(f.id);
                // Re-apply at the new mode straight away, so picking "Fill"
                // after the fact fixes the letterbox you are looking at
                // instead of waiting for the next size change.
                if (f.id !== "keep") setSize(p.width, p.height, f.id);
              }}
            >
              {f.label}
            </Chip>
          ))}
        </div>
        <p className="mt-2 text-[0.75rem] leading-relaxed text-shell-text">{note}</p>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <PixelField
            label="W"
            value={customW}
            max={7680}
            onChange={(v) => setDraft({ w: v, h: customH })}
          />
          <PixelField
            label="H"
            value={customH}
            max={4320}
            onChange={(v) => setDraft({ w: customW, h: v })}
          />
        </div>
        <Row>
          <BarButton disabled={draft === null} onClick={() => setSize(customW, customH)}>
            Use these
          </BarButton>
          {firstAsset && firstAsset.width > 0 && (
            <BarButton
              onClick={() => {
                setDraft(null);
                api.edit(
                  (q) =>
                    fitProjectTo(
                      {
                        ...q,
                        frameRate: firstAsset.frameRate > 0 ? firstAsset.frameRate : q.frameRate,
                      },
                      { width: firstAsset.width, height: firstAsset.height },
                      mode,
                    ),
                  "Match the first clip",
                );
              }}
              title={`${firstAsset.width} × ${firstAsset.height}`}
            >
              Match the first clip
            </BarButton>
          )}
        </Row>
      </Group>

      <Group title="Frame rate" collapsible id="proj.fps">
        <div className="grid grid-cols-4 gap-1.5">
          {FRAME_RATES.map((f) => (
            <Chip
              key={f}
              active={Math.abs(p.frameRate - f) < 0.01}
              onClick={() => api.edit((q) => ({ ...q, frameRate: f }), "Frame rate")}
            >
              {f % 1 === 0 ? f : f.toFixed(2)}
            </Chip>
          ))}
        </div>
      </Group>

      <Group title="Background" collapsible id="proj.bg">
        <ColorField
          label="Behind the picture"
          value={p.background}
          onChange={(v) => api.edit((q) => ({ ...q, background: v ?? "#000000" }), "Background")}
        />
      </Group>
    </>
  );
}
