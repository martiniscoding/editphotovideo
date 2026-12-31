import type { ReactNode } from "react";

/**
 * The index of video tools shown on /video.
 *
 * Mirrors `photoTools.tsx`: one list drives the tile grid and the "being
 * built" row.
 *
 * It does NOT drive the page's structured data, and the comment that used to
 * say so was describing JSON-LD that did not exist. The hub's `ItemList` and
 * the per-tool `WebApplication` nodes both come from the catalogue in
 * `lib/site.ts` (see `components/tools/ToolJsonLd.tsx`), because an ItemList
 * is a list of pages and this list also carries tiles that are not pages:
 * tools still being built, and tiles that deep-link into the editor with a
 * query string.
 *
 * **What changed and why.** Every tile here used to deep-link into the
 * multi-track editor. The research says that is the wrong destination for
 * most arrivals: ezgif.com takes 6.2M visits a month at a 24% bounce rate and
 * 5.4 pages per visit, which is the signature of people who come to do one
 * thing, succeed, and go and do another. Dropping those people onto a
 * timeline loses them. So the six jobs with the clearest demand evidence now
 * have single-task pages of their own under /video/<tool>/, built on the same
 * pattern as the 21 photo tools, and they lead the grid in demand order.
 *
 * The rest still deep-link into the editor, deliberately: cropping to an
 * arbitrary rectangle, joining clips with transitions, grading colour,
 * placing text and masking a face are all jobs where the canvas *is* the
 * interface, and a stripped-down page would be a worse version of the thing
 * that already exists.
 */

const S = {
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Tools are tinted by what they do, so the grid reads as three groups. */
export type VideoGroup = "cut" | "look" | "finish";

export type VideoTool = {
  id: string;
  name: string;
  blurb: string;
  group: VideoGroup;
  /** Omitted while the tool is still being built. */
  href?: string;
  /** True when this is a page of its own rather than a door into the editor. */
  standalone?: boolean;
  icon: ReactNode;
};

export const GROUP_TONE: Record<VideoGroup, { tile: string; ring: string }> = {
  cut: { tile: "bg-violet-dim text-violet", ring: "group-hover:ring-violet/50" },
  look: { tile: "bg-coral-dim text-coral", ring: "group-hover:ring-coral/50" },
  finish: { tile: "bg-mint/15 text-mint", ring: "group-hover:ring-mint/50" },
};

export const TOOLS: VideoTool[] = [
  /* ---- the six single-task pages, in the order the demand evidence puts
     them. `gif maker` alone is 1.5M searches a month. ---- */
  {
    id: "gif",
    name: "Make a GIF",
    blurb: "Video in, looping GIF out. The size it will be is shown before you commit.",
    group: "finish",
    href: "/video/gif/",
    standalone: true,
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="1.5" y="3.5" width="17" height="13" rx="2" {...S} />
        <path d="M8.5 7.5a2.5 2.5 0 1 0 0 5h1.5v-2" {...S} />
        <path d="M12.5 7.5v5M15 7.5v5M15 10h-1.4" {...S} />
      </svg>
    ),
  },
  {
    id: "compress",
    name: "Make it smaller",
    blurb: "Under 10 MB for Discord, 25 MB for email. Say the limit, not a bitrate.",
    group: "finish",
    href: "/video/compress/",
    standalone: true,
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 2.5v3.5h3.5M17 17.5V14h-3.5" {...S} />
        <path d="M3 6 7.5 10.5M17 14l-4.5-4.5" {...S} />
        <path d="M17 2.5v3.5h-3.5M3 17.5V14h3.5" {...S} />
        <path d="M17 6l-4.5 4.5M3 14l4.5-4.5" {...S} />
      </svg>
    ),
  },
  {
    id: "trim",
    name: "Trim a video",
    blurb: "Keep one piece, or cut a bit out of the middle and close the gap.",
    group: "cut",
    href: "/video/trim/",
    standalone: true,
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="4.5" cy="14.5" r="2.5" {...S} />
        <circle cx="15.5" cy="14.5" r="2.5" {...S} />
        <path d="M6.3 12.7 15.5 2.5M13.7 12.7 4.5 2.5" {...S} />
      </svg>
    ),
  },
  {
    id: "convert",
    name: "Convert to MP4",
    blurb: "MOV, WebM, MKV or AVI in — a clean MP4 out. Or the other way round.",
    group: "finish",
    href: "/video/convert/",
    standalone: true,
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 7h11l-3-3M17 13H6l3 3" {...S} />
      </svg>
    ),
  },
  {
    id: "audio",
    name: "Get the audio",
    blurb: "Save the sound as M4A or WAV — or save the video without it.",
    group: "finish",
    href: "/video/audio/",
    standalone: true,
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 8v4M6.5 5.5v9M10 3v14M13.5 6.5v7M17 8.5v3" {...S} />
      </svg>
    ),
  },
  {
    id: "vertical",
    name: "Make it vertical",
    blurb: "9:16 for Reels, TikTok and Shorts, with a crop or a blurred bed.",
    group: "cut",
    href: "/video/vertical/",
    standalone: true,
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="6.5" y="1.5" width="7" height="17" rx="1.5" {...S} />
        <path d="M6.5 6.5h7M6.5 13.5h7" {...S} opacity="0.5" />
      </svg>
    ),
  },

  /* ---- the jobs where the canvas is the interface. These open the editor
     with the right tool already chosen. ---- */
  {
    id: "crop",
    name: "Crop video",
    blurb: "Reframe to any rectangle with live handles, then export at full size.",
    group: "cut",
    href: "/video/edit/?tool=crop",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M5.5 1.5v13h13M1.5 5.5h13v13" {...S} />
      </svg>
    ),
  },
  {
    id: "join",
    name: "Join clips",
    blurb: "Lay clips end to end on a real timeline, with transitions.",
    group: "cut",
    href: "/video/edit/?panel=timeline",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="1.5" y="5.5" width="7" height="9" rx="1.5" {...S} />
        <rect x="11.5" y="5.5" width="7" height="9" rx="1.5" {...S} />
        <path d="M8.5 10h3" {...S} />
      </svg>
    ),
  },
  {
    id: "rotate",
    name: "Rotate & flip",
    blurb: "Fix footage shot sideways. Quarter turns, mirroring, free tilt.",
    group: "cut",
    href: "/video/edit/?panel=transform",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 10a7 7 0 1 1 2.1 5" {...S} />
        <path d="M2 11.5 5.1 15 8 11.8" {...S} />
      </svg>
    ),
  },
  {
    id: "speed",
    name: "Speed & reverse",
    blurb: "Slow motion, time-lapse or backwards, with the pitch kept sane.",
    group: "cut",
    href: "/video/edit/?panel=clip",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M2.5 4.5 9 10l-6.5 5.5zM10.5 4.5 17 10l-6.5 5.5z" {...S} />
      </svg>
    ),
  },
  {
    id: "colour",
    name: "Colour & filters",
    blurb: "Exposure, contrast, white balance and a shelf of film looks.",
    group: "look",
    href: "/video/edit/?panel=colour",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8" {...S} />
        <path d="M10 2a8 8 0 0 0 0 16z" fill="currentColor" opacity="0.35" />
      </svg>
    ),
  },
  {
    id: "text",
    name: "Text & titles",
    blurb: "Title cards, lower thirds and watermarks that animate in.",
    group: "look",
    href: "/video/edit/?tool=text",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 4.5V3h14v1.5M10 3v14M7 17h6" {...S} />
      </svg>
    ),
  },
  {
    id: "captions",
    name: "Subtitles",
    blurb: "Write or import .srt, style them, and burn them in.",
    group: "look",
    href: "/video/edit/?tool=captions",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="1.5" y="3.5" width="17" height="13" rx="2" {...S} />
        <path d="M5 11.5h4M11 11.5h4" {...S} />
      </svg>
    ),
  },
  {
    id: "blur",
    name: "Blur a face or plate",
    blurb: "Drop a blur or pixelate patch over anything you'd rather hide.",
    group: "look",
    href: "/video/edit/?tool=mask",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="7.5" r="3.5" {...S} />
        <path d="M3.5 17a6.5 6.5 0 0 1 13 0" {...S} />
        <path d="M6.5 6.5h7M6.5 9h7" {...S} opacity="0.5" />
      </svg>
    ),
  },
  {
    id: "mix",
    name: "Mix the sound",
    blurb: "Levels, fades, background-noise removal, music under a voice.",
    group: "look",
    href: "/video/edit/?panel=audio",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4 3v14M10 3v14M16 3v14" {...S} />
        <circle cx="4" cy="12" r="2" {...S} />
        <circle cx="10" cy="7" r="2" {...S} />
        <circle cx="16" cy="11" r="2" {...S} />
      </svg>
    ),
  },
  {
    id: "enhance",
    name: "Improve quality",
    blurb: "Clean up a soft or low-bitrate clip and export it bigger.",
    group: "finish",
    href: "/video/edit/?panel=export&enhance=1",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="m10 1.8 1.9 4.3 4.3 1.9-4.3 1.9L10 14.2 8.1 9.9 3.8 8l4.3-1.9z" {...S} />
        <path d="M15.5 13.5 16.3 15l1.5.8-1.5.8-.8 1.5-.8-1.5-1.5-.8 1.5-.8z" {...S} />
      </svg>
    ),
  },
];

/** Engine work that is done but has no screen of its own yet. */
export const COMING: string[] = [
  "Motion tracking",
  "Chroma key",
  "Stabilisation",
  "Auto-captions from speech",
  "Picture-in-picture presets",
];
