import type { ReactNode } from "react";

/**
 * The index of photo tools shown on /photo.
 *
 * One list drives the tile grid, the "in the works" row and the page's
 * JSON-LD, so a tool cannot appear in one place and be forgotten in another.
 *
 * `href` deep-links into the editor with the tool already chosen. Anything
 * without an href is not built yet and is rendered as plain text, never as a
 * link — a tile that looks clickable and goes nowhere is worse than no tile.
 */

const S = {
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Tools are tinted by what they do, so the grid reads as three groups. */
export type ToolGroup = "edit" | "make" | "protect";

export type PhotoTool = {
  id: string;
  name: string;
  blurb: string;
  group: ToolGroup;
  /** Omitted while the tool is still being built. */
  href?: string;
  icon: ReactNode;
};

export const GROUP_TONE: Record<ToolGroup, { tile: string; ring: string }> = {
  edit: { tile: "bg-violet-dim text-violet", ring: "group-hover:ring-violet/50" },
  make: { tile: "bg-coral-dim text-coral", ring: "group-hover:ring-coral/50" },
  protect: { tile: "bg-mint/15 text-mint", ring: "group-hover:ring-mint/50" },
};

export const TOOLS: PhotoTool[] = [
  {
    id: "crop",
    name: "Crop & straighten",
    blurb: "Trim to any ratio, or level a crooked horizon.",
    group: "edit",
    href: "/photo/edit/?tool=crop",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M5.5 1.5v13h13M1.5 5.5h13v13" {...S} />
      </svg>
    ),
  },
  {
    id: "rotate",
    name: "Rotate & flip",
    blurb: "Quarter turns, mirroring and free-angle tilt.",
    group: "edit",
    href: "/photo/edit/?tool=rotate",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3.2 10a6.8 6.8 0 1 1 2 4.8" {...S} />
        <path d="M2.6 15.4V11h4.4" {...S} />
      </svg>
    ),
  },
  {
    id: "adjust",
    name: "Light & colour",
    blurb: "Exposure, contrast, warmth and fifteen more dials.",
    group: "edit",
    href: "/photo/edit/?tool=adjust",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4 3v4m0 0v10m0-10h4M16 17v-4m0 0V3m0 10h-4" {...S} />
        <circle cx="4" cy="7" r="1.8" fill="currentColor" />
        <circle cx="16" cy="13" r="1.8" fill="currentColor" />
      </svg>
    ),
  },
  {
    id: "filters",
    name: "Filters",
    blurb: "Twenty-nine looks, each one dialled to taste.",
    group: "edit",
    href: "/photo/edit/?tool=filters",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="7.4" cy="7.4" r="4.6" {...S} />
        <circle cx="12.6" cy="12.6" r="4.6" {...S} />
      </svg>
    ),
  },
  {
    id: "resize",
    name: "Resize",
    blurb: "Exact pixels, or a percentage of what you started with.",
    group: "edit",
    href: "/photo/edit/?tool=resize",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M2.8 2.8h7v7h-7z" {...S} />
        <path d="M10.2 10.2h7v7h-7zM10.2 6.4h3.4M6.4 10.2v3.4" {...S} />
      </svg>
    ),
  },
  {
    id: "convert",
    name: "Convert & export",
    blurb: "Save as PNG, JPG or WebP at full resolution.",
    group: "edit",
    href: "/photo/edit/?tool=export",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 2.6v9.2m0 0L6.2 8M10 11.8 13.8 8M3.4 16.4h13.2" {...S} />
      </svg>
    ),
  },
  {
    id: "text",
    name: "Add text",
    blurb: "Headlines, captions and outlines you can place anywhere.",
    group: "make",
    href: "/photo/edit/?tool=text",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4 4.5h12M10 4.5v11M7 15.5h6" {...S} />
      </svg>
    ),
  },
  {
    id: "shapes",
    name: "Arrows & shapes",
    blurb: "Point at the thing you are talking about.",
    group: "make",
    href: "/photo/edit/?tool=shape",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3.4 16.6 16.6 3.4M16.6 3.4h-6M16.6 3.4v6" {...S} />
      </svg>
    ),
  },
  {
    id: "blur",
    name: "Blur & redact",
    blurb: "Mosaic a face, a number plate or a name.",
    group: "protect",
    href: "/photo/edit/?tool=brush",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="2.8" y="2.8" width="14.4" height="14.4" rx="3" {...S} />
        <path d="M6 10h2.6M11.4 10H14M6 13.2h4M10 6.8h4" {...S} />
      </svg>
    ),
  },
];

/**
 * Shipped as engine code but not yet given a screen. Listed plainly so the
 * page says what is coming without pretending any of it is ready.
 */
export const COMING: string[] = [
  "Compress to a target size",
  "Remove EXIF & GPS",
  "Images to PDF",
  "Batch download as ZIP",
  "Colour picker & palette",
  "Custom .cube filters",
  "Watermark",
  "Collage",
  "Passport & ID photo",
  "Remove background",
];
