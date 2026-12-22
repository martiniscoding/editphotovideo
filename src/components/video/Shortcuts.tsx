"use client";

/**
 * The keyboard map, and the handler that implements it.
 *
 * Both live here on purpose: a shortcut list that is written out by hand in a
 * dialog and implemented somewhere else drifts within a week. The rows below
 * are documentation and the switch below them is the behaviour, and they are
 * reviewed in one file.
 *
 * J/K/L is a real shuttle. L runs forward at 1×, 2×, 4×; J runs *backwards* by
 * stepping the playhead on an animation frame, because the audio clock only
 * goes one way and a fake reverse that silently played forwards would be worse
 * than none.
 */

import { useEffect, useRef } from "react";
import type { Editor } from "./useEditor";
import { VIcon } from "./Playbar";

export const SHORTCUT_GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  {
    title: "Transport",
    rows: [
      ["Space", "Play or pause"],
      ["J / K / L", "Shuttle back, stop, shuttle forward"],
      ["← / →", "One frame back or forward"],
      ["Shift + ← / →", "One second"],
      ["Home / End", "Start or end of the timeline"],
      ["I / O", "Mark in / mark out"],
    ],
  },
  {
    title: "Tools",
    rows: [
      ["V", "Select"],
      ["C", "Crop"],
      ["T", "Text"],
      ["R", "Shapes"],
      ["M", "Mask"],
      ["U", "Captions"],
      ["Esc", "Close a dialog, cancel a crop, or deselect"],
    ],
  },
  {
    title: "Editing",
    rows: [
      ["S  or  Cmd / Ctrl + K", "Split at the playhead"],
      ["Cmd / Ctrl + C", "Copy the selection"],
      ["Cmd / Ctrl + V", "Paste at the playhead"],
      ["Shift + Cmd / Ctrl + V", "Paste just the look"],
      ["Cmd / Ctrl + D", "Duplicate the selection"],
      ["Delete", "Remove the selection"],
      ["Cmd / Ctrl + Z", "Undo"],
      ["Shift + Cmd / Ctrl + Z  or  Cmd / Ctrl + Y", "Redo"],
    ],
  },
  {
    title: "View and output",
    rows: [
      ["+ / −", "Timeline zoom"],
      ["Cmd / Ctrl + S", "Save the project file"],
      ["Cmd / Ctrl + O", "Open a project file"],
      ["Cmd / Ctrl + E", "Export"],
      ["?", "This list"],
    ],
  },
];

/** True when the keystroke belongs to whatever the user is typing in. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable ||
    target.getAttribute("role") === "textbox"
  );
}

const FORWARD_STEPS = [1, 2, 4];

export function useShortcuts(api: Editor): void {
  const apiRef = useRef(api);
  useEffect(() => {
    apiRef.current = api;
  });
  const shuttle = useRef<{ dir: -1 | 0 | 1; speed: number }>({ dir: 0, speed: 1 });
  const reverse = useRef<number | null>(null);

  const stopReverse = () => {
    if (reverse.current !== null) {
      cancelAnimationFrame(reverse.current);
      reverse.current = null;
    }
  };

  useEffect(() => {
    const startReverse = (speed: number) => {
      stopReverse();
      let last = performance.now();
      const tick = (now: number) => {
        const dt = (now - last) / 1000;
        last = now;
        const a = apiRef.current;
        const next = a.time - dt * speed;
        if (next <= 0) {
          a.seek(0);
          shuttle.current = { dir: 0, speed: 1 };
          stopReverse();
          return;
        }
        a.seek(next);
        reverse.current = requestAnimationFrame(tick);
      };
      reverse.current = requestAnimationFrame(tick);
    };

    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      const a = apiRef.current;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key;
      const lower = key.length === 1 ? key.toLowerCase() : key;

      /* modified keys first, so Cmd+D never reaches the plain-d branch */
      if (mod) {
        switch (lower) {
          case "z":
            e.preventDefault();
            if (e.shiftKey) a.redo();
            else a.undo();
            return;
          case "y":
            e.preventDefault();
            a.redo();
            return;
          case "k":
            e.preventDefault();
            a.splitAtPlayhead();
            return;
          case "d":
            e.preventDefault();
            a.duplicateSelection();
            return;
          case "c":
            // Let the browser copy a real text selection; only take the key
            // when there is nothing selected on the page to copy.
            if (!window.getSelection()?.isCollapsed) return;
            e.preventDefault();
            void a.copySelection();
            return;
          case "v":
            e.preventDefault();
            if (e.shiftKey) void a.pasteAttributesToSelection();
            else void a.pasteAtPlayhead();
            return;
          case "s":
            e.preventDefault();
            a.saveProjectFile();
            return;
          case "o":
            e.preventDefault();
            a.pickProjectFile();
            return;
          case "e":
            e.preventDefault();
            a.setDialog("export");
            return;
          default:
            return;
        }
      }

      if (e.altKey) return;

      switch (lower) {
        case " ":
          e.preventDefault();
          stopReverse();
          shuttle.current = { dir: 0, speed: 1 };
          a.setRate(1);
          a.togglePlay();
          return;
        case "l": {
          e.preventDefault();
          stopReverse();
          const cur = shuttle.current;
          const speed =
            cur.dir === 1 ? FORWARD_STEPS[Math.min(FORWARD_STEPS.indexOf(cur.speed) + 1, 2)] ?? 4 : 1;
          shuttle.current = { dir: 1, speed };
          a.setRate(speed);
          a.play();
          return;
        }
        case "k":
          e.preventDefault();
          stopReverse();
          shuttle.current = { dir: 0, speed: 1 };
          a.setRate(1);
          a.pause();
          return;
        case "j": {
          e.preventDefault();
          const cur = shuttle.current;
          const speed =
            cur.dir === -1 ? FORWARD_STEPS[Math.min(FORWARD_STEPS.indexOf(cur.speed) + 1, 2)] ?? 4 : 1;
          shuttle.current = { dir: -1, speed };
          a.pause();
          startReverse(speed);
          return;
        }
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) a.seek(a.time - 1);
          else a.stepFrames(-1);
          return;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) a.seek(a.time + 1);
          else a.stepFrames(1);
          return;
        case "Home":
          e.preventDefault();
          a.seek(0);
          return;
        case "End":
          e.preventDefault();
          a.seek(a.project.duration);
          return;
        case "i":
          e.preventDefault();
          a.markIn();
          return;
        case "o":
          e.preventDefault();
          a.markOut();
          return;
        case "s":
          e.preventDefault();
          a.splitAtPlayhead();
          return;
        case "v":
          e.preventDefault();
          a.setTool("select");
          return;
        case "c":
          e.preventDefault();
          a.setTool("crop");
          return;
        case "t":
          e.preventDefault();
          a.setTool("text");
          return;
        case "r":
          e.preventDefault();
          a.setTool("shape");
          return;
        case "m":
          e.preventDefault();
          a.setTool("mask");
          return;
        case "u":
          e.preventDefault();
          a.setTool("captions");
          return;
        case "Delete":
        case "Backspace":
          e.preventDefault();
          a.deleteSelection();
          return;
        case "+":
        case "=":
          e.preventDefault();
          a.setZoom(Math.min(600, a.zoom * 1.3));
          return;
        case "-":
        case "_":
          e.preventDefault();
          a.setZoom(Math.max(4, a.zoom / 1.3));
          return;
        case "?":
          e.preventDefault();
          a.setDialog(a.dialog === "shortcuts" ? "none" : "shortcuts");
          return;
        case "Escape":
          if (a.dialog !== "none") {
            a.setDialog("none");
            return;
          }
          if (a.tool === "crop") {
            a.cancelCrop();
            return;
          }
          a.select({ kind: "none" });
          return;
        default:
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stopReverse();
    };
  }, []);
}

export default function Shortcuts({ onClose }: { onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  /* Same modal plumbing as the export and relink dialogs: focus lands inside,
     Tab cannot walk out behind the scrim, Escape closes. It was the one
     dialog in the editor missing it. */
  useEffect(() => {
    const el = panelRef.current;
    el?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !el) return;
      const focusable = el.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-black/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-shortcuts-title"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="epv-scroll max-h-[86svh] w-full max-w-[44rem] overflow-y-auto rounded-[14px] bg-shell-2 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.45)] outline-none ring-1 ring-shell-line"
      >
        <div className="sticky top-0 flex items-center justify-between gap-4 border-b border-shell-line bg-shell-2/95 px-5 py-4 backdrop-blur">
          <h2
            id="video-shortcuts-title"
            className="flex items-center gap-2.5 font-display text-[1.0625rem] font-bold text-shell-ink"
          >
            <VIcon.Keyboard />
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-9 w-9 place-items-center rounded-full text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="grid gap-x-8 gap-y-6 p-5 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="font-display text-[0.75rem] font-bold uppercase tracking-[0.09em] text-green-on-shell">
                {g.title}
              </h3>
              <dl className="mt-2.5 space-y-1.5">
                {g.rows.map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-4">
                    <dt className="text-[0.8125rem] text-shell-text">{v}</dt>
                    <dd>
                      <kbd className="whitespace-nowrap rounded-[5px] border border-shell-line bg-shell-3 px-1.5 py-0.5 font-mono text-[0.75rem] text-shell-ink">
                        {k}
                      </kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="border-t border-shell-line px-5 py-4 text-[0.8125rem] text-shell-text">
          Shortcuts are ignored while you are typing in a field. Everything runs
          on this device — nothing is uploaded, and exports carry no watermark.
        </p>
      </div>
    </div>
  );
}
