import type { Metadata } from "next";
import { SITE, abs } from "./site";

/* Next merges metadata field by field, so a child that sets `alternates` for
   its canonical replaces the parent's `alternates` wholesale — including the
   feed links. Every content page therefore builds its alternates through here,
   and the feeds are attached rather than inherited. */

export const FEED_TYPES = {
  "application/rss+xml": [{ url: `${SITE}/feed.xml`, title: "EPV — latest guides (RSS)" }],
  "application/atom+xml": [{ url: `${SITE}/atom.xml`, title: "EPV — latest guides (Atom)" }],
  "application/feed+json": [{ url: `${SITE}/feed.json`, title: "EPV — latest guides (JSON Feed)" }],
};

export function contentMetadata(opts: {
  title: string;
  description: string;
  /** Internal path with a trailing slash. */
  path: string;
  /** "article" for a post, "website" for an index. */
  type?: "article" | "website";
  images?: { url: string; alt: string; width?: number; height?: number }[];
  publishedTime?: string;
  modifiedTime?: string;
  authors?: string[];
  tags?: string[];
  noindex?: boolean;
}): Metadata {
  const url = abs(opts.path);
  return {
    title: opts.title,
    description: opts.description,
    alternates: { canonical: opts.path, types: FEED_TYPES },
    openGraph: {
      type: opts.type ?? "website",
      url,
      siteName: "EPV",
      locale: "en_US",
      title: opts.title,
      description: opts.description,
      ...(opts.images ? { images: opts.images } : {}),
      ...(opts.type === "article"
        ? {
            publishedTime: opts.publishedTime,
            modifiedTime: opts.modifiedTime ?? opts.publishedTime,
            authors: opts.authors,
            tags: opts.tags,
          }
        : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: opts.title,
      description: opts.description,
    },
    /* `follow` stays true when noindexing a thin listing: the page should not
       take an index slot, but the links out of it to real articles should
       still be crawled and still pass signal. index:false + follow:false is
       for pages nothing should be taken from at all. */
    robots: opts.noindex
      ? { index: false, follow: true }
      : { index: true, follow: true },
  };
}
