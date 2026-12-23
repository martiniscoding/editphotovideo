/* Layout checks against a running dev server.
 *
 *   npm run dev            # in one terminal
 *   npm run check:layout   # in another
 *
 * Not wired into `npm run build`: a deploy must not depend on a browser
 * being installed, and a layout check that can break a release is a layout
 * check people delete.
 *
 * ---------------------------------------------------------------------------
 * Why this exists, and why it does the two slightly odd things it does.
 *
 * Three separate checks passed today while the behaviour they described was
 * broken, and each one failed in the same direction: it confirmed the page
 * CONTAINED the right thing without confirming the thing WORKED from where a
 * visitor stands. The two assertions below are the residue of that.
 *
 * 1. It asserts a stylesheet actually loaded.
 *
 *    A page measured without its CSS has no layout to speak of: images sit at
 *    their natural width and everything "overflows". That looks exactly like a
 *    dramatic finding. It was caught once only because one page came back clean
 *    and another didn't, with no reason for the difference -- a uniformly wrong
 *    run would have been believed. So an unstyled page now fails loudly rather
 *    than passing as clean, or worse, reporting a bug that is not there.
 *
 * 2. It loads a photo into every tool page before measuring.
 *
 *    A tool page with nothing loaded is a different page: no canvas, no
 *    preview, no result panel, no action bar. Sweeping the empty state is
 *    close to worthless for these routes. The passport page was overflowing by
 *    230px -- enough to drag the layout viewport to 620 and shrink the type on
 *    every panel -- while an empty-state sweep reported it clean.
 *
 * 320px is in the list because an iPhone SE and a lot of inexpensive Android
 * phones are that wide, and this site is aimed partly at people filling in
 * Indian exam and passport forms, who are not on new hardware by default.
 */

const ORIGIN = process.env.ORIGIN ?? "http://localhost:3000";
const WIDTHS = [320, 390];
const HEIGHT = 640;

/* Routes with an upload, measured twice: empty, then with a photo loaded. */
const TOOL_ROUTES = [
  "/photo/compress/", "/photo/crop/", "/photo/resize/", "/photo/rotate/",
  "/photo/convert/", "/photo/metadata/", "/photo/palette/", "/photo/background/",
  "/photo/passport/", "/photo/enhance/", "/photo/filters/", "/photo/watermark/",
  "/photo/upscale/", "/photo/remove-background/", "/photo/add-text/",
  "/photo/annotate/", "/photo/blur-face/", "/photo/pdf/", "/photo/collage/",
  "/photo/heic-to-jpg/",
];

/* Routes with no loaded state: the empty state is the page. */
const STATIC_ROUTES = ["/", "/photo/", "/video/", "/photo/edit/", "/licences/"];

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.log(
    "check-layout: playwright is not installed, so nothing was checked.\n" +
      "  npm i -D playwright && npx playwright install chromium\n" +
      "Exiting 0 on purpose: an absent browser is not a layout failure.",
  );
  process.exit(0);
}

/* A plain JPEG, built here so the check carries no binary fixture. */
async function fixture(page) {
  const bytes = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 1200;
    c.height = 800;
    const x = c.getContext("2d");
    x.fillStyle = "#4488cc";
    x.fillRect(0, 0, 1200, 800);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return Buffer.from(bytes);
}

function measure() {
  const limit = document.documentElement.clientWidth;
  const culprits = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.right <= limit + 1) continue;
    // Report the innermost offender, not every ancestor containing it.
    const inner = [...el.children].some(
      (c) => c.getBoundingClientRect().right > limit + 1,
    );
    if (inner) continue;
    culprits.push(
      `<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 48)}">`,
    );
  }
  // The action the visitor came to press. `tone` already distinguished it from
  // the quiet "use another photo" sort of button; data-tone just makes that
  // visible from out here. Disabled counts: a disabled primary button is the
  // page telling someone what to do next, so it still has to be on screen.
  const primary = [...document.querySelectorAll('button[data-tone="primary"]')]
    .filter((b) => b.offsetParent !== null)[0] ?? null;
  const pr = primary?.getBoundingClientRect();

  // Scrolled to the foot of the page, is anything left underneath the pinned
  // bar? Checked across <main> AND the guides aside, because the aside is the
  // last thing on a tool page and the bar floats over whatever is there.
  const bar = document.querySelector(".fixed.bottom-0");
  const barTop = bar ? bar.getBoundingClientRect().top : Infinity;

  return {
    stylesheets: document.styleSheets.length,
    primaryLabel: primary ? (primary.innerText || "").trim().slice(0, 40) : null,
    // Measured against the first screen, with no scrolling done first.
    primaryOnScreen: primary ? pr.top < window.innerHeight && pr.bottom > 0 : null,
    primaryTop: primary ? Math.round(pr.top + window.scrollY) : null,
    barPosition: bar ? getComputedStyle(bar).position : null,
    barTop,
    // innerWidth, not the requested width: content that cannot shrink widens
    // the layout viewport itself, which is how a 560px canvas took a 390px
    // phone to 620 and shrank the type on every panel of the page.
    viewport: window.innerWidth,
    overflow:
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
    culprits: culprits.slice(0, 3),
  };
}

const browser = await chromium.launch();
const failures = [];
let checked = 0;
let photo = null;

for (const width of WIDTHS) {
  for (const route of [...STATIC_ROUTES, ...TOOL_ROUTES]) {
    const loadable = TOOL_ROUTES.includes(route);
    for (const withPhoto of loadable ? [false, true] : [false]) {
      const context = await browser.newContext({
        viewport: { width, height: HEIGHT },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

      const where = `${route} @${width}${withPhoto ? " +photo" : ""}`;
      try {
        const res = await page.goto(ORIGIN + route, { waitUntil: "networkidle" });
        if (res.status() !== 200) throw new Error(`HTTP ${res.status()}`);

        if (withPhoto) {
          photo ??= await fixture(page);
          await page.setInputFiles("input[type=file]", {
            name: "check.jpg",
            mimeType: "image/jpeg",
            buffer: photo,
          });
          await page.waitForTimeout(3000);
        }

        const m = await page.evaluate(measure);
        checked++;

        // Second look, from the foot of the page: what the bar covers is only
        // knowable once there is nothing left to scroll.
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(400);
        const covered = await page.evaluate(() => {
          const bar = document.querySelector(".fixed.bottom-0");
          if (!bar) return null;
          const top = bar.getBoundingClientRect().top;
          for (const el of document.querySelectorAll("main *, aside *")) {
            if (bar.contains(el) || el.children.length) continue;
            const r = el.getBoundingClientRect();
            if (r.height > 3 && (el.innerText || "").trim() && r.bottom > top + 0.5) {
              return (el.innerText || "").trim().slice(0, 40);
            }
          }
          return null;
        });

        if (m.stylesheets === 0) {
          failures.push(`${where}: no stylesheet loaded, so nothing here is a real measurement`);
        } else if (m.overflow !== 0) {
          failures.push(`${where}: overflows by ${m.overflow}px -- ${m.culprits.join(" ")}`);
        } else if (m.viewport !== width) {
          failures.push(
            `${where}: layout viewport widened to ${m.viewport}px, so the page is being zoomed out`,
          );
        } else if (errors.length) {
          failures.push(`${where}: ${errors[0]}`);
        } else if (withPhoto && m.primaryLabel && !m.primaryOnScreen) {
          failures.push(
            `${where}: "${m.primaryLabel}" is at y=${m.primaryTop} on a ${HEIGHT}px screen -- ` +
              `the action the visitor came for is off the first screen`,
          );
        } else if (covered) {
          failures.push(`${where}: the pinned bar covers "${covered}" at the foot of the page`);
        }
      } catch (e) {
        failures.push(`${where}: ${e.message.split("\n")[0]}`);
      }
      await context.close();
    }
  }
}

await browser.close();

if (failures.length) {
  console.error(`check-layout: ${failures.length} of ${checked} checks failed\n`);
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}
console.log(`check-layout: ${checked} checks clean at ${WIDTHS.join(" and ")}px`);
console.log("  stylesheet asserted per page; every tool route measured loaded as well as empty");
