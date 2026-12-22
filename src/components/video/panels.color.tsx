"use client";

import { useRef, useState } from "react";
import { BUILTIN_LOOKS, parseCubeLut } from "@/video/gl/lut";
import type { Clip, ColorAdjust, Project } from "@/video/types";
import { NEUTRAL_COLOR, uid } from "@/video/types";
import { BarButton, Chip, Icon, Row, Slider } from "../editor/ui";
import { Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { COLOR_GROUPS, clamp, patchClips } from "./util";

/**
 * Grading: the colour sliders, and the looks that sit on top of them.
 *
 * Auto levels measures the clip's own poster rather than shipping a canned
 * curve — a one-second read of a 96-pixel-wide copy of the frame, whose 1st
 * and 99th percentile luma become the black and white points. It is the
 * difference between a button that helps and a button that guesses.
 */

/* ---------------------------------------------------------------------------
   Colour
--------------------------------------------------------------------------- */

/** The copied grade, shared between panel instances for the session. */
let lookClipboard: { color: ColorAdjust; lutId: string | null; lutStrength: number } | null = null;

export function ColorPanel({ api, clip, ids }: { api: EditorApi; clip: Clip; ids: string[] }) {
  const [, force] = useState(0);
  const held = useRef(false);

  const setField = (key: keyof ColorAdjust, v: number) =>
    api.preview((p) => patchClips(p, ids, { color: { ...clip.color, [key]: v } }));

  function pressAndHold(down: boolean) {
    if (down === held.current) return;
    held.current = down;
    if (down) {
      api.preview((p) => patchClips(p, ids, { color: { ...NEUTRAL_COLOR }, lutStrength: 0 }));
    } else {
      api.preview((p) => patchClips(p, ids, { color: clip.color, lutStrength: clip.lutStrength }));
    }
  }

  async function autoLevels() {
    const asset = api.project.assets.find((a) => a.id === clip.assetId);
    if (!asset?.poster) {
      api.toast("No still to measure yet", "bad");
      return;
    }
    const stats = await measurePoster(asset.poster);
    if (!stats) {
      api.toast("Could not read the frame", "bad");
      return;
    }
    // Map the 1st and 99th percentile of luma onto 0 and 1, then split the
    // move between blacks/whites and exposure so the result is adjustable
    // rather than baked in.
    const blacks = clamp(-stats.low * 220, -100, 100);
    const whites = clamp((1 - stats.high) * 220, -100, 100);
    const exposure = clamp((0.5 - stats.mid) * 120, -60, 60);
    const contrast = clamp((0.42 - (stats.high - stats.low)) * 160, -40, 60);
    api.edit(
      (p) => patchClips(p, ids, { color: { ...clip.color, blacks, whites, exposure, contrast } }),
      "Auto levels",
    );
    api.toast("Levels matched to the frame");
  }

  // Shows a dot on the collapsed header when this clip has actually been graded.
  const graded = Object.entries(clip.color).some(
    ([k, v]) => v !== (NEUTRAL_COLOR as unknown as Record<string, unknown>)[k],
  );

  return (
    <>
      <Group
        title="Colour"
        collapsible
        id="colour"
        note="Exposure, contrast, white balance, curves and HSL."
        active={graded}
        right={
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Hold to see the clip without its grade"
              aria-label="Press and hold to compare with the original"
              onPointerDown={() => pressAndHold(true)}
              onPointerUp={() => pressAndHold(false)}
              onPointerLeave={() => pressAndHold(false)}
              onPointerCancel={() => pressAndHold(false)}
              className="grid h-7 w-7 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
            >
              <Icon.Eye />
            </button>
            <button
              type="button"
              title="Copy this look"
              aria-label="Copy this look"
              onClick={() => {
                lookClipboard = {
                  color: { ...clip.color },
                  lutId: clip.lutId,
                  lutStrength: clip.lutStrength,
                };
                force((n) => n + 1);
                api.toast("Look copied");
              }}
              className="grid h-7 w-7 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
            >
              <Icon.Copy />
            </button>
            <button
              type="button"
              title="Paste the copied look"
              aria-label="Paste the copied look"
              disabled={!lookClipboard}
              onClick={() => {
                if (!lookClipboard) return;
                const look = lookClipboard;
                api.edit(
                  (p) =>
                    patchClips(p, ids, {
                      color: { ...look.color },
                      lutId: look.lutId,
                      lutStrength: look.lutStrength,
                    }),
                  "Paste look",
                );
              }}
              className="grid h-7 w-7 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink disabled:opacity-30"
            >
              <Icon.Download />
            </button>
          </div>
        }
      >
        <Row>
          <BarButton onClick={() => void autoLevels()} title="Match black and white points to this frame">
            <VIcon.Wand /> Auto levels
          </BarButton>
          <BarButton
            onClick={() => api.edit((p) => patchClips(p, ids, { color: { ...NEUTRAL_COLOR } }), "Reset colour")}
          >
            <Icon.Reset /> Reset
          </BarButton>
        </Row>
      </Group>

      {COLOR_GROUPS.map((g) => (
        <Group key={g.title} title={g.title} collapsible id={`colour.${g.title}`} defaultOpen={g.title === "Tone"}>
          {g.fields.map((f) => (
            <Slider
              key={f.key}
              label={f.label}
              value={clip.color[f.key]}
              min={f.min}
              max={f.max}
              onChange={(v) => setField(f.key, v)}
              onCommit={() => api.commit(`Colour: ${f.label}`)}
            />
          ))}
        </Group>
      ))}
    </>
  );
}

/** 1st / 50th / 99th percentile luma of a poster, 0..1. */
async function measurePoster(url: string): Promise<{ low: number; mid: number; high: number } | null> {
  try {
    const res = await fetch(url);
    const bmp = await createImageBitmap(await res.blob());
    try {
      const w = 96;
      const h = Math.max(1, Math.round((bmp.height / Math.max(1, bmp.width)) * w));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(bmp, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      const hist = new Uint32Array(256);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        const y = (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) | 0;
        hist[clamp(y, 0, 255)]++;
        n++;
      }
      const at = (q: number) => {
        let seen = 0;
        const want = n * q;
        for (let i = 0; i < 256; i++) {
          seen += hist[i];
          if (seen >= want) return i / 255;
        }
        return 1;
      };
      return { low: at(0.01), mid: at(0.5), high: at(0.99) };
    } finally {
      bmp.close();
    }
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------
   Looks
--------------------------------------------------------------------------- */

export function LooksPanel({ api, clip, ids }: { api: EditorApi; clip: Clip; ids: string[] }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const builtin = BUILTIN_LOOKS;
  const user = api.project.luts;

  async function loadCube(file: File) {
    try {
      const text = await file.text();
      const parsed: unknown = parseCubeLut(text);
      const lut = parsed as { size?: number; data?: Float32Array } | null;
      if (!lut || typeof lut.size !== "number" || !(lut.data instanceof Float32Array)) {
        api.toast("That .cube file could not be read", "bad");
        return;
      }
      const id = uid("lut");
      const name = file.name.replace(/\.cube$/i, "");
      api.edit(
        (p) => {
          const next: Project = { ...p, luts: [...p.luts, { id, name, size: lut.size ?? 0, data: lut.data as Float32Array }] };
          return patchClips(next, ids, { lutId: id, lutStrength: 1 });
        },
        "Load LUT",
      );
      api.toast(`${name} loaded`);
    } catch {
      api.toast("That .cube file could not be read", "bad");
    }
  }

  return (
    <Group title="Looks" collapsible id="looks" note="One-click film looks and your own LUTs." active={clip.lutId !== null}>
      <div className="grid grid-cols-3 gap-1.5">
        <Chip active={clip.lutId === null} onClick={() => api.edit((p) => patchClips(p, ids, { lutId: null }), "Look")}>
          None
        </Chip>
        {builtin.map((l) => (
          <Chip
            key={l.id}
            active={clip.lutId === l.id}
            onClick={() => api.edit((p) => patchClips(p, ids, { lutId: l.id, lutStrength: clip.lutStrength || 1 }), "Look")}
          >
            {l.name}
          </Chip>
        ))}
        {user.map((l) => (
          <Chip
            key={l.id}
            active={clip.lutId === l.id}
            onClick={() => api.edit((p) => patchClips(p, ids, { lutId: l.id, lutStrength: clip.lutStrength || 1 }), "Look")}
          >
            {l.name}
          </Chip>
        ))}
      </div>
      <Slider
        label="Strength"
        value={Math.round(clip.lutStrength * 100)}
        min={0}
        max={100}
        suffix="%"
        disabled={clip.lutId === null}
        onChange={(v) => api.preview((p) => patchClips(p, ids, { lutStrength: v / 100 }))}
        onCommit={() => api.commit("Look strength")}
      />
      <BarButton onClick={() => fileRef.current?.click()}>
        <Icon.Plus /> Load a .cube file
      </BarButton>
      <input
        ref={fileRef}
        type="file"
        accept=".cube"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadCube(f);
          e.target.value = "";
        }}
      />
    </Group>
  );
}
