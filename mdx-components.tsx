import type { MDXComponents } from "mdx/types";
import Link from "next/link";

/* Required by @next/mdx in the App Router (guides/mdx.md: "mdx-components.tsx
   is required to use @next/mdx with App Router and will not work without it").

   Styling lives in globals.css under `.epv-prose`, not here, so the article
   body ships no extra component code to the browser. The only overrides are
   the ones that need behaviour rather than looks. */

const components: MDXComponents = {
  a: ({ href, children, ...rest }) => {
    const target = typeof href === "string" ? href : "";
    // Internal links go through next/link so the router prefetches them;
    // everything else is an ordinary, safely-relled anchor.
    if (target.startsWith("/")) {
      return (
        <Link href={target} {...rest}>
          {children}
        </Link>
      );
    }
    return (
      <a href={target} rel="noopener noreferrer" target="_blank" {...rest}>
        {children}
      </a>
    );
  },
  // Dimensions are required on every image so the article never shifts while
  // it loads. Plain <img> rather than next/image: images are unoptimized on a
  // static export anyway, and this keeps the page at zero client JS.
  img: (props) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img loading="lazy" decoding="async" alt="" {...props} />
  ),
};

export function useMDXComponents(): MDXComponents {
  return components;
}
