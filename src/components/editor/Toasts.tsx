"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type Toast = { id: number; text: string; tone: "ok" | "bad" };

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const timers = useRef<number[]>([]);

  const push = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    const handle = window.setTimeout(
      () => setToasts((t) => t.filter((x) => x.id !== id)),
      tone === "bad" ? 6000 : 2600,
    );
    timers.current.push(handle);
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  useEffect(() => {
    const handles = timers.current;
    return () => handles.forEach(clearTimeout);
  }, []);

  return { toasts, push, dismiss };
}

export default function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div
      aria-live="polite"
      // Above every dialog, not below them. At z-60 this sat under the
      // export dialog's z-80 scrim and backdrop-blur, so the one message a
      // user most needs — "your export failed, and here is why" — was painted
      // behind a 78%-black overlay. An export error by definition arrives
      // while that dialog is open.
      className="pointer-events-none fixed bottom-4 left-1/2 z-[95] flex -translate-x-1/2 flex-col items-center gap-2"
    >
      {toasts.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onDismiss(t.id)}
          className={`epv-toast pointer-events-auto flex max-w-[90vw] items-center gap-2.5 rounded-full px-4 py-2.5 text-[0.8125rem] font-semibold shadow-[0_12px_40px_-12px_rgba(22,16,28,0.4)] ring-1 ${
            t.tone === "bad"
              ? "bg-red-700 text-red-50 ring-red-800/40"
              : "bg-shell-2/95 text-shell-ink ring-shell-line"
          } backdrop-blur`}
        >
          <span
            aria-hidden="true"
            className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${
              t.tone === "bad" ? "bg-red-400 text-red-950" : "bg-mint text-shell"
            }`}
          >
            <svg width="10" height="10" viewBox="0 0 12 12">
              {t.tone === "bad" ? (
                <path d="M6 2.6v4M6 8.9v.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              ) : (
                <path d="m2.5 6.3 2.3 2.2 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              )}
            </svg>
          </span>
          {t.text}
        </button>
      ))}
    </div>
  );
}
