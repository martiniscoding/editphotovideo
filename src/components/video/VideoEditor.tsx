"use client";

/**
 * The editor shell.
 *
 * It owns no document state — every panel on this page reads the one object
 * `useEditor` returns, which is why undo, the playhead and the crop can never
 * disagree with each other. What the shell does own is arrangement: which
 * region is on screen at this width, what is a sheet and what is a column,
 * and where a dropped file lands.
 *
 * It also owns the two things that only make sense once, at the top: what a
 * deep link from `/video` means (see `DEEP_PANELS`), and the standing promise
 * that the work is safe on this device (see `SaveBadge`).
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Toasts from "../editor/Toasts";
import Wordmark from "../Wordmark";
import Preview from "./Preview";
import Dropzone from "./Dropzone";
import Playbar, { VIcon } from "./Playbar";
import Shortcuts, { useShortcuts } from "./Shortcuts";
import { useEditor, type DialogId, type Editor } from "./useEditor";
import Timeline from "./Timeline";
import MediaBin from "./MediaBin";
import Inspector from "./Inspector";
import ExportDialog from "./ExportDialog";
import ProjectMenu from "./ProjectMenu";
import RelinkDialog from "./RelinkDialog";
import { Spinner, groupBodyId, setRemembered, useBrowserValue } from "./ui.video";
import HistoryMenu from "./HistoryMenu";
import { JOBS, JOB_IDS, type JobId } from "./jobs";
import type { VideoTool } from "@/video/types";

/**
 * The tool rail. `hint` is the half of a tool that lives on the picture — the
 * stage layer reads `api.tool` and arms itself, and this is what the rail
 * promises will happen when you click there.
 */
const TOOLS: Array<{
  id: VideoTool;
  label: string;
  key: string;
  hint: string;
  icon: () => React.ReactElement;
}> = [
  { id: "select", label: "Select", key: "V", hint: "Click a title or shape on the picture to move it", icon: VIcon.Cursor },
  { id: "crop", label: "Crop", key: "C", hint: "Trim the edges of the selected clip", icon: VIcon.Crop },
  { id: "text", label: "Text", key: "T", hint: "Click the picture to place a title", icon: VIcon.Text },
  { id: "shape", label: "Shapes", key: "R", hint: "Drag a box on the picture to draw a shape", icon: VIcon.Shape },
  { id: "mask", label: "Mask", key: "M", hint: "Drag a box over what you want blurred", icon: VIcon.Mask },
  { id: "captions", label: "Captions", key: "U", hint: "Write and time subtitles", icon: VIcon.Captions },
];

const TOOL_IDS = new Set<string>(TOOLS.map((t) => t.id));

/**
 * What `?panel=…` means. Every tile on `/video` links in here with one of
 * these, and before this table existed the parameter was parsed by nobody:
 * twelve tiles that all landed on the same undifferentiated editor. A panel
 * link does three things — select something so the panel exists at all, force
 * that panel's remembered state open, and scroll to it.
 */
const DEEP_PANELS: Record<string, { group?: string; dialog?: DialogId }> = {
  // Already on screen; the link only needs to select a clip.
  timeline: {},
  clip: {},
  transform: { group: "clip.transform" },
  colour: { group: "colour" },
  color: { group: "colour" },
  audio: { group: "audio" },
  export: { dialog: "export" },
};

const COACH_KEY = "epv.video.coached";

function readCoachSeen(): boolean {
  try {
    return window.localStorage.getItem(COACH_KEY) !== null;
  } catch {
    // Private mode: show the strip. It is one dismissible line.
    return false;
  }
}

export default function VideoEditor() {
  const api = useEditor();
  useShortcuts(api);

  const [dragOver, setDragOver] = useState(false);
  const [sheet, setSheet] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);

  /* Two different kinds of nothing, and conflating them was costing people
     their footage: `blank` means this project has no media at all, which is
     the only state that belongs on the drop screen. `empty` means no clips on
     the timeline — after deleting the last one, the bin still holds the
     imported files and throwing the user back to the drop screen would hide
     them. Tools and Export stay disabled either way; the editor stays. */
  const blank = api.project.clips.length === 0 && api.project.assets.length === 0;
  const empty = api.project.clips.length === 0;

  /* ---------------- deep links from /video ---------------- */

  const search = useBrowserValue(() => window.location.search, "");
  const deep = useMemo(() => {
    const q = new URLSearchParams(search);
    const tool = q.get("tool");
    const panel = q.get("panel");
    const job = q.get("job");
    return {
      tool: tool && TOOL_IDS.has(tool) ? (tool as VideoTool) : null,
      panel,
      // A tile on /video can now link straight at one of the three jobs,
      // which is the same arming the first screen's cards do.
      job: job && JOB_IDS.has(job) ? (job as JobId) : null,
      enhance: q.get("enhance") === "1",
    };
  }, [search]);
  const linked = useRef(false);

  /* The job a card on the first screen was clicked for. `useEditor` holds
     it until the first clip lands — every one of the three needs something
     on the timeline to act on — and the banner below reads it back. */
  const start = useCallback(
    (files: FileList | File[], picked: JobId | null) => void api.startJob(files, picked),
    [api],
  );

  useEffect(() => {
    // Written before the inspector can mount the panel, so the panel opens on
    // its first render rather than visibly unfolding afterwards. The tool
    // itself is applied in the effect below, not here: `setTool("crop")` on
    // an empty project refuses and toasts, so the intent has to wait for a
    // clip exactly as the panel links do.
    const group = deep.panel ? DEEP_PANELS[deep.panel]?.group : undefined;
    if (group) setRemembered(group, true);
  }, [deep]);

  useEffect(() => {
    if (linked.current || !api.ready) return;
    if (!deep.panel && !deep.tool && !deep.job) return;
    const link = deep.panel ? DEEP_PANELS[deep.panel] : undefined;
    if (deep.panel && !link) {
      linked.current = true;
      return;
    }
    /* Every one of these links needs something on the timeline to act on —
       even ?tool=crop, which is otherwise a crop tool with nothing to crop.
       So the intent is held until the first import rather than fired at an
       empty project and silently wasted. */
    const first = api.project.clips[0];
    if (!first) return;
    linked.current = true;
    // A ?job= link does exactly what clicking that card on the first screen
    // does, so a tile on /video can point at a whole job rather than a tool.
    if (deep.job) api.applyJob(deep.job);
    if (api.selection.kind === "none") api.select({ kind: "clip", ids: [first.id] });
    if (deep.tool) api.setTool(deep.tool);
    if (link?.dialog) api.setDialog(link.dialog);
    if (link?.group) {
      const id = groupBodyId(link.group);
      requestAnimationFrame(() =>
        document.getElementById(id)?.scrollIntoView({ block: "center" }),
      );
    }
  }, [api, deep]);

  /* ---------------- first-run coaching ---------------- */

  /* Derived, not an effect: the strip is simply "there is something on the
     timeline, this is a first visit, and nothing else is already using the
     banner row". Two banners stacked is a dialog, so `restored` wins.

     When a job card was used, the line is that job's line instead of the
     generic one — someone who said "make it vertical" has already been told
     what the timeline is, and what they need next is what to touch to pick
     the framing. It shows even on a repeat visit, because it describes what
     just happened rather than teaching the editor. */
  const coachSeen = useBrowserValue(readCoachSeen, true);
  const [coachDismissed, setCoachDismissed] = useState(false);
  const jobCoach = api.armedJob
    ? (JOBS.find((j) => j.id === api.armedJob)?.coach ?? null)
    : null;
  const coach = !coachDismissed && !empty && !api.restored && (jobCoach !== null || !coachSeen);

  const dismissCoach = useCallback(() => {
    setCoachDismissed(true);
    api.clearArmedJob();
    try {
      window.localStorage.setItem(COACH_KEY, "1");
    } catch {
      /* ignore */
    }
  }, [api]);

  /* ---------------- misc shell ---------------- */

  const onFit = useCallback(() => {
    const seconds = Math.max(1, api.project.duration);
    const width = typeof window === "undefined" ? 1200 : window.innerWidth - 340;
    api.setZoom(Math.max(4, Math.min(600, width / seconds)));
    api.setScroll(0);
  }, [api]);

  const onFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => api.toast("Fullscreen was refused", "bad"));
  }, [api]);

  /* The inspector is a modal-ish sheet on a phone and much taller than it was
     in round 1, so Escape has to get out of it and focus has to land inside. */
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setSheet(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    sheetRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sheet]);

  return (
    <div
      className="epv-shell flex h-dvh flex-col overflow-hidden bg-shell"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) void api.importFiles(files);
      }}
    >
      {/* ---------------- header ---------------- */}
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-shell-line bg-shell-2 px-3">
        <Link href="/" aria-label="EPV home" className="mr-1 shrink-0">
          <Wordmark domain={false} />
        </Link>
        <h1 className="sr-only">Free video editor</h1>
        <label className="hidden min-w-0 sm:block">
          <span className="sr-only">Project name</span>
          <input
            value={api.project.name}
            onChange={(e) => {
              const name = e.target.value;
              api.edit((p) => ({ ...p, name }), "rename");
            }}
            className="h-9 w-[18ch] min-w-0 truncate rounded-[8px] border border-transparent bg-transparent px-2 text-[0.8125rem] text-shell-text outline-none hover:border-shell-line focus:border-green-on-shell focus:text-shell-ink"
          />
        </label>

        <ProjectMenu api={api} />

        <div className="mx-auto flex min-w-0 items-center gap-1">
          {/* The label is the point. An undo arrow that does not say what it
              will reverse is the thing people stop trusting; see
              `historyLabels.ts` for the evidence. The word rides in the
              tooltip and the accessible name, and the History list beside it
              shows the whole trail. */}
          <IconButton
            label={api.undoLabel ? `Undo ${api.undoLabel.toLowerCase()} (Cmd+Z)` : "Undo (Cmd+Z)"}
            onClick={api.undo}
            disabled={!api.canUndo}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 9h11a5 5 0 0 1 0 10H9M4 9l4-4M4 9l4 4" />
            </svg>
          </IconButton>
          {api.undoLabel && (
            <span className="hidden max-w-[12ch] truncate text-[0.75rem] text-shell-text xl:inline">
              {api.undoLabel}
            </span>
          )}
          <IconButton
            label={api.redoLabel ? `Redo ${api.redoLabel.toLowerCase()} (Shift+Cmd+Z)` : "Redo (Shift+Cmd+Z)"}
            onClick={api.redo}
            disabled={!api.canRedo}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 9H9a5 5 0 0 0 0 10h6M20 9l-4-4M20 9l-4 4" />
            </svg>
          </IconButton>
          <HistoryMenu api={api} />

          {/* One live region for everything the editor is busy with, so two
              jobs never shout over each other in a screen reader. */}
          <div aria-live="polite" className="ml-2 flex min-w-0 items-center gap-2">
            {api.importing ? (
              <HeaderBusy>
                Reading {api.importing.done + 1}/{api.importing.total}
              </HeaderBusy>
            ) : api.exporting ? (
              <HeaderBusy>
                {api.exporting.stage} {Math.round(api.exporting.progress * 100)}%
              </HeaderBusy>
            ) : (
              <SaveBadge state={api.saveState} unkept={api.unkeptMedia} />
            )}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="hidden h-9 rounded-full px-3 text-[0.8125rem] font-medium text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink sm:inline-flex sm:items-center"
          >
            Add media
          </button>
          <IconButton label="Keyboard shortcuts (?)" onClick={() => api.setDialog("shortcuts")}>
            <VIcon.Keyboard />
          </IconButton>
          <button
            type="button"
            onClick={() => setSheet((v) => !v)}
            aria-expanded={sheet}
            aria-controls="video-inspector"
            className="h-9 rounded-full px-3 text-[0.8125rem] font-medium text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink lg:hidden"
          >
            {sheet ? "Close" : "Adjust"}
          </button>
          <button
            type="button"
            onClick={() => api.setDialog("export")}
            disabled={empty}
            title={empty ? "Add a clip first" : "Export (Cmd+E)"}
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-green px-4 text-[0.8125rem] font-semibold text-green-ink transition-colors hover:bg-green-bright disabled:cursor-not-allowed disabled:opacity-30"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
            Export
          </button>
        </div>
      </header>

      {api.restored && (
        <Strip>
          <span>Picked up where you left off on this device.</span>
          <button
            type="button"
            onClick={api.discardRestored}
            className="rounded-full px-2.5 py-1 text-[0.75rem] font-semibold text-coral hover:bg-shell-ink/10"
          >
            Start fresh
          </button>
        </Strip>
      )}

      {/* The first import is the moment someone has proof the thing works and
          no idea what to do with it. One line, once, then never again. */}
      {coach && !api.restored && (
        <Strip>
          {jobCoach ? (
            <span>{jobCoach}</span>
          ) : (
            <span>
              That is your clip on the timeline. Drag its ends to trim, press{" "}
              <Cap>S</Cap> to split at the playhead, or pick <Cap>Crop</Cap> in the rail. Your
              work saves itself on this device.
            </span>
          )}
          <button
            type="button"
            onClick={dismissCoach}
            className="shrink-0 rounded-full px-2.5 py-1 text-[0.75rem] font-semibold text-green-on-shell hover:bg-shell-ink/10"
          >
            Got it
          </button>
        </Strip>
      )}

      {/* ---------------- middle ---------------- */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* tool rail */}
        <nav
          aria-label="Tools"
          className="order-2 flex shrink-0 items-center gap-1 overflow-x-auto border-t border-shell-line bg-shell-2 px-2 py-1.5 lg:order-1 lg:flex-col lg:overflow-visible lg:border-r lg:border-t-0 lg:px-1.5 lg:py-2"
        >
          {TOOLS.map((t) => {
            const Glyph = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => api.setTool(t.id)}
                aria-pressed={api.tool === t.id}
                disabled={empty}
                title={`${t.label} (${t.key}) — ${t.hint}`}
                aria-label={`${t.label} (${t.key})`}
                className={`grid h-11 w-11 shrink-0 place-items-center rounded-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-25 ${
                  api.tool === t.id
                    ? "bg-green-on-shell text-shell"
                    : "text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                }`}
              >
                <Glyph />
              </button>
            );
          })}
        </nav>

        {/* stage */}
        <div ref={stageRef} className="order-1 flex min-h-0 min-w-0 flex-1 flex-col bg-shell lg:order-2">
          {blank ? (
            <Dropzone
              caps={api.caps}
              importing={api.importing}
              onCancelImport={api.cancelImport}
              onStart={start}
              onError={(m) => api.toast(m, "bad")}
            />
          ) : (
            <>
              <div className="min-h-0 flex-1">
                <Preview api={api} />
              </div>
              <Playbar api={api} onFit={onFit} onFullscreen={onFullscreen} />
            </>
          )}
        </div>

        {/* inspector */}
        <aside
          ref={sheetRef}
          id="video-inspector"
          tabIndex={-1}
          className={`epv-scroll order-3 shrink-0 overflow-y-auto border-shell-line bg-shell-2 outline-none lg:block lg:w-[332px] lg:border-l ${
            sheet
              ? "epv-sheet fixed inset-x-0 bottom-0 z-50 max-h-[78svh] rounded-t-[16px] border-t shadow-[0_-20px_60px_-20px_rgba(0,0,0,0.35)] lg:static lg:max-h-none lg:rounded-none lg:shadow-none"
              : "hidden"
          }`}
          aria-label="Inspector"
        >
          {/* A grab bar: the sheet is tall enough now that people reach for
              one, and it doubles as the row that says how to close it. */}
          {sheet && (
            <div className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-shell-line bg-shell-2/95 px-3 py-1.5 backdrop-blur lg:hidden">
              <span className="h-1 w-10 rounded-full bg-shell-ink/20" aria-hidden="true" />
              <button
                type="button"
                onClick={() => setSheet(false)}
                className="rounded-full px-2.5 py-1 text-[0.75rem] font-semibold text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
              >
                Close
              </button>
            </div>
          )}
          <Inspector api={api} />
        </aside>
      </div>

      {/* ---------------- bottom ---------------- */}
      {!blank && (
        <div className="flex h-[34vh] min-h-[180px] shrink-0 border-t border-shell-line bg-shell-2">
          <div className="hidden w-[232px] shrink-0 border-r border-shell-line md:block">
            <MediaBin api={api} />
          </div>
          <div className="min-w-0 flex-1">
            <Timeline api={api} />
          </div>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="video/*,audio/*,image/*"
        multiple
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) void api.importFiles(files);
          e.target.value = "";
        }}
      />

      {dragOver && !blank && (
        <div className="pointer-events-none fixed inset-0 z-[55] grid place-items-center bg-shell/70 backdrop-blur-sm">
          <p className="rounded-[14px] border-2 border-dashed border-green-bright bg-shell-2/90 px-8 py-6 text-[1rem] font-semibold text-shell-ink">
            Drop to add to this project
          </p>
        </div>
      )}

      {api.dialog === "export" && (
        <ExportDialog
          api={api}
          autoEnhance={deep.enhance}
          onClose={() => api.setDialog("none")}
        />
      )}
      {api.dialog === "shortcuts" && <Shortcuts onClose={() => api.setDialog("none")} />}
      {/* Opened by useEditor itself when a restore or an Open finds media it
          cannot reach; it closes once every asset has been relinked. */}
      {api.dialog === "relink" && <RelinkDialog api={api} onClose={() => api.setDialog("none")} />}

      <Toasts toasts={api.toasts} onDismiss={api.dismissToast} />
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Header furniture
--------------------------------------------------------------------------- */

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-shell-text transition-colors hover:bg-shell-ink/10 hover:text-shell-ink disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function HeaderBusy({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-mono text-[0.75rem] text-green-on-shell">
      <Spinner size={12} />
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * The autosave readout.
 *
 * This is the only place the editor's central promise — your video never
 * leaves this tab, and it is still here tomorrow — is visibly kept. It is
 * deliberately quiet when everything is fine and loud only when a write
 * failed, because that is the one case where the user has to do something
 * (save a project file, or free some disk) before closing the tab.
 */
function SaveBadge({ state, unkept }: { state: Editor["saveState"]; unkept: string[] }) {
  if (state === "idle") return null;
  if (state === "partial") {
    // The edit decisions are on disk; one or more source files are not. The
    // badge used to say "Saved on this device" here, which was the one place
    // the editor displayed its central promise without keeping it.
    return (
      <span
        title={`A reload will ask for ${unkept.join(", ")} again.`}
        className="hidden items-center gap-1.5 text-[0.75rem] text-shell-text sm:flex"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 7v6M12 17h.01" />
          <circle cx="12" cy="12" r="9" />
        </svg>
        Edit saved — {unkept.length === 1 ? "1 file" : `${unkept.length} files`} to re-add after a
        reload
      </span>
    );
  }
  if (state === "error") {
    return (
      <span className="flex items-center gap-1.5 text-[0.75rem] font-semibold text-coral">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 7v6M12 17h.01" />
          <circle cx="12" cy="12" r="9" />
        </svg>
        Could not save here — use Save project
      </span>
    );
  }
  const saved = state === "saved";
  return (
    <span
      className={`hidden items-center gap-1.5 text-[0.75rem] sm:flex ${
        saved ? "text-mint" : "text-shell-text/70"
      }`}
    >
      {saved ? (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m5 13 4 4L19 7" />
        </svg>
      ) : (
        <span className="h-1.5 w-1.5 rounded-full bg-shell-ink/35" aria-hidden="true" />
      )}
      {saved ? "Saved on this device" : state === "saving" ? "Saving…" : "Unsaved changes"}
    </span>
  );
}

/** The one banner shape, so two of them stacked still read as one row each. */
function Strip({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-shell-line bg-shell-3 px-3 py-1.5 text-[0.8125rem] leading-snug text-shell-text">
      {children}
    </div>
  );
}

function Cap({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded-[4px] border border-shell-line bg-shell-2 px-1 font-mono text-[0.6875rem] text-shell-ink">
      {children}
    </kbd>
  );
}
