"use client";

import { Hint } from "../editor/ui";
import { DemotedContext, Empty, Key, SectionLabel } from "./ui.video";
import { AudioPanel } from "./panels.audio";
import { CaptionsPanel } from "./panels.captions";
import { OverlayPanel, TitleTemplates } from "./panels.overlay";
import { ColorPanel, LooksPanel } from "./panels.color";
import { ClipPanel, CropPanel, ProjectPanel } from "./panels";
import { MotionPanel } from "./panels.motion";
import { KeyPanel, TrackPanel } from "./panels.key";
import { StabilisePanel } from "./panels.stabilise";
import { SilencePanel } from "./panels.silence";
import { VoicePanel } from "./panels.voice";
import { Scopes } from "./Scopes";
import type { EditorApi } from "./useEditor";
import { fmtTimecode } from "./util";

/**
 * The right-hand panel.
 *
 * It renders from the selection and never holds document state of its own, so
 * two selections of the same kind show the same panels in the same order —
 * the thing that makes an inspector learnable.
 *
 * ## The disclosure model
 *
 * Round 2 grew this from four panels to twelve, which is a professional amount
 * of surface area and, unmanaged, the fastest way to lose someone who came to
 * trim ten seconds off a holiday clip. Three rules keep it usable without
 * hiding anything:
 *
 *  1. **Two tiers, not a menu.** The top tier — what the clip *is* and where
 *     its frame sits — is always open and never collapsible, because almost
 *     every session touches it. Everything else lives below a labelled band
 *     and starts closed, with a one-line note under its title saying what it
 *     is for. Closed-with-a-caption is findable; a submenu is not.
 *  2. **Remembered.** `Group` persists each panel's state (see `ui.video.tsx`),
 *     so the second visit opens in the shape the first visit ended in. A
 *     colourist who opens Scopes once never has to open it again.
 *  3. **Relevant only.** A panel for something the selected clip cannot do is
 *     not collapsed, it is absent: no chroma key or stabiliser on an audio
 *     clip, no stabiliser on a still, no audio panel on a silent clip.
 *     Absence is the strongest form of disclosure there is, and it is the one
 *     thing collapsing cannot do.
 *
 * The bands are ordered by how early in an edit they are reached — cut, then
 * frame, then look, then sound — which is also the order the tool rail reads
 * in, so the two halves of the editor teach the same sequence.
 */

export default function Inspector({ api }: { api: EditorApi }) {
  const { selection, project } = api;
  const clip = api.activeClip;
  const ids = selection.kind === "clip" ? selection.ids : [];
  const overlay =
    selection.kind === "overlay" ? project.overlays.find((o) => o.id === selection.id) ?? null : null;

  /* What the selected clip's media can actually do. A still has no sound and
     no motion to stabilise; an audio file has no picture to grade or key. */
  const asset = clip ? project.assets.find((a) => a.id === clip.assetId) ?? null : null;
  const hasPicture = asset ? asset.kind !== "audio" : true;
  const isMoving = asset ? asset.kind === "video" : true;
  const hasSound = asset ? asset.hasAudio || asset.kind === "audio" : true;

  const title =
    selection.kind === "clip"
      ? ids.length > 1
        ? `${ids.length} clips`
        : clip?.name ?? "Clip"
      : selection.kind === "overlay"
        ? overlay?.name ?? "Overlay"
        : selection.kind === "caption"
          ? "Caption"
          : project.name || "Project";

  const subtitle =
    selection.kind === "clip" && asset
      ? asset.kind === "audio"
        ? "Audio clip"
        : asset.kind === "image"
          ? "Still image"
          : `${asset.width}×${asset.height} source`
      : null;

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header className="sticky top-0 z-10 shrink-0 border-b border-shell-line bg-shell-2/95 px-4 py-2.5 backdrop-blur">
        <p className="truncate font-display text-[0.9375rem] font-bold text-shell-ink">{title}</p>
        <p className="truncate font-mono text-[0.6875rem] text-shell-text/70">
          {subtitle ? `${subtitle} · ` : ""}
          {fmtTimecode(api.time, project.frameRate)} · {project.width}×{project.height} ·{" "}
          {project.frameRate % 1 === 0 ? project.frameRate : project.frameRate.toFixed(2)} fps
        </p>
      </header>

      {api.tool === "captions" ? (
        <>
          {/* The captions tool takes over the whole inspector, which is right
              while you are writing subtitles and baffling the moment you click
              a clip and the clip's panels do not appear. One line, with the
              way out in it. */}
          <div className="flex items-center justify-between gap-2 border-b border-shell-line/70 bg-shell-3/60 px-4 py-2">
            <p className="text-[0.75rem] text-shell-text">Captions tool is on.</p>
            <button
              type="button"
              onClick={() => api.setTool("select")}
              className="shrink-0 rounded-full px-2.5 py-1 text-[0.75rem] font-semibold text-green-on-shell hover:bg-shell-ink/10"
            >
              Back to clip settings
            </button>
          </div>
          <CaptionsPanel api={api} />
        </>
      ) : selection.kind === "clip" && clip ? (
        <>
          {ids.length > 1 && (
            <div className="border-b border-shell-line/70 px-4 py-3">
              <Hint>
                {ids.length} clips are selected. Changes below apply to all of them; the values
                shown are the first one&apos;s.
              </Hint>
            </div>
          )}

          {/* Tier one: always open, because nearly every edit starts here. */}
          <ClipPanel api={api} clip={clip} ids={ids} />
          {hasPicture && <CropPanel api={api} clip={clip} ids={ids} />}

          {/* Tier two. `DemotedContext` makes every collapsible Group below
              start closed on a first visit, regardless of what the panel
              module itself asked for — one place decides the first screenful. */}
          <DemotedContext.Provider value>
            {hasPicture && (
              <>
                <SectionLabel>Look</SectionLabel>
                <ColorPanel api={api} clip={clip} ids={ids} />
                <LooksPanel api={api} clip={clip} ids={ids} />
                {/* Scopes answer "is my grade clipping", so they belong under
                    the grade rather than in a panel of their own. */}
                <Scopes api={api} />
              </>
            )}

            {isMoving && (
              <>
                {/* Animation sits with motion repair: both are about what the
                    frame does over time, and neither is a first-minute need. */}
                <SectionLabel>Movement</SectionLabel>
                <MotionPanel api={api} clip={clip} />
                <StabilisePanel api={api} clip={clip} />
              </>
            )}

            {hasPicture && (
              <>
                <SectionLabel>Cut out</SectionLabel>
                <KeyPanel api={api} clip={clip} />
              </>
            )}

            {hasSound && (
              <>
                <SectionLabel>Sound</SectionLabel>
                {/* The two whole-job buttons come before the mixer, because
                    they are what someone arrives wanting — "make it sound
                    better", "take the dead air out" — and the level, EQ and
                    denoise controls below are how you get there by hand. Both
                    are absent rather than collapsed on a clip with no audio:
                    `hasSound` is the same test the mixer uses. */}
                <VoicePanel api={api} clip={clip} />
                {/* Keyed by the file: the scan, the proposal and the pauses
                    the user has spared all belong to one recording, and a
                    remount is the cheapest way to be sure none of them
                    survives onto another. */}
                <SilencePanel key={clip.assetId} api={api} clip={clip} />
                <AudioPanel api={api} clip={clip} ids={ids} />
              </>
            )}
          </DemotedContext.Provider>

          {/* A clip whose file is gone: say so where the panels would be,
              rather than offering controls that silently do nothing. */}
          {!asset && (
            <Empty title="This clip's file is missing">
              Re-add it from the project menu and every setting on it comes back.
            </Empty>
          )}
        </>
      ) : selection.kind === "overlay" && overlay ? (
        <>
          <OverlayPanel api={api} overlay={overlay} />
          <DemotedContext.Provider value>
            {/* Tracking exists to make a blur patch follow a face, so it is
                offered where the mask is being edited — but only when there is
                a clip under the playhead to track against. */}
            {clip && <TrackPanel api={api} clip={clip} />}
            <TitleTemplates api={api} />
          </DemotedContext.Provider>
        </>
      ) : selection.kind === "caption" ? (
        <CaptionsPanel api={api} />
      ) : (
        <>
          <ProjectPanel api={api} />
          {/* Nothing is selected, so this space is free: spend it on what the
              next click is rather than leaving it blank. */}
          <div className="border-b border-shell-line/70 px-4 py-3.5">
            <h3 className="font-display text-[0.8125rem] font-extrabold uppercase tracking-[0.1em] text-shell-ink">
              Next steps
            </h3>
            <ul className="mt-2.5 space-y-2 text-[0.8125rem] leading-[1.5] text-shell-text">
              <li>
                <strong className="text-shell-ink">Click a clip</strong> in the timeline — trim,
                crop, grade and sound all appear here.
              </li>
              <li>
                <strong className="text-shell-ink">Split</strong> at the playhead with <Key>S</Key>,
                and nudge a clip with the arrow keys.
              </li>
              <li>
                <strong className="text-shell-ink">Add media</strong> by dropping files anywhere on
                this page.
              </li>
              <li>
                <strong className="text-shell-ink">Export</strong> when you are done — the
                improve-quality pass lives in that dialog.
              </li>
            </ul>
          </div>
          <DemotedContext.Provider value>
            <TitleTemplates api={api} />
          </DemotedContext.Provider>
        </>
      )}
    </div>
  );
}
