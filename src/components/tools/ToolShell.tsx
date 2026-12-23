"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { decodeHeic, isHeic } from "../../editor/heic";

/**
 * The shared furniture for a single-purpose tool page under /photo/<tool>.
 *
 * Each tool is its own page rather than a mode inside the editor: someone who
 * searched for "compress image to 20kb" wants one box, one number and a
 * download, not a canvas with a tool rail. The editor is still there for
 * people who want to keep going.
 *
 * Everything here is presentational. A tool page owns its own state and calls
 * the engine modules in src/editor directly.
 */

/* ---------------------------------------------------------------- page ---- */

export function ToolPage({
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
            href="/photo/"
            className="-my-3 shrink-0 py-3 text-[0.9375rem] text-dim hover:text-bright"
          >
            ← All tools
          </Link>
          <Link
            href="/photo/edit/"
            className="ml-auto shrink-0 rounded-full bg-bright px-4 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03] sm:px-5"
          >
            Open editor
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* The clearance for the pinned phone action bar is NOT here. It used
            to be, and that was right until ToolGuides started rendering after
            </main>: the gap then sat between the tool and the guides, leaving
            the guides themselves under the bar. It belongs at the true end of
            the page, so ToolGuides owns it -- every route that renders this
            shell renders that too. */}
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

export function DropZone({
  onFiles,
  multiple = false,
  // `image/*` alone hides HEIC in the picker on some platforms, because the
  // OS does not always map the extension to an image type. The explicit
  // extensions cost nothing and are the difference between an iPhone user
  // seeing their photos and seeing an empty folder.
  accept = "image/*,.heic,.heif,.hif",
  label = "Drop a photo here",
  hint = "or click to choose — it never leaves your device",
}: {
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  accept?: string;
  label?: string;
  hint?: string;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Pasting a screenshot is the fastest route in, and costs one listener.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) onFiles(multiple ? files : files.slice(0, 1));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [onFiles, multiple]);

  const take = useCallback(
    (list: FileList | null) => {
      const files = Array.from(list ?? []);
      if (files.length) onFiles(multiple ? files : files.slice(0, 1));
    },
    [onFiles, multiple],
  );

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
        take(e.dataTransfer.files);
      }}
      className={`rounded-[18px] border-2 border-dashed p-10 text-center transition-colors sm:p-16 ${
        over ? "border-coral bg-coral-dim/40" : "border-edge-dash bg-slab"
      }`}
    >
      <input
        ref={input}
        type="file"
        aria-label={label}
        accept={accept}
        multiple={multiple}
        className="sr-only"
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
      <p className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
        {label}
      </p>
      <p className="mt-2 text-[0.9375rem] text-muted">{hint}</p>
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="mt-6 rounded-full bg-coral px-6 py-3 text-[0.9375rem] font-bold text-on-coral transition-transform hover:scale-[1.03]"
      >
        Choose {multiple ? "photos" : "a photo"}
      </button>
    </div>
  );
}

/* --------------------------------------------------------------- pieces ---- */

export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
      {title && (
        <h2 className="mb-4 font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright">
          {title}
        </h2>
      )}
      {children}
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mb-4 block last:mb-0">
      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">{label}</span>
      {children}
    </label>
  );
}

export function Chips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ id: T; label: string; disabled?: boolean; title?: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          // Row renders a <label>, and a <label> around a button makes the
          // button's accessible name the label's whole text -- every chip in a
          // group announced identically. An explicit aria-label wins over that.
          aria-label={o.label}
          // Selected state was carried by colour alone, which announces as
          // nothing at all.
          aria-pressed={o.id === value}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.id)}
          className={`rounded-full px-3.5 py-1.5 text-[0.875rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
            o.id === value
              ? "bg-violet text-on-violet"
              : "bg-night text-dim ring-1 ring-edge hover:text-bright"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-[10px] border border-edge bg-night px-3 py-2.5 text-[0.9375rem] text-bright outline-none focus:border-violet ${props.className ?? ""}`}
    />
  );
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  return (
    <input
      type="range"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full accent-[var(--color-violet)]"
    />
  );
}

export function Button({
  children,
  onClick,
  tone = "primary",
  disabled,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "primary" | "quiet";
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      /* Exposed so scripts/check-layout.mjs can find the action a visitor
         came to press. The distinction already existed in `tone`; it was
         just invisible from outside, which meant the one property that
         matters most on a phone -- can you reach the button -- could
         regress without any check noticing. */
      data-tone={tone}
      className={`rounded-full px-5 py-2.5 text-[0.9375rem] font-bold transition-transform disabled:cursor-not-allowed disabled:opacity-40 enabled:hover:scale-[1.03] ${
        tone === "primary"
          ? "bg-coral text-on-coral"
          : "bg-night text-bright ring-1 ring-edge"
      }`}
    >
      {children}
    </button>
  );
}

/** A problem the person needs to read before trusting the result. */
export function Warn({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-[12px] border-l-[3px] border-coral bg-coral-dim px-4 py-3 text-[0.875rem] leading-[1.6] text-bright">
      {children}
    </p>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="text-[0.875rem] leading-[1.6] text-muted">{children}</p>
  );
}

export function Ok({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-[12px] border-l-[3px] border-mint bg-mint/15 px-4 py-3 text-[0.875rem] leading-[1.6] text-bright">
      {children}
    </p>
  );
}

/* ---------------------------------------------------------------- utils ---- */

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // Revoking immediately can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function stem(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "photo";
}

/**
 * Decode a file to a bitmap, with a message a person can act on.
 *
 * Every tool goes through here, so this is also where HEIC support lives: an
 * iPhone shoots HEIC by default, and Chrome, Firefox and Edge cannot decode
 * it. The browser gets first refusal — Safari decodes HEIC in the operating
 * system and needs no help — and only a genuine failure on a file that really
 * is a HEIC reaches `decodeHeic`, which may then fetch a WebAssembly decoder.
 * Nothing is downloaded on any other path.
 */
export async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    // Fall through: work out why before blaming the file.
  }

  if (await isHeic(file)) {
    try {
      const { bitmap } = await decodeHeic(file, { skipNative: true });
      return bitmap;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`${file.name} is a HEIC photo and it could not be opened. ${why}`);
    }
  }

  const ext = (file.name.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase();
  if (/HEIC|HEIF/.test(ext)) {
    throw new Error(
      `${file.name} is named like a ${ext} file but does not contain one, so it could not be opened. It may be damaged.`,
    );
  }
  throw new Error(`${file.name} could not be opened. It may be damaged or in a format this browser does not read.`);
}

/** Draw a bitmap into a canvas so the engine modules can work on pixels. */
export function toCanvas(src: ImageBitmap): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  ctx.drawImage(src, 0, 0);
  return c;
}

export function imageData(src: ImageBitmap): ImageData {
  const c = toCanvas(src);
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  const d = ctx.getImageData(0, 0, c.width, c.height);
  c.width = 0;
  c.height = 0;
  return d;
}
