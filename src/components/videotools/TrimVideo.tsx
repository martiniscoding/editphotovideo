"use client";

import { useCallback, useMemo, useState } from "react";
import { Button, Chips, Note, Panel, Row, Warn } from "../tools/ToolShell";
import { exportProject } from "../../video/export";
import { estimateSize, estimateTime, formatBytes, formatDuration } from "../../video/quality";
import { projectDuration } from "../../video/types";
import { RangeFields, RangePreview, TrimBar, type Range } from "./ClipPicker";
import { baseSettings, cutRange, keepRange } from "./derive";
import { useExportJob } from "./useExportJob";
import { baseName, useVideoSource } from "./useVideoSource";
import {
  ActionBar,
  Finish,
  JobProgress,
  OtherTools,
  SourceCard,
  VideoDropZone,
  VideoToolPage,
  WhyLocal,
  timecode,
  useResettable,
} from "./VideoToolShell";

/**
 * Trim: keep one piece, or take one piece out.
 *
 * The second verb is the one every editor makes hard. Removing a middle
 * section in CapCut is split, split, select, delete, and in Premiere the
 * documented way to close the gap afterwards is Alt-delete — a confession
 * that the default is wrong. Here it is a radio button, and the engine's own
 * `rippleDelete` does the lifting and the closing in one call.
 *
 * The typed timecode boxes exist because of a specific review: *"there is
 * nowhere to edit the length except by the slider"*.
 */

type Mode = "keep" | "cut";

export default function TrimVideo() {
  const src = useVideoSource();
  const job = useExportJob();

  const [mode, setMode] = useState<Mode>("keep");
  const duration = src.source?.asset.duration ?? 0;

  // Half the clip selected on arrival: a selection that is visibly a
  // selection reads as something to drag, where the whole video reads as
  // nothing having happened yet.
  const [range, setRange] = useResettable<Range>(src.source?.asset.id ?? "", () => {
    const d = src.source?.asset.duration ?? 5;
    return { a: 0, b: d > 10 ? Math.round(d * 0.5 * 10) / 10 : d };
  });
  const [scrub, setScrub] = useState<number | null>(null);

  const project = useMemo(() => {
    if (!src.source) return null;
    return mode === "keep"
      ? keepRange(src.source.project, range.a, range.b)
      : cutRange(src.source.project, range.a, range.b);
  }, [src.source, mode, range.a, range.b]);

  const settings = useMemo(() => {
    if (!project || !src.caps || !src.source) return null;
    return baseSettings(project, src.caps, `${baseName(src.source.file.name)}-trimmed`);
  }, [project, src.caps, src.source]);

  const outLength = project ? projectDuration(project) : 0;
  const predicted = settings ? estimateSize(settings, outLength) : 0;
  const eta =
    settings && project && src.caps ? estimateTime(settings, project, src.caps) : null;

  const run = useCallback(() => {
    if (!project || !settings || !src.source) return;
    const deps = { blobs: src.source.blobs };
    job.run((onProgress, signal) => exportProject(project, settings, deps, onProgress, signal));
  }, [project, settings, src.source, job]);

  const nothingLeft = outLength <= 0.05;

  return (
    <VideoToolPage
      title="Trim a video"
      lede="Drag two handles, or type the times. Keep the part you want, or cut a piece out of the middle and let the rest close up behind it — no timeline, no splitting, no gap to tidy afterwards."
    >
      {!src.source ? (
        <div className="grid gap-5">
          <VideoDropZone onFile={src.open} busy={src.loading} label="Drop a video here to trim it" />
          {src.error && <Warn>{src.error}</Warn>}
          <WhyLocal extra="No length cap — an hour-long recording trims the same as a ten-second one." />
          <Note>
            Trimming re-encodes the picture, so the result is a clean file that plays
            everywhere rather than one that starts on a broken frame.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5">
          <SourceCard
            facts={{
              name: src.source.file.name,
              size: src.source.file.size,
              width: src.source.asset.width,
              height: src.source.asset.height,
              duration: src.source.asset.duration,
              frameRate: src.source.asset.frameRate,
              hasAudio: src.source.asset.hasAudio,
              hasVideo: src.source.asset.hasVideo,
            }}
            onReset={() => {
              job.clear();
              src.reset();
            }}
          />

          {job.result && (
            <Finish
              headline={`Done — ${job.result.width} × ${job.result.height}, ${timecode(job.result.duration)}, ${formatBytes(job.result.blob.size)}, no watermark.`}
              fileName={job.result.fileName}
              detail={`Was ${timecode(duration)}. Nothing left this tab.`}
              onDownload={job.saveAgain}
              onAgain={() => job.clear()}
              againLabel="Trim another piece"
            />
          )}

          <Panel title="The piece">
            <RangePreview url={src.source.asset.url} range={range} scrub={scrub} className="mb-4" />
            <TrimBar
              duration={duration}
              value={range}
              onChange={setRange}
              posterUrl={src.source.asset.url}
              onScrub={setScrub}
            />
            <div className="mt-4">
              <RangeFields duration={duration} value={range} onChange={setRange} />
            </div>
          </Panel>

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
            <Panel title="What to do with it">
              <Row label="The selection">
                <Chips
                  options={[
                    { id: "keep", label: "Keep this part" },
                    { id: "cut", label: "Cut this part out" },
                  ]}
                  value={mode}
                  onChange={(m) => setMode(m as Mode)}
                />
              </Row>
              <Note>
                {mode === "keep"
                  ? "Everything before and after the handles is dropped, and what is left starts at zero."
                  : "The highlighted piece is lifted out and the two ends join up — what plays after the cut moves earlier to meet it. The sound moves with the picture."}
              </Note>
            </Panel>

            <Panel title="What you will get">
              {nothingLeft ? (
                <Warn>
                  That leaves nothing at all. {mode === "cut"
                    ? "Cutting out the whole video is the same as deleting it — drag the handles in, or switch to Keep this part."
                    : "Drag the handles apart to select at least a fraction of a second."}
                </Warn>
              ) : (
                <>
                  <p className="font-display text-[1.5rem] font-extrabold tracking-[-0.02em] text-bright">
                    {timecode(outLength)}
                  </p>
                  <p className="mt-1.5 text-[0.9375rem] text-dim">
                    {src.source.asset.width} × {src.source.asset.height} · about{" "}
                    {formatBytes(predicted)} · was {timecode(duration)}
                  </p>
                  <div className="mt-3">
                    <Note>
                      Same size and frame rate as the file you put in.{" "}
                      {eta !== null ? `Takes ${formatDuration(eta)} here. ` : ""}
                      If you need it smaller as well,{" "}
                      <a href="/video/compress/" className="font-semibold text-bright underline">
                        compress it to a size
                      </a>{" "}
                      afterwards.
                    </Note>
                  </div>
                </>
              )}
              {job.error && (
                <div className="mt-4">
                  <Warn>{job.error}</Warn>
                </div>
              )}
            </Panel>
          </div>

          {job.running && job.progress ? (
            <JobProgress
              job={{
                progress: job.progress.progress,
                message: job.progress.message,
                eta: job.progress.eta,
              }}
              onCancel={job.cancel}
            />
          ) : (
            <ActionBar>
              <Button onClick={run} disabled={nothingLeft || !settings}>
                {mode === "keep" ? "Keep this part" : "Cut it out"}
              </Button>
              <span className="text-[0.875rem] text-muted">
                {nothingLeft ? "nothing selected" : `${timecode(outLength)} out, no watermark`}
              </span>
            </ActionBar>
          )}

          <OtherTools except="/video/trim/" />
        </div>
      )}
    </VideoToolPage>
  );
}
