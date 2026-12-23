import { graph, type Json } from "../../lib/jsonld";

/* The string is built at build time from typed objects, never from user input,
   so the only escaping concern is a literal "</script>" inside a value — hence
   the split below rather than a sanitiser. */
export default function JsonLd({ nodes }: { nodes: Json[] }) {
  const json = graph(nodes).replace(/</g, "\\u003c");
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: json }}
    />
  );
}
