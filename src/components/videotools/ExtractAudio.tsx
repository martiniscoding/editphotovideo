"use client";

import { useCallback, useMemo, useState } from "react";
import { Button, Chips, Note, Panel, Row, Warn } from "../tools/ToolShell";
import { exportAudioOnly, exportProject } from "../../video/export";
import type { VideoExportResult } from "../../video/export-common";
import { mixdown } from "../../video/audio/mix";
import { estimateSize, formatBytes } from "../../video/quality";
import { projectDuration } from "../../video/types";
import { baseSettings } from "./derive";
import { useExportJob } from "./useExportJob";
import { baseName, useVideoSource } from "./useVideoSource";
import { wavFromAudioBuffer } from "./wav";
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
  useBlobUrl,
} from "./VideoToolShell";

/**
 * The sound, on its own — and the opposite, the picture with the sound gone.
 *
 * `mp3 converter` is a million searches a month and `video to mp3` is another
 * 74,000, which is more than enough to deserve a door of its own rather than
 * a line in an export menu.
 *
 * The honest limitation, stated on the page rather than discovered: there is
 * no MP3 encoder in a browser and we are not allowed a dependency, so the
 * compressed option is M4A (AAC). That is the format a phone records in and
 * every player, editor and upload form takes it — but someone who was told
 * "MP3" specifically deserves to be told why they are getting an M4A.
 */

type Job = "m4a" | "wav" | "mute";

export default function ExtractAudio() {
  const src = useVideoSource({ needsPicture: false });
  const job = useExportJob();
  const [which, setWhich] = useState<Job>("m4a");

  // One object URL per audio-only result, revoked when it is replaced.
  // `width > 0` means the result is a video, which has nothing to play here.
  const playUrl = useBlobUrl(
    job.result && job.result.width === 0 ? job.result.blob : null,
  );

  const duration = src.source ? projectDuration(src.source.project) : 0;
  const hasAudio = src.source?.asset.hasAudio ?? false;

  const settings = useMemo(() => {
    if (!src.source || !src.caps) return null;
    const name = baseName(src.source.file.name);
    const base = baseSettings(src.source.project, src.caps, name);
    if (which === "mute") {
      return { ...base, fileName: `${name}-silent`, includeAudio: false };
    }
    return { ...base, fileName: name, includeAudio: true, audioBitrate: 192_000 };
  }, [src.source, src.caps, which]);

  // 16-bit stereo at 48 kHz is exactly 192,000 bytes a second, plus a header.
  const wavBytes = Math.round(duration * 48000 * 2 * 2) + 44;
  // Chrome's AAC encoder treats the requested rate as a ceiling, not a target,
  // and what it actually spends depends on the content: measured yields of
  // 0.55, 0.74 and 0.81 of the request on a 10 s, 30 s and 120 s clip of the
  // same material. There is no constant that is right for all three, so this
  // takes the middle and the page says "about" rather than printing a figure
  // it cannot keep. Predicting the full 192 kbps, as it used to, overstated
  // a two-minute extraction by 83%.
  const AAC_YIELD = 0.75;
  const m4aBytes = Math.round(((192_000 * AAC_YIELD) / 8) * duration * 1.02);
  const mutedBytes = settings && which === "mute" ? estimateSize(settings, duration) : 0;

  const run = useCallback(() => {
    if (!settings || !src.source) return;
    const deps = { blobs: src.source.blobs };
    const project = src.source.project;
    const name = baseName(src.source.file.name);

    if (which === "m4a") {
      job.run((onProgress, signal) =>
        exportAudioOnly(project, settings, deps, onProgress, signal),
      );
      return;
    }
    if (which === "mute") {
      job.run((onProgress, signal) => exportProject(project, settings, deps, onProgress, signal));
      return;
    }

    // WAV. `mixdown` is the engine's own mixer — the same one the MP4 path
    // uses — so this differs from the M4A only in what writes the bytes.
    job.run(async (onProgress, signal): Promise<VideoExportResult> => {
      const started = performance.now();
      onProgress({
        stage: "audio",
        progress: 0.02,
        frame: 0,
        frames: 0,
        eta: null,
        bytes: 0,
        message: "Decoding the soundtrack…",
      });
      const buffer = await mixdown(
        project,
        deps.blobs,
        48000,
        2,
        (f) =>
          onProgress({
            stage: "audio",
            progress: 0.02 + 0.93 * Math.max(0, Math.min(1, f)),
            frame: 0,
            frames: 0,
            eta: null,
            bytes: 0,
            message: f < 0.5 ? "Decoding the soundtrack…" : "Mixing it down…",
          }),
        signal,
      );
      onProgress({
        stage: "muxing",
        progress: 0.96,
        frame: 0,
        frames: 0,
        eta: null,
        bytes: 0,
        message: "Writing the WAV…",
      });
      const blob = wavFromAudioBuffer(buffer);
      return {
        blob,
        fileName: `${name}.wav`,
        width: 0,
        height: 0,
        duration: buffer.duration,
        elapsed: (performance.now() - started) / 1000,
        stage: "done",
        message: `Done — 16-bit stereo at ${buffer.sampleRate / 1000} kHz.`,
        droppedFrames: 0,
        codec: "pcm_s16le",
        realtime: false,
      };
    });
  }, [settings, src.source, which, job]);

  const blocked = which !== "mute" && !hasAudio;

  return (
    <VideoToolPage
      title="Get the audio out of a video"
      lede="Pull the soundtrack out as an M4A or an uncompressed WAV — or go the other way and save the video with the sound removed. The audio-only versions finish in seconds however long the video is, because no picture is encoded."
    >
      {!src.source ? (
        <div className="grid gap-5">
          <VideoDropZone onFile={src.open} busy={src.loading} label="Drop a video or an audio file" />
          {src.error && <Warn>{src.error}</Warn>}
          <WhyLocal extra="A lecture recording, an interview, a voice memo — none of it is uploaded anywhere." />
          <Note>
            This is the one people with something confidential on the tape care about most:
            an interview, a medical consultation, a client call. It is decoded in this tab and
            written back to your downloads folder, and there is no server in between.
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
              headline={
                job.result.width > 0
                  ? `Done — ${job.result.width} × ${job.result.height}, silent, ${formatBytes(job.result.blob.size)}, no watermark.`
                  : `Done — ${timecode(job.result.duration)} of audio, ${formatBytes(job.result.blob.size)}, no watermark.`
              }
              fileName={job.result.fileName}
              detail="Nothing left this tab."
              onDownload={job.saveAgain}
              onAgain={() => job.clear()}
              againLabel="Get a different version"
            >
              {playUrl && (
                <audio controls src={playUrl} className="w-full" />
              )}
            </Finish>
          )}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start">
            <Panel title="What do you want out">
              <Row label="The job">
                <Chips
                  options={[
                    { id: "m4a", label: "Just the sound (M4A)", disabled: !hasAudio },
                    { id: "wav", label: "Just the sound (WAV)", disabled: !hasAudio },
                    {
                      id: "mute",
                      label: "The video, with the sound removed",
                      disabled: !src.source.asset.hasVideo,
                    },
                  ]}
                  value={which}
                  onChange={(v) => setWhich(v as Job)}
                />
              </Row>
              <Note>
                {which === "m4a"
                  ? "M4A holds AAC — the format a phone records in. Every player, editor and upload form accepts it. There is no MP3 encoder in a browser and this site takes no dependencies, so M4A is the compressed option here; anything that asked for an MP3 will take an M4A."
                  : which === "wav"
                    ? "WAV is uncompressed, so nothing is thrown away a second time. This is the one to pick if the file is going into a transcription service, a podcast editor or anything that will re-encode it. It is big: about 11.5 MB a minute."
                    : "The picture is re-encoded and the soundtrack is simply not written. Useful for background music you do not have the rights to, or a recording with someone talking over it."}
              </Note>
              {blocked && (
                <div className="mt-4">
                  <Warn>
                    There is no sound in this file at all — the picture track is the only thing
                    in it. If you expected sound, the recording app may have saved it as a
                    separate file, or the microphone was off.
                  </Warn>
                </div>
              )}
            </Panel>

            <Panel title="What you will get">
              <p className="font-display text-[1.5rem] font-extrabold tracking-[-0.02em] text-bright">
                {which === "wav"
                  ? formatBytes(wavBytes)
                  : which === "m4a"
                    ? formatBytes(m4aBytes)
                    : formatBytes(mutedBytes)}
              </p>
              <p className="mt-1.5 text-[0.9375rem] text-dim">
                {which === "wav"
                  ? `WAV · 16-bit stereo · 48 kHz · ${timecode(duration)}`
                  : which === "m4a"
                    ? `M4A · AAC, up to 192 kbps · ${timecode(duration)}`
                    : `MP4 · ${src.source.asset.width} × ${src.source.asset.height} · silent · ${timecode(duration)}`}
              </p>
              <div className="mt-3">
                <Note>
                  {which === "mute"
                    ? "This re-encodes the picture, so it takes about as long as any other export of this clip."
                    : "No picture is encoded, so this finishes in seconds even on an hour-long recording."}
                </Note>
              </div>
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
              <Button onClick={run} disabled={!settings || blocked}>
                {which === "mute" ? "Remove the sound" : which === "wav" ? "Save the WAV" : "Save the M4A"}
              </Button>
              <span className="text-[0.875rem] text-muted">
                {blocked ? "this file has no sound" : "no watermark, no sign-up"}
              </span>
            </ActionBar>
          )}

          <OtherTools except="/video/audio/" />
        </div>
      )}
    </VideoToolPage>
  );
}
