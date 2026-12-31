"use client";

import { useCallback, useMemo, useState } from "react";
import { Button, Chips, Note, Panel, Row, Warn } from "../tools/ToolShell";
import { exportProject } from "../../video/export";
import { estimateSize, estimateTime, formatBytes, formatDuration } from "../../video/quality";
import { projectDuration } from "../../video/types";
import { baseSettings, fitInside, formatSettings } from "./derive";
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
} from "./VideoToolShell";

/**
 * Change the format.
 *
 * `video converter` is a million searches a month in the US alone, and the
 * reason is almost always the same sentence: *this file will not open / will
 * not upload*. So the formats are named by what they are for, never by codec,
 * and MP4 is the default because "plays everywhere" is the answer to the
 * question actually being asked.
 *
 * What this cannot do is honest and worth stating on the page: it can read
 * anything *this browser* can play. A MKV full of H.265 on a machine with no
 * HEVC decoder will not open here, and no amount of UI will change that — so
 * the import error says to re-save it as MP4 rather than leaving a dead end.
 */

const SIZES = [
  { id: "same", label: "Same size", cap: 0 },
  { id: "1080", label: "1080p", cap: 1080 },
  { id: "720", label: "720p", cap: 720 },
  { id: "480", label: "480p", cap: 480 },
] as const;

type SizeId = (typeof SIZES)[number]["id"];

export default function ConvertVideo() {
  const src = useVideoSource({ needsPicture: false });
  const job = useExportJob();

  const [to, setTo] = useState<"mp4" | "webm">("mp4");
  const [size, setSize] = useState<SizeId>("same");
  const [keepAudio, setKeepAudio] = useState(true);

  const canWebm = (src.caps?.encodeVideo.includes("vp9") ?? false) ||
    (src.caps?.encodeVideo.includes("av1") ?? false);

  const settings = useMemo(() => {
    if (!src.source || !src.caps) return null;
    const base = baseSettings(
      src.source.project,
      src.caps,
      `${baseName(src.source.file.name)}`,
    );
    const shaped = formatSettings(base, src.caps, to, keepAudio && src.source.asset.hasAudio);
    const cap = SIZES.find((s) => s.id === size)?.cap ?? 0;
    if (cap <= 0 || base.height <= cap) return shaped;
    const fitted = fitInside(base.width, base.height, Math.round((cap * 16) / 9), cap);
    return { ...shaped, width: fitted.w, height: fitted.h, scaleKernel: "lanczos" as const };
  }, [src.source, src.caps, to, size, keepAudio]);

  const duration = src.source ? projectDuration(src.source.project) : 0;
  const predicted = settings ? estimateSize(settings, duration) : 0;
  const eta =
    settings && src.source && src.caps ? estimateTime(settings, src.source.project, src.caps) : null;

  const run = useCallback(() => {
    if (!settings || !src.source) return;
    const deps = { blobs: src.source.blobs };
    const project = src.source.project;
    job.run((onProgress, signal) => exportProject(project, settings, deps, onProgress, signal));
  }, [settings, src.source, job]);

  const fromExt = (src.source?.file.name.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase();

  return (
    <VideoToolPage
      title="Convert a video to MP4"
      lede="MOV, WebM, MKV, AVI, M4V — in one side, a clean MP4 out the other. Or go the other way and make a WebM. No upload, no queue, no file size limit, and the result carries no watermark."
    >
      {!src.source ? (
        <div className="grid gap-5">
          <VideoDropZone onFile={src.open} busy={src.loading} label="Drop the video to convert" />
          {src.error && <Warn>{src.error}</Warn>}
          <WhyLocal extra="Converting a 4 GB file is the same as converting a 4 MB one: it starts immediately." />
          <Note>
            This reads whatever your browser can play — MP4, MOV, WebM, M4V, most MKV, many
            AVI. If a file will not open, it almost always means the codec inside it is one
            the browser does not ship, and re-saving it as MP4 wherever it came from is the
            quickest way past that.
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
              headline={`Done — ${job.result.width} × ${job.result.height}, ${formatBytes(job.result.blob.size)}, ${job.result.fileName.endsWith(".webm") ? "WebM" : "MP4"}, no watermark.`}
              fileName={job.result.fileName}
              detail={`${fromExt ? `${fromExt} in, ` : ""}${timecode(job.result.duration)} out. Nothing left this tab.`}
              onDownload={job.saveAgain}
              onAgain={() => job.clear()}
              againLabel="Convert it to something else"
            />
          )}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
            <Panel title="What do you need">
              <Row label="The format">
                <Chips
                  options={[
                    { id: "mp4", label: "MP4 — plays everywhere" },
                    {
                      id: "webm",
                      label: "WebM — smaller, for the web",
                      disabled: !canWebm,
                      title: canWebm
                        ? "Smaller at the same quality; every current browser opens it."
                        : "This browser has no WebM encoder, so only MP4 is available here.",
                    },
                  ]}
                  value={to}
                  onChange={(v) => setTo(v as "mp4" | "webm")}
                />
              </Row>
              <Note>
                {to === "mp4"
                  ? "MP4 is the one every phone, TV, editor and upload form accepts. If you are not sure, this is the answer."
                  : "WebM is about a third smaller at the same quality and every current browser plays it. Older TVs, some editors and a few upload forms still will not."}
              </Note>

              <div className="mt-5">
                <Row label="How big">
                  <Chips
                    options={SIZES.map((s) => ({
                      id: s.id,
                      label: s.label,
                      disabled: s.cap > 0 && (src.source?.asset.height ?? 0) <= s.cap,
                      title:
                        s.cap > 0 && (src.source?.asset.height ?? 0) <= s.cap
                          ? "Your file is already this small or smaller — making it bigger would not add any detail."
                          : undefined,
                    }))}
                    value={size}
                    onChange={(v) => setSize(v as SizeId)}
                  />
                </Row>
                <Note>
                  Leave it at Same size unless something is rejecting the file for being too
                  large. Shrinking throws detail away and cannot be undone — your original is
                  untouched either way.
                </Note>
              </div>

              <div className="mt-5">
                <Row label="The sound">
                  <Chips
                    options={[
                      { id: "keep", label: "Keep it" },
                      { id: "drop", label: "Silent" },
                    ]}
                    value={keepAudio ? "keep" : "drop"}
                    onChange={(v) => setKeepAudio(v === "keep")}
                  />
                </Row>
                {!src.source.asset.hasAudio && (
                  <Note>There is no sound in this file, so the result is silent either way.</Note>
                )}
              </div>
            </Panel>

            <Panel title="What you will get">
              {settings ? (
                <>
                  <p className="font-display text-[1.5rem] font-extrabold tracking-[-0.02em] text-bright">
                    {settings.width} × {settings.height}
                  </p>
                  <p className="mt-1.5 text-[0.9375rem] text-dim">
                    {to === "mp4" ? "MP4" : "WebM"} · about {formatBytes(predicted)} ·{" "}
                    {timecode(duration)} · {Math.round(settings.frameRate)} fps
                  </p>
                  <div className="mt-3">
                    <Note>
                      {formatBytes(src.source.file.size)} in, about {formatBytes(predicted)} out.
                      {eta !== null ? ` Takes ${formatDuration(eta)} on a machine like this one.` : ""}{" "}
                      Converting always re-encodes, so this is a new file at a good quality
                      rather than a copy of the old bits.
                    </Note>
                  </div>
                  {src.caps?.fallbackOnly && (
                    <div className="mt-3">
                      <Warn>
                        This browser has no frame-accurate encoder, so the conversion runs in
                        real time — a two-minute video takes about two minutes — and the
                        result will be a WebM whatever is chosen above. Chrome, Edge or
                        Safari 17 and later do it far faster.
                      </Warn>
                    </div>
                  )}
                  <div className="mt-3">
                    <Note>
                      Only need the sound?{" "}
                      <a href="/video/audio/" className="font-semibold text-bright underline">
                        Get the audio
                      </a>{" "}
                      writes an M4A or a WAV in seconds instead of minutes.
                    </Note>
                  </div>
                </>
              ) : (
                <Note>Working out what this browser can encode…</Note>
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
              <Button onClick={run} disabled={!settings}>
                Convert to {to === "mp4" ? "MP4" : "WebM"}
              </Button>
              <span className="text-[0.875rem] text-muted">
                {settings ? `about ${formatBytes(predicted)}` : ""}
              </span>
            </ActionBar>
          )}

          <OtherTools except="/video/convert/" />
        </div>
      )}
    </VideoToolPage>
  );
}
