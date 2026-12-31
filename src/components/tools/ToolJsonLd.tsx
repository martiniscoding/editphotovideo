import { TOOLS, getTool } from "../../lib/site";
import {
  graph,
  breadcrumbNode,
  hubCrumbs,
  toolAppNode,
  toolCrumbs,
  toolListNode,
  type ToolKind,
} from "../../lib/jsonld";

/**
 * The structured data a tool page and a tool hub publish about themselves.
 *
 * Why it is a component rather than an object literal in each page: the same
 * reasoning that put ToolGuides here. The tool catalogue lives in
 * `lib/site.ts`, so the name, the blurb and the path come out of the one list
 * that also feeds `relatedTools`, the link graph and the hub's ItemList. A
 * tool therefore cannot be described one way on its own page, another way in
 * the hub's list, and be missing from the article link graph — the three read
 * the same row.
 *
 * Why a server component: it emits a <script> into the HTML. ToolShell is
 * "use client", so this cannot be a slot inside the tool components, and
 * threading it as a prop would mean touching all twenty-eight of them to
 * forward something none of them care about.
 *
 * What was here before: nothing. Every tool page carried only the site-wide
 * @graph from app/layout.tsx, which describes one application at the site
 * root. Twenty-eight pages claiming to be the same URL is not a description
 * of twenty-eight tools.
 */

/** An unknown path is an author typo, and it should stop the build rather
    than ship a page whose structured data silently went missing. */
function toolOrThrow(path: string) {
  const tool = getTool(path);
  if (!tool) {
    throw new Error(
      `ToolJsonLd: "${path}" is not in TOOLS (src/lib/site.ts). ` +
        `Add it there, or fix the path — a tool page with no catalogue entry ` +
        `also gets no related articles and no place in the hub's ItemList.`,
    );
  }
  return tool;
}

function Script({ json }: { json: string }) {
  return (
    <script
      type="application/ld+json"
      // Next's own documented way to emit JSON-LD. The payload is our own
      // data from lib/site.ts, serialised by JSON.stringify.
      dangerouslySetInnerHTML={{ __html: json }}
    />
  );
}

export default function ToolJsonLd({ path }: { path: string }) {
  const tool = toolOrThrow(path);
  return (
    <Script json={graph([toolAppNode(tool), breadcrumbNode(toolCrumbs(tool), path)])} />
  );
}

/**
 * The hub's own list.
 *
 * Sourced from `TOOLS` by path prefix rather than from the tile lists in
 * `photoTools.tsx` / `videoTools.tsx`, because those also carry tiles for
 * tools that are not built yet and tiles that deep-link into the editor with
 * a query string. An ItemList is a list of pages; this is the list of pages.
 */
export function ToolHubJsonLd({ kind }: { kind: ToolKind }) {
  const hubPath = kind === "video" ? "/video/" : "/photo/";
  const tools = TOOLS.filter((t) => t.path.startsWith(hubPath));
  return (
    <Script
      json={graph([
        toolListNode(tools, hubPath),
        breadcrumbNode(hubCrumbs(kind), hubPath),
      ])}
    />
  );
}
