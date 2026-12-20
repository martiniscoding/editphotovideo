import { NEUTRAL, type Adjustments } from "./types";

export type Preset = { name: string; adjust: Partial<Adjustments> };

export const PRESETS: Preset[] = [
  { name: "Original", adjust: {} },
  { name: "Vivid", adjust: { vibrance: 38, saturation: 14, contrast: 12, clarity: 14 } },
  { name: "Punch", adjust: { contrast: 26, blacks: -22, whites: 14, clarity: 26, vibrance: 18 } },
  { name: "Warm", adjust: { warmth: 34, exposure: 4, vibrance: 14, highlights: -10 } },
  { name: "Cool", adjust: { warmth: -32, tint: -8, contrast: 8, shadows: 8 } },
  { name: "Film", adjust: { fade: 24, contrast: 10, warmth: 12, vignette: 14, grain: 24, blacks: 12 } },
  { name: "Fade", adjust: { fade: 40, saturation: -16, contrast: -6, blacks: 18 } },
  { name: "Matte", adjust: { blacks: 26, highlights: -16, saturation: -8, clarity: -10 } },
  { name: "Portrait", adjust: { shadows: 16, highlights: -18, clarity: -8, vibrance: 16, warmth: 8 } },
  { name: "Landscape", adjust: { clarity: 24, vibrance: 28, shadows: 12, sharpen: 24, contrast: 10 } },
  { name: "Mono", adjust: { grayscale: 100, contrast: 16, clarity: 14 } },
  { name: "Noir", adjust: { grayscale: 100, contrast: 30, blacks: -26, whites: 16, grain: 22, vignette: 22 } },
  { name: "Sepia", adjust: { sepia: 70, warmth: 14, contrast: 6, fade: 10 } },
];

export function applyPreset(p: Preset): Adjustments {
  return { ...NEUTRAL, ...p.adjust };
}

export type SliderDef = {
  key: keyof Adjustments;
  label: string;
  min: number;
  max: number;
  hint?: string;
};

export const SLIDER_GROUPS: Array<{ title: string; items: SliderDef[] }> = [
  {
    title: "Light",
    items: [
      { key: "exposure", label: "Exposure", min: -100, max: 100 },
      { key: "contrast", label: "Contrast", min: -100, max: 100 },
      { key: "highlights", label: "Highlights", min: -100, max: 100 },
      { key: "shadows", label: "Shadows", min: -100, max: 100 },
      { key: "whites", label: "Whites", min: -100, max: 100 },
      { key: "blacks", label: "Blacks", min: -100, max: 100 },
    ],
  },
  {
    title: "Colour",
    items: [
      { key: "vibrance", label: "Vibrance", min: -100, max: 100 },
      { key: "saturation", label: "Saturation", min: -100, max: 100 },
      { key: "warmth", label: "Warmth", min: -100, max: 100 },
      { key: "tint", label: "Tint", min: -100, max: 100 },
      { key: "hue", label: "Hue shift", min: -180, max: 180 },
    ],
  },
  {
    title: "Detail",
    items: [
      { key: "clarity", label: "Clarity", min: -100, max: 100 },
      { key: "sharpen", label: "Sharpen", min: 0, max: 100 },
      { key: "blur", label: "Soften", min: 0, max: 100 },
    ],
  },
  {
    title: "Effects",
    items: [
      { key: "fade", label: "Fade", min: 0, max: 100 },
      { key: "vignette", label: "Vignette", min: 0, max: 100 },
      { key: "grain", label: "Grain", min: 0, max: 100 },
      { key: "grayscale", label: "Black & white", min: 0, max: 100 },
      { key: "sepia", label: "Sepia", min: 0, max: 100 },
    ],
  },
];

/** Flat list, used by the "reset everything" path and by tests of coverage. */
export const SLIDERS: SliderDef[] = SLIDER_GROUPS.flatMap((g) => g.items);
