import type { ReactNode } from "react";

/**
 * The index of photo tools shown on /photo.
 *
 * One list drives the tile grid and the "in the works" row.
 *
 * It does NOT drive the page's structured data, and the comment that used to
 * say so was describing JSON-LD that did not exist. The hub's `ItemList` and
 * the per-tool `WebApplication` nodes both come from the catalogue in
 * `lib/site.ts` (see `components/tools/ToolJsonLd.tsx`): an ItemList is a
 * list of pages, and this list also carries tiles for tools that are not
 * built yet.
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
    href: "/photo/crop/",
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
    href: "/photo/rotate/",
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
    blurb: "Twenty-nine looks on your own photo, each one dialled to taste.",
    group: "edit",
    href: "/photo/filters/",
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
    href: "/photo/resize/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M2.8 2.8h7v7h-7z" {...S} />
        <path d="M10.2 10.2h7v7h-7zM10.2 6.4h3.4M6.4 10.2v3.4" {...S} />
      </svg>
    ),
  },
  {
    id: "convert",
    name: "Convert format",
    blurb: "PNG, JPG, WebP, AVIF, BMP or an icon pack. Many at once.",
    group: "edit",
    href: "/photo/convert/",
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
    href: "/photo/add-text/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4 4.5h12M10 4.5v11M7 15.5h6" {...S} />
      </svg>
    ),
  },
  {
    id: "shapes",
    name: "Arrows & shapes",
    blurb: "Arrows, boxes and numbered steps on a screenshot.",
    group: "make",
    href: "/photo/annotate/",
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
    href: "/photo/blur-face/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="2.8" y="2.8" width="14.4" height="14.4" rx="3" {...S} />
        <path d="M6 10h2.6M11.4 10H14M6 13.2h4M10 6.8h4" {...S} />
      </svg>
    ),
  },
  {
    id: "compress",
    name: "Compress to a size",
    blurb: "Name a size — 20 KB for a form — and land under it.",
    group: "edit",
    href: "/photo/compress/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M2.8 4.2h14.4M2.8 15.8h14.4" {...S} />
        <path d="M10 6.6v2.6m0 1.6v2.6M7.4 8.4 10 5.8l2.6 2.6M7.4 11.6 10 14.2l2.6-2.6" {...S} />
      </svg>
    ),
  },
  {
    id: "pdf",
    name: "Photos to PDF",
    blurb: "Many photos, one document, in the order you choose.",
    group: "make",
    href: "/photo/pdf/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4.4 2.8h7l4.2 4.2v10.2H4.4z" {...S} />
        <path d="M11.2 2.8V7h4.4" {...S} />
      </svg>
    ),
  },
  {
    id: "palette",
    name: "Colours & palette",
    blurb: "Pick any pixel, or pull the whole palette out.",
    group: "make",
    href: "/photo/palette/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="7.4" {...S} />
        <circle cx="7.2" cy="8" r="1.3" fill="currentColor" />
        <circle cx="12.6" cy="8.6" r="1.3" fill="currentColor" />
        <circle cx="9.6" cy="13" r="1.3" fill="currentColor" />
      </svg>
    ),
  },
  {
    id: "background",
    name: "Green screen & backdrops",
    blurb: "Key out one flat colour. Instant, nothing to download.",
    group: "make",
    href: "/photo/background/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M2.8 2.8h4.4v4.4H2.8zM12.8 2.8h4.4v4.4h-4.4zM2.8 12.8h4.4v4.4H2.8zM12.8 12.8h4.4v4.4h-4.4z" {...S} />
        <circle cx="10" cy="10" r="3.2" fill="currentColor" />
      </svg>
    ),
  },
  {
    id: "passport",
    name: "Passport & ID photo",
    blurb: "Exact sizes, guide overlay and a sheet to print.",
    group: "make",
    href: "/photo/passport/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3.4" y="2.4" width="13.2" height="15.2" rx="2" {...S} />
        <circle cx="10" cy="8" r="2.4" {...S} />
        <path d="M6.4 14.6c.9-1.9 2.1-2.8 3.6-2.8s2.7.9 3.6 2.8" {...S} />
      </svg>
    ),
  },
  {
    id: "metadata",
    name: "Remove EXIF & GPS",
    blurb: "See where a photo says it was taken, then strip it.",
    group: "protect",
    href: "/photo/metadata/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 17.4s5.4-4.3 5.4-8.4a5.4 5.4 0 1 0-10.8 0c0 4.1 5.4 8.4 5.4 8.4z" {...S} />
        <path d="M7.8 9h4.4" {...S} />
      </svg>
    ),
  },
  {
    id: "enhance",
    name: "Auto enhance",
    blurb: "One tap, and a plain list of every change it made.",
    group: "edit",
    href: "/photo/enhance/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M6.6 2.8 7.7 5.9l3.1 1.1-3.1 1.1-1.1 3.1-1.1-3.1L2.4 7l3.1-1.1z" {...S} />
        <path d="M13.6 10.4l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" {...S} />
      </svg>
    ),
  },
  {
    id: "upscale",
    name: "Upscale",
    blurb: "Enlarge with Lanczos sharpening. No invented detail.",
    group: "edit",
    href: "/photo/upscale/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3.2 8.2V3.4h4.8M16.8 11.8v4.8h-4.8" {...S} />
        <path d="M3.4 3.6 8.6 8.8M16.6 16.4l-5.2-5.2" {...S} />
      </svg>
    ),
  },
  {
    id: "collage",
    name: "Collage",
    blurb: "Grid, mosaic or strip. Drag the photos into the order you want.",
    group: "make",
    href: "/photo/collage/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="2.8" y="2.8" width="6" height="8.4" rx="1.2" {...S} />
        <rect x="11.2" y="2.8" width="6" height="4.6" rx="1.2" {...S} />
        <rect x="11.2" y="9.6" width="6" height="7.6" rx="1.2" {...S} />
        <rect x="2.8" y="13.4" width="6" height="3.8" rx="1.2" {...S} />
      </svg>
    ),
  },
  {
    id: "watermark",
    name: "Watermark",
    blurb: "Text or a logo, tiled across the frame. Many photos at once.",
    group: "protect",
    href: "/photo/watermark/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="2.6" y="4.2" width="14.8" height="11.6" rx="1.8" {...S} />
        <path d="M5.8 12.6 8.4 9.4l2 2.2 2.2-3 2.4 4" {...S} />
      </svg>
    ),
  },
  {
    id: "cutout",
    name: "Remove background",
    blurb: "Cuts a person out of a real photo, hair included. Fix it by hand.",
    group: "make",
    href: "/photo/remove-background/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 3.2a2.7 2.7 0 1 1 0 5.4 2.7 2.7 0 0 1 0-5.4z" {...S} />
        <path d="M4.3 17v-1.1a4.4 4.4 0 0 1 4.4-4.4h2.6a4.4 4.4 0 0 1 4.4 4.4V17" {...S} />
        <path d="M2.2 2.2h1.6M16.2 2.2h1.6M2.2 17.8h1.6" {...S} strokeDasharray="0.1 2.4" />
      </svg>
    ),
  },
  {
    id: "heic",
    name: "HEIC to JPG",
    blurb: "Open the photos an iPhone actually takes. Many at once.",
    group: "edit",
    href: "/photo/heic-to-jpg/",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="5.4" y="1.8" width="9.2" height="16.4" rx="2" {...S} />
        <path d="M8.2 14.6h3.6" {...S} />
      </svg>
    ),
  },
];

/**
 * Shipped as engine code but not yet given a screen. Listed plainly so the
 * page says what is coming without pretending any of it is ready.
 */
export const COMING: string[] = ["Select part of a photo"];
