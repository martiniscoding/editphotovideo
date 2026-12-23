#!/usr/bin/env node
/* `npm run admin` — starts the dev server and the authoring file server
   together, from one process, with no extra dependency.

   `concurrently` would do this too, but it is a dependency bought for ten
   lines of child_process, and this way the shutdown semantics are explicit:
   if either child dies, the other is killed, so Ctrl-C never leaves a
   file-writing server running in the background. */

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DEV_PORT = process.env.EPV_DEV_PORT ?? "3000";
const ADMIN_PORT = process.env.EPV_ADMIN_PORT ?? "4873";

const env = { ...process.env, EPV_DEV_PORT: DEV_PORT, EPV_ADMIN_PORT: ADMIN_PORT };

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 300).unref();
}

function start(name, command, args) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.log(`\n[admin] ${name} exited (${signal ?? code}); stopping the other process.`);
    shutdown(typeof code === "number" ? code : 1);
  });
  children.push({ name, child });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

start("admin-server", process.execPath, [path.join(ROOT, "scripts", "admin-server.mjs")]);
start("next dev", "npx", ["next", "dev", "--port", DEV_PORT]);

console.log(
  `\n[admin] dashboard: http://localhost:${DEV_PORT}/admin/   api: http://127.0.0.1:${ADMIN_PORT}\n`,
);
