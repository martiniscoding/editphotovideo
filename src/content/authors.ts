/* Authors exist for readers first and for E-E-A-T second: Google wants a named
   person with a verifiable background behind advice, and schema.org/Person on
   /authors/<slug>/ is where that claim is made machine-readable. Keep the
   credentials honest — an invented bio is worse than no author page.

   The data itself sits in authors.json so that scripts/gen-feeds.mjs, which
   runs outside the TypeScript build, can read the same list rather than keep a
   second copy of every name. */

import data from "./authors.json";

export type SocialLink = {
  label: string;
  url: string;
};

export type Author = {
  slug: string;
  name: string;
  role: string;
  /** Two or three sentences. Shown on the author page and in the byline card. */
  bio: string;
  /** Path under /public, with explicit dimensions wherever it is rendered. */
  avatar: string;
  /** Short claims of expertise, rendered as a list on the author page. */
  expertise: string[];
  /** Profiles Google can use as sameAs edges. */
  social: SocialLink[];
};

export const AUTHORS: Author[] = data;

const BY_SLUG = new Map(AUTHORS.map((a) => [a.slug, a]));

export function getAuthor(slug: string): Author | undefined {
  return BY_SLUG.get(slug);
}

export const AUTHOR_SLUGS = AUTHORS.map((a) => a.slug);
