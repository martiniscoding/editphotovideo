"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Button, Note } from "../tools/ToolShell";
import { formatBytes } from "../../video/quality";

/**
 * The shared furniture for the single-task video pages under /video/<tool>.
 *
 * This is deliberately the same shape as `src/components/tools/ToolShell.tsx`,
 * which does the same job for the 21 photo tools — same header, same panels,
 * same pinned phone action bar, same words. The small pieces (Panel, Row,
 * Chips, Button, Note, Warn, Ok, Slider, TextInput) are imported straight from
 * there by each tool rather than copied, so there is one set of controls on
 * this site and not two.
 *
 * What is here is only what video needs and photos do not: a drop zone that
 * takes video, a source card that knows about duration and frame rate, a
 * progress row for a job that takes minutes rather than milliseconds, and the
 * finish line.
 *
 * Why these pages exist at all: /video used to be twelve tiles that all
 * deep-linked into the multi-track editor. The research says most arrivals
 * came to do exactly one thing — ezgif.com takes 6.2M visits a month at a 24%
 * bounce rate and 5.4 pages per visit, which is the signature of people who
 * arrive, succeed, and go and do another single thing. Dropping those people
 * into a timeline loses them. The editor is still one click away in the
 * header for anyone who wants it.
 */

/* ---------------------------------------------------------------- input ---- */

/**
 * `video/*` alone is enough on desktop, but some pickers map an extension to
 * no MIME type at all and then show the user an empty folder. The explicit
 * list costs nothing. `audio/*` is in there because three of these tools
 * (compress, convert, extract) accept an audio file just as happily.
 */
export const VIDEO_ACCEPT =
  "video/*,audio/*,.mp4,.m4v,.mov,.webm,.mkv,.avi,.ogv,.3gp,.ts,.mts,.m2ts,.mp3,.m4a,.wav,.ogg,.flac";

/** "1:04.3", "12:07", "0:03.5" — a length someone can read at a glance. */
export function timecode(seconds: number, decimals = 1): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  const sec = rest.toFixed(decimals).padStart(decimals > 0 ? 3 + decimals : 2, "0");
  return hh > 0 ? `${hh}:${String(mm).padStart(2, "0")}:${sec}` : `${mm}:${sec}`;
}

/** Accepts "7", "7.5", "0:07.5", "1:02:03" and gives back seconds, or null. */
export function parseTimecode(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const parts = t.split(":");
  if (parts.length > 3) return null;
  let total = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isFinite(n) || n < 0) return null;
    total = total * 60 + n;
  }
  return total;
}

/* ---------------------------------------------------------------- page ---- */

export function VideoToolPage({
  title,
  lede,
  children,
}: {
  title: string;
  lede: string;
  children: ReactNode;
}) {
  return (
    <>
      <header className="border-b border-edge bg-night">
        <div className="mx-auto flex h-16 w-full max-w-[1100px] items-center gap-3 px-5 sm:h-[72px] sm:gap-6 sm:px-8">
          <Link
            href="/video/"
            className="-my-3 shrink-0 py-3 text-[0.9375rem] text-dim hover:text-bright"
          >
            ← All video tools
          </Link>
          <Link
            href="/video/edit/"
            className="ml-auto shrink-0 rounded-full bg-bright px-4 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03] sm:px-5"
          >
            Open editor
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* The clearance for the pinned phone action bar is not here — the
            page's <ToolGuides> renders after </main> and owns it, exactly as
            on the photo tools. */}
        <div className="mx-auto w-full max-w-[1100px] px-5 pb-6 pt-12 sm:px-8 sm:py-16">
          <h1 className="font-display text-[clamp(1.875rem,5vw,3rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright">
            {title}
          </h1>
          <p className="mt-4 max-w-[62ch] text-[1.0625rem] leading-[1.65] text-dim">{lede}</p>
          <div className="mt-10">{children}</div>
        </div>
      </main>
    </>
  );
}

/* ------------------------------------------------------------- dropzone ---- */

export function VideoDropZone({
  onFile,
  label = "Drop a video here",
  hint = "or click to choose — it never leaves your device",
  busy = false,
}: {
  onFile: (file: File) => void;
  label?: string;
  hint?: string;
  busy?: boolean;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Paste is the fastest route in for anyone who just copied a file.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = e.clipboardData?.files?.[0];
      if (file) onFile(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [onFile]);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
      className={`rounded-[18px] border-2 border-dashed p-10 text-center transition-colors sm:p-16 ${
        over ? "border-coral bg-coral-dim/40" : "border-edge-dash bg-slab"
      }`}
    >
      <input
        ref={input}
        type="file"
        aria-label={label}
        accept={VIDEO_ACCEPT}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = "";
        }}
      />
      <p className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
        {label}
      </p>
      <p className="mt-2 text-[0.9375rem] text-muted">{hint}</p>
      <button
        type="button"
        data-tone="primary"
        disabled={busy}
        onClick={() => input.current?.click()}
        className="mt-6 rounded-full bg-coral px-6 py-3 text-[0.9375rem] font-bold text-on-coral transition-transform enabled:hover:scale-[1.03] disabled:opacity-40"
      >
        {busy ? "Opening…" : "Choose a video"}
      </button>
    </div>
  );
}

/* ----------------------------------------------------------- the pitch ---- */

/**
 * What being local actually buys the person, in that order.
 *
 * The research is blunt about this: there is no evidence that "private, on
 * your device" moves consumers, and plenty that no-upload competitors are
 * invisible next to the 12M-visits-a-month uploaders. What people do ask for,
 * provably, is no wait, no cap, no queue, no account and no watermark — all of
 * which are consequences of being local. So those lead, and the privacy claim
 * sits one line below phrased as something checkable rather than as a promise.
 */
export function WhyLocal({ extra }: { extra?: string }) {
  return (
    <div className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
      <ul className="flex flex-wrap gap-x-5 gap-y-2 text-[0.9375rem] font-semibold text-bright">
        {[
          "No upload wait",
          "No file size limit",
          "No queue",
          "No sign-up",
          "No watermark",
          "Works offline",
        ].map((x) => (
          <li key={x} className="flex items-center gap-2">
            <span aria-hidden="true" className="text-mint">
              ✓
            </span>
            {x}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[0.875rem] leading-[1.6] text-muted">
        Your video never leaves this device. There is nowhere for us to send it — this page
        has no upload endpoint at all.{extra ? ` ${extra}` : ""}
      </p>
    </div>
  );
}

/* ---------------------------------------------------------- the source ---- */

export type SourceFacts = {
  name: string;
  size: number;
  width: number;
  height: number;
  duration: number;
  frameRate: number;
  hasAudio: boolean;
  hasVideo: boolean;
};

export function SourceCard({
  facts,
  onReset,
  children,
}: {
  facts: SourceFacts;
  onReset: () => void;
  children?: ReactNode;
}) {
  const bits: string[] = [];
  if (facts.hasVideo && facts.width > 0) bits.push(`${facts.width} × ${facts.height}`);
  if (facts.duration > 0) bits.push(timecode(facts.duration));
  if (facts.frameRate > 0) bits.push(`${Math.round(facts.frameRate)} fps`);
  bits.push(formatBytes(facts.size));
  if (!facts.hasAudio) bits.push("no sound");

  return (
    <section className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[0.9375rem] font-semibold text-bright">{facts.name}</p>
          <p className="mt-1.5 text-[0.875rem] text-muted">{bits.join(" · ")}</p>
        </div>
        <Button tone="quiet" onClick={onReset}>
          Use another video
        </Button>
      </div>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}

/* ------------------------------------------------------------ progress ---- */

export type JobProgressView = {
  progress: number;
  message: string;
  eta: number | null;
};

export function JobProgress({
  job,
  onCancel,
}: {
  job: JobProgressView;
  onCancel: () => void;
}) {
  const pct = Math.round(Math.max(0, Math.min(1, job.progress)) * 100);
  return (
    <section
      aria-live="polite"
      /* Sticky rather than static: an export is minutes long, people scroll
         while it runs, and a Stop button you have to go and find is a Stop
         button you do not trust. `bg-slab` is opaque, so what scrolls under
         it stays readable. */
      className="sticky bottom-0 z-30 rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6"
    >
      <div className="flex items-center justify-between gap-4">
        <p className="text-[0.9375rem] font-semibold text-bright">
          {pct}%
          {job.eta !== null && job.eta > 0 && (
            <span className="ml-2 font-normal text-muted">
              about {job.eta < 60 ? `${Math.ceil(job.eta)}s` : `${Math.ceil(job.eta / 60)} min`} left
            </span>
          )}
        </p>
        <Button tone="quiet" onClick={onCancel}>
          Stop
        </Button>
      </div>
      <div
        className="mt-3 h-2 w-full overflow-hidden rounded-full bg-night"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="h-full rounded-full bg-violet transition-[width] duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-3 text-[0.875rem] leading-[1.6] text-muted">{job.message}</p>
      {/* Honest, and it is the single most common reason a browser export
          appears to hang: Chrome throttles timers in a background tab, and
          this pipeline yields through setTimeout between frames. */}
      <p className="mt-2 text-[0.8125rem] leading-[1.6] text-muted">
        Keep this tab in front. Browsers slow background tabs down, so switching away makes
        this take much longer.
      </p>
    </section>
  );
}

/* --------------------------------------------------------- finish line ---- */

/**
 * The moment people remember.
 *
 * The research's point, verbatim: a 4K export finishing with no watermark, no
 * sign-up and no queue in a browser tab is already true here and badly
 * under-dramatised — "The file is ready" throws the moment away. So this says
 * what actually happened, in numbers, and then offers the next thing, because
 * the next thing is what the ezgif traffic pattern says people do.
 */
export function Finish({
  headline,
  fileName,
  detail,
  onAgain,
  againLabel = "Do another one",
  onDownload,
  children,
}: {
  headline: string;
  fileName: string;
  detail?: string;
  onAgain: () => void;
  againLabel?: string;
  onDownload: () => void;
  children?: ReactNode;
}) {
  return (
    <section
      role="status"
      className="rounded-[18px] border-l-[3px] border-mint bg-mint/15 p-5 ring-1 ring-edge sm:p-6"
    >
      <p className="font-display text-[1.25rem] font-bold leading-[1.3] tracking-[-0.015em] text-bright">
        {headline}
      </p>
      <p className="mt-2 text-[0.9375rem] leading-[1.6] text-dim">
        Saved to your downloads as <span className="font-semibold text-bright">{fileName}</span>.
        {detail ? ` ${detail}` : ""}
      </p>
      {children && <div className="mt-4">{children}</div>}
      <div className="mt-5 flex flex-wrap gap-3">
        <Button onClick={onDownload}>Download again</Button>
        <Button tone="quiet" onClick={onAgain}>
          {againLabel}
        </Button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ actions ---- */

/**
 * The primary action, pinned to the bottom of a phone screen.
 *
 * Measured on the photo tools and true here too: once a file is open the
 * controls sit between the picture and the button, which puts the one thing
 * the visitor came to press two screens down. From `sm` up it is an ordinary
 * row again, which is where it was never a problem.
 */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
      {children}
    </div>
  );
}

/* ------------------------------------------------------- the next thing ---- */

const ALL_TOOLS: { href: string; name: string; blurb: string }[] = [
  { href: "/video/gif/", name: "Make a GIF", blurb: "Any clip, looping, under a size you pick." },
  { href: "/video/compress/", name: "Make it smaller", blurb: "Hit 25 MB for email, 10 MB for Discord." },
  { href: "/video/trim/", name: "Trim it", blurb: "Keep one part, or cut a bit out of the middle." },
  { href: "/video/convert/", name: "Change the format", blurb: "MOV, WebM or MKV in, MP4 out." },
  { href: "/video/audio/", name: "Get the audio", blurb: "Pull the sound out, or take it away." },
  { href: "/video/vertical/", name: "Make it vertical", blurb: "9:16 for Reels, TikTok and Shorts." },
];

/** The other single-task pages. People do one thing, then another. */
export function OtherTools({ except }: { except: string }) {
  const rest = ALL_TOOLS.filter((t) => t.href !== except);
  return (
    <section aria-labelledby="other-video-tools" className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
      <h2
        id="other-video-tools"
        className="mb-4 font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright"
      >
        Do something else with it
      </h2>
      <ul className="grid gap-2 sm:grid-cols-2">
        {rest.map((t) => (
          <li key={t.href}>
            <Link
              href={t.href}
              className="-mx-2 block rounded-[12px] px-2 py-2 transition-colors hover:bg-slab-2"
            >
              <span className="block font-semibold text-bright">{t.name}</span>
              <span className="mt-0.5 block text-[0.875rem] leading-[1.6] text-muted">
                {t.blurb}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-4">
        <Note>
          Several things at once — cut, caption, grade and join — are what the{" "}
          <Link href="/video/edit/" className="font-semibold text-bright underline">
            full editor
          </Link>{" "}
          is for. Same machine, same no-upload rule.
        </Note>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------- hooks ---- */

/**
 * A value that settles after the user stops moving a slider.
 *
 * Every live readout on these pages costs a real decode, so nothing reacts to
 * the value being dragged — it reacts to the value being chosen.
 */
export function useSettled<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

/**
 * State that starts again whenever `key` changes — a new file, usually.
 *
 * Done during render rather than in an effect, which is the pattern React
 * documents for "adjusting state when a prop changes": an effect would paint
 * the old value for one frame first, and the trim handles visibly jumping
 * from the last file's range to this one's is exactly the kind of flicker
 * that makes a tool feel unreliable.
 */
export function useResettable<T>(
  key: string,
  make: () => T,
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<T>(make);
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    const next = make();
    setSeen(key);
    setState(next);
    // Return the fresh value now; React re-renders before committing this one.
    return [next, setState];
  }
  return [state, setState];
}

/**
 * An object URL over a blob, revoked when the blob changes or the component
 * goes away. In a `useMemo` rather than an effect so the markup never renders
 * one frame without the picture it is about to show.
 */
export function useBlobUrl(blob: Blob | null | undefined): string | null {
  const url = useMemo(
    () => (blob && blob.size > 0 ? URL.createObjectURL(blob) : null),
    [blob],
  );
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

/** An AbortController that is aborted on unmount and on every new run. */
export function useAbort(): {
  start: () => AbortSignal;
  stop: () => void;
  active: () => boolean;
} {
  const ref = useRef<AbortController | null>(null);
  useEffect(() => () => ref.current?.abort(), []);
  const start = useCallback(() => {
    ref.current?.abort();
    const c = new AbortController();
    ref.current = c;
    return c.signal;
  }, []);
  const stop = useCallback(() => {
    ref.current?.abort();
    ref.current = null;
  }, []);
  const active = useCallback(() => ref.current !== null, []);
  return { start, stop, active };
}
