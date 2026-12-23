/* Honest <lastmod> values.

   The old sitemap stamped `new Date()` on every URL on every build, which told
   Google that all eighteen pages changed every time anything was deployed.
   Google's response to a sitemap whose lastmod is always "now" is to stop
   believing lastmod at all, which costs exactly the recrawl signal the field
   exists to give.

   So: for a page whose content is a source file, the truth is the last commit
   that touched that file. Git is available in CI and on a laptop; when it is
   not (a tarball deploy, a shallow clone with no history for the path), the
   file's mtime is the fallback, and the build carries on. */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const cache = new Map<string, Date>();

let gitAvailable: boolean | null = null;

function hasGit(): boolean {
  if (gitAvailable !== null) return gitAvailable;
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "ignore"],
    });
    gitAvailable = true;
  } catch {
    gitAvailable = false;
  }
  return gitAvailable;
}

/**
 * Last commit date for `file`, falling back to its mtime.
 * `file` may be absolute or relative to the repo root.
 */
export function gitLastModified(file: string): Date {
  const abs = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  const hit = cache.get(abs);
  if (hit) return hit;

  let when: Date | null = null;

  if (hasGit()) {
    try {
      const out = execFileSync(
        "git",
        ["log", "-1", "--format=%cI", "--", abs],
        { cwd: process.cwd(), stdio: ["ignore", "pipe", "ignore"] },
      )
        .toString()
        .trim();
      // Empty output means the file is untracked or the clone has no history
      // for it — not an error, just no answer.
      if (out) when = new Date(out);
    } catch {
      /* fall through to mtime */
    }
  }

  if (!when || Number.isNaN(when.getTime())) {
    try {
      when = fs.statSync(abs).mtime;
    } catch {
      when = new Date();
    }
  }

  cache.set(abs, when);
  return when;
}

/** The newest lastmod across several source files — for an index page. */
export function newestOf(dates: Date[]): Date {
  return dates.reduce(
    (a, b) => (b.getTime() > a.getTime() ? b : a),
    new Date(0),
  );
}
