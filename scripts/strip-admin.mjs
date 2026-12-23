#!/usr/bin/env node
/* Verifies that the authoring dashboard is absent from the deployable output.

   This used to be a cleanup step that deleted out/_next/static/chunks/app/admin
   — the path webpack would have used. Turbopack names chunks by content hash
   at the chunks/ root, so that path never existed, nothing matched, and the
   script printed "removed admin" and exited 0 while a 28 KB bundle containing
   the SEO panel, the tool table and http://127.0.0.1:4873 shipped to
   production. A strip script that cannot fail is not a strip script.

   The route is now kept out of the build at the source: src/app/admin is
   page.admin.tsx, and that suffix is only in `pageExtensions` outside a
   production build (see next.config.ts), so no admin chunk is produced in the
   first place.

   What remains here is the check. It greps the whole of out/ for markers that
   only the dashboard carries, deletes anything that matches, then re-scans and
   exits non-zero if a single byte survives. */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out");

if (!fs.existsSync(OUT)) {
  console.error("strip-admin: no out/ directory — did next build run?");
  process.exit(1);
}

/* Strings that appear in the dashboard bundle and nowhere else on the site.
   NEXT_PUBLIC_EPV_ADMIN_PORT is inlined by the bundler wherever the admin API
   base is built, and "/api/posts" is the authoring endpoint — the public site
   has no API at all. */
const MARKERS = ["NEXT_PUBLIC_EPV_ADMIN_PORT", "127.0.0.1:4873", "/api/posts", "Content admin"];

/** Every file under `dir`, recursively. */
function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

/** Files whose bytes contain any marker, plus anything under an /admin path. */
function findAdminArtefacts() {
  const hits = [];
  for (const file of walk(OUT)) {
    const rel = path.relative(OUT, file);
    if (rel === "admin" || rel.startsWith(`admin${path.sep}`)) {
      hits.push(rel);
      continue;
    }
    // Only text-ish payloads can carry the markers; skip the large binaries
    // (model weights, wasm) so this stays fast.
    if (!/\.(js|mjs|cjs|html|txt|json|rsc|map|css)$/.test(file)) continue;
    let body;
    try {
      body = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (MARKERS.some((m) => body.includes(m))) hits.push(rel);
  }
  return hits;
}

const found = findAdminArtefacts();

for (const rel of found) {
  fs.rmSync(path.join(OUT, rel), { recursive: true, force: true });
}

// Re-scan. If the deletion did not take, or a marker lives somewhere the
// deletion could not reach, the build must fail rather than deploy.
const remaining = findAdminArtefacts();
if (remaining.length > 0) {
  console.error(
    `strip-admin: admin payload still present after cleanup:\n  ${remaining.join("\n  ")}`,
  );
  process.exit(1);
}

console.log(
  found.length
    ? `strip-admin: removed ${found.length} admin artefact(s): ${found.join(", ")} — re-scan clean.`
    : "strip-admin: verified — no admin route, chunk or marker in out/.",
);
