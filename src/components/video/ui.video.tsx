"use client";

/**
 * House controls for the video editor.
 *
 * `src/components/editor/ui.tsx` belongs to the photo editor and may not be
 * touched, but the video editor needs three things it does not provide, and
 * needs every panel to agree about them:
 *
 *  1. A `Group` whose open/closed state *survives a reload*. An inspector with
 *     nine panels is only tolerable if it remembers the shape you left it in;
 *     one that re-collapses your grade every time you open the tab trains you
 *     to distrust it. It is otherwise a pixel-for-pixel drop-in replacement for
 *     the photo editor's `Group`, so panels only change their import.
 *  2. One empty state. Nine panels written by nine hands produced nine ways of
 *     saying "there is nothing here"; this is the only one.
 *  3. One busy treatment. Same reason: import, analysis, tracking and export
 *     all take real time and all now look and announce the same.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

/* ---------------------------------------------------------------------------
   Remembering what the user opened
--------------------------------------------------------------------------- */

const STORE_KEY = "epv.video.panels";

/** Reads the whole map at once: one localStorage hit per mount, not one per panel. */
function readStore(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    // A disabled or full localStorage must never stop a panel rendering.
    return {};
  }
}

function writeStore(key: string, open: boolean) {
  try {
    const next = { ...readStore(), [key]: open };
    window.localStorage.setItem(STORE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

/**
 * Forces a panel open (or closed) before it mounts. The `/video` tiles deep-link
 * at a specific panel, and the only way to honour that without the panel
 * knowing about URLs is to write its remembered state first.
 */
export function setRemembered(key: string, open: boolean) {
  if (typeof window === "undefined") return;
  writeStore(key, open);
}

/** The DOM id `Group` gives its body, so a deep link can scroll to it. */
export function groupBodyId(key: string): string {
  return `vgroup-${key}`;
}

/* The page is statically prerendered, so localStorage cannot be read while
   rendering without a hydration mismatch. Reading it in a layout effect means
   the stored state lands before the browser paints — no visible flash — while
   the server still renders the documented default. */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** A boolean that persists under `epv.video.panels`. `key` of `null` opts out. */
export function useRemembered(key: string | null, fallback: boolean): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(fallback);
  useIsoLayoutEffect(() => {
    if (!key) return;
    const stored = readStore()[key];
    if (typeof stored === "boolean") setValue(stored);
  }, [key]);
  const set = useCallback(
    (v: boolean) => {
      setValue(v);
      if (key) writeStore(key, v);
    },
    [key],
  );
  return [value, set];
}

/* ---------------------------------------------------------------------------
   Reading the browser without an effect
--------------------------------------------------------------------------- */

const noSubscribe = () => () => {};

/**
 * Reads something from the browser that never changes during a session — the
 * query string, a feature test, a one-off localStorage flag — and renders a
 * given value on the server instead.
 *
 * `useState` + `useEffect` would be the obvious shape, but the page is
 * statically prerendered: the state would have to start at the server value
 * and then be corrected in an effect, which is both a cascading render and a
 * visible flash. `useSyncExternalStore` gets the real value into the very
 * first client render with the prerendered HTML still matching.
 */
export function useBrowserValue<T>(read: () => T, serverValue: T): T {
  return useSyncExternalStore(noSubscribe, read, () => serverValue);
}

/* ---------------------------------------------------------------------------
   Group
--------------------------------------------------------------------------- */

/**
 * Set by the inspector around the panels it has demoted. A demoted panel
 * starts closed whatever its own `defaultOpen` says, so the decision about
 * what a newcomer sees first lives in one file (Inspector.tsx) instead of
 * being spread across nine panel modules.
 */
export const DemotedContext = createContext(false);

export function Group({
  title,
  children,
  right,
  collapsible = false,
  defaultOpen = true,
  id,
  note,
  active = false,
}: {
  title: string;
  children: ReactNode;
  right?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  /** Stable key under which this panel's open state is remembered. */
  id?: string;
  /** One line saying what the panel is for. Shown only while it is closed. */
  note?: string;
  /** True when the feature inside is doing something, so a closed panel says so. */
  active?: boolean;
}) {
  const demoted = useContext(DemotedContext);
  const [open, setOpen] = useRemembered(
    collapsible && id ? id : null,
    collapsible && demoted ? false : defaultOpen,
  );
  const autoId = useId();
  const bodyId = id ? `vgroup-${id}` : autoId;

  return (
    <section className="border-b border-shell-line/70 px-4 py-3.5 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen(!open)}
            className="-ml-1 flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.1em] text-shell-ink hover:text-green-on-shell"
          >
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              aria-hidden="true"
              className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
            >
              <path d="M3 1.5 7 5 3 8.5z" fill="currentColor" />
            </svg>
            <span className="truncate">{title}</span>
            {active && (
              <span
                aria-label="on"
                className="ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-green-on-shell"
              />
            )}
          </button>
        ) : (
          <h3 className="flex min-w-0 items-center gap-1.5 font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.1em] text-shell-ink">
            <span className="truncate">{title}</span>
            {active && (
              <span
                aria-label="on"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-green-on-shell"
              />
            )}
          </h3>
        )}
        {right}
      </div>
      {!collapsible || open ? (
        <div id={bodyId} className="mt-2.5">
          {children}
        </div>
      ) : note ? (
        // A closed panel that says nothing is indistinguishable from a panel
        // that does nothing, which is exactly how specialist features get
        // missed. One line is the whole cost of making them findable.
        <p className="mt-1 text-[0.75rem] leading-[1.5] text-shell-text/70">{note}</p>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------------------
   Empty states
--------------------------------------------------------------------------- */

/**
 * The one empty state. Every blank region in the editor says the same three
 * things in the same order: what this is, how to put something in it, and —
 * where there is one — a button that does it.
 */
export function Empty({
  title,
  children,
  action,
  compact = false,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex w-full flex-col items-center justify-center text-center ${
        compact ? "gap-1 px-3 py-4" : "gap-1.5 px-5 py-8"
      }`}
    >
      <p className="text-[0.8125rem] font-semibold text-shell-ink">{title}</p>
      {children && (
        <p className="max-w-[34ch] text-[0.75rem] leading-[1.5] text-shell-text/80">{children}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Busy
--------------------------------------------------------------------------- */

/**
 * The one busy treatment, used for every job over ~200 ms: import, proxy
 * building, stabilisation, tracking, export. Determinate when a fraction is
 * known and indeterminate when it is not, announced politely either way, and
 * cancellable wherever the job can be cancelled.
 */
export function Busy({
  label,
  progress,
  detail,
  onCancel,
  cancelLabel = "Cancel",
}: {
  label: string;
  /** 0..1, or undefined for a job with no measurable progress. */
  progress?: number;
  detail?: string;
  onCancel?: () => void;
  cancelLabel?: string;
}) {
  const pct = progress === undefined ? null : Math.round(Math.max(0, Math.min(1, progress)) * 100);
  return (
    <div className="rounded-[10px] border border-shell-line bg-shell-3 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Spinner />
        <p
          aria-live="polite"
          className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-shell-ink"
        >
          {label}
          {pct !== null && <span className="ml-1.5 font-mono tabular-nums text-shell-text">{pct}%</span>}
        </p>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="shrink-0 rounded-full px-2.5 py-1 text-[0.75rem] font-semibold text-coral hover:bg-shell-ink/10"
          >
            {cancelLabel}
          </button>
        )}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-label={label}
        className="mt-2 h-1 w-full overflow-hidden rounded-full bg-shell-ink/10"
      >
        <div
          // No indeterminate keyframe exists in globals.css and that file is
          // not ours to add one to, so an unmeasurable job pulses a full bar
          // rather than faking a position it does not know.
          className={`h-full rounded-full bg-green-on-shell ${
            pct === null ? "w-full animate-pulse" : "transition-[width] duration-200"
          }`}
          style={pct === null ? undefined : { width: `${pct}%` }}
        />
      </div>
      {detail && <p className="mt-1.5 truncate text-[0.6875rem] text-shell-text/75">{detail}</p>}
    </div>
  );
}

/** The spinner used by `Busy` and by inline "working" labels. */
export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0 text-green-on-shell motion-safe:animate-spin"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.2" fill="none" />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

/* ---------------------------------------------------------------------------
   Small shared bits
--------------------------------------------------------------------------- */

/** A key cap, for inline "press S to split" copy. */
export function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="whitespace-nowrap rounded-[4px] border border-shell-line bg-shell-3 px-1 font-mono text-[0.6875rem] text-shell-ink">
      {children}
    </kbd>
  );
}

/**
 * The divider that splits the inspector into "what you came for" and "what
 * else is here". It is a heading, not decoration, so the panels below it are
 * announced as a group rather than as nine unrelated sections.
 */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    // Deliberately not sticky: the inspector header above it already is, and
    // two stickies in one scroller means the second one parks invisibly
    // behind the first at a height that changes with the header's wrapping.
    <h2 className="-mt-px border-y border-shell-line bg-shell-3/80 px-4 py-1.5 font-display text-[0.6875rem] font-extrabold uppercase tracking-[0.12em] text-shell-text">
      {children}
    </h2>
  );
}
