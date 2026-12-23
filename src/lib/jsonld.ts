/* Structured data.

   Every node hangs off the same @id graph the root layout already publishes
   (`${SITE}/#org`, `${SITE}/#website`), so the Organization is declared once
   and referenced everywhere else rather than restated per page with slightly
   different values — which is how a knowledge panel ends up confused. */

import { SITE, SITE_NAME, ORG_ID, WEBSITE_ID, abs } from "./site";
import type { Post } from "./content";
import type { Author } from "../content/authors";

export type Json = Record<string, unknown>;

export function personId(author: Author): string {
  return `${SITE}/authors/${author.slug}/#person`;
}

/* Structured-data images must be a format Google will actually fetch and
   index: JPEG, PNG, WebP, GIF, BMP or SVG+XML are listed for some types, but
   SVG is not accepted for Article images and is not indexed in Google Images
   at all. The author avatars and the article covers in public/ are SVG, so
   both of these point at the PNG that opengraph-image.tsx generates for the
   same route instead. (Same reasoning as the comment in blog/[slug]/page.tsx
   about why og:image cannot be the cover.) */
export function personNode(author: Author): Json {
  return {
    "@type": "Person",
    "@id": personId(author),
    name: author.name,
    url: abs(`/authors/${author.slug}/`),
    jobTitle: author.role,
    description: author.bio,
    image: {
      "@type": "ImageObject",
      url: `${SITE}/authors/${author.slug}/opengraph-image`,
      width: 1200,
      height: 630,
    },
    knowsAbout: author.expertise,
    sameAs: author.social.map((s) => s.url),
    worksFor: { "@id": ORG_ID },
  };
}

export type Crumb = { name: string; path: string };

export function breadcrumbNode(crumbs: Crumb[], pagePath: string): Json {
  return {
    "@type": "BreadcrumbList",
    "@id": `${abs(pagePath)}#breadcrumb`,
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: abs(c.path),
    })),
  };
}

export function faqNode(
  faq: { q: string; a: string }[],
  pagePath: string,
): Json {
  return {
    "@type": "FAQPage",
    "@id": `${abs(pagePath)}#faq`,
    mainEntity: faq.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
}

export function howToNode(
  howTo: { name: string; steps: { name: string; text: string }[] },
  pagePath: string,
): Json {
  return {
    "@type": "HowTo",
    "@id": `${abs(pagePath)}#howto`,
    name: howTo.name,
    step: howTo.steps.map((s, i) => ({
      "@type": "HowToStep",
      position: i + 1,
      name: s.name,
      text: s.text,
      url: `${abs(pagePath)}#${String(i + 1)}`,
    })),
  };
}

export function blogPostingNode(post: Post): Json {
  const { frontmatter: fm } = post;
  const url = abs(post.url);
  return {
    "@type": "BlogPosting",
    "@id": `${url}#article`,
    headline: fm.title,
    description: fm.description,
    image: [
      {
        "@type": "ImageObject",
        url: `${url}opengraph-image`,
        width: 1200,
        height: 630,
      },
    ],
    datePublished: fm.date,
    dateModified: fm.updated ?? fm.date,
    author: { "@id": personId(post.author) },
    publisher: { "@id": ORG_ID },
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    isPartOf: { "@id": WEBSITE_ID },
    url,
    wordCount: post.wordCount,
    articleSection: fm.category,
    keywords: fm.tags.join(", "),
    inLanguage: "en",
  };
}

/** CollectionPage + the ItemList of what is on it, for index-style routes. */
export function collectionNodes(opts: {
  name: string;
  description: string;
  pagePath: string;
  posts: Post[];
}): Json[] {
  const url = abs(opts.pagePath);
  return [
    {
      "@type": "CollectionPage",
      "@id": `${url}#collection`,
      url,
      name: opts.name,
      description: opts.description,
      isPartOf: { "@id": WEBSITE_ID },
      publisher: { "@id": ORG_ID },
      inLanguage: "en",
      mainEntity: { "@id": `${url}#list` },
    },
    {
      "@type": "ItemList",
      "@id": `${url}#list`,
      itemListOrder: "https://schema.org/ItemListOrderDescending",
      numberOfItems: opts.posts.length,
      itemListElement: opts.posts.map((p, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: abs(p.url),
        name: p.frontmatter.title,
      })),
    },
  ];
}

/** Wraps nodes in the @graph envelope the rest of the site uses. */
export function graph(nodes: Json[]): string {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": nodes,
  });
}

export const SITE_LABEL = SITE_NAME;
