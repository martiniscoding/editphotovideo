import type { MetadataRoute } from "next";
import path from "node:path";
import { POSTS_PER_PAGE, abs } from "../lib/site";
import {
  MIN_INDEXABLE_TAG_POSTS,
  getAllPosts,
  getCategories,
  getFeaturedPost,
  getPostsByAuthor,
  getPostsByCategory,
  getPostsByTag,
  getTags,
} from "../lib/content";
import { AUTHORS } from "../content/authors";
import { gitLastModified, newestOf } from "../lib/lastmod";

// Required by `output: "export"` so Next emits this as a static file.
export const dynamic = "force-static";

/* lastmod is a promise to a crawler, so it is derived rather than invented.

   This file previously stamped `lastModified: new Date()` on all eighteen
   URLs on every build. That is a false signal: it says the whole site changed
   whenever anything was deployed, and Google's documented response to a
   sitemap whose lastmod is always "now" is to stop trusting the field — which
   costs exactly the fast recrawl the field is there to buy.

   Now:
     - an article uses its own frontmatter `updated ?? date`;
     - a hand-built page uses the last commit that touched its source file
       (see lib/lastmod.ts, which falls back to mtime where git is absent);
     - an index page uses the newest lastmod of what it lists.

   ~60 URLs in total, so one sitemap is correct; the 50,000-URL threshold that
   would call for generateSitemaps is a long way off. */

/** Static routes, each paired with the source file that is its real history. */
const STATIC_ROUTES: { path: string; priority: number; changeFrequency: "weekly" | "monthly" }[] = [
  { path: "/", priority: 1, changeFrequency: "weekly" },
  { path: "/photo/", priority: 0.9, changeFrequency: "weekly" },
  { path: "/photo/edit/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/video/", priority: 0.9, changeFrequency: "weekly" },
  { path: "/video/edit/", priority: 0.8, changeFrequency: "weekly" },
  /* The single-task video pages. Same priority as the photo tools, because
     they take search traffic for the same reason: one page, one job. */
  { path: "/video/gif/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/video/compress/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/video/trim/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/video/convert/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/video/audio/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/video/vertical/", priority: 0.8, changeFrequency: "weekly" },
  // An attribution page, not a landing page: real, indexable, and low value.
  { path: "/licences/", priority: 0.3, changeFrequency: "monthly" },
  { path: "/photo/compress/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/convert/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/metadata/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/pdf/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/palette/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/background/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/passport/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/enhance/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/filters/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/watermark/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/collage/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/upscale/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/resize/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/crop/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/rotate/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/blur-face/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/remove-background/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/heic-to-jpg/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/add-text/", priority: 0.8, changeFrequency: "weekly" },
  { path: "/photo/annotate/", priority: 0.8, changeFrequency: "weekly" },
];

/** "/photo/compress/" → "<repo>/src/app/photo/compress/page.tsx" */
function sourceOf(route: string): string {
  const segments = route.split("/").filter(Boolean);
  return path.join(process.cwd(), "src", "app", ...segments, "page.tsx");
}

export default function sitemap(): MetadataRoute.Sitemap {
  const posts = getAllPosts();
  const postDates = posts.map(
    (p) => new Date(p.frontmatter.updated ?? p.frontmatter.date),
  );
  const newestPost = posts.length ? newestOf(postDates) : new Date(0);

  const entries: MetadataRoute.Sitemap = [];

  for (const r of STATIC_ROUTES) {
    entries.push({
      url: abs(r.path),
      lastModified: gitLastModified(sourceOf(r.path)),
      changeFrequency: r.changeFrequency,
      priority: r.priority,
    });
  }

  // Articles. Image entries carry the cover so Google Images can associate it
  // with the page rather than guessing from the markup.
  for (const p of posts) {
    entries.push({
      url: abs(p.url),
      lastModified: new Date(p.frontmatter.updated ?? p.frontmatter.date),
      changeFrequency: "monthly",
      priority: p.frontmatter.featured ? 0.9 : 0.7,
      /* The generated PNG, not the SVG cover. Google does not index SVG in
         Google Images, so an <image:loc> pointing at one is inert — the same
         reason og:image cannot be the cover (see blog/[slug]/page.tsx). */
      images: [`${abs(p.url)}opengraph-image`],
    });
  }

  if (posts.length > 0) {
    entries.push({
      url: abs("/blog/"),
      lastModified: newestPost,
      changeFrequency: "weekly",
      priority: 0.9,
    });
    entries.push({
      url: abs("/blog/archive/"),
      lastModified: newestPost,
      changeFrequency: "weekly",
      priority: 0.5,
    });

    // The paginated index pages, which mirror what /blog/ actually builds.
    const featured = getFeaturedPost();
    const rest = posts.filter((p) => p.frontmatter.slug !== featured?.frontmatter.slug);
    const pages = Math.max(1, Math.ceil(rest.length / POSTS_PER_PAGE));
    for (let n = 2; n <= pages; n++) {
      entries.push({
        url: abs(`/blog/page/${n}/`),
        lastModified: newestPost,
        changeFrequency: "weekly",
        priority: 0.3,
      });
    }

    for (const c of getCategories()) {
      const list = getPostsByCategory(c.slug);
      entries.push({
        url: abs(`/blog/category/${c.slug}/`),
        lastModified: newestOf(
          list.map((p) => new Date(p.frontmatter.updated ?? p.frontmatter.date)),
        ),
        changeFrequency: "weekly",
        priority: 0.6,
      });
    }

    /* Thin tags are left out. They remain crawlable through the article and
       archive pages — they just do not get advertised as something worth
       indexing, which is the honest signal when the page lists one post. */
    for (const t of getTags()) {
      if (t.count < MIN_INDEXABLE_TAG_POSTS) continue;
      const list = getPostsByTag(t.slug);
      entries.push({
        url: abs(`/blog/tag/${t.slug}/`),
        lastModified: newestOf(
          list.map((p) => new Date(p.frontmatter.updated ?? p.frontmatter.date)),
        ),
        changeFrequency: "monthly",
        priority: 0.4,
      });
    }
  }

  for (const a of AUTHORS) {
    const list = getPostsByAuthor(a.slug);
    // An author page's history is its own entry in authors.ts plus whatever
    // they have most recently published.
    entries.push({
      url: abs(`/authors/${a.slug}/`),
      lastModified: newestOf([
        gitLastModified(path.join("src", "content", "authors.ts")),
        ...list.map((p) => new Date(p.frontmatter.updated ?? p.frontmatter.date)),
      ]),
      changeFrequency: "monthly",
      priority: 0.4,
    });
  }

  return entries;
}
