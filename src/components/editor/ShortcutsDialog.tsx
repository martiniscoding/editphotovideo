"use client";

import { useEffect } from "react";
import { Icon } from "./ui";

const GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  {
    title: "Tools",
    rows: [
      ["V", "Move and select"],
      ["C", "Crop"],
      ["B", "Retouch brush"],
      ["S", "Shapes"],
      ["T", "Text"],
      ["E", "Eraser (inside the brush)"],
      ["Esc", "Back to Move, or deselect"],
    ],
  },
  {
    title: "Brush",
    rows: [
      ["[ / ]", "Smaller / larger"],
      ["Alt-click", "Pick a colour from the photo"],
      ["Shift-click", "Straight line from the last stroke"],
      ["Shift-drag", "Constrain a line to an axis"],
    ],
  },
  {
    title: "View",
    rows: [
      ["+ / −", "Zoom in / out"],
      ["Ctrl-scroll", "Zoom at the pointer"],
      ["0", "Fit to the window"],
      ["1", "Actual pixels"],
      ["Space-drag", "Pan (or use the Move tool)"],
      ["Hold \\", "Peek at the original"],
    ],
  },
  {
    title: "Editing",
    rows: [
      ["Ctrl / Cmd + Z", "Undo"],
      ["Shift + Ctrl / Cmd + Z", "Redo"],
      ["Ctrl / Cmd + S", "Save the photo"],
      ["Ctrl / Cmd + C", "Copy the result"],
      ["Ctrl / Cmd + V", "Paste a photo in"],
      ["Delete", "Remove the selected object"],
      ["?", "This list"],
    ],
  },
];

export default function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-ink/40 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-title"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="max-h-[86vh] w-full max-w-[44rem] overflow-y-auto rounded-[14px] bg-shell-2 shadow-[0_40px_90px_-30px_rgba(22,16,28,0.35)] ring-1 ring-shell-line">
        <div className="sticky top-0 flex items-center justify-between gap-4 border-b border-shell-line bg-shell-2/95 px-5 py-4 backdrop-blur">
          <h2 id="shortcuts-title" className="flex items-center gap-2.5 font-display text-[1.0625rem] font-bold text-shell-ink">
            <Icon.Keyboard />
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-9 w-9 place-items-center rounded-full text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            <Icon.Close />
          </button>
        </div>
        <div className="grid gap-x-8 gap-y-6 p-5 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="font-display text-[0.75rem] font-bold uppercase tracking-[0.09em] text-green">
                {g.title}
              </h3>
              <dl className="mt-2.5 space-y-1.5">
                {g.rows.map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-4">
                    <dt className="text-[0.8125rem] text-shell-text">{v}</dt>
                    <dd>
                      <kbd className="rounded-[5px] border border-shell-line bg-shell-3 px-1.5 py-0.5 font-mono text-[0.75rem] text-shell-ink">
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
          Everything happens on this device. Your photos are never uploaded, and
          exports carry no watermark.
        </p>
      </div>
    </div>
  );
}
