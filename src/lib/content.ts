/* Build-time content layer.

   Everything here runs in Node during `next build` (or `next dev`) and nothing
   in it is reachable from a Client Component — guides/mdx.md: "Using fs,
   globby, etc. can only be used server-side."

   The reader is deliberately strict. A typo in frontmatter should stop the
   build with a sentence that names the file and the field, not ship a page
   with an empty <title> that nobody notices for three weeks. */

import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { AUTHOR_SLUGS, getAuthor, type Author } from "../content/authors";
import {
  CATEGORIES,
  MIN_INDEXABLE_TAG_POSTS,
  TOOL_PATHS,
  getTool,
  slugify,
  titleCaseTag,
  type Category,
  type Tool,
} from "./site";

// Re-exported so callers keep importing taxonomy from the content layer even
// though the values themselves have to live somewhere the browser can reach.
export { CATEGORIES, MIN_INDEXABLE_TAG_POSTS, slugify, titleCaseTag };
export type { Category };

export const BLOG_DIR = path.join(process.cwd(), "src", "content", "blog");

/* ------------------------------------------------------------------------- */

export type FaqItem = { q: string; a: string };

export type HowToStep = { name: string; text: string };

export type HowTo = { name: string; steps: HowToStep[] };

export type Cover = { path: string; alt: string; width: number; height: number };

export type Frontmatter = {
  title: string;
  slug: string;
  description: string;
  /** ISO date, published. */
  date: string;
  /** ISO date, last substantive revision. */
  updated?: string;
  /** A slug from src/content/authors.ts. */
  author: string;
  category: Category;
  tags: string[];
  cover: Cover;
  draft: boolean;
  featured: boolean;
  faq?: FaqItem[];
  howTo?: HowTo;
  /** Internal tool paths from TOOLS, e.g. "/photo/compress/". */
  relatedTools?: string[];
};

export type Post = {
  frontmatter: Frontmatter;
  /** The MDX body with the YAML block removed. Used for word count and feeds. */
  body: string;
  /** Plain-ish text, for excerpting into feeds and for wordCount. */
  plain: string;
  wordCount: number;
  readingMinutes: number;
  /** "/blog/<slug>/" */
  url: string;
  /** Resolved from the author slug; validation guarantees it exists. */
  author: Author;
  /** Resolved tool objects for relatedTools, plus keyword-matched fallbacks. */
  tools: Tool[];
  /** Source file, used for honest sitemap lastmod. */
  file: string;
};

/* -------------------------------------------------------------------------
   Validation
------------------------------------------------------------------------- */

/* A frontmatter error should be fixable without opening the file to hunt.
   That means three things in the message: which file, which line, and which
   key — "description is required" on its own sends you reading the whole
   block to work out what it is complaining about. */
class FrontmatterError extends Error {
  constructor(file: string, message: string, key?: string) {
    const rel = path.relative(process.cwd(), file);
    const line = key ? lineOfKey(file, key) : null;
    const where = line ? `${rel}:${line}` : rel;
    super(`Invalid frontmatter in ${where}${key ? ` (key "${key}")` : ""}: ${message}`);
    this.name = "FrontmatterError";
  }
}

/** 1-based line number of `key:` inside the file's YAML block, if findable. */
function lineOfKey(file: string, key: string): number | null {
  try {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    // Stop at the closing fence so a "title:" in the prose is never reported.
    const end = lines.indexOf("---", 1);
    const scope = end > 0 ? lines.slice(0, end) : lines;
    const needle = new RegExp(`^\\s*(?:-\\s+)?${key.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}\\s*:`);
    const i = scope.findIndex((l) => needle.test(l));
    return i === -1 ? null : i + 1;
  } catch {
    return null;
  }
}

function isIsoDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function assert(
  cond: unknown,
  file: string,
  message: string,
  key?: string,
): asserts cond {
  if (!cond) throw new FrontmatterError(file, message, key);
}

/* Slugs that would collide with a static route under /blog/. A post with
   slug "archive" builds green and corrupts the output silently: the sitemap
   lists /blog/archive/ twice (invalid per the sitemaps protocol), all three
   feeds advertise it as the article's permalink, and the URL serves the
   archive index — so the article is published with no reachable address. */
const RESERVED_SLUGS = new Set(["archive", "page", "category", "tag"]);

/** Throws a FrontmatterError naming the file and field on anything malformed. */
export function validateFrontmatter(
  raw: Record<string, unknown>,
  file: string,
): Frontmatter {
  const str = (key: string): string => {
    const v = raw[key];
    assert(
      typeof v === "string" && v.trim().length > 0,
      file,
      `"${key}" is required and must be a non-empty string.`,
      key,
    );
    return (v as string).trim();
  };

  const title = str("title");
  const slug = str("slug");
  assert(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug),
    file,
    `"slug" must be lower-case words joined by single hyphens (got "${slug}").`,
    "slug",
  );
  assert(
    !RESERVED_SLUGS.has(slug),
    file,
    `"${slug}" is a reserved route under /blog/ (${[...RESERVED_SLUGS].join(", ")}). The article would be unreachable because /blog/${slug}/ already belongs to that page.`,
    "slug",
  );

  const expected = `${slug}.mdx`;
  assert(
    path.basename(file) === expected,
    file,
    `"slug" is "${slug}" so the file must be named ${expected}.`,
    "slug",
  );

  const description = str("description");
  assert(
    description.length >= 50 && description.length <= 200,
    file,
    `"description" is the meta description and should be 50–200 characters (got ${description.length}).`,
    "description",
  );

  const date = raw.date instanceof Date ? raw.date.toISOString() : raw.date;
  assert(isIsoDate(date), file, `"date" must be an ISO date, e.g. 2026-04-18.`, "date");

  let updated: string | undefined;
  if (raw.updated != null && raw.updated !== "") {
    const u = raw.updated instanceof Date ? raw.updated.toISOString() : raw.updated;
    assert(isIsoDate(u), file, `"updated" must be an ISO date if present.`, "updated");
    assert(
      Date.parse(u) >= Date.parse(date),
      file,
      `"updated" (${u}) is before "date" (${date}).`,
      "updated",
    );
    updated = u;
  }

  const author = str("author");
  assert(
    AUTHOR_SLUGS.includes(author),
    file,
    `"author" must be one of ${AUTHOR_SLUGS.join(", ")} (got "${author}").`,
    "author",
  );

  const category = str("category");
  assert(
    (CATEGORIES as readonly string[]).includes(category),
    file,
    `"category" must be one of ${CATEGORIES.join(" | ")} (got "${category}").`,
    "category",
  );

  const tags = raw.tags;
  assert(
    Array.isArray(tags) && tags.length > 0 && tags.every((t) => typeof t === "string" && t.trim()),
    file,
    `"tags" must be a non-empty array of strings.`,
    "tags",
  );

  const cover = raw.cover as Record<string, unknown> | undefined;
  assert(
    cover && typeof cover === "object",
    file,
    `"cover" must be an object with path, alt, width and height.`,
    "cover",
  );
  assert(
    typeof cover!.path === "string" && (cover!.path as string).startsWith("/"),
    file,
    `"cover.path" must be a site-root path such as /blog/compress-cover.svg.`,
    "path",
  );
  assert(
    typeof cover!.alt === "string" && (cover!.alt as string).trim().length > 0,
    file,
    `"cover.alt" is required — a cover image with no alt text is a bug, not a style choice.`,
    "alt",
  );
  assert(
    Number.isFinite(cover!.width) && Number.isFinite(cover!.height),
    file,
    `"cover.width" and "cover.height" are required so the article never shifts while the cover loads.`,
    "width",
  );

  assert(
    typeof raw.draft === "boolean",
    file,
    `"draft" must be true or false.`,
    "draft",
  );
  assert(
    typeof raw.featured === "boolean",
    file,
    `"featured" must be true or false.`,
    "featured",
  );

  let faq: FaqItem[] | undefined;
  if (raw.faq != null) {
    const list = raw.faq;
    assert(
      Array.isArray(list) &&
        list.every(
          (x) =>
            x && typeof x === "object" && typeof x.q === "string" && typeof x.a === "string",
        ),
      file,
      `"faq" must be a list of { q, a } pairs.`,
      "faq",
    );
    faq = (list as FaqItem[]).map(({ q, a }) => ({ q: q.trim(), a: a.trim() }));
  }

  let howTo: HowTo | undefined;
  if (raw.howTo != null) {
    const h = raw.howTo as Record<string, unknown>;
    assert(
      h && typeof h === "object" && typeof h.name === "string" && Array.isArray(h.steps),
      file,
      `"howTo" must be { name, steps: [{ name, text }] }.`,
      "howTo",
    );
    assert(
      (h.steps as unknown[]).every(
        (s) =>
          s &&
          typeof s === "object" &&
          typeof (s as HowToStep).name === "string" &&
          typeof (s as HowToStep).text === "string",
      ),
      file,
      `"howTo.steps" entries each need a name and a text.`,
      "steps",
    );
    howTo = { name: h.name as string, steps: h.steps as HowToStep[] };
  }

  let relatedTools: string[] | undefined;
  if (raw.relatedTools != null) {
    const list = raw.relatedTools;
    assert(
      Array.isArray(list),
      file,
      `"relatedTools" must be an array of tool paths.`,
      "relatedTools",
    );
    for (const p of list as unknown[]) {
      assert(
        typeof p === "string" && TOOL_PATHS.includes(p),
        file,
        `"relatedTools" contains "${String(p)}", which is not a tool page. Known paths: ${TOOL_PATHS.join(", ")}.`,
        "relatedTools",
      );
    }
    relatedTools = list as string[];
  }

  return {
    title,
    slug,
    description,
    date: date as string,
    updated,
    author,
    category: category as Category,
    tags: (tags as string[]).map((t) => t.trim()),
    cover: {
      path: cover!.path as string,
      alt: cover!.alt as string,
      width: Number(cover!.width),
      height: Number(cover!.height),
    },
    draft: raw.draft as boolean,
    featured: raw.featured as boolean,
    faq,
    howTo,
    relatedTools,
  };
}

/* -------------------------------------------------------------------------
   Reading
------------------------------------------------------------------------- */

/** MDX body → rough prose, for word counts and feed excerpts. */
export function toPlainText(body: string): string {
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

export function countWords(plain: string): number {
  return plain ? plain.split(/\s+/).length : 0;
}

function readOne(file: string): Post {
  const source = fs.readFileSync(file, "utf8");
  const { data, content } = matter(source);
  const frontmatter = validateFrontmatter(data as Record<string, unknown>, file);
  const plain = toPlainText(content);
  const wordCount = countWords(plain);

  const named = (frontmatter.relatedTools ?? [])
    .map((p) => getTool(p))
    .filter((t): t is Tool => Boolean(t));

  return {
    frontmatter,
    body: content,
    plain,
    wordCount,
    // 220 wpm is the usual mid-point for web prose; round up so a two-minute
    // read never shows as one.
    readingMinutes: Math.max(1, Math.ceil(wordCount / 220)),
    url: `/blog/${frontmatter.slug}/`,
    author: getAuthor(frontmatter.author)!,
    tools: named,
    file,
  };
}

let cache: Post[] | null = null;

/** Every post that should be visible in this environment, newest first. */
export function getAllPosts(): Post[] {
  if (cache) return cache;
  if (!fs.existsSync(BLOG_DIR)) {
    cache = [];
    return cache;
  }
  const files = fs
    .readdirSync(BLOG_DIR)
    .filter((f) => f.endsWith(".mdx"))
    .map((f) => path.join(BLOG_DIR, f));

  const seen = new Map<string, string>();
  const posts = files.map((file) => {
    const post = readOne(file);
    const prior = seen.get(post.frontmatter.slug);
    if (prior) {
      throw new FrontmatterError(
        file,
        `slug "${post.frontmatter.slug}" is already used by ${path.basename(prior)}.`,
      );
    }
    seen.set(post.frontmatter.slug, file);
    return post;
  });

  // Drafts are visible while writing and invisible to a crawler. `next build`
  // sets NODE_ENV=production, so this is the one switch that matters.
  const visible =
    process.env.NODE_ENV === "production"
      ? posts.filter((p) => !p.frontmatter.draft)
      : posts;

  cache = visible.sort(
    (a, b) => Date.parse(b.frontmatter.date) - Date.parse(a.frontmatter.date),
  );
  return cache;
}

/* Under `output: "export"` a dynamic route whose generateStaticParams returns
   an empty array is a hard build failure, and with zero publishable posts all
   four blog routes return one. Worse, /blog/[slug] dies first with

     Module not found: Can't resolve '../../../content/blog/' <dynamic> '.mdx'

   which names nothing useful and sends you looking at the import.

   The realistic trigger is not an empty directory: it is marking every article
   `draft: true` in the admin, which works fine in `next dev` (drafts are
   visible there) and only fails at build. So the error says that. */
export function assertBuildablePosts(route: string): void {
  if (getAllPosts().length > 0) return;

  const total = fs.existsSync(BLOG_DIR)
    ? fs.readdirSync(BLOG_DIR).filter((f) => f.endsWith(".mdx")).length
    : 0;

  const reason =
    total === 0
      ? `src/content/blog/ contains no .mdx files.`
      : `all ${total} article(s) in src/content/blog/ are marked "draft: true", and drafts are excluded from a production build (they are visible in next dev).`;

  throw new Error(
    `Cannot build ${route}: there are no publishable articles. ${reason}\n` +
      `Set "draft: false" on at least one article, or remove src/app/blog and src/app/authors if the site should ship without a blog.`,
  );
}

export function getPostBySlug(slug: string): Post | undefined {
  return getAllPosts().find((p) => p.frontmatter.slug === slug);
}

export function getFeaturedPost(): Post | undefined {
  const all = getAllPosts();
  return all.find((p) => p.frontmatter.featured) ?? all[0];
}

/* -------------------------------------------------------------------------
   Taxonomy
------------------------------------------------------------------------- */

export type Term = { slug: string; label: string; count: number };

export function getCategories(): Term[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const p of getAllPosts()) {
    const label = p.frontmatter.category;
    const key = slugify(label);
    const prev = counts.get(key);
    counts.set(key, { label, count: (prev?.count ?? 0) + 1 });
  }
  return [...counts].map(([slug, v]) => ({ slug, ...v })).sort((a, b) => b.count - a.count);
}

export function getTags(): Term[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const p of getAllPosts()) {
    for (const tag of p.frontmatter.tags) {
      const key = slugify(tag);
      const prev = counts.get(key);
      counts.set(key, {
        label: prev?.label ?? titleCaseTag(tag),
        count: (prev?.count ?? 0) + 1,
      });
    }
  }
  return [...counts].map(([slug, v]) => ({ slug, ...v })).sort((a, b) => b.count - a.count);
}

export function getPostsByCategory(categorySlug: string): Post[] {
  return getAllPosts().filter((p) => slugify(p.frontmatter.category) === categorySlug);
}

export function getPostsByTag(tagSlug: string): Post[] {
  return getAllPosts().filter((p) =>
    p.frontmatter.tags.some((t) => slugify(t) === tagSlug),
  );
}

export function getPostsByAuthor(authorSlug: string): Post[] {
  return getAllPosts().filter((p) => p.frontmatter.author === authorSlug);
}

/* -------------------------------------------------------------------------
   Pagination
------------------------------------------------------------------------- */

export function paginate<T>(items: T[], perPage: number, page: number) {
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  const current = Math.min(Math.max(1, page), pages);
  return {
    items: items.slice((current - 1) * perPage, current * perPage),
    page: current,
    pages,
    hasPrev: current > 1,
    hasNext: current < pages,
  };
}
