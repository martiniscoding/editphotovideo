"use client";

/**
 * The list of what you have done, and the way back to any of it.
 *
 * `src/video/history.ts` has carried a label on every entry since round one
 * and nothing has ever shown one. The reason to show them is not polish. The
 * user research found that the deepest failure mode in this whole category is
 * not confusion about a feature, it is loss of trust in state — verbatim from
 * App Store reviews: *"the whole draft then disappeared altogether"*, *"the
 * undo button completely restarts"*, and InShot's blunt *"there is no
 * freaking back arrow"*. Everything that makes the editor's state legible and
 * reversible is worth more here than a new feature.
 *
 * Clicking an entry steps back to it by undoing repeatedly rather than
 * jumping, so the document stack and the label trail advance together and can
 * never end up describing different states. The forward branch survives
 * exactly as it does for a single Cmd+Z, so overshooting costs nothing.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Editor } from "./useEditor";

/** Twenty steps is as far back as anybody reads; the stack keeps 120. */
const SHOWN = 20;

export default function HistoryMenu({ api }: { api: Editor }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [close, open]);

  const trail = api.undoTrail.slice(0, SHOWN);

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="What you have changed"
        aria-label="What you have changed"
        onClick={() => setOpen((v) => !v)}
        className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors hover:bg-shell-ink/10 hover:text-shell-ink ${
          open ? "bg-shell-ink/10 text-shell-ink" : "text-shell-text"
        }`}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 4.5V9h4.5" />
          <path d="M12 7.5V12l3 1.8" />
        </svg>
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Recent changes"
          className="epv-shell absolute right-0 top-full z-50 mt-1.5 w-[17rem] rounded-[12px] border border-shell-line bg-shell-2 p-1.5 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.55)]"
        >
          {trail.length === 0 ? (
            <p className="px-2.5 py-3 text-[0.8125rem] leading-[1.5] text-shell-text">
              Nothing changed yet. Everything you do from here is listed, and every
              line is a step you can go back to.
            </p>
          ) : (
            <>
              <p className="px-2.5 pb-1 pt-1.5 font-display text-[0.6875rem] font-extrabold uppercase tracking-[0.12em] text-shell-text">
                Newest first
              </p>
              <ul className="max-h-[17rem] overflow-y-auto">
                {trail.map((label, i) => (
                  // Index is the only identity an undo entry has — two
                  // "Move clip" steps are genuinely different entries at the
                  // same label — and the list is rebuilt whole on every
                  // change, so there is nothing for a key to preserve.
                  <li key={`${i}-${label}`}>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        api.undoSteps(i + 1);
                        setOpen(false);
                      }}
                      className="flex w-full items-baseline justify-between gap-4 rounded-[8px] px-2.5 py-1.5 text-left text-[0.8125rem] text-shell-ink transition-colors hover:bg-shell-ink/[0.07] focus:bg-shell-ink/[0.07] focus:outline-none"
                    >
                      <span className="min-w-0 truncate">{label}</span>
                      <span className="shrink-0 font-mono text-[0.6875rem] text-shell-text">
                        {i === 0 ? "undo" : `back ${i + 1}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="border-t border-shell-line/70 px-2.5 pb-1 pt-2 text-[0.6875rem] leading-[1.45] text-shell-text/80">
                Picking a line steps back to just before it. Redo brings it all back.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
