"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/editor/encode";
import { bitrateFor, recommendedSettings } from "@/video/quality";
import type { Capabilities, ExportSettings, Project } from "@/video/types";
import { NEUTRAL_ENHANCE } from "@/video/types";
import { BarButton, Icon, Row } from "../editor/ui";
import { Group } from "./ui.video";
import ExportDestinations, { ExportOther } from "./ExportDestinations";
import { containerFor, likelyVideoCodec } from "@/video/encode";
import { extensionFor } from "@/video/export-common";
import ExportSettingsView from "./ExportSettingsView";
import type { EditorApi, ExportKind } from "./useEditor";
import { VIcon } from "./vicons";
import {
  factsFor,
  factsLine,
  settingsForDestination,
  type DestinationId,
} from "./destinations";
import { clamp, downloadBlob, fmtDuration, totalDuration } from "./util";

/**
 * The export dialog.
 *
 * It used to open on **Quality**, **Size / Resolution** and a bitrate, which
 * are three questions a beginner cannot answer. It now opens on one they can
 * — *where is this going* — and derives all three from the answer. Clipchamp,
 * the easiest tool in this market, has no bitrate control at all and writes
 * its entire export vocabulary in destinations, file sizes and upload speeds;
 * Premiere, a professional tool, still ships a named YouTube preset because
 * even professionals would rather pick a destination than a number.
 *
 * Nothing was removed. "Set it myself" is the dialog that was here before,
 * complete, one click away, and it shares this component's settings object so
 * switching views never loses a choice.
 *
 * The other change is the last line. The finish used to read "The file is
 * ready." The research is unambiguous that affection in review corpora
 * attaches to one specific moment where something tedious happened
 * instantly — so the finish now says what actually happened, including the
 * two things that are true here and are not true of the tools people come
 * from: no watermark, and nothing left the tab.
 */

type View = "where" | "other" | "expert";

function defaultSettings(p: Project): ExportSettings {
  return {
    container: "mp4",
    videoCodec: "avc",
    audioCodec: "aac",
    width: p.width,
    height: p.height,
    frameRate: p.frameRate,
    rateControl: "quality",
    quality: 72,
    bitrate: Math.round(p.width * p.height * p.frameRate * 0.08),
    keyframeInterval: 2,
    audioBitrate: 192_000,
    sampleRate: 48_000,
    channels: 2,
    includeAudio: true,
    scaleKernel: "lanczos",
    enhance: { ...NEUTRAL_ENHANCE },
    burnCaptions: false,
    fileName: (p.name || "video").replace(/[^\w\- ]+/g, "").trim() || "video",
  };
}

export default function ExportDialog({
  api,
  onClose,
  autoEnhance = false,
}: {
  api: EditorApi;
  onClose: () => void;
  /** Set by the ?panel=export&enhance=1 deep link from /video. */
  autoEnhance?: boolean;
}) {
  const project = api.project;
  const duration = Math.max(0.1, project.duration || totalDuration(project));
  const caps: Capabilities | null = api.caps;
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const [settings, setSettings] = useState<ExportSettings>(() =>
    caps ? recommendedSettings(project, caps) : defaultSettings(project),
  );
  /* "Keep it exactly as it is" is the default because it is the least
     surprising answer and because it is what the old dialog did anyway. It
     means the primary button always works: no dead end on a first open. */
  const [destination, setDestination] = useState<DestinationId>("same");
  const [view, setView] = useState<View>(autoEnhance ? "expert" : "where");
  /** Set by “Save another format”, which puts the settings back. */
  const [dismissed, setDismissed] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const [busyNote, setBusyNote] = useState<string | null>(null);

  const job = api.exporting;
  const running = job !== null && job.stage !== "done" && job.stage !== "cancelled" && job.stage !== "failed";

  /* ---- source size, for the enlargement note ------------------------- */

  const source = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const c of project.clips) {
      const a = project.assets.find((x) => x.id === c.assetId);
      if (a && a.width > 0 && a.width * a.height > w * h) {
        w = a.width;
        h = a.height;
      }
    }
    if (!w) {
      const a = project.assets.find((x) => x.width > 0);
      if (a) {
        w = a.width;
        h = a.height;
      }
    }
    return { w, h };
  }, [project.clips, project.assets]);

  /* ---- the settings that will actually run --------------------------- */

  /**
   * `estimateSize` and the encoder both read `settings.bitrate`, so a quality
   * target has to become a number of bits somewhere. Deriving it here rather
   * than storing it keeps one source of truth: move the quality slider and
   * the readout, the preset cards and the exported file all change together.
   */
  const effective: ExportSettings = useMemo(
    () =>
      settings.rateControl === "quality"
        ? {
            ...settings,
            bitrate: bitrateFor(
              settings.width,
              settings.height,
              settings.frameRate,
              settings.quality,
              settings.videoCodec,
            ),
          }
        : settings,
    [settings],
  );

  /** What the chosen destination card promises, recomputed as the user edits. */
  const facts = useMemo(
    () => factsFor(effective, project, caps, duration),
    [effective, project, caps, duration],
  );

  // The "Audio only" preset is the one setup that describes a file with no
  // picture, and it says so by asking for no video bits. Reading it off the
  // settings keeps the preset list's own state inside the view that owns it.
  const audioOnly = effective.includeAudio && effective.bitrate <= 0;

  /* ---- modal plumbing -------------------------------------------------- */

  useEffect(() => {
    const el = dialogRef.current;
    el?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (running) setAskClose(true);
        else onClose();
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
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, running]);

  // The finished file outlives the progress record: `api.exporting` is back
  // to null by the time the job is done, so the summary is gated on the
  // result itself rather than on a stage that has already been cleared.
  const result = dismissed ? null : api.exportResult;

  /* ---- actions --------------------------------------------------------- */

  /** Install a destination's derived settings, keeping the user's own clean-up. */
  const pick = useCallback(
    (id: DestinationId) => {
      setDestination(id);
      setSettings((s) => settingsForDestination(id, s, project, caps, duration));
    },
    [caps, duration, project],
  );

  /* The dialog opens before capabilities are known on a cold load, so the
     default destination's numbers have to be installed once they arrive —
     otherwise the first card the user sees is priced off `defaultSettings`.
     Runs once; `pick` after that is the user's own doing. */
  const primed = useRef(false);
  useEffect(() => {
    if (primed.current || !caps || autoEnhance) return;
    primed.current = true;
    setSettings((s) => settingsForDestination("same", s, project, caps, duration));
    // Deliberately not reacting to later project edits: the user may have
    // chosen a destination by then and re-deriving would overwrite it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caps]);

  async function start(kind: ExportKind = "video") {
    setDismissed(false);
    try {
      await api.startExport(effective, kind);
    } catch {
      api.toast("The export could not be started", "bad");
    }
  }

  async function saveFrame() {
    setBusyNote("Rendering the picture…");
    try {
      await api.exportFrame(effective, api.time);
    } finally {
      setBusyNote(null);
    }
  }

  /* ---- render ----------------------------------------------------------- */

  return (
    <div
      className="fixed inset-0 z-[80] grid place-items-center bg-[rgba(6,5,10,0.78)] p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-export-title"
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (running) setAskClose(true);
        else onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="epv-shell epv-scroll flex max-h-full w-full max-w-[44rem] flex-col overflow-y-auto rounded-[16px] border border-shell-line bg-shell-2 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.9)] outline-none"
      >
        <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-shell-line bg-shell-2/95 px-5 py-3.5 backdrop-blur">
          <h2 id="video-export-title" className="font-display text-[1.0625rem] font-bold text-shell-ink">
            Export
          </h2>
          <span className="font-mono text-[0.75rem] text-shell-text">
            {fmtDuration(duration)} · {settings.width}×{settings.height}
          </span>
          <button
            type="button"
            onClick={() => (running ? setAskClose(true) : onClose())}
            aria-label="Close"
            className="ml-auto grid h-9 w-9 place-items-center rounded-full text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
          >
            <Icon.Close />
          </button>
        </header>

        {/* ---- finished ------------------------------------------------ */}
        {result ? (
          <Group title="Done">
            <Finished
              fileName={result.fileName}
              bytes={result.blob.size}
              width={result.width}
              height={result.height}
              elapsed={result.elapsed}
            />
            <Row>
              <BarButton primary onClick={() => downloadBlob(result.blob, result.fileName)}>
                <Icon.Download /> Download it again
              </BarButton>
              <BarButton onClick={() => setDismissed(true)}>Save another format</BarButton>
              <BarButton onClick={onClose}>Close</BarButton>
            </Row>
          </Group>
        ) : job?.stage === "done" ? (
          <Group title="Done">
            <Finished fileName={settings.fileName} bytes={job.bytes} width={settings.width} height={settings.height} elapsed={0} />
            <Row>
              <BarButton primary onClick={onClose}>
                Close
              </BarButton>
            </Row>
          </Group>
        ) : job && running ? (
          /* ---- running ------------------------------------------------ */
          <Group title="Exporting">
            <div aria-live="polite">
              <p className="text-[0.9375rem] text-shell-ink">{job.message || stageLabel(job.stage)}</p>
              <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-shell-ink/10">
                <div
                  // Violet, like every other "this is happening now" bar in
                  // the editor; coral is reserved for the primary action.
                  className="h-full rounded-full bg-green-on-shell transition-[width] duration-200"
                  style={{ width: `${clamp(job.progress, 0, 1) * 100}%` }}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(clamp(job.progress, 0, 1) * 100)}
                />
              </div>
              <p className="mt-2 font-mono text-[0.75rem] text-shell-text">
                {job.frame} / {job.frames} frames · {formatBytes(job.bytes)} written ·{" "}
                {job.eta === null ? "estimating…" : `${fmtDuration(job.eta)} left`}
              </p>
            </div>
            {caps?.fallbackOnly && (
              <p className="mt-3 flex items-start gap-2 rounded-[9px] border border-coral/40 bg-coral-dim/60 px-2.5 py-2 text-[0.8125rem] text-shell-ink">
                <span className="mt-0.5 shrink-0 text-coral">
                  <VIcon.Warning />
                </span>
                This browser has no frame-accurate encoder, so the film is being recorded in real
                time. It will take at least as long as the film lasts, and the window needs to stay
                open.
              </p>
            )}
            <Row>
              <BarButton danger onClick={() => api.cancelExport()}>
                Cancel
              </BarButton>
            </Row>
          </Group>
        ) : (
          /* ---- settings ------------------------------------------------ */
          <>
            {job && (job.stage === "failed" || job.stage === "cancelled") && (
              <p
                role="alert"
                className="border-b border-shell-line px-5 py-3 text-[0.8125rem] text-coral"
              >
                {job.stage === "cancelled" ? "Export cancelled." : `Export failed. ${job.message}`}
              </p>
            )}

            {view === "other" ? (
              <ExportOther
                settings={effective}
                duration={duration}
                busy={busyNote !== null}
                onBack={() => setView("where")}
                onAudio={() => void start("audio")}
                onGif={() => void start("gif")}
                onFrame={() => void saveFrame()}
              />
            ) : view === "expert" ? (
              <ExportSettingsView
                api={api}
                project={project}
                duration={duration}
                settings={settings}
                setSettings={setSettings}
                effective={effective}
                source={source}
                autoEnhance={autoEnhance}
              />
            ) : (
              <ExportDestinations
                api={api}
                project={project}
                duration={duration}
                settings={settings}
                setSettings={setSettings}
                destination={destination}
                onPick={pick}
                onOther={() => setView("other")}
              />
            )}

            {view !== "other" && (
              <div className="border-t border-shell-line px-5 py-2.5">
                <button
                  type="button"
                  onClick={() => setView(view === "expert" ? "where" : "expert")}
                  className="text-[0.8125rem] font-semibold text-green-on-shell hover:text-shell-ink"
                >
                  {view === "expert"
                    ? "← Back to where it is going"
                    : "Set it myself — quality, size, codec →"}
                </button>
              </div>
            )}

            {view !== "other" && (
              <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-shell-line bg-shell-2/95 px-5 py-3.5 backdrop-blur">
                <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-shell-text">
                  {/* The name the export will really write. Two things move
                      it: H.264 forces MP4 whatever container is chosen, and a
                      browser that cannot encode the chosen codec falls back to
                      one that may want a different container. Reading only the
                      chosen codec promised `.webm` to a Safari user whose file
                      landed as `.mp4`. */}
                  {busyNote ??
                    `${settings.fileName}.${extensionFor(
                      containerFor(
                        likelyVideoCodec(settings.videoCodec, caps),
                        settings.container,
                      ),
                    )} · ${factsLine(facts, formatBytes)}`}
                </span>
                <BarButton
                  primary
                  // The "Audio only" preset describes a file with no picture,
                  // so exporting it as a video handed back a full-size MP4 —
                  // the one thing its label promises you will not get.
                  onClick={() => void start(audioOnly ? "audio" : "video")}
                  disabled={!project.clips.length}
                >
                  <Icon.Download />{" "}
                  {audioOnly ? "Export audio" : "Export video"}
                </BarButton>
              </div>
            )}
          </>
        )}

        {askClose && (
          <div className="fixed inset-0 z-[90] grid place-items-center bg-[rgba(6,5,10,0.8)] p-4">
            <div className="w-full max-w-[20rem] rounded-[14px] border border-shell-line bg-shell-2 p-4">
              <h3 className="font-display text-[1rem] font-bold text-shell-ink">Stop the export?</h3>
              <p className="mt-2 text-[0.8125rem] text-shell-text">
                It is still rendering. Closing now throws away the frames done so far.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAskClose(false)}
                  className="h-9 rounded-full px-3 text-[0.8125rem] font-semibold text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                >
                  Keep going
                </button>
                <button
                  type="button"
                  onClick={() => {
                    api.cancelExport();
                    setAskClose(false);
                    onClose();
                  }}
                  className="h-9 rounded-full border border-coral/40 px-4 text-[0.8125rem] font-semibold text-coral hover:bg-coral-dim"
                >
                  Stop and close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   The finish line
--------------------------------------------------------------------------- */

/**
 * The last thing anyone reads, and — per the research — the moment that
 * decides whether they come back. "The file is ready" says nothing. This says
 * what happened, in the four facts that matter: the size of the picture, the
 * size of the file, that nobody stamped a logo on it, and that none of it
 * went anywhere.
 */
function Finished({
  fileName,
  bytes,
  width,
  height,
  elapsed,
}: {
  fileName: string;
  bytes: number;
  width: number;
  height: number;
  elapsed: number;
}) {
  const shape = width > 0 && height > 0 ? `${width}×${height}` : "audio only";
  return (
    <>
      <p className="flex items-start gap-2 text-[1rem] leading-snug text-shell-ink">
        <span className="mt-0.5 shrink-0 text-mint">
          <VIcon.Check />
        </span>
        <span>
          <strong className="font-semibold">
            Done — {shape}, {formatBytes(bytes)}, no watermark.
          </strong>{" "}
          Nothing left this tab.
        </span>
      </p>
      <p className="mt-1.5 font-mono text-[0.75rem] text-shell-text">
        Saved as {fileName}
        {elapsed > 0 ? ` · rendered in ${fmtDuration(elapsed)}` : ""}
      </p>
    </>
  );
}

function stageLabel(stage: string): string {
  switch (stage) {
    case "preparing":
      return "Getting ready…";
    case "video":
      return "Rendering the picture…";
    case "audio":
      return "Mixing the sound…";
    case "muxing":
      return "Writing the file…";
    default:
      return "Working…";
  }
}
