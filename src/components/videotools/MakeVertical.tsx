"use client";

import { useCallback, useMemo, useState } from "react";
import { Button, Chips, Note, Panel, Row, Slider, Warn } from "../tools/ToolShell";
import { exportProject } from "../../video/export";
import { estimateSize, estimateTime, formatBytes, formatDuration } from "../../video/quality";
import { projectDuration } from "../../video/types";
import { SHAPES, baseSettings, panRange, reframe, type FillMode, type Shape } from "./derive";
import { useExportJob } from "./useExportJob";
import { useStillPreview } from "./useStillPreview";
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
  useSettled,
} from "./VideoToolShell";

/**
 * Put a landscape video in a phone-shaped frame.
 *
 * The defining task of the short-form era and the one whose manual version is
 * most painful: an open Adobe feature request asks for recordable macros and
 * its motivating example is exactly this, "many manual steps per clip".
 *
 * Three honest strategies, which is the fork nobody explains:
 *
 *  - **Fill the frame** — the picture covers the whole 9:16 and the sides are
 *    gone. Right when the subject is centred; wrong when two people are stood
 *    at opposite edges.
 *  - **Keep everything, blurred edges** — the whole shot sits in the middle on
 *    a bed of itself, blown up and blurred. This is what every phone editor
 *    does and it is one field on the clip here, drawn by the renderer the
 *    export already uses.
 *  - **Keep everything, plain bars** — the same, on a flat colour.
 *
 * The preview is a real export frame, not an impression of one: see
 * `useStillPreview`.
 */

const MODES: { id: FillMode; label: string; hint: string }[] = [
  {
    id: "crop",
    label: "Fill the frame",
    hint: "The picture covers the whole frame and the sides are cut off. Best when whatever matters is near the middle — use the slider below to choose which part to keep.",
  },
  {
    id: "blur",
    label: "Keep everything, blurred edges",
    hint: "Nothing is cut off. The gaps are filled with the same picture, blown up and blurred, so the shot floats on a bed of its own colour. This is the look phone editors use.",
  },
  {
    id: "colour",
    label: "Keep everything, plain bars",
    hint: "Nothing is cut off and the gaps are a flat colour. Cleanest for text, diagrams and screen recordings, where a blurred bed is just noise.",
  },
];

export default function MakeVertical() {
  const src = useVideoSource();
  const job = useExportJob();

  const [shapeId, setShapeId] = useState("9:16");
  const [mode, setMode] = useState<FillMode>("crop");
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [at, setAt] = useState(0);

  const shape: Shape = SHAPES.find((s) => s.id === shapeId) ?? SHAPES[0];
  const duration = src.source?.asset.duration ?? 0;

  const project = useMemo(() => {
    if (!src.source) return null;
    return reframe(src.source.project, shape, mode, { x: panX, y: panY });
  }, [src.source, shape, mode, panX, panY]);

  const settings = useMemo(() => {
    if (!project || !src.caps || !src.source) return null;
    const base = baseSettings(project, src.caps, `${baseName(src.source.file.name)}-${shape.id.replace(":", "x")}`);
    return {
      ...base,
      width: shape.width,
      height: shape.height,
      // 30 is what every short-form platform re-encodes to anyway, and it
      // halves the export time on 60 fps phone footage.
      frameRate: Math.min(30, base.frameRate > 0 ? base.frameRate : 30),
    };
  }, [project, src.caps, src.source, shape]);

  /* How far the picture can move before its own edge shows. */
  const pan = useMemo(() => {
    const a = src.source?.asset;
    const clip = project?.clips[0];
    if (!a || !clip || a.width <= 0) return { x: 0, y: 0 };
    return panRange(a.width, a.height, shape.width, shape.height, clip.transform.scale);
  }, [src.source, project, shape]);

  const previewKey = `${src.source?.asset.id ?? ""}|${shapeId}|${mode}|${panX.toFixed(3)}|${panY.toFixed(3)}|${at.toFixed(2)}`;
  const settled = useSettled(previewKey, 280);
  const preview = useStillPreview({
    project,
    settings,
    blobs: src.source?.blobs ?? null,
    time: at,
    key: settled,
    enabled: !job.running,
  });

  const outLength = project ? projectDuration(project) : 0;
  const predicted = settings ? estimateSize(settings, outLength) : 0;
  const eta = settings && project && src.caps ? estimateTime(settings, project, src.caps) : null;

  const run = useCallback(() => {
    if (!project || !settings || !src.source) return;
    const deps = { blobs: src.source.blobs };
    job.run((onProgress, signal) => exportProject(project, settings, deps, onProgress, signal));
  }, [project, settings, src.source, job]);

  const srcIsWider =
    (src.source?.asset.width ?? 0) / Math.max(1, src.source?.asset.height ?? 1) >
    shape.width / shape.height;

  return (
    <VideoToolPage
      title="Make a video vertical"
      lede="Turn a widescreen clip into the shape Reels, TikTok and Shorts want. Fill the frame and lose the sides, or keep the whole picture on a blurred bed — you can see which you prefer before anything is encoded."
    >
      {!src.source ? (
        <div className="grid gap-5">
          <VideoDropZone onFile={src.open} busy={src.loading} label="Drop a video here to reshape it" />
          {src.error && <Warn>{src.error}</Warn>}
          <WhyLocal extra="Unreleased footage, a client's product, somebody's children — none of it is uploaded." />
          <Note>
            Works the other way too: a vertical phone clip can be put into a 16:9 YouTube
            frame, with the sides filled rather than stretched.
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
              headline={`Done — ${job.result.width} × ${job.result.height}, ${formatBytes(job.result.blob.size)}, no watermark.`}
              fileName={job.result.fileName}
              detail={`${src.source.asset.width} × ${src.source.asset.height} in, ${shape.label.toLowerCase()} out. Nothing left this tab.`}
              onDownload={job.saveAgain}
              onAgain={() => job.clear()}
              againLabel="Make another shape"
            />
          )}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)] lg:items-start">
            <Panel title="What it will look like">
              <div className="flex min-h-[220px] items-center justify-center rounded-[12px] bg-night p-3 ring-1 ring-edge">
                {preview.url ? (
                  // The actual first-class export frame, drawn by the export
                  // pipeline. eslint-disable-next-line is for next/image,
                  // which has nothing to offer a blob URL.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={preview.url}
                    alt={`The frame at ${timecode(at)}, in a ${shape.hint} frame`}
                    className="max-h-[52vh] w-auto max-w-full rounded-[8px]"
                  />
                ) : preview.unavailable ? (
                  <p className="p-6 text-center text-[0.875rem] text-muted">
                    This browser would not give us a WebGL2 context, so there is no preview.
                    The export itself may still work — try it, and if it fails, Chrome, Edge
                    or Safari 17 and later will.
                  </p>
                ) : (
                  <p className="p-6 text-center text-[0.875rem] text-muted">
                    Drawing the frame…
                  </p>
                )}
              </div>
              <div className="mt-4">
                <Row label={`Show me the frame at ${timecode(at)}`}>
                  <Slider
                    value={at}
                    min={0}
                    max={Math.max(0.1, duration - 0.05)}
                    step={0.05}
                    onChange={setAt}
                  />
                </Row>
                <Note>
                  This is a real frame from the real export pipeline — the same code writes
                  the file. {preview.busy ? "Redrawing…" : "What you see is what you get."}
                </Note>
              </div>
            </Panel>

            <div className="grid gap-5">
              <Panel title="What shape">
                <Row label="Where is it going">
                  <Chips
                    options={SHAPES.map((s) => ({ id: s.id, label: s.label, title: s.hint }))}
                    value={shapeId}
                    onChange={setShapeId}
                  />
                </Row>
                <Note>
                  {shape.label} · {shape.hint}
                </Note>
              </Panel>

              <Panel title="What to do with the edges">
                <Chips
                  options={MODES.map((m) => ({ id: m.id, label: m.label }))}
                  value={mode}
                  onChange={(m) => setMode(m as FillMode)}
                />
                <div className="mt-3">
                  <Note>{MODES.find((m) => m.id === mode)?.hint}</Note>
                </div>

                {mode === "crop" && pan.x > 0.005 && (
                  <div className="mt-5">
                    <Row label="Which part to keep, left to right">
                      <Slider
                        value={panX}
                        min={-pan.x}
                        max={pan.x}
                        step={pan.x / 50}
                        onChange={setPanX}
                      />
                    </Row>
                    <Note>
                      Centre is the middle of the shot. Drag it if the person, the face or
                      the thing being pointed at is off to one side.
                    </Note>
                  </div>
                )}
                {mode === "crop" && pan.y > 0.005 && (
                  <div className="mt-4">
                    <Row label="Which part to keep, top to bottom">
                      <Slider
                        value={panY}
                        min={-pan.y}
                        max={pan.y}
                        step={pan.y / 50}
                        onChange={setPanY}
                      />
                    </Row>
                  </div>
                )}
                {mode === "crop" && srcIsWider && (
                  <div className="mt-4">
                    <Note>
                      This is a wide shot going into a tall frame, so most of the width goes.
                      If two people are at opposite edges, no single crop can keep both —
                      that is what &ldquo;keep everything&rdquo; is for.
                    </Note>
                  </div>
                )}
              </Panel>

              <Panel title="What you will get">
                <p className="font-display text-[1.5rem] font-extrabold tracking-[-0.02em] text-bright">
                  {shape.width} × {shape.height}
                </p>
                <p className="mt-1.5 text-[0.9375rem] text-dim">
                  about {formatBytes(predicted)} · {timecode(duration)} ·{" "}
                  {settings ? Math.round(settings.frameRate) : 30} fps
                </p>
                <div className="mt-3">
                  <Note>
                    {eta !== null ? `Takes ${formatDuration(eta)} on a machine like this one. ` : ""}
                    Capped at 30 frames a second, which is what every short-form platform
                    re-encodes to anyway.
                  </Note>
                </div>
                {job.error && (
                  <div className="mt-4">
                    <Warn>{job.error}</Warn>
                  </div>
                )}
              </Panel>
            </div>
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
              <Button onClick={run} disabled={!settings}>
                Make it {shape.id}
              </Button>
              <span className="text-[0.875rem] text-muted">
                {shape.width} × {shape.height}, no watermark
              </span>
            </ActionBar>
          )}

          <OtherTools except="/video/vertical/" />
        </div>
      )}
    </VideoToolPage>
  );
}
