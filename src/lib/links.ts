/* The internal link graph.

   Nothing here is hand-wired per article. Relatedness is scored from the
   frontmatter an author already has to write — category, tags, the tool the
   piece is about — so adding an article rewires the graph for free and no
   page is ever left orphaned with a stale "see also" list. */

import { getAllPosts, slugify, type Post } from "./content";
import { TOOLS, getTool, type Tool } from "./site";

/* Weights. Category is a weak signal (four categories, lots of members); a
   shared tag is the strong one; sharing a tool page means the two articles
   send readers to the same place and belong next to each other. */
const W_CATEGORY = 2;
const W_TAG = 3;
const W_TOOL = 4;

function toolPathsOf(post: Post): Set<string> {
  return new Set(post.tools.map((t) => t.path));
}

function score(a: Post, b: Post): number {
  let s = 0;
  if (a.frontmatter.category === b.frontmatter.category) s += W_CATEGORY;

  const aTags = new Set(a.frontmatter.tags.map(slugify));
  for (const t of b.frontmatter.tags) if (aTags.has(slugify(t))) s += W_TAG;

  const aTools = toolPathsOf(a);
  for (const p of toolPathsOf(b)) if (aTools.has(p)) s += W_TOOL;

  return s;
}

/** The best `limit` other articles for this one, strongest first. */
export function getRelatedPosts(post: Post, limit = 3): Post[] {
  return getAllPosts()
    .filter((p) => p.frontmatter.slug !== post.frontmatter.slug)
    .map((p) => ({ p, s: score(post, p) }))
    .filter((x) => x.s > 0)
    .sort(
      (x, y) =>
        y.s - x.s ||
        Date.parse(y.p.frontmatter.date) - Date.parse(x.p.frontmatter.date),
    )
    .slice(0, limit)
    .map((x) => x.p);
}

/** Newest-first order is the reading order, so "previous" is the older post. */
export function getAdjacentPosts(post: Post): { prev?: Post; next?: Post } {
  const all = getAllPosts();
  const i = all.findIndex((p) => p.frontmatter.slug === post.frontmatter.slug);
  if (i === -1) return {};
  return { next: all[i - 1], prev: all[i + 1] };
}

/* -------------------------------------------------------------------------
   Articles → tools

   `relatedTools` in frontmatter is the author's choice and always wins. When
   an article names fewer than `limit`, the gap is filled by matching the
   tools' keywords against the article's title, tags and body.
------------------------------------------------------------------------- */

export function getToolsForPost(post: Post, limit = 3): Tool[] {
  const chosen = [...post.tools];
  const taken = new Set(chosen.map((t) => t.path));
  if (chosen.length >= limit) return chosen.slice(0, limit);

  const haystack = [
    post.frontmatter.title,
    post.frontmatter.description,
    post.frontmatter.tags.join(" "),
    post.plain.slice(0, 4000),
  ]
    .join(" ")
    .toLowerCase();

  const scored = TOOLS.filter((t) => !taken.has(t.path))
    .map((t) => ({
      t,
      s: t.keywords.reduce((n, k) => (haystack.includes(k) ? n + 1 : n), 0),
    }))
    .filter((x) => x.s > 0)
    .sort((x, y) => y.s - x.s);

  for (const { t } of scored) {
    if (chosen.length >= limit) break;
    chosen.push(t);
  }
  return chosen;
}

/* -------------------------------------------------------------------------
   Tools → articles

   The reverse edge, so a tool page can later pull in the guides written about
   it without anyone editing the tool page when an article is published.
------------------------------------------------------------------------- */

/* The strict reverse edge, for a tool page to list the guides written about
   it: only articles that explicitly name this tool in `relatedTools`. No
   keyword inference — a tool page is a commercial surface and should link out
   only where an author made a deliberate choice, not where a word happened to
   match. Newest first.

   Signature: getArticlesForTool(toolPath: string, limit = 3): Post[]
   `toolPath` is a trailing-slashed internal path, e.g. "/photo/compress/".
   Returns [] for an unknown path, so a caller never has to guard. */
export function getArticlesForTool(toolPath: string, limit = 3): Post[] {
  if (!getTool(toolPath)) return [];
  return getAllPosts()
    .filter((post) => post.tools.some((t) => t.path === toolPath))
    .sort(
      (a, b) =>
        Date.parse(b.frontmatter.date) - Date.parse(a.frontmatter.date),
    )
    .slice(0, limit);
}

/** The looser version, used inside the blog where inference is welcome. */
export function getPostsForTool(toolPath: string, limit = 3): Post[] {
  const tool = getTool(toolPath);
  if (!tool) return [];

  return getAllPosts()
    .map((post) => {
      // An explicit relatedTools entry outranks anything inferred.
      let s = post.tools.some((t) => t.path === toolPath) ? 10 : 0;
      const haystack = `${post.frontmatter.title} ${post.frontmatter.tags.join(" ")}`.toLowerCase();
      s += tool.keywords.reduce((n, k) => (haystack.includes(k) ? n + 1 : n), 0);
      return { post, s };
    })
    .filter((x) => x.s > 0)
    .sort(
      (x, y) =>
        y.s - x.s ||
        Date.parse(y.post.frontmatter.date) - Date.parse(x.post.frontmatter.date),
    )
    .slice(0, limit)
    .map((x) => x.post);
}
