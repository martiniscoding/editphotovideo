import type { ReactNode } from "react";

type Tool = { name: string; blurb: string; icon: ReactNode };

const S = { stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

const PHOTO: Tool[] = [
  {
    name: "Crop & resize",
    blurb: "Any size, any aspect ratio, in one drag.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M5.5 1.5v13h13M1.5 5.5h13v13" {...S} />
      </svg>
    ),
  },
  {
    name: "Color & filters",
    blurb: "Light, color and one-tap looks.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M4 3v4m0 0v10m0-10h4M16 17v-4m0 0V3m0 10h-4" {...S} />
        <circle cx="4" cy="7" r="1.8" fill="currentColor" />
        <circle cx="16" cy="13" r="1.8" fill="currentColor" />
      </svg>
    ),
  },
  {
    name: "Blur & redact",
    blurb: "Mosaic a face, a number plate or a name.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <rect x="2.8" y="2.8" width="14.4" height="14.4" rx="3" {...S} />
        <path d="M6 10h2.6M11.4 10H14M6 13.2h4M10 6.8h4" {...S} />
      </svg>
    ),
  },
  {
    name: "Retouch",
    blurb: "Smooth, heal and clean up spots.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M10 2.2 11.8 7.2 16.8 9l-5 1.8L10 15.8 8.2 10.8 3.2 9l5-1.8z" fill="currentColor" />
      </svg>
    ),
  },
  {
    name: "Text & shapes",
    blurb: "Add words, arrows and callouts.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M4 4.5h12M10 4.5v11M7 15.5h6" {...S} />
      </svg>
    ),
  },
  {
    name: "Many photos at once",
    blurb: "Open a batch and edit them side by side.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <rect x="2.6" y="2.6" width="6.2" height="6.2" rx="1.6" {...S} />
        <rect x="11.2" y="2.6" width="6.2" height="6.2" rx="1.6" {...S} />
        <rect x="2.6" y="11.2" width="6.2" height="6.2" rx="1.6" {...S} />
        <rect x="11.2" y="11.2" width="6.2" height="6.2" rx="1.6" {...S} />
      </svg>
    ),
  },
];

const VIDEO: Tool[] = [
  {
    name: "Crop & reframe",
    blurb: "Any ratio, live handles, full size out.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M5.5 1.5v13h13M1.5 5.5h13v13" {...S} />
      </svg>
    ),
  },
  {
    name: "Trim & cut",
    blurb: "Keep the good bits, drop the rest.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <circle cx="5" cy="5" r="2.4" {...S} />
        <circle cx="5" cy="15" r="2.4" {...S} />
        <path d="M7 6.6 17.5 15M17.5 5 7 13.4" {...S} />
      </svg>
    ),
  },
  {
    name: "Merge clips",
    blurb: "Join clips into one video.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M10 2.4 18 6.4l-8 4-8-4z" {...S} />
        <path d="M2 10.4 10 14.4l8-4M2 14.2 10 18.2l8-4" {...S} />
      </svg>
    ),
  },
  {
    name: "Subtitles",
    blurb: "Add captions people can read.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <rect x="2" y="4" width="16" height="12" rx="2.2" {...S} />
        <path d="M5.4 12.2h3.2M11 12.2h3.6" {...S} />
      </svg>
    ),
  },
  {
    name: "Music & audio",
    blurb: "Add a track, adjust volume, fade.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M7.4 14.6V4.8l8-1.6v9.6" {...S} />
        <circle cx="5.4" cy="14.8" r="2.2" {...S} />
        <circle cx="13.4" cy="12.8" r="2.2" {...S} />
      </svg>
    ),
  },
  {
    name: "Speed control",
    blurb: "Slow-mo or fast-forward any part.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <circle cx="10" cy="10" r="7.6" {...S} />
        <path d="M10 6.4V10l2.8 1.8" {...S} />
      </svg>
    ),
  },
  {
    name: "Improve quality",
    blurb: "Clean up a soft clip, export it bigger.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="m10 1.8 1.9 4.3 4.3 1.9-4.3 1.9L10 14.2 8.1 9.9 3.8 8l4.3-1.9z" {...S} />
        <path d="M15.5 13.5 16.3 15l1.5.8-1.5.8-.8 1.5-.8-1.5-1.5-.8 1.5-.8z" {...S} />
      </svg>
    ),
  },
  {
    name: "Export",
    blurb: "Download your finished video.",
    icon: (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
        <path d="M10 2.6v9.2m0 0L6.2 8M10 11.8 13.8 8M3.4 16.4h13.2" {...S} />
      </svg>
    ),
  },
];

function ToolCard({
  title,
  tone,
  tools,
}: {
  title: string;
  tone: "photo" | "video";
  tools: Tool[];
}) {
  const violet = tone === "photo";
  return (
    <div className="rounded-[20px] bg-slab p-6 ring-1 ring-edge sm:p-8">
      <div className="flex items-center justify-between gap-4">
        <h3 className="font-display text-[1.5rem] font-extrabold tracking-[-0.025em] text-bright">
          {title}
        </h3>
        <span
          className={`shrink-0 rounded-full px-3 py-1.5 text-[0.75rem] font-semibold ${
            violet ? "bg-violet text-on-violet" : "bg-coral text-on-coral"
          }`}
        >
          {tools.length} tools · all free
        </span>
      </div>

      <ul className="mt-7 grid gap-x-7 gap-y-7 sm:grid-cols-2">
        {tools.map((t) => (
          <li key={t.name} className="flex gap-3.5">
            <span
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-[11px] ${
                violet ? "bg-violet-dim text-violet" : "bg-coral-dim text-coral"
              }`}
            >
              {t.icon}
            </span>
            <span className="min-w-0">
              <span className="block font-display text-[1rem] font-bold tracking-[-0.01em] text-bright">
                {t.name}
              </span>
              <span className="mt-1 block text-[0.875rem] leading-[1.6] text-muted">
                {t.blurb}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Capabilities() {
  return (
    <section id="features" aria-labelledby="features-heading" className="scroll-mt-20">
      <div className="mx-auto w-full max-w-[1280px] px-5 py-20 sm:px-8 sm:py-24">
        <p className="font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.14em] text-coral">
          Everything included
        </p>
        <h2
          id="features-heading"
          className="mt-4 font-display text-[clamp(2rem,4.6vw,3.25rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright"
        >
          Every tool. Zero paywalls.
        </h2>
        <p className="mt-4 max-w-[76ch] text-[1.0625rem] leading-[1.65] text-muted">
          The stuff other editors lock behind a plan is just… here. Use as much as you like.
        </p>

        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          <ToolCard title="For photos" tone="photo" tools={PHOTO} />
          <ToolCard title="For videos" tone="video" tools={VIDEO} />
        </div>
      </div>
    </section>
  );
}
