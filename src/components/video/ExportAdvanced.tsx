"use client";

import type {
  AudioCodecId,
  Capabilities,
  ContainerId,
  ExportSettings,
  RateControl,
  ScaleKernel,
  VideoCodecId,
} from "@/video/types";
import { Chip, Slider, Toggle } from "../editor/ui";
import { Group } from "./ui.video";
import { containerFor } from "@/video/encode";
import type { EditorApi } from "./useEditor";

/**
 * The codec settings, one disclosure below the part most people need.
 *
 * Anything this browser cannot encode is greyed out with the reason rather
 * than hidden: a missing HEVC option reads as a bug, while "this browser
 * cannot encode that codec" reads as the truth it is.
 */

const CONTAINERS: Array<{ id: ContainerId; label: string }> = [
  { id: "mp4", label: "MP4" },
  { id: "webm", label: "WebM" },
];
const VIDEO_CODECS: Array<{ id: VideoCodecId; label: string }> = [
  { id: "avc", label: "H.264" },
  { id: "hevc", label: "HEVC" },
  { id: "vp9", label: "VP9" },
  { id: "av1", label: "AV1" },
];
const AUDIO_CODECS: Array<{ id: AudioCodecId; label: string }> = [
  { id: "aac", label: "AAC" },
  { id: "opus", label: "Opus" },
];

function videoReason(caps: Capabilities | null, id: VideoCodecId): string | null {
  if (!caps) return null;
  if (!caps.webCodecs) return "This browser has no WebCodecs encoder.";
  return caps.encodeVideo.includes(id) ? null : "This browser cannot encode that codec.";
}
function audioReason(caps: Capabilities | null, id: AudioCodecId): string | null {
  if (!caps) return null;
  if (!caps.webCodecs) return "This browser has no WebCodecs encoder.";
  return caps.encodeAudio.includes(id) ? null : "This browser cannot encode that codec.";
}
function containerReason(settings: ExportSettings, id: ContainerId): string | null {
  // AV1 was missing here, so MP4 + AV1 was offered with no warning at all.
  if (id === "mp4" && settings.videoCodec === "vp9") return "VP9 goes in a WebM container.";
  if (id === "mp4" && settings.videoCodec === "av1") return "AV1 goes in a WebM container.";
  if (id === "webm" && settings.videoCodec === "avc") return "H.264 goes in an MP4 container.";
  if (id === "webm" && settings.videoCodec === "hevc") return "HEVC goes in an MP4 container.";
  return null;
}

/**
 * What picking this codec costs you elsewhere.
 *
 * H.264 is the only one of the four that every upload form, phone and editing
 * program takes. The others are offered because they make smaller files, and
 * the chip should say what you are trading for that before you find out from
 * a site that rejects the result.
 */
const CODEC_CAVEAT: Partial<Record<VideoCodecId, string>> = {
  hevc: "Smaller, but many upload forms refuse HEVC.",
  vp9: "Smaller, but it has to be a WebM — not an MP4.",
  av1: "Smallest, slow to encode, and it has to be a WebM.",
};

export default function ExportAdvanced({
  api,
  settings,
  onChange,
}: {
  api: EditorApi;
  settings: ExportSettings;
  onChange: (fn: (s: ExportSettings) => ExportSettings) => void;
}) {
  const caps = api.caps;
  return (
    <Group title="Advanced" collapsible id="export.advanced" note="Bitrate, keyframe interval, colour range and container.">
        <Picker
          label="Container"
          options={CONTAINERS.map((c) => ({ ...c, reason: containerReason(settings, c.id) }))}
          value={settings.container}
          onChange={(id) => onChange((prev) => ({ ...prev, container: id }))}
        />
        <Picker
          label="Video codec"
          options={VIDEO_CODECS.map((c) => ({
            ...c,
            reason: videoReason(caps, c.id),
            note: CODEC_CAVEAT[c.id],
          }))}
          value={settings.videoCodec}
          // The container follows the codec. Previously the picker set only
          // the codec and merely disabled the now-wrong container chip while
          // leaving it selected, so MP4 + VP9 was two clicks away and produced
          // a `.mp4` that most of the world refuses to open.
          onChange={(id) =>
            onChange((prev) => ({
              ...prev,
              videoCodec: id,
              container: containerFor(id, prev.container),
            }))
          }
        />
        <Picker
          label="Audio codec"
          options={AUDIO_CODECS.map((c) => ({ ...c, reason: audioReason(caps, c.id) }))}
          value={settings.audioCodec}
          onChange={(id) => onChange((prev) => ({ ...prev, audioCodec: id }))}
        />
        <Picker
          label="Rate control"
          options={[
            { id: "quality" as RateControl, label: "Quality target", reason: null },
            { id: "bitrate" as RateControl, label: "Fixed bitrate", reason: null },
          ]}
          value={settings.rateControl}
          onChange={(id) => onChange((prev) => ({ ...prev, rateControl: id }))}
        />
        {settings.rateControl === "quality" ? (
          <Slider
            label="Quality"
            value={settings.quality}
            min={1}
            max={100}
            onChange={(v) => onChange((prev) => ({ ...prev, quality: v }))}
          />
        ) : (
          <Slider
            label="Bitrate"
            value={Math.round(settings.bitrate / 100_000) / 10}
            min={0.5}
            max={120}
            step={0.1}
            suffix=" Mbps"
            onChange={(v) => onChange((prev) => ({ ...prev, bitrate: Math.round(v * 1_000_000) }))}
          />
        )}
        <Slider
          label="Keyframe interval"
          value={settings.keyframeInterval}
          min={0.5}
          max={10}
          step={0.5}
          suffix="s"
          onChange={(v) => onChange((prev) => ({ ...prev, keyframeInterval: v }))}
        />
        <Slider
          label="Frame rate"
          value={Math.round(settings.frameRate * 100) / 100}
          min={1}
          max={120}
          step={0.01}
          suffix=" fps"
          onChange={(v) => onChange((prev) => ({ ...prev, frameRate: v }))}
        />
        <Picker
          label="Scaling"
          options={[
            { id: "lanczos" as ScaleKernel, label: "Lanczos", reason: null },
            { id: "bicubic" as ScaleKernel, label: "Bicubic", reason: null },
            { id: "none" as ScaleKernel, label: "Plain", reason: null },
          ]}
          value={settings.scaleKernel}
          onChange={(id) => onChange((prev) => ({ ...prev, scaleKernel: id }))}
        />
        <Toggle
          label="Include audio"
          checked={settings.includeAudio}
          onChange={(v) => onChange((prev) => ({ ...prev, includeAudio: v }))}
        />
        {settings.includeAudio && (
          <>
            <Slider
              label="Audio bitrate"
              value={Math.round(settings.audioBitrate / 1000)}
              min={64}
              max={512}
              step={16}
              suffix=" kbps"
              onChange={(v) => onChange((prev) => ({ ...prev, audioBitrate: v * 1000 }))}
            />
            <Picker
              label="Sample rate"
              options={[
                { id: 44100, label: "44.1 kHz", reason: null },
                { id: 48000, label: "48 kHz", reason: null },
              ]}
              value={settings.sampleRate}
              onChange={(id) => onChange((prev) => ({ ...prev, sampleRate: id }))}
            />
            <Picker
              label="Channels"
              options={[
                { id: 1 as 1 | 2, label: "Mono", reason: null },
                { id: 2 as 1 | 2, label: "Stereo", reason: null },
              ]}
              value={settings.channels}
              onChange={(id) => onChange((prev) => ({ ...prev, channels: id }))}
            />
          </>
        )}
    </Group>
  );
}

export function Picker<V extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  /**
   * `reason` disables the chip and is shown in coral: you cannot have this.
   * `note` leaves it enabled and is shown quietly: you can have this, here is
   * what it costs you.
   */
  options: Array<{ id: V; label: string; reason: string | null; note?: string }>;
  value: V;
  onChange: (v: V) => void;
}) {
  return (
    <div className="py-1.5">
      <p className="mb-1.5 text-[0.8125rem] text-shell-text">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <Chip
            key={String(o.id)}
            active={value === o.id}
            disabled={o.reason !== null}
            title={o.reason ?? undefined}
            onClick={() => onChange(o.id)}
          >
            {o.label}
          </Chip>
        ))}
      </div>
      {options.find((o) => o.id === value)?.reason ? (
        <p className="mt-1 text-[0.75rem] text-coral">{options.find((o) => o.id === value)?.reason}</p>
      ) : options.find((o) => o.id === value)?.note ? (
        <p className="mt-1 text-[0.75rem] text-shell-text">
          {options.find((o) => o.id === value)?.note}
        </p>
      ) : null}
    </div>
  );
}
