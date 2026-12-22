"use client";

/**
 * The project menu in the header: New, Open, Save, Save a copy, Recent.
 *
 * Until this existed the only copy of a day's work was an IndexedDB autosave,
 * which a "clear site data" wipes without asking. A `.epvproj` is the one
 * backup a product with no server can honestly offer, so the menu says, every
 * time, exactly what that file does and does not contain: the edit decisions,
 * never the video itself. A user who believes the 4 KB file holds their
 * footage has been lied to by the save button.
 *
 * "Recent" is the second half of the same promise. Browsers will not let a
 * page keep a handle on a file across reloads, so recents here are the saved
 * *decisions*, kept in localStorage — small, local, and enough to get the
 * edit back even when the .epvproj has been lost. The media is relinked the
 * same way an opened file relinks.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { exportProjectFile } from "@/video/persist";
import type { Project } from "@/video/types";
import type { EditorApi } from "./useEditor";

/* ---------------------------------------------------------------------------
   Recents

   Deliberately small: five entries, a quarter of a megabyte each. A project
   with a hundred clips serialises to tens of kilobytes, so the cap only ever
   bites on something pathological, and when it does the entry is skipped
   rather than the write failing.
--------------------------------------------------------------------------- */

const RECENTS_KEY = "epv.video.recents";
const MAX_RECENTS = 5;
const MAX_RECENT_BYTES = 262_144;

export type RecentEntry = { name: string; savedAt: number; body: string };

function readRecents(): RecentEntry[] {
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is RecentEntry =>
          !!e &&
          typeof e === "object" &&
          typeof (e as RecentEntry).name === "string" &&
          typeof (e as RecentEntry).body === "string",
      )
      .slice(0, MAX_RECENTS);
  } catch {
    // Private mode, a full quota, or somebody else's key. No recents is fine.
    return [];
  }
}

function writeRecents(list: RecentEntry[]): void {
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, MAX_RECENTS)));
  } catch {
    // Storage is a convenience here; losing it costs the user nothing they
    // had not already saved to a file.
  }
}

/** Remembers a project as a recent. Returns the new list. */
export async function rememberRecent(p: Project): Promise<RecentEntry[]> {
  let body = "";
  try {
    body = await exportProjectFile(p).text();
  } catch {
    return readRecents();
  }
  if (body.length > MAX_RECENT_BYTES) return readRecents();
  const name = p.name || "Untitled";
  const next = [{ name, savedAt: Date.now(), body }, ...readRecents().filter((r) => r.name !== name)];
  writeRecents(next);
  return next.slice(0, MAX_RECENTS);
}

function whenText(ms: number): string {
  const mins = Math.round((Date.now() - ms) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/* ---------------------------------------------------------------------------
   The menu
--------------------------------------------------------------------------- */

function Item({
  children,
  onClick,
  hint,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  hint?: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-baseline justify-between gap-6 rounded-[8px] px-2.5 py-2 text-left text-[0.8125rem] transition-colors hover:bg-shell-ink/[0.07] focus:bg-shell-ink/[0.07] focus:outline-none ${
        danger ? "text-shell-ink" : "text-shell-ink"
      }`}
    >
      <span>{children}</span>
      {hint && <span className="shrink-0 font-mono text-[0.6875rem] text-shell-text">{hint}</span>}
    </button>
  );
}

export default function ProjectMenu({ api }: { api: EditorApi }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  // Read on open rather than in an effect: localStorage is an external
  // system and the menu is the only thing that ever asks it a question.
  const toggle = () => {
    if (open) {
      setOpen(false);
      setConfirming(false);
      return;
    }
    setRecents(readRecents());
    setOpen(true);
  };

  const close = useCallback(() => {
    setOpen(false);
    setConfirming(false);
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
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setConfirming(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [close, open]);

  const save = (copy: boolean) => {
    api.saveProjectFile(copy);
    void rememberRecent(api.project);
    close();
  };

  const openRecent = (entry: RecentEntry) => {
    const file = new File([entry.body], `${entry.name}.epvproj`, { type: "application/json" });
    void api.openProjectFile(file);
    close();
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
        className="flex h-9 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-medium text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
      >
        Project
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Project"
          className="absolute left-0 top-[calc(100%+6px)] z-50 w-[20rem] rounded-[12px] border border-shell-line bg-shell-2 p-1.5 shadow-[0_28px_60px_-28px_rgba(0,0,0,0.55)]"
        >
          {confirming ? (
            <div className="p-2">
              <p className="text-[0.8125rem] text-shell-ink">
                Start a new project? The timeline, the media you added and the undo
                history all go. Save a copy first if you want this edit back.
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void api.newProject();
                    close();
                  }}
                  className="h-9 rounded-full bg-green px-3.5 text-[0.8125rem] font-semibold text-shell"
                >
                  Start new
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="h-9 rounded-full border border-shell-line px-3.5 text-[0.8125rem] font-medium text-shell-text hover:text-shell-ink"
                >
                  Keep editing
                </button>
              </div>
            </div>
          ) : (
            <>
              <Item onClick={() => setConfirming(true)}>New project…</Item>
              <Item
                hint="⌘O"
                onClick={() => {
                  api.pickProjectFile();
                  close();
                }}
              >
                Open project…
              </Item>
              <Item hint="⌘S" onClick={() => save(false)}>
                Save project
              </Item>
              <Item onClick={() => save(true)}>Save a copy</Item>

              <div className="mt-1.5 border-t border-shell-line pt-1.5">
                <p className="px-2.5 pb-1 font-display text-[0.6875rem] font-bold uppercase tracking-[0.09em] text-green-on-shell">
                  Recent on this device
                </p>
                {recents.length === 0 ? (
                  <p className="px-2.5 pb-1.5 text-[0.75rem] text-shell-text">
                    Nothing yet — saving a project adds it here.
                  </p>
                ) : (
                  recents.map((r) => (
                    <Item key={`${r.name}-${r.savedAt}`} hint={whenText(r.savedAt)} onClick={() => openRecent(r)}>
                      {r.name}
                    </Item>
                  ))
                )}
              </div>

              <p className="mt-1.5 border-t border-shell-line px-2.5 py-2 text-[0.75rem] leading-relaxed text-shell-text">
                A project file holds your edit — cuts, crops, colour, titles — and
                not the video. It is a few kilobytes. Keep it next to your footage;
                opening it asks you to point at the files again.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
