#!/usr/bin/env node
/* The authoring backend.

   This is the only part of the project that writes files, and the only part
   that is not meant to exist in production. It is a plain node:http server
   bound to 127.0.0.1 — not 0.0.0.0 — so nothing outside this machine can
   reach it even on a shared network.

   Threat model, stated plainly: a localhost HTTP server is reachable by any
   page the browser has open, so two defences are not optional.

     1. Every path from the client is resolved and checked to be inside its
        allowed directory. A slug of "../../../etc/passwd" resolves outside
        src/content/blog and is rejected, not sanitised and retried.
     2. Every request must carry an Origin header belonging to the dev server.
        Without this, any site you happen to be visiting could POST to
        127.0.0.1 and rewrite your articles.

   Ports are fixed rather than discovered, so the Origin allowlist can be
   exact. */

import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLOG_DIR = path.join(ROOT, "src", "content", "blog");
const IMAGE_DIR = path.join(ROOT, "public", "blog");

const ADMIN_PORT = Number(process.env.EPV_ADMIN_PORT ?? 4873);
const DEV_PORT = Number(process.env.EPV_DEV_PORT ?? 3000);

const ALLOWED_ORIGINS = new Set([
  `http://localhost:${DEV_PORT}`,
  `http://127.0.0.1:${DEV_PORT}`,
]);

const MAX_BODY = 12 * 1024 * 1024; // a cover image, not a video
/* No .svg. An SVG is a document, not an image: served same-origin from
   public/ it is one direct navigation away from running script in the site's
   own origin, and unlike everything else in this list it ships to production.
   Every other entry here is inert. */
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif"]);

/* The same counter src/lib/content.ts and the SEO panel use. Splitting the
   raw MDX on whitespace counted markdown syntax as words and reported 1223
   where the article page said 1195 — two numbers for one article, and the one
   the author sees while writing was not the one on the page. */
function countWords(body) {
  const plain = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/[*_`>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain ? plain.split(" ").length : 0;
}

/* ------------------------------------------------------------------ paths */

function escapes(base, target) {
  // path.relative is the reliable form: a plain startsWith would accept
  // "/src/content/blog-backup" as being inside "/src/content/blog".
  const rel = path.relative(base, target);
  return rel === "" || rel.startsWith("..") || path.isAbsolute(rel);
}

/* Resolve `name` inside `dir`, or throw.

   Lexical containment alone is not enough: path.resolve collapses "..", but
   it knows nothing about symlinks, so a link at src/content/blog/leak.mdx ->
   ../../../package.json passes every string check and then reads — or writes —
   outside the repo. The fix is to resolve the real paths and re-check.

   The file itself may legitimately not exist yet (creating a post), so the
   realpath is taken on the parent directory, which must exist; when the file
   does exist, it is checked too, which is what catches the symlink. */
function safeJoin(dir, name) {
  const base = fs.realpathSync(path.resolve(dir));
  const resolved = path.resolve(base, name);

  const fail = () => {
    throw Object.assign(
      new Error(`Path escapes ${path.basename(base)}: ${name}`),
      { status: 400 },
    );
  };

  if (escapes(base, resolved)) fail();

  let realParent;
  try {
    realParent = fs.realpathSync(path.dirname(resolved));
  } catch {
    fail(); // the parent does not exist: nothing legitimate to write into
  }
  if (realParent !== base && escapes(base, realParent)) fail();

  if (fs.existsSync(resolved)) {
    const realFile = fs.realpathSync(resolved);
    if (escapes(base, realFile)) fail();
  }

  return resolved;
}

function assertSlug(slug) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw Object.assign(
      new Error(`Bad slug "${slug}": lower-case words joined by single hyphens.`),
      { status: 400 },
    );
  }
  return slug;
}

/* ------------------------------------------------------------------- http */

function send(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,PUT,POST,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  /* Required on every method, GET included. The old exemption for a missing
     Origin was meant for curl, but it also covers anything that can issue a
     no-Origin GET, and these GETs disclose article content and paths. For
     curl, send the header:

       curl -H 'Origin: http://localhost:3000' http://127.0.0.1:4873/api/posts
  */
  if (!origin || !ALLOWED_ORIGINS.has(origin)) {
    throw Object.assign(
      new Error(
        `Origin "${origin ?? "(none)"}" is not allowed. Open the dashboard at http://localhost:${DEV_PORT}/admin/.`,
      ),
      { status: 403 },
    );
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw Object.assign(new Error("Body is not valid JSON"), { status: 400 });
  }
}

/* --------------------------------------------------------------- handlers */

async function listPosts() {
  await fsp.mkdir(BLOG_DIR, { recursive: true });
  const files = (await fsp.readdir(BLOG_DIR)).filter((f) => f.endsWith(".mdx"));
  const posts = [];
  for (const f of files) {
    const { data, content } = matter(await fsp.readFile(path.join(BLOG_DIR, f), "utf8"));
    posts.push({
      slug: data.slug ?? f.replace(/\.mdx$/, ""),
      file: f,
      title: data.title ?? "(untitled)",
      description: data.description ?? "",
      date: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : (data.date ?? null),
      category: data.category ?? "",
      author: data.author ?? "",
      draft: data.draft === true,
      featured: data.featured === true,
      words: countWords(content),
    });
  }
  posts.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
  return posts;
}

async function readPost(slug) {
  const file = safeJoin(BLOG_DIR, `${assertSlug(slug)}.mdx`);
  const raw = await fsp.readFile(file, "utf8").catch(() => null);
  if (raw === null) throw Object.assign(new Error("No such post"), { status: 404 });
  const { data, content } = matter(raw);
  // YAML gives back Date objects; the form inputs want "YYYY-MM-DD".
  for (const k of ["date", "updated"]) {
    if (data[k] instanceof Date) data[k] = data[k].toISOString().slice(0, 10);
  }
  return { slug, frontmatter: data, body: content.replace(/^\n+/, "") };
}

async function writePost(slug, payload) {
  assertSlug(slug);
  const fm = payload?.frontmatter;
  const body = typeof payload?.body === "string" ? payload.body : "";
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) {
    throw Object.assign(new Error("frontmatter object is required"), { status: 400 });
  }
  if (fm.slug !== slug) {
    throw Object.assign(
      new Error(`frontmatter.slug ("${fm.slug}") must match the URL slug ("${slug}")`),
      { status: 400 },
    );
  }

  const file = safeJoin(BLOG_DIR, `${slug}.mdx`);
  await fsp.mkdir(BLOG_DIR, { recursive: true });
  // matter.stringify writes the YAML block. The build still validates it in
  // src/lib/content.ts — this is convenience, not the gate.
  const out = matter.stringify(`\n${body.replace(/^\n+/, "")}`, fm);
  await fsp.writeFile(file, out, "utf8");
  return { ok: true, slug, bytes: Buffer.byteLength(out) };
}

async function deletePost(slug) {
  const file = safeJoin(BLOG_DIR, `${assertSlug(slug)}.mdx`);
  await fsp.rm(file, { force: true });
  return { ok: true, slug };
}

async function uploadImage(req, url) {
  const name = url.searchParams.get("name") ?? "";
  const ext = path.extname(name).toLowerCase();
  if (!IMAGE_EXT.has(ext)) {
    throw Object.assign(
      new Error(`Unsupported type "${ext}". Allowed: ${[...IMAGE_EXT].join(", ")}`),
      { status: 400 },
    );
  }
  // The filename is rebuilt from scratch rather than any part of it trusted.
  const stem =
    path
      .basename(name, ext)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "image";

  await fsp.mkdir(IMAGE_DIR, { recursive: true });
  let file = safeJoin(IMAGE_DIR, `${stem}${ext}`);
  let n = 2;
  while (fs.existsSync(file)) {
    file = safeJoin(IMAGE_DIR, `${stem}-${n}${ext}`);
    n += 1;
  }

  const buf = await readBody(req);
  if (buf.length === 0) throw Object.assign(new Error("Empty upload"), { status: 400 });
  /* "wx" fails if the path exists in any form, a dangling symlink included —
     writeFile would have followed that link and written wherever it pointed.
     The loop above already guarantees a free name, so a collision here means
     something was placed in the way and the write should not happen. */
  const handle = await fsp.open(file, "wx");
  try {
    await handle.write(buf);
  } finally {
    await handle.close();
  }
  return { ok: true, path: `/blog/${path.basename(file)}`, bytes: buf.length };
}

async function meta() {
  const authors = JSON.parse(
    await fsp.readFile(path.join(ROOT, "src", "content", "authors.json"), "utf8"),
  );
  return { authors: authors.map((a) => ({ slug: a.slug, name: a.name })) };
}

/* ----------------------------------------------------------------- router */

const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url ?? "/", `http://127.0.0.1:${ADMIN_PORT}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    checkOrigin(req);

    if (parts[0] !== "api") {
      send(res, 404, { error: "Not found" });
      return;
    }

    if (parts[1] === "health" && req.method === "GET") {
      send(res, 200, { ok: true, blogDir: path.relative(ROOT, BLOG_DIR) });
      return;
    }

    if (parts[1] === "meta" && req.method === "GET") {
      send(res, 200, await meta());
      return;
    }

    if (parts[1] === "posts") {
      const slug = parts[2];
      if (!slug) {
        if (req.method === "GET") {
          send(res, 200, await listPosts());
          return;
        }
        send(res, 405, { error: "Use PUT /api/posts/:slug to create" });
        return;
      }
      if (req.method === "GET") {
        send(res, 200, await readPost(slug));
        return;
      }
      // PUT creates and updates alike: the file either exists or it does not,
      // and the client does not need two verbs for one intent.
      if (req.method === "PUT" || req.method === "POST") {
        send(res, 200, await writePost(slug, await readJson(req)));
        return;
      }
      if (req.method === "DELETE") {
        send(res, 200, await deletePost(slug));
        return;
      }
      send(res, 405, { error: `${req.method} not allowed here` });
      return;
    }

    if (parts[1] === "upload" && req.method === "POST") {
      send(res, 200, await uploadImage(req, url));
      return;
    }

    send(res, 404, { error: "Not found" });
  } catch (err) {
    const status = err?.status ?? 500;
    if (status >= 500) console.error("admin-server:", err);
    send(res, status, { error: err?.message ?? "Server error" });
  }
});

// 127.0.0.1 explicitly: binding 0.0.0.0 would expose a file-writing API to
// every device on whatever network this machine has joined.
server.listen(ADMIN_PORT, "127.0.0.1", () => {
  console.log(
    `admin-server: http://127.0.0.1:${ADMIN_PORT} — writes ${path.relative(ROOT, BLOG_DIR)}, accepts Origin :${DEV_PORT}`,
  );
});
