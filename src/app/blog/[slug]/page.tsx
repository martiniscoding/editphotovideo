import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import Shell, { Container } from "../../../components/blog/Shell";
import Breadcrumbs from "../../../components/blog/Breadcrumbs";
import JsonLd from "../../../components/blog/JsonLd";
import Toc from "../../../components/blog/Toc";
import ToolCta from "../../../components/blog/ToolCta";
import {
  Byline,
  FaqSection,
  HowToSteps,
  PrevNext,
  RelatedPosts,
} from "../../../components/blog/ArticleExtras";
import {
  assertBuildablePosts,
  getAllPosts,
  getPostBySlug,
  slugify,
} from "../../../lib/content";
import { getAdjacentPosts, getRelatedPosts, getToolsForPost } from "../../../lib/links";
import { buildToc } from "../../../lib/toc";
import { contentMetadata } from "../../../lib/metadata";
import {
  blogPostingNode,
  breadcrumbNode,
  faqNode,
  howToNode,
  personNode,
} from "../../../lib/jsonld";

export function generateStaticParams() {
  assertBuildablePosts("/blog/[slug]");
  return getAllPosts().map((p) => ({ slug: p.frontmatter.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = getPostBySlug(slug);
  if (!post) return {};
  const fm = post.frontmatter;

  return contentMetadata({
    title: fm.title,
    description: fm.description,
    path: post.url,
    type: "article",
    /* No `images` here, deliberately. Setting openGraph.images replaces the
       file-convention image, which would orphan the opengraph-image.tsx next
       to this file and leave og:image pointing at the cover — and the covers
       are SVG, which most social scrapers refuse outright. Leaving it unset
       lets Next use the generated 1200x630 PNG. The cover still reaches
       Google Images through the <image:loc> entries in sitemap.ts. */
    publishedTime: fm.date,
    modifiedTime: fm.updated ?? fm.date,
    authors: [post.author.name],
    tags: fm.tags,
  });
}

export default async function ArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = getPostBySlug(slug);
  // guides/mdx.md: "Check that the requested slug maps to a real file before
  // importing it, and call notFound() if the file does not exist."
  if (!post) notFound();

  const { default: Body } = await import(`../../../content/blog/${slug}.mdx`);

  const fm = post.frontmatter;
  const toc = buildToc(post.body);
  const tools = getToolsForPost(post);
  const related = getRelatedPosts(post);
  const { prev, next } = getAdjacentPosts(post);

  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Guides", path: "/blog/" },
    { name: fm.category, path: `/blog/category/${slugify(fm.category)}/` },
    { name: fm.title, path: post.url },
  ];

  return (
    <Shell>
      <JsonLd
        nodes={[
          blogPostingNode(post),
          personNode(post.author),
          breadcrumbNode(crumbs, post.url),
          ...(fm.faq ? [faqNode(fm.faq, post.url)] : []),
          ...(fm.howTo ? [howToNode(fm.howTo, post.url)] : []),
        ]}
      />

      <Container>
        <div className="pt-10 sm:pt-14">
          <Breadcrumbs crumbs={crumbs} />
        </div>

        <article className="mt-6">
          <header className="max-w-[48rem]">
            <Link
              href={`/blog/category/${slugify(fm.category)}/`}
              className="inline-flex rounded-full bg-violet-dim px-3 py-1 text-[0.75rem] font-semibold uppercase tracking-wide text-violet"
            >
              {fm.category}
            </Link>
            <h1 className="mt-4 font-display text-[2rem] font-bold leading-[1.12] tracking-[-0.03em] text-bright sm:text-[2.6rem]">
              {fm.title}
            </h1>
            <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">
              {fm.description}
            </p>
            <Byline
              author={post.author}
              date={fm.date}
              updated={fm.updated}
              readingMinutes={post.readingMinutes}
            />
          </header>

          {/* Width and height come from frontmatter and are validated at build
              time, so the cover reserves its box before a byte of it arrives
              and the article text never jumps. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={fm.cover.path}
            alt={fm.cover.alt}
            width={fm.cover.width}
            height={fm.cover.height}
            fetchPriority="high"
            decoding="async"
            className="mt-9 aspect-[1200/630] w-full max-w-full rounded-3xl border border-edge object-cover"
          />

          <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(0,1fr)_260px] lg:gap-14">
            <div className="min-w-0 max-w-[68ch]">
              {/* Above the prose: the steps are the answer for a reader who
                  arrived from a "how do I…" query, and the HowTo schema is
                  only honest if they are on the page. */}
              {fm.howTo && <HowToSteps howTo={fm.howTo} />}

              <div className="epv-prose">
                <Body />
              </div>

              <ToolCta tools={tools} />

              {fm.faq && <FaqSection faq={fm.faq} />}

              <div className="mt-12 rounded-2xl border border-edge bg-slab p-6">
                <h2 className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted">
                  About the author
                </h2>
                <div className="mt-3 flex items-start gap-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={post.author.avatar}
                    alt=""
                    width={48}
                    height={48}
                    className="h-12 w-12 shrink-0 rounded-full border border-edge"
                  />
                  <div>
                    <p className="font-display font-bold text-bright">
                      <Link
                        href={`/authors/${post.author.slug}/`}
                        className="hover:text-violet"
                      >
                        {post.author.name}
                      </Link>
                    </p>
                    <p className="text-[0.8125rem] text-muted">{post.author.role}</p>
                    <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted">
                      {post.author.bio}
                    </p>
                  </div>
                </div>
              </div>

              {fm.tags.length > 0 && (
                <nav aria-label="Tags" className="mt-10">
                  <ul className="flex flex-wrap gap-2">
                    {fm.tags.map((t) => (
                      <li key={t}>
                        <Link
                          href={`/blog/tag/${slugify(t)}/`}
                          className="inline-flex rounded-full border border-edge px-3 py-1.5 text-[0.8125rem] text-muted transition-colors hover:text-bright"
                        >
                          #{t}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}

              <RelatedPosts posts={related} />
              <PrevNext prev={prev} next={next} />
            </div>

            <aside className="lg:sticky lg:top-24 lg:self-start">
              <Toc entries={toc} />
            </aside>
          </div>
        </article>

        <div className="h-20" />
      </Container>
    </Shell>
  );
}
