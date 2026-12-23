/* One place for the facts every SEO surface needs: the origin, the @id graph
   nodes declared in app/layout.tsx, and the catalogue of tool pages that
   articles are allowed to link to. */

export const SITE = "https://editphotovideo.com";
export const SITE_NAME = "EPV";

/** The nodes app/layout.tsx already puts in the page-level @graph. */
export const ORG_ID = `${SITE}/#org`;
export const WEBSITE_ID = `${SITE}/#website`;

/** Posts per page on /blog/ and /blog/page/N/. */
export const POSTS_PER_PAGE = 9;

export type Tool = {
  /** Internal path, always with a trailing slash (next.config trailingSlash). */
  path: string;
  name: string;
  /** One line of copy for the in-article call to action. */
  blurb: string;
  /** Words that make an article a candidate for linking to this tool. */
  keywords: string[];
};

/* The link graph is built from this table rather than hand-wired per article:
   `relatedTools` in frontmatter picks from it by path, and anything an author
   forgets is filled in by keyword overlap. */
export const TOOLS: Tool[] = [
  {
    path: "/photo/compress/",
    name: "Photo compressor",
    blurb: "Hit an exact file size — 20 KB, 100 KB, 1 MB — without the upload form rejecting it.",
    keywords: ["compress", "file size", "kb", "mb", "shrink", "reduce", "upload limit"],
  },
  /* Two background tools, split by intent so neither competes with the other
     for the same query. /photo/remove-background/ owns the head term and uses
     a matting model, which handles hair and busy scenes; /photo/background/
     keys a flat colour, which is faster, sharper and needs no model download
     when the subject is on a green screen or plain white. Keep the keyword
     sets disjoint: the link graph should send each article to the one that
     will actually do its job. */
  {
    path: "/photo/remove-background/",
    name: "Background remover",
    blurb: "Cut a person out of a photo automatically and export a transparent PNG at full resolution.",
    keywords: ["remove background", "cutout", "matting", "hair", "transparent", "subject"],
  },
  {
    path: "/photo/background/",
    name: "Green screen & backdrop remover",
    blurb: "Key out a green screen or a flat backdrop by colour — no model download, and sharper on a clean background.",
    keywords: [
      "green screen",
      "chroma",
      "flat backdrop",
      "studio backdrop",
      "product on white",
      "keying",
    ],
  },
  {
    path: "/photo/passport/",
    name: "Passport & ID photo maker",
    blurb: "Crop to the official head size for a passport, visa or ID card and print a 6×4 sheet.",
    keywords: ["passport", "id photo", "visa", "biometric", "head size", "print sheet"],
  },
  {
    path: "/photo/convert/",
    name: "Image converter",
    blurb: "Move between JPEG, PNG, WebP, AVIF and HEIC without losing quality you need.",
    keywords: ["convert", "jpeg", "jpg", "png", "webp", "avif", "format"],
  },
  {
    path: "/photo/resize/",
    name: "Image resizer",
    blurb: "Resize to exact pixels, a percentage or a longest edge, with the output size shown first.",
    keywords: ["resize", "dimensions", "pixels", "longest side", "scale"],
  },
  {
    path: "/photo/crop/",
    name: "Photo cropper",
    blurb: "Crop to any ratio or an exact pixel size, by drag or by keyboard.",
    keywords: ["crop", "ratio", "aspect", "trim edges", "square"],
  },
  {
    path: "/photo/rotate/",
    name: "Rotate and straighten",
    blurb: "Quarter turns that keep every pixel, mirroring, and a nudge for a crooked horizon.",
    keywords: ["rotate", "mirror", "flip", "straighten", "horizon"],
  },
  {
    path: "/photo/heic-to-jpg/",
    name: "HEIC to JPG",
    blurb: "Convert iPhone HEIC photos to JPG or PNG that anything will open.",
    keywords: ["heic", "heif", "iphone photo", "convert to jpg", "open heic"],
  },
  {
    path: "/photo/add-text/",
    name: "Add text to a photo",
    blurb: "Place text on an image with a font, colour, outline and shadow you control.",
    keywords: ["add text", "text on image", "caption photo", "meme text", "overlay text"],
  },
  {
    path: "/photo/annotate/",
    name: "Annotate a screenshot",
    blurb: "Draw arrows, boxes and numbered steps on a screenshot, then download it.",
    keywords: ["annotate", "screenshot", "arrow", "markup", "numbered steps", "callout"],
  },
  {
    path: "/photo/blur-face/",
    name: "Face and plate blur",
    blurb: "Blur, pixelate or black out a face, number plate or address — destructively, in the saved file.",
    keywords: ["blur face", "pixelate", "redact", "number plate", "anonymise", "privacy"],
  },
  {
    path: "/photo/metadata/",
    name: "EXIF viewer & cleaner",
    blurb: "Read what a photo reveals about you, then strip the GPS and camera data out of it.",
    keywords: ["exif", "metadata", "gps", "location", "privacy", "strip"],
  },
  {
    path: "/photo/pdf/",
    name: "Photos to PDF",
    blurb: "Bundle scans and photos into one PDF at the page size you need.",
    keywords: ["pdf", "scan", "document", "multi-page"],
  },
  {
    path: "/photo/palette/",
    name: "Colour palette extractor",
    blurb: "Pull the dominant colours out of an image as hex codes.",
    keywords: ["palette", "colour", "color", "hex", "swatch"],
  },
  {
    path: "/photo/enhance/",
    name: "Photo enhancer",
    blurb: "Fix exposure, white balance and contrast in one pass.",
    keywords: ["enhance", "exposure", "white balance", "contrast", "autofix", "brighten"],
  },
  {
    path: "/photo/filters/",
    name: "Photo filters",
    blurb: "Film-style looks and LUTs you can dial back to taste.",
    keywords: ["filter", "lut", "look", "grade", "preset"],
  },
  {
    path: "/photo/watermark/",
    name: "Watermark tool",
    blurb: "Add your own mark — or crop someone else's out of your own work.",
    keywords: ["watermark", "logo", "branding", "signature"],
  },
  {
    path: "/photo/collage/",
    name: "Collage maker",
    blurb: "Lay several photos out on one sheet at a size you choose.",
    keywords: ["collage", "grid", "layout", "sheet", "montage"],
  },
  {
    path: "/photo/upscale/",
    name: "Image upscaler",
    blurb: "Enlarge a small photo without the mush that a plain resize leaves behind.",
    keywords: ["upscale", "enlarge", "resolution", "resize", "sharpen"],
  },
  {
    path: "/photo/edit/",
    name: "Photo editor",
    blurb: "The full editor: crop, straighten, retouch, text, layers and export.",
    keywords: ["edit", "crop", "rotate", "straighten", "retouch", "text", "editor"],
  },
  {
    path: "/video/edit/",
    name: "Video editor",
    blurb: "Trim, join, caption and export video in the browser with no watermark.",
    keywords: ["video", "trim", "cut", "caption", "subtitle", "timeline", "watermark", "export"],
  },
];

const BY_PATH = new Map(TOOLS.map((t) => [t.path, t]));

export function getTool(path: string): Tool | undefined {
  return BY_PATH.get(path);
}

/** Every tool path, for frontmatter validation and the admin picker. */
export const TOOL_PATHS = TOOLS.map((t) => t.path);

/** Absolute, trailing-slashed URL for an internal path. */
export function abs(path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${SITE}${p.endsWith("/") ? p : `${p}/`}`;
}

/* -------------------------------------------------------------------------
   Taxonomy and slugs

   These live here rather than in lib/content.ts because the admin dashboard
   is a Client Component and needs them: content.ts imports node:fs, and one
   stray import of it would drag the filesystem into the browser bundle.
------------------------------------------------------------------------- */

/** A closed list. Categories are routes, and a free-text category field grows
    a /blog/category/tutorials/ and a /blog/category/tutorial/ within a month. */
export const CATEGORIES = [
  "Photo guides",
  "Video guides",
  "File formats",
  "Privacy",
] as const;

export type Category = (typeof CATEGORIES)[number];

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/* A tag page with one post on it is a listing with no content: 17 of them
   against 4 articles is the thin-taxonomy pattern Search Console files under
   "Crawled - currently not indexed", and it dilutes the crawl budget that
   should be going to the articles. Tags below this threshold stay as
   navigation but are noindex and are left out of the sitemap. */
export const MIN_INDEXABLE_TAG_POSTS = 3;

/* Tags are written lower-case in frontmatter ("png", "file size") because
   that is how an author thinks about them; they are headings and titles when
   rendered, so they are cased here rather than at every call site. */
const ACRONYMS = new Set([
  "png", "jpg", "jpeg", "webp", "avif", "heic", "pdf", "exif", "gps", "id",
  "svg", "gif", "kb", "mb", "seo", "srt", "vtt", "raw", "hdr", "dpi",
]);

export function titleCaseTag(tag: string): string {
  return tag
    .split(/\s+/)
    .map((word, i) => {
      const bare = word.toLowerCase();
      if (ACRONYMS.has(bare)) return bare.toUpperCase();
      // Leave an intentional lower-case mid-phrase word alone ("remove.bg
      // alternative"), but always capitalise the first.
      if (i > 0 && word !== bare) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}
