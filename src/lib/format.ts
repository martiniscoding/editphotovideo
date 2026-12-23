/* Dates are formatted with a fixed locale and a fixed time zone on purpose:
   these pages are prerendered on a build machine and then compared against
   whatever React renders in the browser. Letting the runtime pick either one
   is how a hydration mismatch appears on a page with no interactivity. */

const FMT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "18 April 2026" */
export function formatDate(iso: string): string {
  return FMT.format(new Date(iso));
}

/** The value for <time datetime="…">: date only, no spurious precision. */
export function dateAttr(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}
