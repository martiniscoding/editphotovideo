import Link from "next/link";
import HeroBackdrop from "./HeroBackdrop";
import { TOOLS as PHOTO_TOOLS } from "./photoTools";
import { TOOLS as VIDEO_TOOLS } from "./videoTools";

const TOOL_COUNT = PHOTO_TOOLS.length + VIDEO_TOOLS.length;

/**
 * The handful of tools people actually arrive wanting. They are looked up in
 * the same lists that drive /photo and /video, so a renamed tool or a moved
 * URL follows through to the home page instead of rotting here. Anything that
 * cannot be found, or is not built yet, simply drops out of the row.
 */
const FEATURED: Array<[list: "photo" | "video", id: string]> = [
  ["photo", "cutout"],
  ["video", "trim"],
  ["photo", "compress"],
  ["video", "captions"],
  ["photo", "crop"],
  ["photo", "heic"],
  ["photo", "blur"],
  ["photo", "resize"],
];

const FEATURED_TOOLS = FEATURED.flatMap(([list, id]) => {
  const tool = (list === "photo" ? PHOTO_TOOLS : VIDEO_TOOLS).find((t) => t.id === id);
  return tool?.href
    ? [{ id: tool.id, name: tool.name, href: tool.href, icon: tool.icon }]
    : [];
});

export default function Hero() {
  return (
    <section className="relative overflow-hidden">
      {/* The backdrop starts at the very top of the page: Nav is fixed and out
          of the flow, so the lamp, the halftone and the bubbles run behind the
          floating bar. The top padding below is what keeps the badge clear of
          it — roughly the bar's height plus the breathing room the hero had
          before. */}
      <HeroBackdrop />
      <div className="mx-auto w-full max-w-[1120px] px-5 pb-20 pt-28 sm:px-8 sm:pb-28 sm:pt-36">
        <div className="flex justify-center">
          <p className="inline-flex items-center gap-2.5 rounded-full bg-slab py-1.5 pl-1.5 pr-4 text-[0.875rem] text-dim ring-1 ring-edge">
            <span className="rounded-full bg-violet px-2.5 py-1 text-[0.6875rem] font-extrabold uppercase tracking-[0.08em] text-on-violet">
              New
            </span>
            Every tool, unlocked for everyone — no signup required
          </p>
        </div>

        <h1 className="mt-8 text-center font-display text-[clamp(2.75rem,7.8vw,5rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright">
          <span className="block">
            Edit
            {/* The highlight is a rotated slab behind the word, the way a marker
                lands: it reads as emphasis rather than as a button. */}
            <span className="relative ml-[0.3em] inline-block">
              <span
                aria-hidden="true"
                className="absolute inset-x-[-0.08em] inset-y-[-0.015em] -rotate-[1.4deg] rounded-[7px] bg-violet"
              />
              <span className="relative text-on-violet">anything.</span>
            </span>
          </span>
          <span className="mt-2.5 block">
            Pay{" "}
            <span className="relative inline-block text-coral">
              nothing.
              <svg
                aria-hidden="true"
                viewBox="0 0 300 22"
                preserveAspectRatio="none"
                className="absolute -bottom-[0.12em] left-[-2%] h-[0.22em] w-[104%] overflow-visible"
              >
                <path
                  d="M3 14C44 5 70 17 104 13s52-14 86-9 48 16 82 8"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeLinecap="round"
                />
              </svg>
            </span>
          </span>
        </h1>

        <p className="mx-auto mt-7 max-w-[54ch] text-center text-[1.0625rem] leading-[1.7] text-muted sm:text-[1.125rem]">
          Photos and videos, all in one place. Every tool is free, there&rsquo;s no
          account to make, and your files never leave your device. Drop
          something in and start.
        </p>

        <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link
            href="/photo/"
            className="group inline-flex w-full items-center justify-center gap-2.5 rounded-full bg-coral px-7 py-3.5 text-[1rem] font-bold text-on-coral transition-transform hover:scale-[1.03] sm:w-auto"
          >
            Start editing — it&rsquo;s free
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="transition-transform group-hover:translate-x-0.5">
              <path d="M2.5 8h11m0 0L9.4 3.9M13.5 8 9.4 12.1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>
          <a
            href="#features"
            className="inline-flex w-full items-center justify-center rounded-full bg-slab px-7 py-3.5 text-[1rem] font-bold text-bright ring-1 ring-edge transition-colors hover:bg-mist sm:w-auto"
          >
            See all {TOOL_COUNT} tools
          </a>
        </div>

        <div className="mt-12 sm:mt-14">
          <h2 className="text-center text-[0.9375rem] font-semibold text-dim">
            What most people come here to do
          </h2>
          <ul className="mx-auto mt-4 flex max-w-[52rem] flex-wrap items-center justify-center gap-2.5">
            {FEATURED_TOOLS.map((tool) => (
              <li key={tool.id}>
                <Link
                  href={tool.href}
                  className="group inline-flex items-center gap-2 rounded-full bg-slab py-2 pl-2.5 pr-4 text-[0.9375rem] font-semibold text-bright ring-1 ring-edge transition-colors hover:bg-mist hover:ring-line-strong"
                >
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-violet-dim text-violet [&>svg]:h-[17px] [&>svg]:w-[17px]">
                    {tool.icon}
                  </span>
                  {tool.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>

      </div>
    </section>
  );
}
