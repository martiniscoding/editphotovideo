"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CATEGORIES, TOOLS, slugify } from "../../lib/site";
import { renderPreview } from "./preview";
import SeoPanel from "./SeoPanel";

/* The local authoring dashboard.

   It talks to scripts/admin-server.mjs on 127.0.0.1. That server is the only
   thing that writes files; this component is a form. If the server is not
   running, every control still renders and the SEO panel still works — it
   just cannot save, and says so rather than failing silently. */

const API = `http://127.0.0.1:${process.env.NEXT_PUBLIC_EPV_ADMIN_PORT ?? "4873"}`;

type Faq = { q: string; a: string };
type Step = { name: string; text: string };

type Frontmatter = {
  title: string;
  slug: string;
  description: string;
  date: string;
  updated: string;
  author: string;
  category: string;
  tags: string[];
  cover: { path: string; alt: string; width: number; height: number };
  draft: boolean;
  featured: boolean;
  faq: Faq[];
  howTo: { name: string; steps: Step[] } | null;
  relatedTools: string[];
};

type PostSummary = {
  slug: string;
  title: string;
  date: string | null;
  category: string;
  author: string;
  draft: boolean;
  featured: boolean;
  words: number;
};

const today = () => new Date().toISOString().slice(0, 10);

function emptyPost(): Frontmatter {
  return {
    title: "",
    slug: "",
    description: "",
    date: today(),
    updated: "",
    author: "",
    category: CATEGORIES[0],
    tags: [],
    cover: { path: "", alt: "", width: 1200, height: 630 },
    draft: true,
    featured: false,
    faq: [],
    howTo: null,
    relatedTools: [],
  };
}

/* ------------------------------------------------------------------ atoms */

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
        {label}
      </span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="mt-1 block text-[0.75rem] text-muted">{hint}</span>}
    </label>
  );
}

const inputClass =
  "w-full rounded-lg border border-edge bg-night px-3 py-2 text-[0.9375rem] text-bright outline-none focus:border-violet";

function Btn({
  children,
  onClick,
  tone = "quiet",
  type = "button",
  disabled,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  tone?: "primary" | "quiet" | "danger";
  type?: "button" | "submit";
  disabled?: boolean;
}) {
  const tones = {
    primary: "bg-bright text-night hover:scale-[1.02]",
    quiet: "border border-edge text-dim hover:text-bright",
    danger: "border border-coral text-coral hover:bg-coral-dim",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center rounded-full px-4 py-2 text-[0.875rem] font-semibold transition-all disabled:opacity-40 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------- dashboard */

export default function Dashboard() {
  const [posts, setPosts] = useState<PostSummary[]>([]);
  const [authors, setAuthors] = useState<{ slug: string; name: string }[]>([]);
  const [fm, setFm] = useState<Frontmatter>(emptyPost);
  const [body, setBody] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [online, setOnline] = useState<boolean | null>(null);
  const [slugLocked, setSlugLocked] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [showPreview, setShowPreview] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);

  const set = useCallback(<K extends keyof Frontmatter>(k: K, v: Frontmatter[K]) => {
    setFm((p) => ({ ...p, [k]: v }));
  }, []);

  /* Reloading is a bumped counter rather than a called function, so every
     setState lands in a promise callback the effect owns. `cancelled` matters
     for more than tidiness: without it a slow first response can arrive after
     a save and overwrite the fresher list. */
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(`${API}/api/posts`).then((r) => r.json()),
      fetch(`${API}/api/meta`).then((r) => r.json()),
    ])
      .then(([p, m]) => {
        if (cancelled) return;
        setPosts(Array.isArray(p) ? p : []);
        setAuthors(m.authors ?? []);
        setOnline(true);
      })
      .catch(() => {
        if (!cancelled) setOnline(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const load = useCallback(async (slug: string) => {
    setStatus("Loading…");
    try {
      const r = await fetch(`${API}/api/posts/${slug}`);
      if (!r.ok) throw new Error((await r.json()).error);
      const data = await r.json();
      const base = emptyPost();
      const d = data.frontmatter ?? {};
      setFm({
        ...base,
        ...d,
        updated: d.updated ?? "",
        tags: Array.isArray(d.tags) ? d.tags : [],
        cover: { ...base.cover, ...(d.cover ?? {}) },
        faq: Array.isArray(d.faq) ? d.faq : [],
        howTo: d.howTo ?? null,
        relatedTools: Array.isArray(d.relatedTools) ? d.relatedTools : [],
        draft: d.draft === true,
        featured: d.featured === true,
      });
      setBody(data.body ?? "");
      setOpen(slug);
      setSlugLocked(true);
      setStatus("");
    } catch (e) {
      setStatus(`Could not load: ${(e as Error).message}`);
    }
  }, []);

  const save = useCallback(async () => {
    if (!fm.slug) {
      setStatus("A slug is required.");
      return;
    }
    setStatus("Saving…");
    // Optional fields are omitted entirely rather than written as empty
    // values: build-time validation rejects an empty "updated" or a howTo
    // with no steps, and an empty key in the YAML is noise either way.
    const payload: Record<string, unknown> = {
      title: fm.title,
      slug: fm.slug,
      description: fm.description,
      date: fm.date,
      author: fm.author,
      category: fm.category,
      tags: fm.tags,
      cover: fm.cover,
      draft: fm.draft,
      featured: fm.featured,
    };
    if (fm.updated) payload.updated = fm.updated;
    if (fm.faq.length) payload.faq = fm.faq;
    if (fm.howTo && fm.howTo.steps.length) payload.howTo = fm.howTo;
    if (fm.relatedTools.length) payload.relatedTools = fm.relatedTools;

    try {
      const r = await fetch(`${API}/api/posts/${fm.slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frontmatter: payload, body }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      setOpen(fm.slug);
      setSlugLocked(true);
      setStatus(`Saved ${fm.slug}.mdx (${data.bytes} bytes)`);
      refresh();
    } catch (e) {
      setStatus(`Save failed: ${(e as Error).message}`);
    }
  }, [fm, body, refresh]);

  const remove = useCallback(async () => {
    if (!open) return;
    if (!window.confirm(`Delete ${open}.mdx? This cannot be undone from here.`)) return;
    try {
      const r = await fetch(`${API}/api/posts/${open}`, { method: "DELETE" });
      if (!r.ok) throw new Error((await r.json()).error);
      setStatus(`Deleted ${open}.mdx`);
      setFm(emptyPost());
      setBody("");
      setOpen(null);
      setSlugLocked(false);
      refresh();
    } catch (e) {
      setStatus(`Delete failed: ${(e as Error).message}`);
    }
  }, [open, refresh]);

  const upload = useCallback(async (file: File) => {
    setStatus(`Uploading ${file.name}…`);
    try {
      const r = await fetch(`${API}/api/upload?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      setFm((p) => ({ ...p, cover: { ...p.cover, path: data.path } }));
      setStatus(`Uploaded to ${data.path}`);
    } catch (e) {
      setStatus(`Upload failed: ${(e as Error).message}`);
    }
  }, []);

  const preview = useMemo(() => renderPreview(body), [body]);
  const draftForSeo = useMemo(
    () => ({
      title: fm.title,
      description: fm.description,
      slug: fm.slug,
      body,
      keyword: keyword || undefined,
    }),
    [fm.title, fm.description, fm.slug, body, keyword],
  );

  const addTag = () => {
    const t = tagDraft.trim();
    if (t && !fm.tags.includes(t)) set("tags", [...fm.tags, t]);
    setTagDraft("");
  };

  return (
    <div className="mx-auto w-full max-w-[1400px] px-5 py-10 sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-edge pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-bright">
            Content admin
          </h1>
          <p className="mt-1 text-[0.875rem] text-muted">
            Local only. Writes <code>src/content/blog/</code> through{" "}
            <code>{API}</code>. Never deployed.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[0.8125rem] ${
              online === false ? "bg-coral-dim text-coral" : "bg-slab text-muted"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${online ? "bg-mint" : "bg-coral"}`}
            />
            {online === null ? "connecting" : online ? "server up" : "server down — run npm run admin"}
          </span>
          <Btn
            onClick={() => {
              setFm(emptyPost());
              setBody("");
              setOpen(null);
              setSlugLocked(false);
              setStatus("New draft");
            }}
          >
            New post
          </Btn>
        </div>
      </header>

      {status && (
        <p
          role="status"
          className="mt-4 rounded-lg border border-edge bg-slab px-4 py-2.5 text-[0.875rem] text-dim"
        >
          {status}
        </p>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-[240px_minmax(0,1fr)_320px]">
        {/* ---------------------------------------------------------- list */}
        <aside>
          <h2 className="font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
            Posts ({posts.length})
          </h2>
          <ul className="mt-3 space-y-1.5">
            {posts.map((p) => (
              <li key={p.slug}>
                <button
                  type="button"
                  onClick={() => void load(p.slug)}
                  className={`w-full rounded-lg px-3 py-2.5 text-left transition-colors ${
                    open === p.slug ? "bg-slab-2" : "hover:bg-slab"
                  }`}
                >
                  <span className="block text-[0.875rem] font-semibold leading-snug text-bright">
                    {p.title}
                  </span>
                  <span className="mt-1 flex items-center gap-2 text-[0.75rem] text-muted">
                    <span
                      className={`rounded-full px-1.5 py-0.5 ${
                        p.draft ? "bg-coral-dim text-coral" : "bg-violet-dim text-violet"
                      }`}
                    >
                      {p.draft ? "draft" : "live"}
                    </span>
                    {p.words} words
                  </span>
                </button>
              </li>
            ))}
            {posts.length === 0 && (
              <li className="text-[0.8125rem] text-muted">
                {online === false ? "Server not reachable." : "No posts yet."}
              </li>
            )}
          </ul>
        </aside>

        {/* --------------------------------------------------------- editor */}
        <div className="min-w-0 space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Title">
                <input
                  className={inputClass}
                  value={fm.title}
                  onChange={(e) => {
                    // The slug follows the title until someone edits the slug
                    // by hand or opens an existing post: renaming a published
                    // URL should take a deliberate act, not a typo in the
                    // headline. Derived here rather than in an effect so there
                    // is no second render to do it.
                    const title = e.target.value;
                    setFm((p) => ({
                      ...p,
                      title,
                      ...(slugLocked || open ? {} : { slug: slugify(title) }),
                    }));
                  }}
                />
              </Field>
            </div>

            <Field label="Slug" hint="Auto-generated from the title until you edit it.">
              <div className="flex gap-2">
                <input
                  className={inputClass}
                  value={fm.slug}
                  onChange={(e) => {
                    setSlugLocked(true);
                    set("slug", slugify(e.target.value));
                  }}
                />
                <Btn
                  onClick={() => {
                    setSlugLocked(false);
                    set("slug", slugify(fm.title));
                  }}
                >
                  Reset
                </Btn>
              </div>
            </Field>

            <Field label="Target keyword" hint="Used by the SEO panel only; not written to the file.">
              <input
                className={inputClass}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </Field>

            <div className="sm:col-span-2">
              <Field label="Meta description" hint="120–158 characters.">
                <textarea
                  className={`${inputClass} min-h-[72px] resize-y`}
                  value={fm.description}
                  onChange={(e) => set("description", e.target.value)}
                />
              </Field>
            </div>

            <Field label="Published">
              <input
                type="date"
                className={inputClass}
                value={fm.date}
                onChange={(e) => set("date", e.target.value)}
              />
            </Field>

            <Field label="Updated" hint="Leave empty until there is a real revision.">
              <input
                type="date"
                className={inputClass}
                value={fm.updated}
                onChange={(e) => set("updated", e.target.value)}
              />
            </Field>

            <Field label="Author">
              <select
                className={inputClass}
                value={fm.author}
                onChange={(e) => set("author", e.target.value)}
              >
                <option value="">— choose —</option>
                {authors.map((a) => (
                  <option key={a.slug} value={a.slug}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Category">
              <select
                className={inputClass}
                value={fm.category}
                onChange={(e) => set("category", e.target.value)}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>

            <div className="sm:col-span-2">
              <Field label="Tags">
                <div className="flex flex-wrap gap-2">
                  {fm.tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1.5 rounded-full bg-slab px-3 py-1.5 text-[0.8125rem] text-dim"
                    >
                      {t}
                      <button
                        type="button"
                        aria-label={`Remove tag ${t}`}
                        onClick={() => set("tags", fm.tags.filter((x) => x !== t))}
                        className="text-muted hover:text-coral"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    className="min-w-[140px] flex-1 rounded-lg border border-edge bg-night px-3 py-1.5 text-[0.8125rem] text-bright outline-none focus:border-violet"
                    placeholder="Add a tag, press Enter"
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addTag();
                      }
                    }}
                  />
                </div>
              </Field>
            </div>
          </div>

          {/* Cover */}
          <fieldset className="rounded-2xl border border-edge p-5">
            <legend className="px-2 font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
              Cover image
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Path">
                <input
                  className={inputClass}
                  value={fm.cover.path}
                  onChange={(e) => set("cover", { ...fm.cover, path: e.target.value })}
                />
              </Field>
              <Field label="Alt text" hint="Required. Describes the image, not the article.">
                <input
                  className={inputClass}
                  value={fm.cover.alt}
                  onChange={(e) => set("cover", { ...fm.cover, alt: e.target.value })}
                />
              </Field>
              <Field label="Width">
                <input
                  type="number"
                  className={inputClass}
                  value={fm.cover.width}
                  onChange={(e) =>
                    set("cover", { ...fm.cover, width: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="Height">
                <input
                  type="number"
                  className={inputClass}
                  value={fm.cover.height}
                  onChange={(e) =>
                    set("cover", { ...fm.cover, height: Number(e.target.value) })
                  }
                />
              </Field>
            </div>
            <div className="mt-4 flex items-center gap-3">
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void upload(f);
                  e.target.value = "";
                }}
              />
              <Btn onClick={() => fileInput.current?.click()}>Upload into /public/blog/</Btn>
              {fm.cover.path && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={fm.cover.path}
                  alt=""
                  width={120}
                  height={63}
                  className="h-[63px] w-[120px] rounded-lg border border-edge object-cover"
                />
              )}
            </div>
          </fieldset>

          {/* Flags + tools */}
          <div className="grid gap-4 sm:grid-cols-2">
            <fieldset className="rounded-2xl border border-edge p-5">
              <legend className="px-2 font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
                State
              </legend>
              <label className="flex items-center gap-2 text-[0.9375rem] text-dim">
                <input
                  type="checkbox"
                  checked={fm.draft}
                  onChange={(e) => set("draft", e.target.checked)}
                />
                Draft — excluded from the production build
              </label>
              <label className="mt-3 flex items-center gap-2 text-[0.9375rem] text-dim">
                <input
                  type="checkbox"
                  checked={fm.featured}
                  onChange={(e) => set("featured", e.target.checked)}
                />
                Featured on /blog/
              </label>
            </fieldset>

            <fieldset className="rounded-2xl border border-edge p-5">
              <legend className="px-2 font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
                Related tools
              </legend>
              <div className="max-h-[160px] overflow-y-auto pr-1">
                {TOOLS.map((t) => (
                  <label
                    key={t.path}
                    className="flex items-start gap-2 py-1 text-[0.8125rem] text-dim"
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={fm.relatedTools.includes(t.path)}
                      onChange={(e) =>
                        set(
                          "relatedTools",
                          e.target.checked
                            ? [...fm.relatedTools, t.path]
                            : fm.relatedTools.filter((p) => p !== t.path),
                        )
                      }
                    />
                    <span>
                      {t.name} <span className="text-muted">{t.path}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          {/* FAQ repeater */}
          <fieldset className="rounded-2xl border border-edge p-5">
            <legend className="px-2 font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
              FAQ — emits FAQPage structured data
            </legend>
            {fm.faq.map((item, i) => (
              <div key={i} className="mb-3 grid gap-2 border-b border-edge pb-3">
                <input
                  className={inputClass}
                  placeholder="Question"
                  value={item.q}
                  onChange={(e) =>
                    set("faq", fm.faq.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))
                  }
                />
                <textarea
                  className={`${inputClass} min-h-[60px]`}
                  placeholder="Answer"
                  value={item.a}
                  onChange={(e) =>
                    set("faq", fm.faq.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))
                  }
                />
                <div>
                  <Btn tone="danger" onClick={() => set("faq", fm.faq.filter((_, j) => j !== i))}>
                    Remove
                  </Btn>
                </div>
              </div>
            ))}
            <Btn onClick={() => set("faq", [...fm.faq, { q: "", a: "" }])}>Add question</Btn>
          </fieldset>

          {/* HowTo repeater */}
          <fieldset className="rounded-2xl border border-edge p-5">
            <legend className="px-2 font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
              HowTo — emits HowTo structured data
            </legend>
            {fm.howTo ? (
              <>
                <Field label="Name">
                  <input
                    className={inputClass}
                    value={fm.howTo.name}
                    onChange={(e) =>
                      set("howTo", { ...fm.howTo!, name: e.target.value })
                    }
                  />
                </Field>
                <div className="mt-3 space-y-3">
                  {fm.howTo.steps.map((s, i) => (
                    <div key={i} className="grid gap-2 border-b border-edge pb-3">
                      <input
                        className={inputClass}
                        placeholder={`Step ${i + 1} name`}
                        value={s.name}
                        onChange={(e) =>
                          set("howTo", {
                            ...fm.howTo!,
                            steps: fm.howTo!.steps.map((x, j) =>
                              j === i ? { ...x, name: e.target.value } : x,
                            ),
                          })
                        }
                      />
                      <textarea
                        className={`${inputClass} min-h-[56px]`}
                        placeholder="What the reader does"
                        value={s.text}
                        onChange={(e) =>
                          set("howTo", {
                            ...fm.howTo!,
                            steps: fm.howTo!.steps.map((x, j) =>
                              j === i ? { ...x, text: e.target.value } : x,
                            ),
                          })
                        }
                      />
                      <div>
                        <Btn
                          tone="danger"
                          onClick={() =>
                            set("howTo", {
                              ...fm.howTo!,
                              steps: fm.howTo!.steps.filter((_, j) => j !== i),
                            })
                          }
                        >
                          Remove step
                        </Btn>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <Btn
                    onClick={() =>
                      set("howTo", {
                        ...fm.howTo!,
                        steps: [...fm.howTo!.steps, { name: "", text: "" }],
                      })
                    }
                  >
                    Add step
                  </Btn>
                  <Btn tone="danger" onClick={() => set("howTo", null)}>
                    Remove HowTo
                  </Btn>
                </div>
              </>
            ) : (
              <Btn onClick={() => set("howTo", { name: fm.title, steps: [] })}>
                Add a HowTo
              </Btn>
            )}
          </fieldset>

          {/* Body */}
          <div>
            <div className="flex items-center justify-between">
              <span className="font-display text-[0.75rem] font-bold uppercase tracking-wide text-muted">
                Body (MDX, without the frontmatter)
              </span>
              <label className="flex items-center gap-2 text-[0.8125rem] text-muted">
                <input
                  type="checkbox"
                  checked={showPreview}
                  onChange={(e) => setShowPreview(e.target.checked)}
                />
                Live preview
              </label>
            </div>
            <div className={`mt-2 grid gap-4 ${showPreview ? "lg:grid-cols-2" : ""}`}>
              <textarea
                className={`${inputClass} min-h-[480px] resize-y font-mono text-[0.8125rem] leading-relaxed`}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                spellCheck
              />
              {showPreview && (
                <div
                  className="epv-prose max-h-[480px] overflow-y-auto rounded-lg border border-edge bg-night p-5"
                  dangerouslySetInnerHTML={{ __html: preview }}
                />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-edge pt-5">
            <Btn tone="primary" onClick={() => void save()} disabled={online === false}>
              {open ? "Save changes" : "Create post"}
            </Btn>
            {open && (
              <Btn tone="danger" onClick={() => void remove()}>
                Delete
              </Btn>
            )}
            {fm.slug && (
              <a
                href={`/blog/${fm.slug}/`}
                target="_blank"
                rel="noreferrer"
                className="text-[0.875rem] text-violet underline underline-offset-4"
              >
                Open /blog/{fm.slug}/
              </a>
            )}
          </div>
        </div>

        {/* ------------------------------------------------------ seo panel */}
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <SeoPanel draft={draftForSeo} />
        </aside>
      </div>
    </div>
  );
}
