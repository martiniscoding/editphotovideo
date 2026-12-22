/**
 * Ready-made title and lower-third templates.
 *
 * The non-obvious decision: these are restrained on purpose. The temptation
 * with a template list is gradients, glows and a drop shadow on everything,
 * and the result looks like 2009 video software. What actually reads as
 * professional is optical sizing (a subtitle is roughly 45% of its title, not
 * 80%), a single accent rule, generous margins, and one flat plate where
 * contrast is needed. Everything here is one or two flat colours.
 *
 * A template is a pure function: it is handed the project and the playhead
 * and returns `Overlay` objects ready to push onto `project.overlays`. It
 * never mutates anything, so the caller owns undo.
 */

import type { Overlay, Project, ShapeOverlay, TextOverlay } from "./types";
import { uid } from "./types";

/* ---------------------------------------------------------------------------
   Palette and proportions

   Sizes are fractions of frame height, so a template looks the same at 720p
   and 4K. The type scale is a rough fourth: display / title / subtitle /
   label, which is enough steps to build a hierarchy and few enough to stay
   consistent across templates.
--------------------------------------------------------------------------- */

const INK = "#ffffff";
const INK_DIM = "rgba(255,255,255,0.72)";
const PLATE = "rgba(12,12,14,0.78)";
const ACCENT = "#8b7cf6"; // the editor's violet, so titles match the chrome
const MARGIN = 0.075; // title-safe margin, fraction of the frame

const SIZE = {
  display: 0.13,
  title: 0.085,
  subtitle: 0.038,
  label: 0.026,
} as const;

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";

/** How long a freshly dropped title runs for, in seconds. */
export const DEFAULT_TITLE_DURATION = 4;
/** Animation length. Short: a title that takes a second to arrive feels slow. */
const ANIM = 0.45;

/* ---------------------------------------------------------------------------
   Builders
--------------------------------------------------------------------------- */

type TextPatch = Partial<Omit<TextOverlay, "kind">> & { text: string };
type ShapePatch = Partial<Omit<ShapeOverlay, "kind">> & { shape: ShapeOverlay["shape"] };

function baseFields(name: string, start: number, duration: number) {
  return {
    id: uid("ov"),
    name,
    hidden: false,
    locked: false,
    start,
    end: start + duration,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    opacity: 1,
    animateIn: "fade" as const,
    animateOut: "fade" as const,
    animateDuration: ANIM,
  };
}

function text(name: string, start: number, duration: number, patch: TextPatch): TextOverlay {
  return {
    ...baseFields(name, start, duration),
    kind: "text",
    size: SIZE.title,
    family: SANS,
    weight: 700,
    italic: false,
    color: INK,
    align: "center",
    lineHeight: 1.15,
    letterSpacing: 0,
    background: null,
    padding: 0,
    radius: 0,
    shadow: false,
    outline: null,
    outlineWidth: 0,
    ...patch,
  };
}

function shape(name: string, start: number, duration: number, patch: ShapePatch): ShapeOverlay {
  return {
    ...baseFields(name, start, duration),
    kind: "shape",
    w: 0.2,
    h: 0.01,
    fill: ACCENT,
    stroke: null,
    strokeWidth: 0.004,
    radius: 0,
    ...patch,
  };
}

/* ---------------------------------------------------------------------------
   Templates
--------------------------------------------------------------------------- */

export type TitleTemplate = {
  id: string;
  name: string;
  hint: string;
  build(project: Project, t: number): Overlay[];
};

export const TITLE_TEMPLATES: TitleTemplate[] = [
  {
    id: "card",
    name: "Title card",
    hint: "One centred line. Nothing else on screen.",
    build: (_p, t) => [
      text("Title", t, DEFAULT_TITLE_DURATION, {
        text: "Your title here",
        size: SIZE.display,
        weight: 800,
        letterSpacing: -0.02, // display sizes need pulling in, not pushing out
        y: 0.5,
        animateIn: "popIn",
      }),
    ],
  },

  {
    id: "title-subtitle",
    name: "Title + subtitle",
    hint: "A heading with a quieter line beneath it.",
    build: (_p, t) => {
      const d = DEFAULT_TITLE_DURATION;
      return [
        text("Title", t, d, {
          text: "Your title here",
          size: SIZE.title,
          weight: 800,
          letterSpacing: -0.015,
          y: 0.455,
          animateIn: "slideUp",
        }),
        text("Subtitle", t + 0.12, d - 0.12, {
          text: "A short supporting line",
          size: SIZE.subtitle,
          weight: 500,
          color: INK_DIM,
          y: 0.56,
          animateIn: "slideUp",
        }),
      ];
    },
  },

  {
    id: "lower-third",
    name: "Lower third",
    hint: "Name and role, bottom left, with an accent rule.",
    build: (_p, t) => {
      const d = 5;
      const left = MARGIN;
      return [
        shape("Rule", t, d, {
          shape: "rect",
          x: left + 0.002,
          y: 0.812,
          w: 0.004,
          h: 0.105,
          fill: ACCENT,
          radius: 0,
          animateIn: "fade",
        }),
        text("Name", t + 0.05, d - 0.05, {
          text: "Name Surname",
          size: SIZE.subtitle * 1.45,
          weight: 700,
          align: "left",
          x: left + 0.022,
          y: 0.788,
          animateIn: "slideUp",
        }),
        text("Role", t + 0.14, d - 0.14, {
          text: "Job title, Company",
          size: SIZE.label,
          weight: 500,
          color: INK_DIM,
          letterSpacing: 0.04, // small caps-ish label: spacing helps legibility
          align: "left",
          x: left + 0.022,
          y: 0.845,
          animateIn: "slideUp",
        }),
      ];
    },
  },

  {
    id: "lower-third-plate",
    name: "Lower third on a plate",
    hint: "Same, on a dark plate, for busy footage.",
    build: (_p, t) => {
      const d = 5;
      return [
        text("Name", t, d, {
          text: "Name Surname",
          size: SIZE.subtitle * 1.4,
          weight: 700,
          align: "left",
          x: MARGIN + 0.17,
          y: 0.8,
          background: PLATE,
          padding: 0.022,
          radius: 0.008,
          animateIn: "slideUp",
        }),
        text("Role", t + 0.1, d - 0.1, {
          text: "Job title, Company",
          size: SIZE.label,
          weight: 500,
          color: ACCENT,
          letterSpacing: 0.04,
          align: "left",
          x: MARGIN + 0.17,
          y: 0.873,
          background: PLATE,
          padding: 0.016,
          radius: 0.006,
          animateIn: "slideUp",
        }),
      ];
    },
  },

  {
    id: "watermark",
    name: "Corner watermark",
    hint: "A quiet mark in the top right for the whole clip.",
    build: (p, t) => [
      text("Watermark", 0, Math.max(p.duration, t + DEFAULT_TITLE_DURATION), {
        text: "@yourhandle",
        size: SIZE.label,
        weight: 600,
        color: "rgba(255,255,255,0.55)",
        letterSpacing: 0.02,
        align: "right",
        x: 1 - MARGIN,
        y: MARGIN,
        animateIn: "none",
        animateOut: "none",
        animateDuration: 0,
      }),
    ],
  },

  {
    id: "end-card",
    name: "End card",
    hint: "A closing line with a call to action.",
    build: (p, t) => {
      const start = Math.max(t, p.duration - 4);
      return [
        text("Closing", start, 4, {
          text: "Thanks for watching",
          size: SIZE.title * 0.85,
          weight: 800,
          letterSpacing: -0.01,
          y: 0.44,
          animateIn: "slideUp",
        }),
        shape("Rule", start + 0.15, 3.85, {
          shape: "rect",
          x: 0.5,
          y: 0.53,
          w: 0.07,
          h: 0.0035,
          fill: ACCENT,
          animateIn: "fade",
        }),
        text("Call to action", start + 0.25, 3.75, {
          text: "Subscribe for more",
          size: SIZE.subtitle,
          weight: 500,
          color: INK_DIM,
          y: 0.6,
          animateIn: "fade",
        }),
      ];
    },
  },

  {
    id: "caption-bar",
    name: "Caption bar",
    hint: "A single readable line on a plate, near the bottom.",
    build: (_p, t) => [
      text("Caption", t, DEFAULT_TITLE_DURATION, {
        text: "Say something here",
        size: 0.048,
        weight: 700,
        y: 0.86,
        background: PLATE,
        padding: 0.024,
        radius: 0.01,
        animateIn: "fade",
      }),
    ],
  },

  {
    id: "big-number",
    name: "Big number",
    hint: "A statistic with a label under it.",
    build: (_p, t) => {
      const d = DEFAULT_TITLE_DURATION;
      return [
        text("Number", t, d, {
          text: "92%",
          size: SIZE.display * 1.25,
          weight: 800,
          letterSpacing: -0.03,
          y: 0.47,
          animateIn: "popIn",
        }),
        text("Label", t + 0.15, d - 0.15, {
          text: "of viewers watch without sound",
          size: SIZE.subtitle * 0.95,
          weight: 500,
          color: INK_DIM,
          letterSpacing: 0.02,
          y: 0.6,
          animateIn: "fade",
        }),
      ];
    },
  },

  {
    id: "quote",
    name: "Pull quote",
    hint: "A set-serif quotation with an attribution.",
    build: (_p, t) => {
      const d = 5;
      return [
        text("Quote", t, d, {
          text: "\u201cIt only has to be true, not clever.\u201d",
          size: SIZE.subtitle * 1.7,
          family: SERIF,
          weight: 400,
          italic: true,
          lineHeight: 1.3,
          y: 0.47,
          animateIn: "fade",
        }),
        text("Attribution", t + 0.2, d - 0.2, {
          text: "— Someone worth quoting",
          size: SIZE.label,
          weight: 500,
          color: INK_DIM,
          letterSpacing: 0.03,
          y: 0.585,
          animateIn: "fade",
        }),
      ];
    },
  },

  {
    id: "progress-bar",
    name: "Progress bar",
    hint: "A thin bar along the bottom that fills across the clip.",
    build: (p, t) => {
      const duration = Math.max(1, p.duration - t);
      const trackW = 1 - MARGIN * 2;
      const fillW = trackW * 0.35;
      // The track is static; the fill is a shape whose width is animated by
      // the caller through keyframes if they want it, but even static it
      // reads as a chapter marker. Two flat rules, no chrome.
      return [
        shape("Progress track", t, duration, {
          shape: "rect",
          x: 0.5,
          y: 0.978,
          w: trackW,
          h: 0.004,
          fill: "rgba(255,255,255,0.22)",
          radius: 0.002,
          animateIn: "fade",
          animateOut: "fade",
        }),
        shape("Progress fill", t, duration, {
          shape: "rect",
          // Centre-anchored, so a left-aligned fill sits at MARGIN + half.
          x: MARGIN + fillW / 2,
          y: 0.978,
          w: fillW,
          h: 0.004,
          fill: ACCENT,
          radius: 0.002,
          animateIn: "fade",
          animateOut: "fade",
        }),
      ];
    },
  },
];

/**
 * Builds a template by id. Returns an empty array for an unknown id rather
 * than throwing — a stale id in persisted UI state should not kill a render.
 */
export function buildTitle(id: string, project: Project, t: number): Overlay[] {
  const tpl = TITLE_TEMPLATES.find((x) => x.id === id);
  return tpl ? tpl.build(project, t) : [];
}

/**
 * A plain text overlay for the "add text" button: the same defaults the
 * templates are built from, so a hand-made title does not look foreign next
 * to a template one.
 */
export function blankText(t: number, duration = DEFAULT_TITLE_DURATION): TextOverlay {
  return text("Text", t, duration, { text: "Text" });
}
