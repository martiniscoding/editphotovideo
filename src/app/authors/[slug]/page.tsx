import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import Shell, { Container } from "../../../components/blog/Shell";
import Breadcrumbs from "../../../components/blog/Breadcrumbs";
import JsonLd from "../../../components/blog/JsonLd";
import { PostGrid } from "../../../components/blog/PostCard";
import { AUTHORS, getAuthor } from "../../../content/authors";
import { getPostsByAuthor } from "../../../lib/content";
import { contentMetadata } from "../../../lib/metadata";
import { breadcrumbNode, collectionNodes, personNode } from "../../../lib/jsonld";
import { SITE } from "../../../lib/site";

/* The E-E-A-T page. Google's guidance is that advice content should name a
   person with relevant background and make that background checkable; the
   Person node and this page are the two halves of that claim. */

export function generateStaticParams() {
  return AUTHORS.map((a) => ({ slug: a.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const author = getAuthor(slug);
  if (!author) return {};
  return contentMetadata({
    title: `${author.name} — ${author.role}`,
    description: author.bio.slice(0, 180),
    path: `/authors/${slug}/`,
    images: [{ url: `${SITE}${author.avatar}`, alt: author.name }],
  });
}

export default async function AuthorPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const author = getAuthor(slug);
  if (!author) notFound();

  const posts = getPostsByAuthor(slug);
  const path = `/authors/${slug}/`;
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Guides", path: "/blog/" },
    { name: author.name, path },
  ];

  return (
    <Shell>
      <JsonLd
        nodes={[
          personNode(author),
          ...collectionNodes({
            name: `Guides by ${author.name}`,
            description: author.bio,
            pagePath: path,
            posts,
          }),
          breadcrumbNode(crumbs, path),
        ]}
      />
      <Container>
        <div className="pt-10 sm:pt-14">
          <Breadcrumbs crumbs={crumbs} />
        </div>

        <header className="mt-8 flex flex-col gap-6 sm:flex-row sm:items-start">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={author.avatar}
            alt={`${author.name}, ${author.role}`}
            width={96}
            height={96}
            className="h-24 w-24 shrink-0 rounded-full border border-edge bg-slab"
          />
          <div className="max-w-[62ch]">
            <h1 className="font-display text-[2rem] font-bold leading-[1.12] tracking-[-0.03em] text-bright sm:text-[2.4rem]">
              {author.name}
            </h1>
            <p className="mt-1.5 text-[1rem] font-medium text-violet">{author.role}</p>
            <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">{author.bio}</p>
          </div>
        </header>

        <div className="mt-10 grid gap-8 sm:grid-cols-2 lg:max-w-[70%]">
          <section aria-labelledby="expertise-heading">
            <h2
              id="expertise-heading"
              className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
            >
              Works on
            </h2>
            <ul className="mt-3 space-y-2 text-[0.9375rem] text-dim">
              {author.expertise.map((e) => (
                <li key={e} className="flex gap-2">
                  <span aria-hidden="true" className="text-mint">
                    —
                  </span>
                  {e}
                </li>
              ))}
            </ul>
          </section>

          {author.social.length > 0 && (
            <section aria-labelledby="elsewhere-heading">
              <h2
                id="elsewhere-heading"
                className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
              >
                Elsewhere
              </h2>
              <ul className="mt-3 space-y-2 text-[0.9375rem]">
                {author.social.map((s) => (
                  <li key={s.url}>
                    <a
                      href={s.url}
                      rel="me noopener noreferrer"
                      className="text-violet underline underline-offset-4"
                    >
                      {s.label}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <section aria-labelledby="author-posts" className="mt-14 border-t border-edge pt-10">
          <h2
            id="author-posts"
            className="font-display text-2xl font-bold text-bright"
          >
            Guides by {author.name}
          </h2>
          {posts.length > 0 ? (
            <div className="mt-6">
              <PostGrid posts={posts} />
            </div>
          ) : (
            <p className="mt-4 text-[0.9375rem] text-muted">
              Nothing published yet.{" "}
              <Link href="/blog/" className="text-violet underline underline-offset-4">
                Browse all guides
              </Link>
              .
            </p>
          )}
        </section>

        <div className="h-20" />
      </Container>
    </Shell>
  );
}
