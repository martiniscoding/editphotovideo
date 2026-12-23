/* Table of contents.

   The anchors have to be the ones rehype-slug actually wrote into the HTML, so
   this uses the same github-slugger that rehype-slug uses rather than a
   lookalike of its own. The whole thing runs at build time: the rendered TOC
   is a plain list of <a href="#...">, which means no client JS and no
   scroll-spy listener on an article page. */

import GithubSlugger from "github-slugger";

export type TocEntry = { id: string; text: string; depth: 2 | 3 };

/** h2/h3 headings from MDX source, in document order, with rehype-slug ids. */
export function buildToc(body: string): TocEntry[] {
  const slugger = new GithubSlugger();
  const entries: TocEntry[] = [];
  let inFence = false;

  for (const line of body.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const m = /^\s{0,3}(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;

    const text = m[2]
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]/g, "")
      .trim();
    if (!text) continue;

    entries.push({ id: slugger.slug(text), text, depth: m[1].length as 2 | 3 });
  }

  return entries;
}
