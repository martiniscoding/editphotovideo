/* The SEO checker behind the editor panel.

   Pure functions over the draft text, with no Node dependency, so the same
   code runs in the browser as you type. Nothing here talks to an API or
   claims to predict a ranking — every check is a mechanical property of the
   document that a human would otherwise have to remember to look at.

   The thresholds are deliberately opinionated and occasionally arguable; a
   "warn" means look at it, not that it is wrong. */

export type CheckStatus = "pass" | "warn" | "fail";

export type Check = {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
};

export type Draft = {
  title: string;
  description: string;
  slug: string;
  body: string;
  /** The term the article is meant to rank for. Optional. */
  keyword?: string;
};

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "how",
  "in", "is", "it", "of", "on", "or", "that", "the", "to", "was", "what",
  "when", "where", "which", "will", "with", "your", "you",
]);

/* ------------------------------------------------------------- text utils */

/** MDX body → prose, dropping code, markup and link targets. */
export function plainText(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/[*_`>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(body: string): number {
  const p = plainText(body);
  return p ? p.split(/\s+/).length : 0;
}

type Heading = { depth: number; text: string };

export function headings(body: string): Heading[] {
  const out: Heading[] = [];
  let inFence = false;
  for (const line of body.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ depth: m[1].length, text: m[2].trim() });
  }
  return out;
}

/** Markdown links, split by whether they point inside the site. */
export function links(body: string): { internal: string[]; external: string[] } {
  const internal: string[] = [];
  const external: string[] = [];
  const re = /\[[^\]]*\]\(([^)\s]+)[^)]*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const href = m[1];
    if (href.startsWith("#")) continue;
    if (/^https?:\/\//i.test(href)) external.push(href);
    else if (href.startsWith("/")) internal.push(href);
  }
  return { internal, external };
}

export function images(body: string): { total: number; withAlt: number } {
  const md = [...body.matchAll(/!\[([^\]]*)\]\([^)]*\)/g)];
  const html = [...body.matchAll(/<img\b[^>]*>/gi)];
  let total = md.length + html.length;
  let withAlt = md.filter((m) => m[1].trim().length > 0).length;
  withAlt += html.filter((m) => /\balt\s*=\s*["'][^"']+["']/i.test(m[0])).length;
  if (total === 0) total = 0;
  return { total, withAlt };
}

/* Flesch Reading Ease. The syllable counter is a heuristic — it is wrong on
   plenty of individual words and close enough in aggregate, which is all a
   readability score is ever worth. */
function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const groups = w
    .replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "")
    .replace(/^y/, "")
    .match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

export function readingEase(body: string): number {
  const text = plainText(body);
  if (!text) return 0;
  const sentences = Math.max(1, (text.match(/[.!?]+(\s|$)/g) ?? []).length);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const syl = words.reduce((n, w) => n + syllables(w), 0);
  const score =
    206.835 - 1.015 * (words.length / sentences) - 84.6 * (syl / words.length);
  return Math.round(Math.max(0, Math.min(100, score)));
}

function contains(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase().trim());
}

function firstParagraph(body: string): string {
  const text = body
    .split("\n\n")
    .map((b) => b.trim())
    .find((b) => b && !b.startsWith("#") && !b.startsWith("<") && !b.startsWith("|"));
  return text ? plainText(text) : "";
}

/* ----------------------------------------------------------------- checks */

export function runChecks(draft: Draft): Check[] {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string) =>
    checks.push({ id, label, status, detail });

  // Title length. Google truncates the SERP title around 580px, which is
  // roughly 60 characters of mixed-case text.
  const t = draft.title.trim().length;
  add(
    "title-length",
    "Title length",
    t === 0 ? "fail" : t <= 60 ? "pass" : t <= 70 ? "warn" : "fail",
    t === 0
      ? "No title."
      : `${t} characters. Aim for 60 or fewer so it is not truncated in results.`,
  );

  // Meta description.
  const d = draft.description.trim().length;
  add(
    "description-length",
    "Meta description length",
    d === 0 ? "fail" : d >= 120 && d <= 158 ? "pass" : d >= 100 && d <= 175 ? "warn" : "fail",
    d === 0 ? "No description." : `${d} characters. The useful band is 120–158.`,
  );

  // Slug.
  const slug = draft.slug.trim();
  const slugWords = slug.split("-").filter(Boolean);
  const slugOk = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
  const slugStops = slugWords.filter((w) => STOP_WORDS.has(w)).length;
  add(
    "slug",
    "Slug quality",
    !slugOk
      ? "fail"
      : slugWords.length > 8 || slug.length > 70 || slugStops > 2
        ? "warn"
        : "pass",
    !slugOk
      ? "Use lower-case words joined by single hyphens."
      : `${slugWords.length} words, ${slug.length} characters${slugStops ? `, ${slugStops} stop words` : ""}. Short and specific beats long and literal.`,
  );

  const hs = headings(draft.body);

  // H1 uniqueness. The page renders the frontmatter title as the only h1, so
  // any "# " in the body is a second one.
  const bodyH1 = hs.filter((h) => h.depth === 1).length;
  add(
    "h1",
    "Single h1",
    bodyH1 === 0 ? "pass" : "fail",
    bodyH1 === 0
      ? "The title is the only h1; the body starts at h2."
      : `${bodyH1} extra h1 in the body. Demote them to "##".`,
  );

  // Heading hierarchy: no level may be skipped on the way down.
  let skipped: string | null = null;
  let prev = 1;
  for (const h of hs.filter((x) => x.depth > 1)) {
    if (h.depth > prev + 1) {
      skipped = `"${h.text}" is an h${h.depth} under an h${prev}.`;
      break;
    }
    prev = h.depth;
  }
  const h2count = hs.filter((h) => h.depth === 2).length;
  add(
    "hierarchy",
    "Heading hierarchy",
    skipped ? "fail" : h2count >= 2 ? "pass" : "warn",
    skipped ?? `${h2count} h2 section${h2count === 1 ? "" : "s"}. Two or more gives the article a shape and a table of contents.`,
  );

  // Length.
  const words = wordCount(draft.body);
  add(
    "word-count",
    "Word count",
    words >= 800 ? "pass" : words >= 500 ? "warn" : "fail",
    `${words} words. Below 500 there is rarely enough to answer the question properly.`,
  );

  // Keyword placement.
  const kw = draft.keyword?.trim();
  if (kw) {
    const inTitle = contains(draft.title, kw);
    const inDesc = contains(draft.description, kw);
    const inSlug = contains(slug.replace(/-/g, " "), kw);
    const inFirst = contains(firstParagraph(draft.body), kw);
    const hits = [inTitle, inDesc, inSlug, inFirst].filter(Boolean).length;
    add(
      "keyword",
      "Keyword placement",
      hits >= 3 ? "pass" : hits >= 2 ? "warn" : "fail",
      `Title ${inTitle ? "yes" : "no"}, description ${inDesc ? "yes" : "no"}, slug ${inSlug ? "yes" : "no"}, first paragraph ${inFirst ? "yes" : "no"}.`,
    );
  } else {
    add(
      "keyword",
      "Keyword placement",
      "warn",
      "No target keyword set, so placement cannot be checked.",
    );
  }

  // Links.
  const { internal, external } = links(draft.body);
  add(
    "internal-links",
    "Internal links",
    internal.length >= 3 ? "pass" : internal.length >= 1 ? "warn" : "fail",
    `${internal.length} internal link${internal.length === 1 ? "" : "s"}. An article that never sends the reader to a tool has not finished its job.`,
  );
  add(
    "external-links",
    "External links",
    external.length <= 8 ? "pass" : "warn",
    `${external.length} external link${external.length === 1 ? "" : "s"}.`,
  );

  // Image alt coverage.
  const img = images(draft.body);
  add(
    "image-alt",
    "Image alt text",
    img.total === 0
      ? "pass"
      : img.withAlt === img.total
        ? "pass"
        : "fail",
    img.total === 0
      ? "No images in the body; the cover's alt text is validated at build time."
      : `${img.withAlt} of ${img.total} body images have alt text.`,
  );

  // Readability.
  const ease = readingEase(draft.body);
  add(
    "reading-ease",
    "Reading ease",
    ease >= 50 ? "pass" : ease >= 35 ? "warn" : "fail",
    `Flesch ${ease}. 60+ is plain English; below 35 reads like a manual.`,
  );

  return checks;
}

export function scoreOf(checks: Check[]): number {
  if (checks.length === 0) return 0;
  const points = checks.reduce(
    (n, c) => n + (c.status === "pass" ? 1 : c.status === "warn" ? 0.5 : 0),
    0,
  );
  return Math.round((points / checks.length) * 100);
}
