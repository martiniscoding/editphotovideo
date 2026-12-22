"use client";

import { TITLE_TEMPLATES, type TitleTemplate } from "@/video/titles";
import type {
  ImageOverlay,
  MaskOverlay,
  Overlay,
  OverlayAnimation,
  Project,
  ShapeOverlay,
  TextOverlay,
} from "@/video/types";
import { uid } from "@/video/types";
import { BarButton, Chip, ColorField, Hint, Icon, Row, Slider, Toggle } from "../editor/ui";
import { Group } from "./ui.video";
import { TimecodeField } from "./panels";
import type { EditorApi } from "./useEditor";
import { clamp, totalDuration } from "./util";

/**
 * The text / shape / image / mask panel.
 *
 * Every field on the matching `Overlay` variant is editable here, which is why
 * the file reads as four small panels behind one switch rather than one clever
 * generic one: the variants share only `OverlayBase`, and a generic editor
 * over a discriminated union costs more in casts than it saves in lines.
 */

const ANIMATIONS: Array<{ id: OverlayAnimation; label: string }> = [
  { id: "none", label: "None" },
  { id: "fade", label: "Fade" },
  { id: "slideUp", label: "Slide up" },
  { id: "slideDown", label: "Slide down" },
  { id: "popIn", label: "Pop" },
  { id: "typewriter", label: "Type" },
];

const FAMILIES = [
  { label: "Display", family: "var(--font-bricolage), system-ui, sans-serif" },
  { label: "Sans", family: "system-ui, sans-serif" },
  { label: "Serif", family: "Georgia, 'Times New Roman', serif" },
  { label: "Mono", family: "ui-monospace, 'Courier New', monospace" },
  { label: "Heavy", family: "Impact, Haettenschweiler, sans-serif" },
];

export function OverlayPanel({ api, overlay }: { api: EditorApi; overlay: Overlay }) {
  const fps = api.project.frameRate;

  function set(patch: Partial<Overlay>, label: string) {
    api.edit((p) => {
      const next: Project = {
        ...p,
        overlays: p.overlays.map((o) => (o.id === overlay.id ? ({ ...o, ...patch } as Overlay) : o)),
      };
      return { ...next, duration: totalDuration(next) };
    }, label);
  }

  return (
    <>
      <Group title={overlay.kind === "text" ? "Text" : overlay.kind === "shape" ? "Shape" : overlay.kind === "mask" ? "Mask" : "Image"}>
        <label className="block text-[0.8125rem] text-shell-text">
          <span className="mb-1.5 block">Name</span>
          <input
            value={overlay.name}
            onChange={(e) => set({ name: e.target.value }, "Rename overlay")}
            className="h-9 w-full rounded-[8px] border border-shell-line bg-shell-3 px-2.5 text-[0.875rem] text-shell-ink outline-none focus:border-green-on-shell"
          />
        </label>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <TimecodeField
            label="From"
            seconds={overlay.start}
            fps={fps}
            onCommit={(v) => set({ start: clamp(v, 0, overlay.end - 0.05) }, "Move overlay")}
          />
          <TimecodeField
            label="To"
            seconds={overlay.end}
            fps={fps}
            onCommit={(v) => set({ end: Math.max(overlay.start + 0.05, v) }, "Move overlay")}
          />
        </div>
        <Row>
          <Toggle label="Hidden" checked={overlay.hidden} onChange={(v) => set({ hidden: v }, "Hide overlay")} />
          <Toggle label="Locked" checked={overlay.locked} onChange={(v) => set({ locked: v }, "Lock overlay")} />
        </Row>
        <BarButton
          danger
          onClick={() =>
            api.edit((p) => {
              const next = { ...p, overlays: p.overlays.filter((o) => o.id !== overlay.id) };
              return { ...next, duration: totalDuration(next) };
            }, "Delete overlay")
          }
        >
          <Icon.Trash /> Delete
        </BarButton>
      </Group>

      {overlay.kind === "text" && <TextFields overlay={overlay} set={set} />}
      {overlay.kind === "shape" && <ShapeFields overlay={overlay} set={set} />}
      {overlay.kind === "image" && <ImageFields api={api} overlay={overlay} set={set} />}
      {overlay.kind === "mask" && <MaskFields overlay={overlay} set={set} />}

      <Group title="Placement" collapsible id="ov.place">
        <Slider
          label="X"
          value={Math.round(overlay.x * 100)}
          min={-20}
          max={120}
          suffix="%"
          onChange={(v) => api.preview((p) => ({ ...p, overlays: p.overlays.map((o) => (o.id === overlay.id ? { ...o, x: v / 100 } : o)) }))}
          onCommit={() => api.commit("Move overlay")}
        />
        <Slider
          label="Y"
          value={Math.round(overlay.y * 100)}
          min={-20}
          max={120}
          suffix="%"
          onChange={(v) => api.preview((p) => ({ ...p, overlays: p.overlays.map((o) => (o.id === overlay.id ? { ...o, y: v / 100 } : o)) }))}
          onCommit={() => api.commit("Move overlay")}
        />
        <Slider
          label="Rotation"
          value={Math.round(overlay.rotation)}
          min={-180}
          max={180}
          suffix="°"
          onChange={(v) => api.preview((p) => ({ ...p, overlays: p.overlays.map((o) => (o.id === overlay.id ? { ...o, rotation: v } : o)) }))}
          onCommit={() => api.commit("Rotate overlay")}
        />
        <Slider
          label="Opacity"
          value={Math.round(overlay.opacity * 100)}
          min={0}
          max={100}
          suffix="%"
          onChange={(v) => api.preview((p) => ({ ...p, overlays: p.overlays.map((o) => (o.id === overlay.id ? { ...o, opacity: v / 100 } : o)) }))}
          onCommit={() => api.commit("Overlay opacity")}
        />
      </Group>

      <Group title="Animation" collapsible id="ov.anim" note="Fade, slide or pop this on and off screen.">
        <p className="mb-1.5 text-[0.75rem] text-shell-text">In</p>
        <div className="grid grid-cols-3 gap-1.5">
          {ANIMATIONS.map((a) => (
            <Chip key={a.id} active={overlay.animateIn === a.id} onClick={() => set({ animateIn: a.id }, "Animation")}>
              {a.label}
            </Chip>
          ))}
        </div>
        <p className="mb-1.5 mt-2.5 text-[0.75rem] text-shell-text">Out</p>
        <div className="grid grid-cols-3 gap-1.5">
          {ANIMATIONS.map((a) => (
            <Chip key={a.id} active={overlay.animateOut === a.id} onClick={() => set({ animateOut: a.id }, "Animation")}>
              {a.label}
            </Chip>
          ))}
        </div>
        <Slider
          label="Duration"
          value={Math.round(overlay.animateDuration * 100) / 100}
          min={0.1}
          max={2}
          step={0.05}
          suffix="s"
          onChange={(v) => api.preview((p) => ({ ...p, overlays: p.overlays.map((o) => (o.id === overlay.id ? { ...o, animateDuration: v } : o)) }))}
          onCommit={() => api.commit("Animation")}
        />
      </Group>
    </>
  );
}

/* ---- per-kind fields ------------------------------------------------- */

function TextFields({ overlay, set }: { overlay: TextOverlay; set: (p: Partial<Overlay>, l: string) => void }) {
  return (
    <>
      <Group title="Words">
        <textarea
          value={overlay.text}
          rows={3}
          onChange={(e) => set({ text: e.target.value } as Partial<Overlay>, "Edit text")}
          aria-label="Overlay text"
          className="w-full resize-y rounded-[8px] border border-shell-line bg-shell-3 px-2.5 py-2 text-[0.875rem] text-shell-ink outline-none focus:border-green-on-shell"
        />
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {(["left", "center", "right"] as const).map((a) => (
            <Chip key={a} active={overlay.align === a} onClick={() => set({ align: a } as Partial<Overlay>, "Align")}>
              {a === "left" ? "Left" : a === "center" ? "Centre" : "Right"}
            </Chip>
          ))}
        </div>
      </Group>
      <Group title="Type" collapsible id="ov.type">
        <div className="grid grid-cols-2 gap-1.5">
          {FAMILIES.map((f) => (
            <Chip
              key={f.label}
              active={overlay.family === f.family}
              onClick={() => set({ family: f.family } as Partial<Overlay>, "Font")}
            >
              {f.label}
            </Chip>
          ))}
        </div>
        <Slider
          label="Size"
          value={Math.round(overlay.size * 1000) / 10}
          min={1}
          max={40}
          step={0.5}
          suffix="%"
          onChange={(v) => set({ size: v / 100 } as Partial<Overlay>, "Text size")}
        />
        <Slider
          label="Weight"
          value={overlay.weight}
          min={100}
          max={900}
          step={100}
          onChange={(v) => set({ weight: v } as Partial<Overlay>, "Weight")}
        />
        <Slider
          label="Line height"
          value={Math.round(overlay.lineHeight * 100) / 100}
          min={0.8}
          max={2.2}
          step={0.05}
          onChange={(v) => set({ lineHeight: v } as Partial<Overlay>, "Line height")}
        />
        <Slider
          label="Letter spacing"
          value={Math.round(overlay.letterSpacing * 100) / 100}
          min={-0.1}
          max={0.5}
          step={0.01}
          suffix="em"
          onChange={(v) => set({ letterSpacing: v } as Partial<Overlay>, "Letter spacing")}
        />
        <Toggle label="Italic" checked={overlay.italic} onChange={(v) => set({ italic: v } as Partial<Overlay>, "Italic")} />
      </Group>
      <Group title="Paint" collapsible id="ov.paint">
        <ColorField label="Colour" value={overlay.color} onChange={(v) => set({ color: v ?? "#ffffff" } as Partial<Overlay>, "Text colour")} />
        <ColorField
          label="Background"
          value={overlay.background}
          allowNone
          onChange={(v) => set({ background: v } as Partial<Overlay>, "Text background")}
        />
        <ColorField
          label="Outline"
          value={overlay.outline}
          allowNone
          onChange={(v) => set({ outline: v } as Partial<Overlay>, "Text outline")}
        />
        {overlay.outline && (
          <Slider
            label="Outline width"
            value={Math.round(overlay.outlineWidth * 1000) / 10}
            min={0.1}
            max={3}
            step={0.1}
            suffix="%"
            onChange={(v) => set({ outlineWidth: v / 100 } as Partial<Overlay>, "Outline width")}
          />
        )}
        <Slider
          label="Padding"
          value={Math.round(overlay.padding * 1000) / 10}
          min={0}
          max={10}
          step={0.2}
          suffix="%"
          onChange={(v) => set({ padding: v / 100 } as Partial<Overlay>, "Padding")}
        />
        <Slider
          label="Corner radius"
          value={Math.round(overlay.radius * 1000) / 10}
          min={0}
          max={8}
          step={0.2}
          suffix="%"
          onChange={(v) => set({ radius: v / 100 } as Partial<Overlay>, "Radius")}
        />
        <Toggle label="Drop shadow" checked={overlay.shadow} onChange={(v) => set({ shadow: v } as Partial<Overlay>, "Shadow")} />
      </Group>
    </>
  );
}

function ShapeFields({ overlay, set }: { overlay: ShapeOverlay; set: (p: Partial<Overlay>, l: string) => void }) {
  return (
    <Group title="Shape">
      <div className="grid grid-cols-4 gap-1.5">
        {(["rect", "ellipse", "line", "arrow"] as const).map((s) => (
          <Chip key={s} active={overlay.shape === s} onClick={() => set({ shape: s } as Partial<Overlay>, "Shape")}>
            {s === "rect" ? "Box" : s === "ellipse" ? "Oval" : s === "line" ? "Line" : "Arrow"}
          </Chip>
        ))}
      </div>
      <Slider
        label="Width"
        value={Math.round(overlay.w * 100)}
        min={1}
        max={150}
        suffix="%"
        onChange={(v) => set({ w: v / 100 } as Partial<Overlay>, "Shape size")}
      />
      <Slider
        label="Height"
        value={Math.round(overlay.h * 100)}
        min={1}
        max={150}
        suffix="%"
        onChange={(v) => set({ h: v / 100 } as Partial<Overlay>, "Shape size")}
      />
      <ColorField label="Fill" value={overlay.fill} allowNone onChange={(v) => set({ fill: v } as Partial<Overlay>, "Fill")} />
      <ColorField label="Stroke" value={overlay.stroke} allowNone onChange={(v) => set({ stroke: v } as Partial<Overlay>, "Stroke")} />
      <Slider
        label="Stroke width"
        value={Math.round(overlay.strokeWidth * 1000) / 10}
        min={0}
        max={5}
        step={0.1}
        suffix="%"
        onChange={(v) => set({ strokeWidth: v / 100 } as Partial<Overlay>, "Stroke width")}
      />
      <Slider
        label="Corner radius"
        value={Math.round(overlay.radius * 100)}
        min={0}
        max={50}
        suffix="%"
        onChange={(v) => set({ radius: v / 100 } as Partial<Overlay>, "Radius")}
      />
    </Group>
  );
}

function ImageFields({
  api,
  overlay,
  set,
}: {
  api: EditorApi;
  overlay: ImageOverlay;
  set: (p: Partial<Overlay>, l: string) => void;
}) {
  const images = api.project.assets.filter((a) => a.kind === "image");
  return (
    <Group title="Picture">
      {images.length === 0 ? (
        <Hint>Import an image in the media bin and it will appear here.</Hint>
      ) : (
        <div className="grid grid-cols-2 gap-1.5">
          {images.map((a) => (
            <Chip key={a.id} active={overlay.assetId === a.id} onClick={() => set({ assetId: a.id } as Partial<Overlay>, "Overlay image")}>
              {a.name}
            </Chip>
          ))}
        </div>
      )}
      <Slider
        label="Width"
        value={Math.round(overlay.w * 100)}
        min={1}
        max={150}
        suffix="%"
        onChange={(v) => set({ w: v / 100 } as Partial<Overlay>, "Overlay size")}
      />
      <Slider
        label="Height"
        value={Math.round(overlay.h * 100)}
        min={1}
        max={150}
        suffix="%"
        onChange={(v) => set({ h: v / 100 } as Partial<Overlay>, "Overlay size")}
      />
    </Group>
  );
}

function MaskFields({ overlay, set }: { overlay: MaskOverlay; set: (p: Partial<Overlay>, l: string) => void }) {
  return (
    <Group title="Mask">
      <Hint>Covers a face, a number plate or anything else you would rather not publish.</Hint>
      <div className="grid grid-cols-3 gap-1.5">
        {(["blur", "pixelate", "black"] as const).map((m) => (
          <Chip key={m} active={overlay.mode === m} onClick={() => set({ mode: m } as Partial<Overlay>, "Mask mode")}>
            {m === "blur" ? "Blur" : m === "pixelate" ? "Pixelate" : "Black"}
          </Chip>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        {(["rect", "ellipse"] as const).map((s) => (
          <Chip key={s} active={overlay.shape === s} onClick={() => set({ shape: s } as Partial<Overlay>, "Mask shape")}>
            {s === "rect" ? "Box" : "Oval"}
          </Chip>
        ))}
      </div>
      <Slider
        label="Width"
        value={Math.round(overlay.w * 100)}
        min={1}
        max={120}
        suffix="%"
        onChange={(v) => set({ w: v / 100 } as Partial<Overlay>, "Mask size")}
      />
      <Slider
        label="Height"
        value={Math.round(overlay.h * 100)}
        min={1}
        max={120}
        suffix="%"
        onChange={(v) => set({ h: v / 100 } as Partial<Overlay>, "Mask size")}
      />
      <Slider
        label="Strength"
        value={overlay.strength}
        min={1}
        max={100}
        onChange={(v) => set({ strength: v } as Partial<Overlay>, "Mask strength")}
      />
    </Group>
  );
}

/* ---- the insert row -------------------------------------------------- */

export function TitleTemplates({ api }: { api: EditorApi }) {
  const templates: TitleTemplate[] = TITLE_TEMPLATES;
  if (!templates.length) return null;
  return (
    <Group title="Add a title" collapsible id="ov.templates" note="Ready-made lower thirds, captions cards and end slates.">
      <div className="grid grid-cols-2 gap-1.5">
        {templates.map((t) => (
          <Chip
            key={t.id}
            title={t.hint}
            onClick={() => {
              let made: Overlay[] = [];
              try {
                made = t.build(api.project, api.time) ?? [];
              } catch {
                made = [];
              }
              if (!made.length) {
                api.toast("That template could not be built", "bad");
                return;
              }
              // Fresh ids: a template may be inserted many times in one film.
              const overlays = made.map((o) => ({ ...o, id: uid("o") }));
              api.edit((p) => {
                const next = { ...p, overlays: [...p.overlays, ...overlays] };
                return { ...next, duration: totalDuration(next) };
              }, "Add title");
              api.select({ kind: "overlay", id: overlays[0].id });
              api.setTool("text");
            }}
          >
            {t.name}
          </Chip>
        ))}
      </div>
    </Group>
  );
}
